/**
 * Rebuild the vendored exercise catalogue bundle from the pinned upstream commit.
 *
 *   pnpm catalog:bundle
 *
 * Makes a sparse, blob-filtered clone of only `catalogue/exercises` at
 * `OPENGYM_PINNED_COMMIT` into a temporary folder, keeps the entries inside the
 * approved equipment and category filter, validates them against the bundle
 * schema and writes `src/server/imports/opengym/data/exercises.json`. Running it
 * twice gives a byte-identical file; the committed file is the reproducible
 * artifact if upstream disappears.
 *
 * Upstream's `catalogue/media` is licensed to upstream alone and is never
 * fetched, read or referenced: the sparse checkout names only the exercises
 * folder, and every path this script reads goes through `assertCataloguePath`,
 * which refuses anything else. The cloned repository is data, never code — no
 * script of its is run.
 *
 * Dev-only and network-bound, so it is not shipped in the image. Runs on Node's
 * type stripping, like the other scripts.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";

import { format, resolveConfig } from "prettier";

import {
  BUNDLE_CATEGORIES,
  BUNDLE_EQUIPMENT,
  OPENGYM_CLONE_URL,
  OPENGYM_PINNED_COMMIT,
  OPENGYM_REPOSITORY,
  bundleSchema,
  isKeptUpstreamEntry,
  type Bundle,
  type BundleEntry,
} from "../../src/server/imports/opengym/bundle-schema.ts";

const EXERCISES_DIR = "catalogue/exercises";
const MEDIA_DIR = "catalogue/media";
const ENTRY_FILE = /^\d{4,5}\.json$/;

/** The fields the bundle keeps, in the order they are written. */
const KEPT_FIELDS = [
  "id",
  "name",
  "bodyPart",
  "equipment",
  "machineKind",
  "target",
  "secondaryMuscles",
  "category",
  "hold",
  "side",
  "assisted",
  "track",
  "needs",
  "description",
  "instructions",
  "textSource",
] as const satisfies readonly (keyof BundleEntry)[];

export const OUTPUT_PATH = fileURLToPath(
  new URL("../../src/server/imports/opengym/data/exercises.json", import.meta.url),
);

/**
 * Refuses any repository-relative path outside `catalogue/exercises`, and
 * names the media folder outright so the refusal says why.
 */
export function assertCataloguePath(relativePath: string): string {
  const normalized = posix.normalize(relativePath.replaceAll("\\", "/"));

  if (normalized === MEDIA_DIR || normalized.startsWith(`${MEDIA_DIR}/`)) {
    throw new Error(`Refusing to read upstream media: ${normalized}`);
  }

  if (!normalized.startsWith(`${EXERCISES_DIR}/`)) {
    throw new Error(`Refusing to read outside ${EXERCISES_DIR}: ${normalized}`);
  }

  return normalized;
}

/** One upstream entry cut down to the kept fields, in a fixed key order. */
export function pickKeptFields(raw: Record<string, unknown>): Record<string, unknown> {
  const picked: Record<string, unknown> = {};

  for (const field of KEPT_FIELDS) {
    if (raw[field] !== undefined) picked[field] = raw[field];
  }

  return picked;
}

function compareIds(a: BundleEntry, b: BundleEntry): number {
  return Number(a.id) - Number(b.id) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** Builds the bundle from a checkout whose `catalogue/exercises` is on disk. */
export function bundleFromCheckout(root: string, commit: string): Bundle {
  const entries: BundleEntry[] = [];

  for (const file of readdirSync(join(root, EXERCISES_DIR)).sort()) {
    if (!ENTRY_FILE.test(file)) continue;

    const relative = assertCataloguePath(`${EXERCISES_DIR}/${file}`);
    const raw: unknown = JSON.parse(readFileSync(join(root, relative), "utf8"));
    if (!isKeptUpstreamEntry(raw)) continue;

    entries.push(pickKeptFields(raw as Record<string, unknown>) as BundleEntry);
  }

  entries.sort(compareIds);

  return bundleSchema.parse({
    source: OPENGYM_REPOSITORY,
    commit,
    count: entries.length,
    filter: { equipment: [...BUNDLE_EQUIPMENT], categories: [...BUNDLE_CATEGORIES] },
    entries,
  });
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    stdio: ["ignore", "pipe", "inherit"],
  }).trim();
}

/** A sparse, blob-filtered checkout of only the exercises folder at the pin. */
function checkoutPinnedCatalogue(root: string): void {
  git(root, ["init", "--quiet"]);
  git(root, ["remote", "add", "origin", OPENGYM_CLONE_URL]);
  git(root, ["sparse-checkout", "set", "--no-cone", `/${EXERCISES_DIR}/`]);
  git(root, [
    "fetch",
    "--quiet",
    "--depth=1",
    "--filter=blob:none",
    "origin",
    OPENGYM_PINNED_COMMIT,
  ]);
  git(root, ["-c", "advice.detachedHead=false", "checkout", "--quiet", "FETCH_HEAD"]);

  const head = git(root, ["rev-parse", "HEAD"]);
  if (head !== OPENGYM_PINNED_COMMIT) {
    throw new Error(`Checked out ${head}, expected ${OPENGYM_PINNED_COMMIT}`);
  }
}

async function main(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "opengym-bundle-"));

  try {
    checkoutPinnedCatalogue(root);
    const bundle = bundleFromCheckout(root, OPENGYM_PINNED_COMMIT);

    const options = (await resolveConfig(OUTPUT_PATH)) ?? {};
    const text = await format(JSON.stringify(bundle), {
      ...options,
      filepath: OUTPUT_PATH,
    });

    writeFileSync(OUTPUT_PATH, text);
    console.log(
      `Wrote ${String(bundle.count)} entries from ${OPENGYM_REPOSITORY}@${bundle.commit}`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
