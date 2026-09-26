"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button, FieldError, TextField } from "@/components/nx";
import { openSheet, type SheetHandle } from "@/features/ui/sheet-store";
import { displayNameSchema } from "@/lib/auth/display-name";
import { fetchJson } from "@/lib/query/fetch-json";
import { authKeys } from "@/lib/query/keys";
import type { SessionUser } from "@/server/auth/session";

/**
 * Renaming the signed-in user, from the Account row in Settings.
 *
 * A sheet rather than a field of the preferences form because it saves through
 * its own route (`PUT /api/settings/account`) — the name is on `users`, not on
 * the profile that PUT replaces. Validated with `displayNameSchema` before
 * anything is sent, so a blank name is refused by the same rule the Route
 * Handler re-checks with.
 *
 * On success both readers of the name are refreshed: the session query `/today`
 * greets from, and — through `router.refresh()` — the Server Component that
 * handed this screen its `displayName` in the first place.
 */
export function AccountNameSheet({
  displayName,
  close,
}: {
  displayName: string;
  close: () => void;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [name, setName] = useState(displayName);
  const [invalid, setInvalid] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: (value: string) =>
      fetchJson<{ user: SessionUser }>("/api/settings/account", {
        method: "PUT",
        body: JSON.stringify({ displayName: value }),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: authKeys.all });
      router.refresh();
      close();
    },
  });

  function submit(): void {
    const parsed = displayNameSchema.safeParse(name);
    if (!parsed.success) {
      setInvalid(parsed.error.issues[0]?.message ?? "Enter a name.");
      return;
    }
    setInvalid(null);
    save.mutate(parsed.data);
  }

  const error = invalid ?? (save.isError ? save.error.message : undefined);

  return (
    <div className="grid gap-4">
      <div>
        <h3>Your name</h3>
        <p className="nx-sheet-sub">
          What CycleFit calls you, on Today and in Settings.
        </p>
      </div>
      <div className="nx-field">
        <label className="nx-field-label" htmlFor="account-name-input">
          Name
        </label>
        <TextField
          id="account-name-input"
          value={name}
          maxLength={80}
          autoComplete="name"
          aria-invalid={error ? "true" : "false"}
          onChange={(event) => setName(event.target.value)}
          data-testid="account-name-input"
        />
        <FieldError message={error} testId="account-name-error" />
      </div>
      <div className="grid gap-2">
        <Button
          variant="primary"
          className="w-full"
          disabled={save.isPending}
          onClick={submit}
          data-testid="save-account-name"
        >
          {save.isPending ? "Saving…" : "Save name"}
        </Button>
        <Button
          variant="ghost"
          className="w-full"
          onClick={close}
          data-testid="cancel-account-name"
        >
          Cancel
        </Button>
      </div>
    </div>
  );
}

export function openAccountNameSheet(displayName: string): SheetHandle {
  return openSheet((close) => (
    <AccountNameSheet displayName={displayName} close={close} />
  ));
}
