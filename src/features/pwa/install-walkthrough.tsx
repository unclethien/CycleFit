"use client";

import { useRouter } from "next/navigation";
import { useEffect, type ReactNode } from "react";

import { Button } from "@/components/controls";
import { Icon } from "@/components/icon";

import { DISMISSED_KEY } from "./install-guidance";
import { useDisplayMode, usePlatform } from "./platform";
import { useInstallPrompt } from "./use-install-prompt";

/**
 * The install walkthrough shown once, straight after registration.
 *
 * It exists because the storage guarantees the offline log depends on are
 * granted to the installed app and not to a browser tab (PWA.md §3), and the
 * moment right after creating an account is the only one where the reason is
 * still obvious. The Today card (`install-guidance.tsx`) is the reminder; this
 * is the explanation, and "Continue" silences the reminder for someone who has
 * just read it.
 *
 * Nothing here is a dead end: a device with no captured prompt, an unknown
 * platform and a blocked localStorage all still reach Today.
 */

function Steps({ children }: { children: ReactNode }) {
  return <ol className="muted small mt-3 list-decimal pl-5">{children}</ol>;
}

/**
 * One platform's steps: a titled card on the device it is about, and a folded
 * `<details>` on a device that cannot follow them anyway.
 */
function StepSection({
  title,
  testId,
  collapsed,
  children,
}: {
  title: string;
  testId: string;
  collapsed: boolean;
  children: ReactNode;
}) {
  if (collapsed) {
    return (
      <details className="card mt-3" data-testid={testId}>
        <summary className="t-head">{title}</summary>
        {children}
      </details>
    );
  }

  return (
    <section className="card mt-3" data-testid={testId}>
      <h2 className="t-head">{title}</h2>
      {children}
    </section>
  );
}

export function InstallWalkthrough() {
  const router = useRouter();
  const displayMode = useDisplayMode();
  const platform = usePlatform();
  const install = useInstallPrompt();

  const standalone = displayMode === "standalone";

  useEffect(() => {
    // Already installed: there is nothing to walk through. `replace` rather
    // than `push` so Back does not come straight back here.
    if (standalone) router.replace("/today");
  }, [standalone, router]);

  if (standalone) return null;

  // A desktop browser — and the server's first render, which knows nothing —
  // gets both lists folded away under a note about where to read them.
  const onPhone = platform === "ios" || platform === "android";

  function goOn(): void {
    try {
      window.localStorage.setItem(DISMISSED_KEY, "1");
    } catch {
      // Private mode or blocked storage: the Today card offers the steps again,
      // which is a nag rather than a failure.
    }
    router.push("/today");
  }

  return (
    <main className="page">
      <div className="auth-mark" aria-hidden="true">
        <Icon name="download" />
      </div>
      <h1 className="t-title">Install CycleFit</h1>
      <p className="muted mt-2">
        Installing puts it on your Home Screen and keeps your workouts safe offline.
      </p>

      {onPhone ? null : (
        <p className="dim small mt-3" data-testid="install-phone-note">
          This is meant for the phone you train with — open CycleFit there to install
          it. The steps for both are below.
        </p>
      )}

      {platform === "android" ? null : (
        <StepSection
          title="iPhone and iPad"
          testId="install-steps-ios"
          collapsed={!onPhone}
        >
          <Steps>
            <li className="mt-1">
              Tap the <strong>Share</strong> button in the Safari toolbar.
            </li>
            <li className="mt-1">
              Choose <strong>Add to Home Screen</strong>.
            </li>
            <li className="mt-1">
              Tap <strong>Add</strong>.
            </li>
          </Steps>
          <p className="dim small mt-3">
            The Home Screen app opens signed out. Sign in there with your username and
            password.
          </p>
        </StepSection>
      )}

      {platform === "ios" ? null : (
        <StepSection
          title="Android"
          testId="install-steps-android"
          collapsed={!onPhone}
        >
          {install.available ? (
            <div className="mt-3">
              <p className="muted small">Chrome can install it from here.</p>
              <Button
                variant="primary"
                icon="download"
                onClick={() => void install.prompt()}
                data-testid="install-native-button"
              >
                Install
              </Button>
            </div>
          ) : (
            <Steps>
              <li className="mt-1">Open the Chrome menu.</li>
              <li className="mt-1">
                Choose <strong>Install app</strong> or{" "}
                <strong>Add to Home screen</strong>.
              </li>
              <li className="mt-1">Confirm.</li>
            </Steps>
          )}
        </StepSection>
      )}

      <div className="mt-6">
        <Button variant="primary" onClick={goOn} data-testid="install-continue">
          Continue
        </Button>
      </div>
    </main>
  );
}
