import { describe, expect, it } from "vitest";

import { normalizeUsername, usernameSchema } from "@/lib/auth/username";
import { passwordMatchesUsername, passwordSchema } from "@/lib/auth/password";

/**
 * The credential rules the register form and the Route Handlers share.
 *
 * Worth pinning because both sides validate with these objects: a rule that
 * drifted would let a browser accept a name the server refuses, or — worse for
 * the username — let two spellings of one name reach the database.
 */

describe("usernameSchema", () => {
  it("accepts the punctuation people actually use in a handle", () => {
    expect(usernameSchema.parse("thien.n")).toBe("thien.n");
    expect(usernameSchema.parse("a_b-c")).toBe("a_b-c");
  });

  it("normalises before it validates, so case and padding are not errors", () => {
    // A typed name arrives however the keyboard left it; only the stored form
    // has to be canonical.
    expect(usernameSchema.parse("Thien")).toBe("thien");
    expect(usernameSchema.parse("  Thien.N  ")).toBe("thien.n");
  });

  it("rejects a name shorter than three characters", () => {
    expect(usernameSchema.safeParse("Ab").success).toBe(false);
  });

  it("rejects a name longer than thirty-two characters", () => {
    expect(usernameSchema.safeParse("a".repeat(32)).success).toBe(true);
    expect(usernameSchema.safeParse("a".repeat(33)).success).toBe(false);
  });

  it("rejects inner spaces and anything outside the allowed set", () => {
    expect(usernameSchema.safeParse("thien nguyen").success).toBe(false);
    expect(usernameSchema.safeParse("thien@example.com").success).toBe(false);
    expect(usernameSchema.safeParse("thién").success).toBe(false);
  });

  it("explains what is wrong in words a user can act on", () => {
    const result = usernameSchema.safeParse("Th!en");
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toMatch(/lowercase letters/);
  });
});

describe("normalizeUsername", () => {
  it("produces the stored form of whatever was typed", () => {
    // The login lookup and the per-name rate-limit key both go through this,
    // so a padded or shouted name must land on the same row and the same
    // limiter bucket as the plain one.
    expect(normalizeUsername("  Thien.N  ")).toBe("thien.n");
    expect(normalizeUsername("thien")).toBe("thien");
  });
});

describe("passwordSchema", () => {
  it("requires twelve characters", () => {
    expect(passwordSchema.safeParse("a".repeat(11)).success).toBe(false);
    expect(passwordSchema.safeParse("a".repeat(12)).success).toBe(true);
  });

  it("refuses more than the scrypt input bound", () => {
    expect(passwordSchema.safeParse("a".repeat(256)).success).toBe(true);
    expect(passwordSchema.safeParse("a".repeat(257)).success).toBe(false);
  });

  it("keeps surrounding spaces, which are part of the password", () => {
    expect(passwordSchema.parse("  spaced pass  ")).toBe("  spaced pass  ");
  });
});

describe("passwordMatchesUsername", () => {
  it("catches a password that is only the username again", () => {
    expect(passwordMatchesUsername("thien.nguyen", "thien.nguyen")).toBe(true);
    expect(passwordMatchesUsername("THIEN.NGUYEN", "  Thien.Nguyen ")).toBe(true);
  });

  it("leaves a password that merely contains the username alone", () => {
    // The rule is equality, not containment: refusing every password with the
    // name inside it would reject good passphrases for no gain.
    expect(passwordMatchesUsername("thien.nguyen.lifts", "thien.nguyen")).toBe(false);
  });
});
