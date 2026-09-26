"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { Row, Section, Switch, TextField } from "@/components/nx";
import {
  activeAccount,
  assertAccountCurrent,
  StaleAccountError,
} from "@/lib/auth/active-account";
import {
  applicationServerKeyOf,
  deletePushSubscription,
  fetchNotificationPreferences,
  fetchVapidKey,
  looksLikeIos,
  postPushSubscription,
  pushRegistration,
  pushSupported,
  putNotificationPreferences,
  runningStandalone,
  subscriptionInputOf,
} from "@/lib/push/client";
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  PUSH_TOPICS,
  PUSH_TOPIC_COPY,
  REMINDER_TIME_PATTERN,
  type PushTopic,
  type TopicSwitches,
} from "@/lib/push/contract";
import { settingsKeys } from "@/lib/query/keys";

/**
 * Notifications on the settings screen (PRODUCT_SPEC.md §21).
 *
 * Rendered only when this deployment has `ENABLE_PUSH` on, and then only when
 * the browser can actually subscribe. The order of the gates is the order of
 * the honest answers: a browser with no `PushManager` is told push is not
 * available here; an uninstalled iOS Safari is told to install first, because
 * iOS grants push to a Home-Screen app and to nothing else; everything else
 * gets the switch.
 *
 * Permission is asked for on a tap and never on mount. Chrome penalises a
 * prompt with no user gesture behind it and iOS refuses one outright, so the
 * master row exists to be that gesture.
 */

/** What the master row is doing right now, in the user's terms. */
type EnableState = "idle" | "working" | "denied" | "error";

