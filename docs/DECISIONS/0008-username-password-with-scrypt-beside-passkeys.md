# 0008 — Accounts are created with a username and password, hashed by scrypt, with passkeys added afterwards

Date: 2026-09-13 · Phase 1 · Status: accepted

## Decision

Every account is created with an immutable lower-case `username`, a free-form
display name, and a password. The password is hashed with Node's built-in
`crypto.scrypt` into a `user_passwords` row that carries its own salt and cost
parameters. Passkeys remain a first-class sign-in method, but they are added
from `/settings/security` after the account exists; the WebAuthn registration
ceremony no longer creates accounts.

Sign-in accepts either method. Removing a passkey is refused only when it is
the account's last remaining way in — one passkey and no password.

## Why

**A password was the missing entry point.** Passkey-only registration means the
first thing a new phone sees is a platform ceremony with no fallback. On an
iPhone the installed Home Screen app has its own cookie jar, so the user signs
in again immediately after installing — and with passkeys as the only method,
"sign in again" depends on the authenticator being available on that surface.
A username and password always work, and the passkey becomes the upgrade.

**Username, not display name, not email.** The display name is mutable in
Settings and is shown all over the app; turning it into an identifier would
tangle presentation into identity and break the moment someone renames
themselves. Email is the industry default, but this is a self-hosted
single-user app with no mail path, so an email field would exist only to be
typed and never delivered to. A separate, immutable, lower-case handle keeps
identity stable without inventing infrastructure.

**scrypt, not argon2 or bcrypt.** The runtime image is a Node standalone build
with no native modules (decision 0004 ships raw TypeScript to the same image).
Both argon2 and bcrypt add a native compilation step and a second way the image
can break on a rebuild. `node:crypto` scrypt is memory-hard, in the standard
library, and costs nothing to ship. Parameters (N=2^17, r=8, p=1, 64-byte key)
are stored per row, so raising the cost later is a constant change plus a
rehash on the next successful login.

**Rate limiting had to grow a second axis.** The existing limiter is per client
address, which is the wrong shape for password guessing against one account
from many addresses. Login now also counts failures per username, 10 per 15
minutes, checked before any hashing so a locked name costs no CPU.

## Consequences

- `users.username` is NOT NULL and unique with a lower-case CHECK. Accounts
  that predate the column were created by passkey ceremony and were backfilled
  with `user-<8 hex of id>`; they sign in by passkey and can set a password
  from Settings.
- `src/server/auth/password-hash.ts` and `password.ts` import neither
  `server-only` nor the validated environment, and the database layer takes an
  executor. That is what lets `scripts/set-password.ts` reuse them under plain
  Node for operator recovery, the same constraint as decision 0004.
- An unknown username is verified against a module-level decoy hash, so
  "no such user" and "wrong password" cost the same scrypt work and return the
  same generic message. Registration still reports a taken username, which is
  an enumeration surface — acceptable because reaching it requires the
  first-user bootstrap window or a valid invite.
- A locked username is a denial of service an attacker can trigger for 15
  minutes. Passkey sign-in bypasses the per-username key entirely, and the
  per-address limit still applies to the attacker, so the window is bounded and
  the account is not actually locked out.
- Session lifetime is unchanged at 75 days for both methods. The threat model
  is the user's own hardware, and a shorter lifetime would break the offline
  queue guarantee the long TTL exists for.
- Break-glass recovery moves from hand-written SQL to
  `docker compose run --rm -T web node scripts/set-password.ts <username>`,
  reading the new password from stdin. The SQL path remains documented for the
  passkey-only case.

## Alternatives rejected

- **Reuse the display name as the login identifier.** Smallest diff: make it
  unique and hang a hash off `users`. Fails the first time two people want the
  same name or one person renames themselves and forgets what they now type at
  the login form. Migrating to a real username afterwards is a data fix on a
  live database.
- **Email plus argon2.** The industry shape, but the app has no mail delivery
  and never will for one user, and argon2 needs native compilation in the
  image. An email field nobody can send to is a form of documentation debt.
- **Keep passkey-only and add a recovery code.** Solves lockout but not the
  first-run experience, and a recovery code is a password with worse
  ergonomics and no password manager support.
- **Allow renaming the username.** Rejected by the user: a stable handle is the
  point, and rename support would need a history table to keep audit and
  rate-limit keys meaningful.
