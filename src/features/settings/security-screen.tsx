"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button, Row, Section, TextField } from "@/components/nx";
import { Icon } from "@/components/icon";
import { signOut } from "@/features/auth/sign-out";
import { usePasskeyCeremony } from "@/features/auth/use-passkey-ceremony";
import { openPasswordSheet } from "@/features/settings/password-sheet";
import { openSheet } from "@/features/ui/sheet-store";
import { activeAccount } from "@/lib/auth/active-account";
import { accountStillCurrent, isStaleAccountError } from "@/lib/query/account-fetch";
import { fetchJson } from "@/lib/query/fetch-json";
import { inviteKeys, passkeyKeys } from "@/lib/query/keys";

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

  /** A refusal for an account that has since left is not this account's to read. */
  function showActionError(error: Error): void {
    if (!isStaleAccountError(error)) setActionError(error.message);
  }

  const passkeys = useQuery({
    queryKey: passkeyKeys.lists(),
    queryFn: () => fetchJson<{ passkeys: PasskeyRow[] }>("/api/settings/passkeys"),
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
    const added = await ceremony.register();
    // The ceremony waits on the person; the list it refreshes is theirs only.
    if (added && accountStillCurrent(account)) {
      await queryClient.invalidateQueries({ queryKey: passkeyKeys.lists() });
    }
  }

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
            subtitle="Used to sign in — can't be changed"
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

        {ceremony.error ? (
          <p className="nx-boxnote" data-tone="error" role="alert">
            {ceremony.error}
          </p>
        ) : null}

        {isAdmin ? (
          <>
            {freshInviteUrl ? (
              <section className="nx-box" data-testid="fresh-invite">
                <p className="nx-box-text">
                  Copy this now — it isn&rsquo;t shown again.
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
                      onClick={() => revokeInvite.mutate(invite.id)}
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

        <Section>
          <Row
            icon="signOut"
            title="Sign out"
            danger
            onClick={() => void signOut(router)}
            testId="sign-out"
          />
        </Section>
      </div>
    </main>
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
