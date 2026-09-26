"use client";

import { Button } from "@/components/nx";
import { openSheet, type SheetHandle } from "@/features/ui/sheet-store";

import { InstallInstructions } from "./install-guidance";
import { useDisplayMode, usePlatform } from "./platform";
import { useInstallPrompt } from "./use-install-prompt";

/**
 * Install help, on demand, from Settings.
 *
 * The Today card shows itself once and then keeps quiet, and the walkthrough
 * runs once after registration — so someone who dismissed both, or who signs in
 * on a second phone, had no way back to the steps that keep their offline log
 * eviction-safe (PWA.md §3).
 *
 * A sheet rather than a route: Settings holds an unsaved form, and sending
 * someone to `/install` to read three sentences would discard it and re-run a
 * walkthrough whose Continue button navigates to Today. Nothing here writes the
 * dismissal flag either — re-reading the steps is not a new dismissal, and
 * clearing it would make the Today card reappear for someone who had already
 * put the app on their Home Screen.
 */
function InstallHelpSheet({ close }: { close: () => void }) {
  const displayMode = useDisplayMode();
  const platform = usePlatform();
  const install = useInstallPrompt();

  return (
    <div className="grid gap-4">
      <div className="grid gap-2">
        <h3>Install CycleFit</h3>

        {displayMode === "standalone" ? (
          <p className="nx-form-note" data-testid="install-help-installed">
            You are already running the installed app, so your workouts have the storage
            a browser tab does not get.
          </p>
        ) : (
          <>
            <InstallInstructions ios={platform === "ios"} className="nx-install-text" />
            {platform === "unknown" ? null : (
              <p className="nx-form-note" data-testid="install-help-why">
                An installed app keeps its offline queue when the browser starts
                reclaiming space. A tab does not.
              </p>
            )}
          </>
        )}
      </div>

      <div className="grid gap-2">
        {/*
          Chrome's captured prompt, kept here as well as in the walkthrough: it
          is the one platform that can install from a button, and someone
          re-opening these steps is someone who wants to install now.
        */}
        {displayMode === "standalone" || !install.available ? null : (
          <Button
            variant="primary"
            icon="download"
            className="w-full"
            onClick={() => void install.prompt()}
            data-testid="install-help-native-button"
          >
            Install
          </Button>
        )}
        <Button
          variant="ghost"
          className="w-full"
          onClick={close}
          data-testid="close-install-help"
        >
          Close
        </Button>
      </div>
    </div>
  );
}

export function openInstallHelpSheet(): SheetHandle {
  return openSheet((close) => <InstallHelpSheet close={close} />);
}
