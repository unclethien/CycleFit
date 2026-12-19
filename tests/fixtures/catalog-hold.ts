import { readFileSync } from "node:fs";
import { join } from "node:path";

import { bundleSchema } from "@/server/imports/opengym/bundle-schema";
import { toCatalogRow } from "@/server/imports/opengym/taxonomy";

/**
 * The modality the openGym import gives a catalog exercise, looked up by the
 * name the import writes.
 *
 * Planning, the editor and Kai read only the stored modality, so a test that
 * names a real hold asks the import's own mapping rather than writing
 * "isometric" by hand. A bundle refresh or a mapping change that stops timing a
 * plank then fails here instead of passing on a label.
 */

// A path, not a URL: under jsdom `URL` is jsdom's own, which `fileURLToPath` refuses.
const BUNDLE_PATH = join(
  import.meta.dirname,
  "../../src/server/imports/opengym/data/exercises.json",
);

let modalityByName: Map<string, string[]> | null = null;

function catalogModalities(): Map<string, string[]> {
  if (modalityByName) return modalityByName;

  const bundle = bundleSchema.parse(JSON.parse(readFileSync(BUNDLE_PATH, "utf8")));
  const byName = new Map<string, string[]>();
  for (const entry of bundle.entries) {
    const row = toCatalogRow(entry, bundle.commit);
    byName.set(row.name, [...(byName.get(row.name) ?? []), row.modality]);
  }

  modalityByName = byName;
  return byName;
}

export function catalogModality(name: string): string {
  const found = catalogModalities().get(name);
  if (!found) throw new Error(`No openGym catalog exercise is named "${name}".`);
  if (found.length > 1) {
    throw new Error(
      `"${name}" names ${String(found.length)} openGym catalog exercises.`,
    );
  }
  return found[0]!;
}
