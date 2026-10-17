import { afterAll, describe, expect, it } from "vitest";

import { createPool } from "@/server/db/client";

/**
 * The app pool must survive Postgres dropping a connection under it, and must
 * put a ceiling on statements and abandoned transactions.
 *
 * Uses its own pool from the same factory so terminating a backend cannot
 * disturb the shared one other tests use.
 */
describe("database pool resilience", () => {
  const pool = createPool();
  afterAll(() => pool.end());

  it("keeps serving after an idle connection is terminated", async () => {
    const client = await pool.connect();
    const { rows } = await client.query<{ pid: number }>(
      "select pg_backend_pid() as pid",
    );
    const pid = rows[0]!.pid;
    client.release();

    const killer = createPool();
    try {
      await killer.query("select pg_terminate_backend($1)", [pid]);
    } finally {
      await killer.end();
    }

    // Wait for the pool to notice the dead idle client, emit "error" and drop
    // it, rather than guessing how long that takes.
    const deadline = Date.now() + 5_000;
    while (pool.totalCount > 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(pool.totalCount).toBe(0);

    const after = await pool.query<{ ok: number }>("select 1 as ok");
    expect(after.rows[0]!.ok).toBe(1);
  });

  it("sets both session ceilings on every connection", async () => {
    const statement = await pool.query<{ statement_timeout: string }>(
      "show statement_timeout",
    );
    const idle = await pool.query<{ idle_in_transaction_session_timeout: string }>(
      "show idle_in_transaction_session_timeout",
    );
    expect(statement.rows[0]!.statement_timeout).not.toBe("0");
    expect(idle.rows[0]!.idle_in_transaction_session_timeout).not.toBe("0");
  });

  it("cancels a statement that runs past the ceiling", async () => {
    const client = await pool.connect();
    try {
      await client.query("begin");
      // Scoped to this transaction so the connection goes back to the pool
      // with the configured ceiling, not this tiny one.
      await client.query("set local statement_timeout = 100");
      await expect(client.query("select pg_sleep(1)")).rejects.toMatchObject({
        code: "57014",
      });
    } finally {
      await client.query("rollback");
      client.release();
    }
  });
});
