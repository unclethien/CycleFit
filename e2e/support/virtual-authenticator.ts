import type { Page } from "@playwright/test";

/**
 * CDP virtual authenticator — a scriptable stand-in for Face ID.
 *
 * Chrome DevTools Protocol only; this is why the e2e project is Chromium-only.
 * A real iPhone passkey ceremony is verified by hand (Phase 1 success
 * criteria) — no automation substitutes for that.
 */

export type VirtualAuthenticator = {
  /** Removes the authenticator, so a later test starts with no credentials. */
  dispose: () => Promise<void>;
};

export async function addVirtualAuthenticator(
  page: Page,
): Promise<VirtualAuthenticator> {
  const client = await page.context().newCDPSession(page);

  await client.send("WebAuthn.enable", { enableUI: false });

  const { authenticatorId } = await client.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      // Matches what the app asks for: discoverable credentials with user
      // verification, i.e. the platform-authenticator/Face ID shape.
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });

  return {
    dispose: async () => {
      await client
        .send("WebAuthn.removeVirtualAuthenticator", { authenticatorId })
        .catch(() => undefined);
      await client.detach().catch(() => undefined);
    },
  };
}
