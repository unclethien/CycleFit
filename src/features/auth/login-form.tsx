/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/views/Login.jsx, the centred mark, name, lead and passkey
 * button), licensed AGPL-3.0-or-later; see NOTICE.md. Adapted: no guest or
 * demo path, and registration is its own route rather than a sheet because it
 * carries an invite token in the URL.
 */
"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";

import { Button } from "@/components/controls";
import { Icon } from "@/components/icon";

import { usePasskeyCeremony } from "./use-passkey-ceremony";

/**
 * Sign-in.
 *
 * No username field: credentials are discoverable (resident keys), so the
 * authenticator picks the passkey and Face ID does the rest.
 */
export function LoginForm() {
  const router = useRouter();
  const ceremony = usePasskeyCeremony();

  async function handleSignIn() {
    if (await ceremony.authenticate()) {
      // `refresh()` as well as `push()`: the server needs to re-render with the
      // new session cookie, or the destination still sees a signed-out request.
      router.push("/today");
      router.refresh();
    }
  }

  return (
    <main className="page auth">
      <div className="auth-mark" aria-hidden="true">
        <Icon name="dumbbell" />
      </div>
      <h1>CycleFit</h1>
      <p className="muted lead">Sign in with the passkey on this device.</p>

      <Button
        variant="primary"
        icon="person"
        onClick={() => void handleSignIn()}
        disabled={ceremony.pending}
        data-testid="signin-button"
      >
        {ceremony.pending ? "Waiting for passkey…" : "Sign in with passkey"}
      </Button>

      {ceremony.error ? (
        <p role="alert" data-testid="auth-error" className="small err field-err">
          {ceremony.error}
        </p>
      ) : null}

      <p className="dim small foot">
        Have an invite? <Link href="/register">Create your account</Link>.<br />
        Passkeys use your device&rsquo;s unlock — no passwords.
      </p>
    </main>
  );
}
