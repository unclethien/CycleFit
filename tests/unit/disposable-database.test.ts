import { describe, expect, it } from "vitest";

import {
  assertDisposableDatabase,
  DisposableDatabaseError,
  databaseNameFromUrl,
  isDisposableDatabase,
  type DisposableSuite,
} from "../support/disposable-database";

/** A connection that reports `name` as the database it is connected to. */
function connectedTo(name: string) {
  const queries: string[] = [];
  return {
    queries,
    async query(text: string) {
      queries.push(text);
      return { rows: [{ current_database: name }] };
    },
  };
}

async function refusal(
  suite: DisposableSuite,
  name: string,
): Promise<DisposableDatabaseError> {
  const error = await assertDisposableDatabase(connectedTo(name), suite).then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(DisposableDatabaseError);
  return error as DisposableDatabaseError;
}

describe("isDisposableDatabase", () => {
  it.each([
    ["integration", "cyclefit_test"],
    ["integration", "cyclefit_test_deploya"],
    ["integration", "cyclefit_test_review_b"],
    ["e2e", "cyclefit_e2e"],
    ["e2e", "cyclefit_e2e_deploya"],
  ] as const)("allows %s on %s", (suite, name) => {
    expect(isDisposableDatabase(suite, name)).toBe(true);
  });

  it.each([
    ["integration", "cyclefit"],
    ["integration", "postgres"],
    ["integration", "cyclefit_testing_prod"],
    ["integration", "cyclefit_test_"],
    ["integration", "cyclefit_e2e"],
    ["integration", "cyclefit_e2e_deploya"],
    ["integration", ""],
    ["e2e", "cyclefit"],
    ["e2e", "postgres"],
    ["e2e", "cyclefit_e2e_"],
    ["e2e", "cyclefit_e2eprod"],
    ["e2e", "cyclefit_test"],
    ["e2e", ""],
  ] as const)("refuses %s on %j", (suite, name) => {
    expect(isDisposableDatabase(suite, name)).toBe(false);
  });
});

describe("assertDisposableDatabase", () => {
  it("passes on an allowed database and asks the connection, not the URL", async () => {
    const connection = connectedTo("cyclefit_test_deploya");

    await expect(
      assertDisposableDatabase(connection, "integration"),
    ).resolves.toBeUndefined();
    expect(connection.queries).toEqual(["select current_database()"]);
  });

  it.each(["cyclefit", "postgres", "cyclefit_testing_prod", "cyclefit_e2e"])(
    "refuses the integration suite on %s, naming the database and the setting",
    async (name) => {
      const error = await refusal("integration", name);

      expect(error.message).toContain(`"${name}"`);
      expect(error.message).toContain("DATABASE_URL");
      expect(error.message).not.toContain("E2E_DATABASE_URL");
      expect(error.message).toContain("cyclefit_test");
      expect(error.message).not.toContain("postgres://");
    },
  );

  it("refuses an empty database name", async () => {
    const error = await refusal("integration", "");

    expect(error.message).toContain("DATABASE_URL");
    expect(error.message).not.toContain("postgres://");
  });

  it("refuses the e2e suite outside its own names and names E2E_DATABASE_URL", async () => {
    const error = await refusal("e2e", "cyclefit");

    expect(error.message).toContain(`"cyclefit"`);
    expect(error.message).toContain("E2E_DATABASE_URL");
    expect(error.message).toContain("cyclefit_e2e");
    expect(error.message).not.toContain("postgres://");
  });

  it("refuses when the connection reports no database at all", async () => {
    const connection = {
      async query() {
        return { rows: [] };
      },
    };

    await expect(assertDisposableDatabase(connection, "e2e")).rejects.toBeInstanceOf(
      DisposableDatabaseError,
    );
  });

  it("lets a connection failure through unchanged", async () => {
    const failure = new Error("connect ECONNREFUSED 127.0.0.1:5433");
    const connection = {
      async query(): Promise<never> {
        throw failure;
      },
    };

    await expect(assertDisposableDatabase(connection, "integration")).rejects.toBe(
      failure,
    );
  });
});

describe("databaseNameFromUrl", () => {
  it("returns only the database name", () => {
    const name = databaseNameFromUrl(
      "postgres://someone:hunter2@db.example:5432/cyclefit_test_deploya?sslmode=require",
    );

    expect(name).toBe("cyclefit_test_deploya");
  });

  it.each(["", "not a url", "postgres://someone:hunter2@db.example:5432/"])(
    "never echoes an unreadable setting (%j)",
    (url) => {
      expect(databaseNameFromUrl(url)).toBe("(unreadable)");
    },
  );
});
