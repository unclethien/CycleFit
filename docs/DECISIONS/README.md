# Decision Records

Durable technical decisions, one file per decision, newest first.

A decision belongs here when it changed a stack choice, a public contract, or a
documented assumption — especially when the reason is non-obvious and someone
would otherwise reasonably reverse it. Phase-by-phase execution notes belong in
the plan's `Revision Log` sections, not here.

Naming: `NNNN-kebab-title.md`.

| #                                                               | Decision                                                          | Date       |
| --------------------------------------------------------------- | ----------------------------------------------------------------- | ---------- |
| [0001](./0001-eslint-9-not-10.md)                               | Pin ESLint 9, not 10                                              | 2026-08-24 |
| [0002](./0002-serwist-configurator-mode.md)                     | Build the service worker in Serwist configurator mode             | 2026-08-24 |
| [0003](./0003-typescript-5-not-7.md)                            | Pin TypeScript 5.9, not 7.0                                       | 2026-08-24 |
| [0004](./0004-node-native-typescript-for-scripts.md)            | Run operational scripts with Node's native TypeScript             | 2026-08-24 |
| [0005](./0005-build-phase-env-placeholders.md)                  | Substitute placeholder env during `next build`                    | 2026-08-24 |
| [0006](./0006-explicit-compose-project-names.md)                | Explicit Compose project names (never remove)                     | 2026-08-24 |
| [0007](./0007-separate-embedding-endpoint.md)                   | Embeddings use their own endpoint, not the OmniRouter boundary    | 2026-08-25 |
| [0008](./0008-username-password-with-scrypt-beside-passkeys.md) | Accounts use a username and scrypt password; passkeys added after | 2026-09-13 |
