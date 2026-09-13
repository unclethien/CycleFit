import { describe, expect, it } from "vitest";

import {
  DECOY,
  SCRYPT_PARAMS,
  hashPassword,
  needsRehash,
  verifyHash,
} from "@/server/auth/password-hash";

/**
 * scrypt round trip and the properties login leans on.
 *
 * The round trip is also the guard for `maxmem`: Node's 32 MiB default is
 * below what N=2^17 with r=8 needs, so a missing bound throws
 * `ERR_CRYPTO_INVALID_SCRYPT_PARAMS` on the very first hash rather than
 * quietly using a weaker cost.
 */

describe("hashPassword and verifyHash", () => {
  it("verifies the password it hashed", async () => {
    const row = await hashPassword("correct horse battery");

    expect(row.salt).toHaveLength(16);
    expect(row.hash).toHaveLength(SCRYPT_PARAMS.keyLength);
    expect(await verifyHash("correct horse battery", row)).toBe(true);
  });

  it("refuses a wrong password", async () => {
    const row = await hashPassword("correct horse battery");

    expect(await verifyHash("correct horse batteries", row)).toBe(false);
  });

  it("refuses a row whose salt has been altered", async () => {
    // The salt is as load-bearing as the hash: if a tampered salt still
    // verified, the stored value would not be bound to the row that holds it.
    const row = await hashPassword("correct horse battery");
    const tampered = { ...row, salt: Buffer.from(row.salt).fill(0) };

    expect(await verifyHash("correct horse battery", tampered)).toBe(false);
  });

  it("refuses a row whose hash is the wrong length outright", async () => {
    // `timingSafeEqual` throws on mismatched lengths; a truncated row has to
    // read as a failed login, not as a server fault.
    const row = await hashPassword("correct horse battery");
    const truncated = { ...row, hash: row.hash.subarray(0, 32) };

    expect(await verifyHash("correct horse battery", truncated)).toBe(false);
  });
});

describe("needsRehash", () => {
  it("is false for the current cost", () => {
    expect(needsRehash(SCRYPT_PARAMS)).toBe(false);
  });

  it("is true for a row written under a weaker cost", () => {
    expect(needsRehash({ ...SCRYPT_PARAMS, N: SCRYPT_PARAMS.N / 2 })).toBe(true);
    expect(needsRehash({ ...SCRYPT_PARAMS, r: 4 })).toBe(true);
    expect(needsRehash({ ...SCRYPT_PARAMS, p: 2 })).toBe(true);
    expect(needsRehash({ ...SCRYPT_PARAMS, keyLength: 32 })).toBe(true);
  });
});

describe("DECOY", () => {
  it("carries the standard cost, so an unknown name does the same work", () => {
    // Asserted on the parameters rather than by timing the two paths: a clock
    // comparison on a loaded CI box is a flaky test, while the parameters are
    // exactly what decides the work done.
    expect(DECOY.params).toEqual(SCRYPT_PARAMS);
    expect(DECOY.hash).toHaveLength(SCRYPT_PARAMS.keyLength);
    expect(DECOY.salt).toHaveLength(16);
  });

  it("cannot be verified against", async () => {
    expect(await verifyHash("", DECOY)).toBe(false);
    expect(await verifyHash("correct horse battery", DECOY)).toBe(false);
  });
});
