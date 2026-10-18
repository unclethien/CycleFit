import { randomBytes, scrypt, scryptSync, timingSafeEqual } from "node:crypto";

import { scryptGate } from "./scrypt-gate.ts";

/**
 * Password hashing with Node's built-in scrypt.
 *
 * Built-in on purpose: the runtime image ships no native modules
 * (ARCHITECTURE.md "Deployment"), which rules out argon2 and bcrypt bindings.
 * scrypt is memory-hard and in the standard library, so the deploy stays a
 * plain `node` process.
 *
 * Deliberately free of `server-only` and of `@/server/env`: the recovery
 * script runs this file under Node's type stripping (docs/DECISIONS/0004), the
 * same way `scripts/backfill-records.ts` reuses the records service.
 */

export type ScryptParams = {
  N: number;
  r: number;
  p: number;
  keyLength: number;
};

/**
 * Current cost. Stored per row rather than assumed, so raising it later is a
 * change to this constant plus the rehash-on-login path in `password.ts`
 * instead of a migration that cannot recompute anything.
 *
 * N=2^17 with r=8 costs roughly 128 MiB and ~150 ms per hash; concurrency is
 * bounded by `scryptGate`, which refuses with `ScryptBusyError` when full.
 */
export const SCRYPT_PARAMS: ScryptParams = { N: 131_072, r: 8, p: 1, keyLength: 64 };

/** 16 bytes: the size scrypt's own documentation and NIST both settle on. */
const SALT_BYTES = 16;

export type PasswordHash = {
  hash: Buffer;
  salt: Buffer;
  params: ScryptParams;
};

/**
 * `maxmem` guard for a given cost.
 *
 * Node defaults to 32 MiB and throws `ERR_CRYPTO_INVALID_SCRYPT_PARAMS` below
 * what the parameters need, so every call passes this rather than inheriting
 * the default. Twice the 128*N*r working set leaves room for the p-fold
 * scratch space without allowing an unbounded allocation.
 */
function maxmemFor(params: ScryptParams): number {
  return 128 * params.N * params.r * 2;
}

function scryptOptions(params: ScryptParams) {
  return { N: params.N, r: params.r, p: params.p, maxmem: maxmemFor(params) };
}

/**
 * Promisified `crypto.scrypt`.
 *
 * Hand-wrapped rather than `util.promisify`d because `scrypt` is overloaded and
 * the promisified type collapses to the four-argument form, which drops the
 * options object this must pass.
 */
function derive(password: string, salt: Buffer, params: ScryptParams): Promise<Buffer> {
  return scryptGate.run(
    () =>
      new Promise<Buffer>((resolve, reject) => {
        scrypt(
          password,
          salt,
          params.keyLength,
          scryptOptions(params),
          (error, key) => {
            if (error) reject(error);
            else resolve(key);
          },
        );
      }),
  );
}

/** Hashes a password with the current parameters and a fresh random salt. */
export async function hashPassword(password: string): Promise<PasswordHash> {
  const salt = randomBytes(SALT_BYTES);

  return {
    hash: await derive(password, salt, SCRYPT_PARAMS),
    salt,
    params: SCRYPT_PARAMS,
  };
}

/** Whether `password` reproduces a stored hash under that row's parameters. */
export async function verifyHash(
  password: string,
  row: PasswordHash,
): Promise<boolean> {
  const candidate = await derive(password, row.salt, row.params);

  // `timingSafeEqual` throws rather than returning false on a length mismatch,
  // which a truncated or foreign-format row would produce. The length itself
  // is not a secret, so comparing it first leaks nothing.
  if (candidate.length !== row.hash.length) return false;

  return timingSafeEqual(candidate, row.hash);
}

/** Whether a stored row was produced by something other than the current cost. */
export function needsRehash(params: ScryptParams): boolean {
  return (
    params.N !== SCRYPT_PARAMS.N ||
    params.r !== SCRYPT_PARAMS.r ||
    params.p !== SCRYPT_PARAMS.p ||
    params.keyLength !== SCRYPT_PARAMS.keyLength
  );
}

/**
 * Stand-in row for a username nobody holds.
 *
 * Login verifies against this when the lookup finds nothing, so an unknown
 * name costs the same scrypt work as a wrong password and the two cannot be
 * told apart by how long the answer took. The password behind it is random and
 * discarded, so nothing can ever verify against it.
 *
 * Synchronous, at load: one ~150 ms hash when the module is first imported,
 * rather than a lazily shared promise whose first caller would pay a visibly
 * different latency — the very thing this exists to prevent.
 */
export const DECOY: PasswordHash = (() => {
  const salt = randomBytes(SALT_BYTES);
  const secret = randomBytes(32).toString("hex");

  return {
    hash: scryptSync(
      secret,
      salt,
      SCRYPT_PARAMS.keyLength,
      scryptOptions(SCRYPT_PARAMS),
    ),
    salt,
    params: SCRYPT_PARAMS,
  };
})();
