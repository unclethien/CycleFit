"use client";

import { useRouter } from "next/navigation";
import Link from "next/link";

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
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-6 px-6">
      <div>
        <h1 className="text-2xl font-semibold">Welcome back</h1>
        <p className="mt-2 text-sm text-[var(--color-ink-muted)]">
          Sign in with the passkey on this device.
        </p>
      </div>

      <button
        type="button"
        onClick={handleSignIn}
        disabled={ceremony.pending}
        data-testid="signin-button"
        className="rounded-lg bg-[var(--color-accent)] px-5 py-3 font-medium text-[var(--color-accent-ink)] disabled:opacity-60"
      >
        {ceremony.pending ? "Waiting for passkey…" : "Sign in with passkey"}
      </button>

      {ceremony.error ? (
        <p
          role="alert"
          data-testid="auth-error"
          className="text-sm text-[var(--color-danger)]"
        >
          {ceremony.error}
        </p>
      ) : null}

      <p className="text-sm text-[var(--color-ink-muted)]">
        Have an invite?{" "}
        <Link href="/register" className="underline">
          Create your account
        </Link>
        .
      </p>
    </main>
  );
}
