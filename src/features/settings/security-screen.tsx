"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { Button, Row, Section, TextField } from "@/components/nx";
import { Icon } from "@/components/icon";
import { confirmIdentity } from "@/features/auth/confirm-identity";
import { confirmSignOut } from "@/features/auth/confirm-sign-out";
import { signOut } from "@/features/auth/sign-out";
import { usePasskeyCeremony } from "@/features/auth/use-passkey-ceremony";
import { openPasswordSheet } from "@/features/settings/password-sheet";
import { openConfirm } from "@/features/ui/confirm-sheet";
import { openSheet, toast } from "@/features/ui/sheet-store";
import { activeAccount } from "@/lib/auth/active-account";
import { accountStillCurrent, isStaleAccountError } from "@/lib/query/account-fetch";
import { fetchJson } from "@/lib/query/fetch-json";
import { countUnsyncedOperations } from "@/lib/offline/device-data";
import { inviteKeys, passkeyKeys, sessionKeys } from "@/lib/query/keys";

/**
 * /settings/security — the sign-in name and password, passkey management and
 * (for admins) invite links.
 */

type PasskeyRow = {
  id: string;
  label: string | null;
  deviceType: string | null;
  backedUp: boolean;
  createdAt: string;
  lastUsedAt: string | null;
};

type SessionRow = {
  id: string;
  current: boolean;
  createdAt: string;
  lastSeenAt: string | null;
};

/** A passkey this young is worth a second look, in case it was not the owner's doing. */
const RECENT_PASSKEY_DAYS = 7;

type InviteRow = {
  id: string;
  label: string | null;
  expiresAt: string;
  usedAt: string | null;
  createdAt: string;
};