export function NotificationsSection() {
  const queryClient = useQueryClient();
  const [state, setState] = useState<EnableState>("idle");
  const [message, setMessage] = useState<string | null>(null);
  /**
   * Whether THIS browser holds a subscription — which is not the same question
   * as whether any topic is on. Starts false and is corrected once the worker
   * answers, rather than blocking the switch on an answer that never comes in
   * a build with no service worker: `enable()` reuses an existing subscription,
   * so an optimistic false costs nothing.
   */
  const [subscribed, setSubscribed] = useState(false);

  /**
   * Capability is read once, at first render, and held.
   *
   * Not an effect: these answers cannot change while the screen is mounted,
   * and reading them after mount would render the switch for one frame on a
   * browser that cannot honour it.
   */
  const [capability] = useState(() => ({
    supported: pushSupported(),
    standalone: runningStandalone(),
    ios: looksLikeIos(),
  }));

  const usable = capability.supported && (!capability.ios || capability.standalone);

  useEffect(() => {
    if (!usable) return;

    let cancelled = false;
    void pushRegistration()
      .then((registration) => registration.pushManager.getSubscription())
      .then((subscription) => {
        if (!cancelled) setSubscribed(subscription !== null);
      })
      .catch(() => {
        // No worker or no permission yet: "not subscribed" is the right answer
        // and the master row is the way out of it.
      });

    return () => {
      cancelled = true;
    };
  }, [usable]);

  const preferences = useQuery({
    queryKey: settingsKeys.notifications(),
    queryFn: fetchNotificationPreferences,
    enabled: usable,
  });

  const save = useMutation({
    mutationFn: putNotificationPreferences,
    onSuccess: (stored) => {
      queryClient.setQueryData(settingsKeys.notifications(), stored);
    },
  });

  const current = preferences.data ?? DEFAULT_NOTIFICATION_PREFERENCES;

  if (!capability.supported) {
    return (
      <Section
        title="Notifications"
        footer="This browser cannot receive push notifications. Everything else in CycleFit works exactly the same."
        testId="notifications"
      >
        <Row
          icon="bellSlash"
          title="Not available here"
          subtitle="Open CycleFit in a browser that supports Web Push to turn these on."
          testId="push-unsupported"
        />
      </Section>
    );
  }

  if (capability.ios && !capability.standalone) {
    return (
      <Section
        title="Notifications"
        footer="On iPhone and iPad, notifications need CycleFit installed to the Home Screen — Safari itself is never allowed to receive them."
        testId="notifications"
      >
        <Row
          icon="bellSlash"
          title="Install CycleFit first"
          subtitle="Share → Add to Home Screen, then open it from there and come back."
          testId="push-install-first"
        />
      </Section>
    );
  }

  /**
   * The master row: permission, then a subscription, then one topic on so the
   * switch has an effect a person can see.
   *
   * The rest stay off — consent is per topic, and turning all five on from one
   * tap would be consent nobody gave.
   *
   * Every step after an await first checks that the account which tapped is
   * still the one signed in. The permission prompt stays up for as long as the
   * person likes, and a subscription posted after another account took over
   * would address that account's notifications to this browser, with the
   * departing account's topic choices written over theirs.
   */
  async function enable(): Promise<void> {
    const account = activeAccount();
    setState("working");
    setMessage(null);

    try {
      const permission = await Notification.requestPermission();
      assertAccountCurrent(account);
      if (permission !== "granted") {
        setState("denied");
        return;
      }

      const registration = await pushRegistration();
      const key = await fetchVapidKey();

      const existing = await registration.pushManager.getSubscription();
      assertAccountCurrent(account);
      const subscription =
        existing ??
        (await registration.pushManager.subscribe({
          // Required everywhere and mandatory on iOS: there is no silent push,
          // so every message this subscription carries shows something.
          userVisibleOnly: true,
          applicationServerKey: applicationServerKeyOf(key),
        }));

      assertAccountCurrent(account);
      await postPushSubscription(subscriptionInputOf(subscription));
      assertAccountCurrent(account);
      setSubscribed(true);

      await save.mutateAsync({
        ...current,
        topics: { ...current.topics, rest_complete: true },
      });

      setState("idle");
    } catch (error) {
      // The screen is going away with the account it was acting for; there is
      // nobody left to tell.
      if (error instanceof StaleAccountError) return;
      setState("error");
      setMessage(
        error instanceof Error
          ? error.message
          : "Notifications could not be turned on.",
      );
    }
  }

  /**
   * Off means off everywhere: this browser's subscription goes, and every
   * topic with it. Leaving the subscription behind would keep this browser
   * addressable by a topic somebody re-enables on another device, which is not
   * what the person who tapped it meant.
   */
  async function disable(): Promise<void> {
    const account = activeAccount();
    setState("working");
    setMessage(null);

    try {
      const registration = await pushRegistration();
      const subscription = await registration.pushManager.getSubscription();
      // The next account may rely on this browser's subscription; only the
      // account that asked may take it away.
      assertAccountCurrent(account);

      if (subscription) {
        // Locally first: if the server call then fails, this browser is
        // already unsubscribed and the stale row is swept the next time a send
        // meets its dead endpoint.
        await subscription.unsubscribe().catch(() => undefined);
        await deletePushSubscription(subscription.endpoint);
        assertAccountCurrent(account);
      }

      setSubscribed(false);

      // The mirror every locally-decided notification reads is refreshed by
      // the save itself, so turning the last topic off is enough to silence it.
      await save.mutateAsync({
        topics: DEFAULT_NOTIFICATION_PREFERENCES.topics,
        reminderLocalTime: current.reminderLocalTime,
      });

      setState("idle");
    } catch (error) {
      if (error instanceof StaleAccountError) return;
      setState("error");
      setMessage(
        error instanceof Error
          ? error.message
          : "Notifications could not be turned off.",
      );
    }
  }

  function setTopic(topic: PushTopic, on: boolean): void {
    const topics: TopicSwitches = { ...current.topics };
    topics[topic] = on;

    void save.mutateAsync({ ...current, topics }).catch(() => undefined);
  }

  function setReminderTime(value: string): void {
    // Empty means "no reminder", the same state as never having set one;
    // anything half-typed is left alone until it is a time.
    if (value !== "" && !REMINDER_TIME_PATTERN.test(value)) return;

    void save
      .mutateAsync({ ...current, reminderLocalTime: value === "" ? null : value })
      .catch(() => undefined);
  }

  const busy = state === "working" || save.isPending;

  return (
    <Section
      title="Notifications"
      footer="CycleFit has no background scheduler: the reminder and the cycle warning are sent when the app is next opened on some device, and the rest notification is a timer on this device that the system may stop before it fires."
      testId="notifications"
    >
      <Row
        icon={subscribed ? "bell" : "bellSlash"}
        title="Enable notifications"
        subtitle={
          subscribed
            ? "This browser is subscribed. Choose what may reach you below."
            : "Asks this browser for permission, then subscribes it."
        }
      >
        <Switch
          checked={subscribed}
          disabled={busy || preferences.isPending}
          aria-label="Enable notifications"
          data-testid="push-enable"
          onChange={(checked) => {
            void (checked ? enable() : disable());
          }}
        />
      </Row>

      {preferences.isError ? (
        <p
          className="nx-box-text"
          data-tone="error"
          role="alert"
          data-testid="push-load-error"
        >
          {preferences.error.message}
        </p>
      ) : null}

      {state === "denied" ? (
        <p className="nx-box-text" data-testid="push-denied">
          This browser has notifications blocked for CycleFit. Allow them in its site
          settings, then try again.
        </p>
      ) : null}

      {state === "error" && message !== null ? (
        <p
          className="nx-box-text"
          data-tone="error"
          role="alert"
          data-testid="push-error"
        >
          {message}
        </p>
      ) : null}

      {subscribed
        ? PUSH_TOPICS.map((topic) => (
            <Row
              key={topic}
              title={PUSH_TOPIC_COPY[topic].title}
              subtitle={PUSH_TOPIC_COPY[topic].body}
            >
              <Switch
                checked={current.topics[topic]}
                disabled={busy}
                aria-label={PUSH_TOPIC_COPY[topic].title}
                data-testid={`push-topic-${topic}`}
                onChange={(checked) => {
                  setTopic(topic, checked);
                }}
              />
            </Row>
          ))
        : null}

      {subscribed && current.topics.workout_reminder ? (
        <Row title={<label htmlFor="push-reminder-time">Reminder time</label>}>
          <TextField
            id="push-reminder-time"
            type="time"
            defaultValue={current.reminderLocalTime ?? ""}
            data-testid="push-reminder-time"
            onBlur={(event) => {
              setReminderTime(event.target.value);
            }}
          />
        </Row>
      ) : null}

      {save.isError ? (
        <p
          className="nx-box-text"
          data-tone="error"
          role="alert"
          data-testid="push-save-error"
        >
          {save.error.message}
        </p>
      ) : null}
    </Section>
  );
}
