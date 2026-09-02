import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const migrationA = readFileSync(
  new URL(
    "../../drizzle/0006_preserve-history-snapshots-nullable.sql",
    import.meta.url,
  ),
  "utf8",
);
const migrationB = readFileSync(
  new URL("../../drizzle/0007_require-history-exercise-snapshots.sql", import.meta.url),
  "utf8",
);
const compatibility = readFileSync(
  new URL(
    "../../drizzle/0008_preserve-null-day-and-legacy-writers.sql",
    import.meta.url,
  ),
  "utf8",
);
const rollback = readFileSync(
  new URL("../../scripts/rollback-history-snapshot-constraints.sql", import.meta.url),
  "utf8",
);
const recontract = readFileSync(
  new URL("../../scripts/recontract-history-snapshot-constraints.sql", import.meta.url),
  "utf8",
);
const deployment = readFileSync(
  new URL("../../docs/TRUENAS_DEPLOYMENT.md", import.meta.url),
  "utf8",
);
const integrationSetup = readFileSync(
  new URL("../integration/global-setup.ts", import.meta.url),
  "utf8",
);

describe("staged history snapshot migrations", () => {
  it("adds nullable columns and backfills canonical legacy metadata before contraction", () => {
    expect(migrationA).not.toContain("SET NOT NULL");
    expect(migrationA).toContain('UPDATE "workout_sessions"');
    expect(migrationA).toContain('UPDATE "exercise_logs"');
    expect(migrationA).toContain("'none'::\"exercise_laterality\"");
    expect(migrationA).toContain("BEFORE INSERT OR UPDATE OF workout_day_id");
    expect(migrationA).toContain("BEFORE INSERT OR UPDATE OF exercise_id");
  });

  it("audits every exercise snapshot before adding not-null constraints", () => {
    const audit = migrationB.indexOf("IF EXISTS");
    const constraint = migrationB.indexOf("SET NOT NULL");

    expect(audit).toBeGreaterThanOrEqual(0);
    expect(constraint).toBeGreaterThan(audit);
    for (const column of [
      "exercise_name_snapshot",
      "exercise_slug_snapshot",
      "exercise_modality_snapshot",
      "exercise_laterality_snapshot",
    ]) {
      expect(migrationB).toContain(`ALTER COLUMN "${column}" SET NOT NULL`);
    }
  });

  it("stops old writers before applying the migration bundle", () => {
    const updateWorkflow = deployment.slice(deployment.indexOf("## Update workflow"));
    expect(updateWorkflow.indexOf("docker compose stop web")).toBeLessThan(
      updateWorkflow.indexOf("pnpm db:migrate"),
    );
  });

  it("keeps older start and substitution writers canonical during rollback", () => {
    expect(compatibility).toContain("day_name_snapshot_captured");
    expect(compatibility).toContain("BEFORE INSERT OR UPDATE OF workout_day_id");
    expect(compatibility).toContain("BEFORE INSERT OR UPDATE OF exercise_id");
    expect(rollback.match(/DROP NOT NULL/g)).toHaveLength(4);
    expect(rollback).not.toMatch(/DROP COLUMN|DELETE|UPDATE/i);
    expect(recontract).toContain("IF EXISTS");
    expect(recontract.match(/SET NOT NULL/g)).toHaveLength(4);
    expect(deployment).toContain("scripts/recontract-history-snapshot-constraints.sql");
    expect(deployment).not.toContain('psql -U "${POSTGRES_USER}"');
    const historyRollback = deployment.slice(
      deployment.indexOf("If an application rollback crosses the history-snapshot"),
      deployment.indexOf("## Health checks and logs"),
    );
    expect(historyRollback.match(/psql -v ON_ERROR_STOP=1 -1/g)).toHaveLength(2);
  });

  it("rejects test databases missing the final compatibility contracts", () => {
    expect(integrationSetup).toContain("exercise_logs_capture_performed_metadata");
    expect(integrationSetup).toContain("workout_sessions_capture_day_name");
    expect(integrationSetup).toContain("exercise_sources_one_user_idx");
  });
});