function formatDate(value: string | null): string {
  if (!value) return "never";
  return new Date(value).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function describePasskey(passkey: PasskeyRow): string {
  return `Added ${formatDate(passkey.createdAt)} · last used ${formatDate(
    passkey.lastUsedAt,
  )}${passkey.backedUp ? " · synced" : ""}`;
}

export function SecurityScreen({
  displayName,
  username,
  hasPassword,
  isAdmin,
}: {
  displayName: string;
  username: string;
  hasPassword: boolean;
  isAdmin: boolean;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const ceremony = usePasskeyCeremony();

  // Shown once, right after creation — the token is not recoverable later.
  const [freshInviteUrl, setFreshInviteUrl] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  // When this screen opened, which is as exact as a "added this week" notice needs.
  const [openedAt] = useState(() => Date.now());

  /** A refusal for an account that has since left is not this account's to read. */
  function showActionError(error: Error): void {
    if (!isStaleAccountError(error)) setActionError(error.message);
  }

  const passkeys = useQuery({
    queryKey: passkeyKeys.lists(),
    queryFn: () => fetchJson<{ passkeys: PasskeyRow[] }>("/api/settings/passkeys"),
  });

  const sessions = useQuery({
    queryKey: sessionKeys.lists(),
    queryFn: () => fetchJson<{ sessions: SessionRow[] }>("/api/settings/sessions"),
  });

  const signOutOthers = useMutation({
    mutationFn: () =>
      fetchJson<{ ok: true; sessionsRevoked: number }>("/api/settings/sessions", {
        method: "DELETE",
      }),
    onSuccess: (data) => {
      setActionError(null);
      toast(
        data.sessionsRevoked > 0
          ? "Other devices were signed out."
          : "No other devices were signed in.",
      );
      return queryClient.invalidateQueries({ queryKey: sessionKeys.lists() });
    },
    onError: showActionError,
  });

  const invites = useQuery({
    queryKey: inviteKeys.lists(),
    queryFn: () => fetchJson<{ invites: InviteRow[] }>("/api/settings/invites"),
    enabled: isAdmin,
  });

  const rename = useMutation({
    mutationFn: (input: { id: string; label: string }) =>
      fetchJson<{ ok: true }>(`/api/settings/passkeys/${input.id}`, {
        method: "PATCH",
        body: JSON.stringify({ label: input.label }),
      }),
    onSuccess: () => {
      setActionError(null);
      return queryClient.invalidateQueries({ queryKey: passkeyKeys.lists() });
    },
    onError: showActionError,
  });

  const remove = useMutation({
    mutationFn: (id: string) =>
      fetchJson<{ ok: true }>(`/api/settings/passkeys/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      setActionError(null);
      return queryClient.invalidateQueries({ queryKey: passkeyKeys.lists() });
    },
    onError: showActionError,
  });

  const createInvite = useMutation({
    mutationFn: () =>
      fetchJson<{ inviteUrl: string }>("/api/settings/invites", {
        method: "POST",
        body: JSON.stringify({}),
      }),
    onSuccess: (data) => {
      setActionError(null);
      setFreshInviteUrl(data.inviteUrl);
      void queryClient.invalidateQueries({ queryKey: inviteKeys.lists() });
    },
    onError: showActionError,
  });

  const revokeInvite = useMutation({
    mutationFn: (id: string) =>
      fetchJson<{ ok: true }>(`/api/settings/invites/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      setActionError(null);
      return queryClient.invalidateQueries({ queryKey: inviteKeys.lists() });
    },
    onError: showActionError,
  });

  async function handleAddPasskey() {
    if (ceremony.pending) return;
    const account = activeAccount();
    setActionError(null);
    const added = await ceremony.register({
      confirmIdentity: () => confirmIdentity({ hasPassword }),
    });
    // The ceremony waits on the person; the list it refreshes is theirs only.
    if (added && accountStillCurrent(account)) {
      await queryClient.invalidateQueries({ queryKey: passkeyKeys.lists() });
    }
  }

  const recentPasskeys = (passkeys.data?.passkeys ?? []).filter(
    (passkey) =>
      openedAt - new Date(passkey.createdAt).getTime() <
      RECENT_PASSKEY_DAYS * 24 * 60 * 60 * 1000,
  );

  function openPasskey(passkey: PasskeyRow) {
    setActionError(null);
    openSheet((close) => (
      <PasskeySheet
        passkey={passkey}
        close={close}
        onRename={(label) => rename.mutate({ id: passkey.id, label })}
        onRemove={() => remove.mutate(passkey.id)}
      />
    ));
  }

  return (
    <main className="nx-page">
      <header className="nx-pagehdr">
        <Link
          href="/settings"
          className="nx-iconbtn"
          aria-label="Back to settings"
          data-testid="settings-back-link"
        >
          <Icon name="chevronLeft" />
        </Link>
        <div>
          <h1>Sign-in and security</h1>
          <p className="nx-pagehdr-sub">
            Signed in as {displayName}
            {isAdmin ? " · administrator" : ""}
          </p>
        </div>
      </header>

      <div className="grid gap-4">
        <Section title="Sign-in">
          <Row
            icon="person"
            title="Username"
            subtitle="Used to sign in. Can't be changed"
            value={username}
            testId="username-row"
          />
          <Row
            icon="lock"
            title="Password"
            value={hasPassword ? "Set" : "Not set"}
            accessory="chevron"
            onClick={() => {
              setActionError(null);
              openPasswordSheet(hasPassword);
            }}
            testId="password-row"
          />
        </Section>

        <Section
          title="Passkeys"
          footer="You can remove your last passkey once a password is set; without one it stays, or you'd be locked out."
        >
          {passkeys.isPending ? (
            <Row title={<span className="nx-row-sub">Loading…</span>} />
          ) : null}
          {passkeys.data?.passkeys.map((passkey) => (
            <Row
              key={passkey.id}
              icon="key"
              title={passkey.label ?? "Passkey"}
              subtitle={describePasskey(passkey)}
              accessory="chevron"
              onClick={() => openPasskey(passkey)}
              testId="passkey-row"
            />
          ))}
          <Row
            icon="plus"
            title={ceremony.pending ? "Waiting for passkey…" : "Add a passkey"}
            onClick={() => void handleAddPasskey()}
            testId="add-passkey-button"
          />
        </Section>

        {recentPasskeys.length > 0 ? (
          <p className="nx-boxnote" data-testid="new-passkey-notice">
            {recentPasskeys.length === 1
              ? "A passkey was added in the last week."
              : `${String(recentPasskeys.length)} passkeys were added in the last week.`}{" "}
            If that was not you, open it above and remove it, then change your password.
          </p>
        ) : null}

        {ceremony.error ? (
          <p className="nx-boxnote" data-tone="error" role="alert">
            {ceremony.error}
          </p>
        ) : null}

        {ceremony.notice ? (
          <p
            className="nx-boxnote"
            role="status"
            data-testid="passkey-confirmed-notice"
          >
            {ceremony.notice}
          </p>
        ) : null}

        {isAdmin ? (
          <>
            {freshInviteUrl ? (
              <section className="nx-box" data-testid="fresh-invite">
                <p className="nx-box-text">
                  Copy this now. It isn&rsquo;t shown again.
                </p>
                <code className="nx-invite-url">{freshInviteUrl}</code>
              </section>
            ) : null}

            <Section
              title="Invites"
              footer="Registration is invite-only. Links expire after 7 days and work once."
            >
              {invites.data?.invites.map((invite) => (
                <Row
                  key={invite.id}
                  icon="link"
                  title={invite.label ?? "Invite"}
                  subtitle={
                    invite.usedAt
                      ? `Used ${formatDate(invite.usedAt)}`
                      : `Expires ${formatDate(invite.expiresAt)}`
                  }
                  testId="invite-row"
                >
                  {invite.usedAt ? null : (
                    <Button
                      variant="danger"
                      size="sm"
                      onClick={() =>
                        openConfirm({
                          title: "Revoke this invite?",
                          body: "The link stops working at once. Anyone who has not used it yet will not be able to register with it.",
                          confirmLabel: "Revoke invite",
                          cancelLabel: "Keep invite",
                          testId: `revoke-invite-${invite.id}`,
                          danger: true,
                          onConfirm: () => revokeInvite.mutate(invite.id),
                        })
                      }
                      disabled={
                        revokeInvite.isPending && revokeInvite.variables === invite.id
                      }
                      aria-label={`Revoke ${invite.label ?? "invite"}`}
                    >
                      Revoke
                    </Button>
                  )}
                </Row>
              ))}
              <Row
                icon="plus"
                title={createInvite.isPending ? "Creating…" : "Create invite link"}
                onClick={() => {
                  if (!createInvite.isPending) createInvite.mutate();
                }}
                testId="create-invite-button"
              />
            </Section>
          </>
        ) : null}

        {actionError ? (
          <p
            role="alert"
            className="nx-boxnote"
            data-tone="error"
            data-testid="security-error"
          >
            {actionError}
          </p>
        ) : null}

        <Section
          title="Signed-in devices"
          footer="Sessions last 75 days. Signing out other devices ends every session but this one."
        >
          {sessions.data?.sessions?.map((session) => (
            <Row
              key={session.id}
              icon="globe"
              title={session.current ? "This device" : "Another device"}
              subtitle={`Signed in ${formatDate(session.createdAt)} · last active ${formatDate(
                session.lastSeenAt ?? session.createdAt,
              )}`}
              testId="session-row"
            />
          ))}
          <Row
            icon="signOut"
            title={signOutOthers.isPending ? "Signing out…" : "Sign out other devices"}
            onClick={() => {
              if (!signOutOthers.isPending) signOutOthers.mutate();
            }}
            testId="sign-out-others"
          />
        </Section>

        <Section footer="Removes the workouts, plan and history this device keeps to work offline. Your account and synced data are untouched.">
          <Row
            icon="signOut"
            title="Sign out"
            danger
            onClick={() => confirmSignOut(router)}
            testId="sign-out"
          />
          <Row
            icon="signOut"
            title="Sign out and clear this device"
            danger
            onClick={() => openClearDeviceSheet(router)}
            testId="sign-out-clear-device"
          />
        </Section>
      </div>
    </main>
  );
}

/** How many queued changes the clear would erase, as far as the device can say. */
type UnsyncedCount =
  { state: "unknown" } | { state: "known"; count: number } | { state: "unreadable" };

/**
 * The longest the sheet waits for the count. A store that never answers (its
 * open blocked by another tab) is treated as one that could not be read, so the
 * confirmation is not left disabled for good.
 */
const UNSYNCED_COUNT_WAIT_MS = 3000;

/**
 * The confirmation for signing out AND removing what this device keeps offline.
 *
 * Asked for separately from the plain sign-out, which leaves the queue alone on
 * purpose: unsynced workouts wait there for the person to sign back in. Clearing
 * them is the right call on a phone about to change hands and a costly one
 * otherwise, so the count of what would be lost is looked up and shown first.
 */
function openClearDeviceSheet(router: ReturnType<typeof useRouter>) {
  openSheet((close) => <ClearDeviceSheet router={router} close={close} />, {
    kind: "center",
  });
}

function ClearDeviceSheet({
  router,
  close,
}: {
  router: ReturnType<typeof useRouter>;
  close: () => void;
}) {
  const [unsynced, setUnsynced] = useState<UnsyncedCount>({ state: "unknown" });

  useEffect(() => {
    const owner = activeAccount()?.ownerId;
    // No account to count for is a count that cannot be read, not a zero.
    const counting =
      owner === undefined
        ? Promise.reject(new Error("No account is signed in on this device."))
        : countUnsyncedOperations(owner);

    let cancelled = false;
    const waited = setTimeout(() => {
      if (cancelled) return;
      // A count that arrives later still replaces this.
      setUnsynced((current) =>
        current.state === "unknown" ? { state: "unreadable" } : current,
      );
    }, UNSYNCED_COUNT_WAIT_MS);
    counting.then(
      (count) => {
        if (!cancelled) setUnsynced({ state: "known", count });
      },
      (error: unknown) => {
        console.warn("Could not count this device's unsynced changes.", error);
        if (!cancelled) setUnsynced({ state: "unreadable" });
      },
    );
    return () => {
      cancelled = true;
      clearTimeout(waited);
    };
  }, []);

  return (
    <div className="grid gap-4">
      <div>
        <h3>Sign out and clear this device?</h3>
        <p className="nx-sheet-sub">
          This removes the workouts, plan and history CycleFit keeps on this device so
          it works offline. Your account and everything already synced stay safe on the
          server.
        </p>
        {unsynced.state === "known" && unsynced.count > 0 ? (
          <p className="nx-sheet-sub" role="alert" data-testid="clear-device-unsynced">
            {unsynced.count === 1
              ? "1 change has not synced yet and will be lost."
              : `${String(unsynced.count)} changes have not synced yet and will be lost.`}
          </p>
        ) : null}
        {unsynced.state === "unreadable" ? (
          <p className="nx-sheet-sub" role="alert" data-testid="clear-device-unchecked">
            CycleFit could not check for changes that have not synced yet. Any that have
            not will be lost.
          </p>
        ) : null}
      </div>
      <div className="grid gap-2">
        <Button
          variant="danger"
          className="w-full"
          // Not before the count is in: a tap now would erase without the
          // warning the sheet exists to give.
          disabled={unsynced.state === "unknown"}
          onClick={() => {
            if (unsynced.state === "unknown") return;
            close();
            void signOut(router, { removeDeviceData: true });
          }}
          data-testid="confirm-clear-device"
        >
          Sign out and clear
        </Button>
        <Button
          variant="ghost"
          className="w-full"
          onClick={close}
          data-autofocus
          data-testid="cancel-clear-device"
        >
          Cancel
        </Button>
      </div>
    </div>
  );
}

/**
 * One passkey's sheet: a name to edit and a remove button that asks first.
 * Removal is two taps because the server refuses to delete the last passkey
 * but happily deletes the second-to-last one, and a fat finger here costs a
 * device its sign-in.
 */
function PasskeySheet({
  passkey,
  close,
  onRename,
  onRemove,
}: {
  passkey: PasskeyRow;
  close: () => void;
  onRename: (label: string) => void;
  onRemove: () => void;
}) {
  const [label, setLabel] = useState(passkey.label ?? "");
  const trimmed = label.trim();
  const unchanged = trimmed === (passkey.label ?? "");

  function confirmRemove() {
    openSheet(
      (closeConfirm) => (
        <div className="grid gap-4">
          <div>
            <h3>Remove this passkey?</h3>
            <p className="nx-sheet-sub">
              The device that holds it will no longer be able to sign in.
            </p>
          </div>
          <div className="grid gap-2">
            <Button
              variant="danger"
              className="w-full"
              onClick={() => {
                onRemove();
                closeConfirm();
                close();
              }}
              data-testid="confirm-remove-passkey"
            >
              Remove
            </Button>
            <Button
              variant="ghost"
              className="w-full"
              onClick={closeConfirm}
              data-autofocus
              data-testid="cancel-remove-passkey"
            >
              Cancel
            </Button>
          </div>
        </div>
      ),
      { kind: "center" },
    );
  }

  return (
    <div className="grid gap-4">
      <div>
        <h3>{passkey.label ?? "Passkey"}</h3>
        <p className="nx-sheet-sub">{describePasskey(passkey)}</p>
      </div>
      <div className="nx-field">
        <label className="nx-field-label" htmlFor="passkey-label">
          Name
        </label>
        <TextField
          id="passkey-label"
          value={label}
          placeholder="Phone, laptop, security key…"
          onChange={(event) => setLabel(event.target.value)}
          data-testid="passkey-label-input"
        />
      </div>
      <div className="grid gap-2">
        <Button
          variant="primary"
          className="w-full"
          disabled={trimmed === "" || unchanged}
          onClick={() => {
            onRename(trimmed);
            close();
          }}
          data-testid="rename-passkey"
        >
          Save name
        </Button>
        <Button
          variant="danger"
          className="w-full"
          onClick={confirmRemove}
          data-testid="remove-passkey"
        >
          Remove passkey
        </Button>
        <Button variant="ghost" className="w-full" onClick={close}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
