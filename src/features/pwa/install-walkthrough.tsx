"use client";

import { useRouter } from "next/navigation";
import { useEffect, type ReactNode } from "react";

import { Button } from "@/components/nx";
import { FortnightMark } from "@/components/nx/fortnight-mark";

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
  return <ol className="nx-steps">{children}</ol>;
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
      <details className="nx-box nx-fold" data-testid={testId}>
        <summary className="nx-box-head">{title}</summary>
        {children}
      </details>
    );
  }

  return (
    <section className="nx-box" data-testid={testId}>
      <h2 className="nx-box-head">{title}</h2>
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
    <main className="nx-page nx-entry">
      <header className="nx-entry-head">
        <FortnightMark />
        <h1>Install CycleFit</h1>
        <p className="nx-entry-lead">
          Installing puts it on your Home Screen and keeps your workouts safe offline.
        </p>
      </header>

      {onPhone ? null : (
        <p className="nx-boxnote" data-testid="install-phone-note">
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
            <li>
              Tap the <strong>Share</strong> button in the Safari toolbar.
            </li>
            <li>
              Choose <strong>Add to Home Screen</strong>.
            </li>
            <li>
              Tap <strong>Add</strong>.
            </li>
          </Steps>
          <p className="nx-box-text">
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
            <div className="nx-box-body">
              <p className="nx-install-text">Chrome can install it from here.</p>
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
              <li>Open the Chrome menu.</li>
              <li>
                Choose <strong>Install app</strong> or{" "}
                <strong>Add to Home screen</strong>.
              </li>
              <li>Confirm.</li>
            </Steps>
          )}
        </StepSection>
      )}

      <Button
        variant="primary"
        className="w-full"
        onClick={goOn}
        data-testid="install-continue"
      >
        Continue
      </Button>
    </main>
  );
}
