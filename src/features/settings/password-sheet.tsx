"use client";

import { useMutation } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button, FieldError } from "@/components/nx";
import { confirmIdentity } from "@/features/auth/confirm-identity";
import { PasswordField } from "@/features/auth/password-field";
import { openSheet, toast, type SheetHandle } from "@/features/ui/sheet-store";
import { passwordSchema } from "@/lib/auth/password";
import { isStaleAccountError } from "@/lib/query/account-fetch";
import { HttpError } from "@/lib/query/client";
import { fetchJson } from "@/lib/query/fetch-json";

/**
 * Setting or changing the account password, from the Sign-in row in Settings.
 *
 * The current password is asked for only when there is one: an account
 * migrated from passkeys has none to supply, and the route applies the same
 * rule. Either way the save revokes every other session, so the sheet says so
 * rather than letting devices drop off silently.
 *
 * No query holds the password state — `hasPassword` is read by the Server
 * Component that rendered the screen — so success refreshes the route instead
 * of invalidating a cache key.
 */
export function PasswordSheet({
  hasPassword,
  close,
}: {
  hasPassword: boolean;
  close: () => void;
}) {
  const router = useRouter();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [invalid, setInvalid] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: async (input: { currentPassword?: string; newPassword: string }) => {
      const send = () =>
        fetchJson<{ ok: true; sessionsRevoked: number }>("/api/settings/password", {
          method: "PUT",
          body: JSON.stringify(input),
        });

      try {
        return await send();
      } catch (error) {
        // Adding the first password has no current one to prove with, so the
        // server asks for a fresh passkey check; the save then runs once more.
        if (!(error instanceof HttpError) || error.code !== "reauth_required") {
          throw error;
        }
        if (!(await confirmIdentity({ hasPassword }))) throw error;
        return await send();
      }
    },
    onSuccess: (data) => {
      if (data.sessionsRevoked > 0) toast("Other devices were signed out.");
      router.refresh();
      close();
    },
  });

  function submit(): void {
    if (hasPassword && currentPassword === "") {
      setInvalid("Enter your current password.");
      return;
    }

    const parsed = passwordSchema.safeParse(newPassword);
    if (!parsed.success) {
      setInvalid(parsed.error.issues[0]?.message ?? "Enter a password.");
      return;
    }

    setInvalid(null);
    save.mutate({
      ...(hasPassword ? { currentPassword } : {}),
      newPassword: parsed.data,
    });
  }

  const error =
    invalid ??
    (save.isError && !isStaleAccountError(save.error) ? save.error.message : undefined);

  return (
    <div className="grid gap-4">
      <div>
        <h3>{hasPassword ? "Change password" : "Set a password"}</h3>
        <p className="nx-sheet-sub">
          Saving signs out every other device. This one stays signed in.
        </p>
      </div>

      {hasPassword ? (
        <div className="nx-field">
          <label className="nx-field-label" htmlFor="current-password-input">
            Current password
          </label>
          <PasswordField
            id="current-password-input"
            value={currentPassword}
            onChange={setCurrentPassword}
            autoComplete="current-password"
            testId="current-password-input"
          />
        </div>
      ) : null}

      <div className="nx-field">
        <label className="nx-field-label" htmlFor="new-password-input">
          New password
        </label>
        <PasswordField
          id="new-password-input"
          value={newPassword}
          onChange={setNewPassword}
          autoComplete="new-password"
          testId="new-password-input"
          invalid={Boolean(error)}
        />
        <span className="nx-form-note">At least 12 characters.</span>
        <FieldError message={error} testId="password-error" />
      </div>

      <div className="grid gap-2">
        <Button
          variant="primary"
          className="w-full"
          disabled={save.isPending}
          onClick={submit}
          data-testid="save-password"
        >
          {save.isPending ? "Saving…" : "Save password"}
        </Button>
        <Button
          variant="ghost"
          className="w-full"
          onClick={close}
          data-testid="cancel-password"
        >
          Cancel
        </Button>
      </div>
    </div>
  );
}

export function openPasswordSheet(hasPassword: boolean): SheetHandle {
  return openSheet((close) => (
    <PasswordSheet hasPassword={hasPassword} close={close} />
  ));
}
