/**
 * Print a fresh VAPID key pair for `ENABLE_PUSH` (docs/PWA.md "Web Push").
 *
 *   node scripts/generate-vapid-keys.ts [mailto:you@example.com]
 *
 * Copy the three lines into `.env` — never into a commit, a plan, or a chat.
 * The private key signs every push this deployment sends; a leaked one lets
 * anyone address your users' browsers in your name.
 *
 * Generate ONCE and keep it. Replacing the pair silently invalidates every
 * subscription already stored: browsers keep the old application server key in
 * the subscription itself, so sends to them start failing rather than
 * erroring visibly, and everyone has to turn notifications on again.
 *
 * Deliberately does not import src/server/env.ts. This is the tool you run
 * BEFORE the environment is complete, and demanding a valid one would make it
 * useless for its only purpose.
 */
import * as webpush from "web-push";

/** How a push service reaches a human about this deployment. */
const DEFAULT_SUBJECT = "mailto:admin@example.com";

const subject = process.argv[2]?.trim() ?? "";

if (subject !== "" && !/^(mailto:|https:\/\/)/.test(subject)) {
  console.error(
    "VAPID_SUBJECT must be a mailto: address or an https:// URL.\n" +
      "Usage: node scripts/generate-vapid-keys.ts mailto:you@example.com",
  );
  process.exit(1);
}

const { publicKey, privateKey } = webpush.generateVAPIDKeys();

console.log("# Web Push keys — paste into .env and keep the private key secret.");
console.log("ENABLE_PUSH=true");
console.log(`VAPID_PUBLIC_KEY=${publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${privateKey}`);
console.log(`VAPID_SUBJECT=${subject === "" ? DEFAULT_SUBJECT : subject}`);

if (subject === "") {
  console.log();
  console.log(
    `# VAPID_SUBJECT above is a placeholder. Re-run with your own address to set it:`,
  );
  console.log("#   node scripts/generate-vapid-keys.ts mailto:you@example.com");
}
