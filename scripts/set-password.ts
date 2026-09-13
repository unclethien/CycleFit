/**
 * Set an account's password from the console — the operator's way back in when
 * someone forgets theirs.
 *
 *   node scripts/set-password.ts <username>
 *
 * On a deployment, through the runtime image:
 *
 *   docker compose run --rm -T web node scripts/set-password.ts <username>
 *
 * The new password is read from stdin, never from argv: a process argument is
 * visible to every other process on the box and lands in the shell history of
 * whoever typed it. Piped input is read to EOF; an interactive terminal is
 * prompted twice with the echo suppressed.
 *
 * Every session for that account is revoked afterwards. A password reset that
 * left old cookies working would not be a reset, and if the reason for running
 * this is that someone else knows the password, the cookies are the thing that
 * matters.
 *
 * Per docs/DECISIONS/0004 this runs on Node's native type stripping, so it
 * stays type-annotation-only and reads its own environment rather than
 * importing src/server/env.ts, the same as scripts/db-migrate.ts.
 */
import { createInterface } from "node:readline";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

import { passwordSchema } from "../src/lib/auth/password.ts";
import { normalizeUsername } from "../src/lib/auth/username.ts";
import { setPassword } from "../src/server/auth/password.ts";
import * as schema from "../src/server/db/schema/index.ts";

const username = process.argv[2]?.trim();

if (!username) {
  console.error("Usage: node scripts/set-password.ts <username>");
  process.exit(1);
}

const databaseUrl = process.env.DATABASE_URL?.trim();

if (!databaseUrl) {
  console.error("DATABASE_URL is required to set a password.");
  process.exit(1);
}

/** Reads piped input to EOF. Trailing newlines are the shell's, not the password's. */
async function readPipedPassword(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks)
    .toString("utf8")
    .replace(/\r?\n$/, "");
}

/**
 * Prompts without echoing.
 *
 * `readline` has no built-in muted prompt, so the output stream's write is
 * replaced for the duration: the prompt itself is still printed, and everything
 * typed after it is swallowed.
 */
function promptHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: true,
    });

    const write = process.stdout.write.bind(process.stdout);
    let muted = false;

    // Cast both ways: `write` is overloaded three times over, and a
    // replacement that only has to decide "swallow or pass through" cannot
    // satisfy every overload without repeating all of them.
    const passThrough = write as (...args: unknown[]) => boolean;
    process.stdout.write = ((...args: unknown[]) =>
      muted ? true : passThrough(...args)) as typeof process.stdout.write;

    rl.question(question, (answer) => {
      muted = false;
      process.stdout.write = write;
      write("\n");
      rl.close();
      resolve(answer);
    });

    muted = true;
  });
}

async function readNewPassword(): Promise<string> {
  if (!process.stdin.isTTY) return readPipedPassword();

  const first = await promptHidden("New password: ");
  const second = await promptHidden("Repeat it: ");

  if (first !== second) {
    console.error("The two entries did not match.");
    process.exit(1);
  }

  return first;
}

const password = await readNewPassword();
const parsed = passwordSchema.safeParse(password);

if (!parsed.success) {
  // The rule, never the value.
  console.error(parsed.error.issues.map((issue) => issue.message).join(" "));
  process.exit(1);
}

const pool = new Pool({ connectionString: databaseUrl, max: 1 });

try {
  const db = drizzle(pool, { schema });
  const name = normalizeUsername(username);

  const [user] = await db
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(eq(schema.users.username, name))
    .limit(1);

  if (!user) {
    console.error(`No account named ${name}.`);
    process.exit(1);
  }

  // One transaction: a password that committed without the revocation would
  // leave the old cookies alive on an account the operator believes is secured.
  const revoked = await db.transaction(async (tx) => {
    await setPassword(tx, user.id, parsed.data);

    const rows = await tx
      .delete(schema.sessions)
      .where(eq(schema.sessions.userId, user.id))
      .returning({ id: schema.sessions.id });

    return rows.length;
  });

  console.log(
    `Password set for ${name}. ${revoked} session${revoked === 1 ? "" : "s"} revoked — sign in again on every device.`,
  );
} finally {
  await pool.end();
}
