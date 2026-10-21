import { describe, expect, it, vi } from "vitest";

// The service opens a database client and reads the environment on import;
// turning a stored row into a view uses neither.
vi.mock("@/server/db/client", () => ({ db: {} }));
vi.mock("@/server/env", () => ({ env: {} }));

import { toView } from "@/server/services/coach-conversation";
import { PLAN_MOVED_NOTE } from "@/server/services/coach-notes";

type Row = Parameters<typeof toView>[0];

const row = (text: string): Row =>
  ({
    id: "00000000-0000-4000-8000-000000000001",
    threadId: "00000000-0000-4000-8000-000000000002",
    requestId: "00000000-0000-4000-8000-000000000003",
    role: "assistant",
    text,
    status: "complete",
    deadlineAt: null,
    aiRunId: null,
    proposalId: null,
    createdAt: new Date("2026-10-20T12:00:00Z"),
    completedAt: new Date("2026-10-20T12:00:05Z"),
  }) as unknown as Row;

describe("a stored coach message", () => {
  it("is shown with the plan-moved note worded as it is today", () => {
    const view = toView(
      row("Swapped it.\n\nThe plan changed while I was answering — ask me again."),
    );

    expect(view.text).toBe(`Swapped it.\n\n${PLAN_MOVED_NOTE}`);
  });

  it("is shown as stored when it has no old note", () => {
    expect(toView(row("Swapped it.")).text).toBe("Swapped it.");
  });
});
