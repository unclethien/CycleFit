"use client";

import { useCallback, useEffect, useRef, useState, type ComponentProps } from "react";

import type { IconName } from "@/components/icon";
import { ItemMenu, type ItemMenuAction } from "@/components/ui/item-menu";
import {
  openSheet,
  type SheetHandle,
  type SheetRender,
} from "@/features/ui/sheet-store";

import { CatchUpControl } from "./catch-up-sheet";
import { PlanExitControls } from "./plan-exit-controls";
import { ResetPlanControl } from "./reset-plan-control";
import { RewriteRemainingControl } from "./rewrite-remaining-control";
import { SwapDaysControl } from "./swap-days-control";

type Flow = "swap" | "catchUp" | "rewrite" | "reset" | "end" | "delete";

/** The sheet's name, which is also what the menu item says. */
const FLOW_TITLES: Record<Flow, string> = {
  swap: "Swap two days",
  catchUp: "Catch up a missed day",
  rewrite: "Rewrite days ahead",
  reset: "Reset plan",
  end: "End plan",
  delete: "Delete plan",
};

export type PlanChangeMenuProps = {
  cycleId: string;
  /** Absent when the plan cannot offer a swap at all. */
  swap: Omit<ComponentProps<typeof SwapDaysControl>, "cycleId"> | null;
  /** Absent when no skipped workout could be brought to today. */
  catchUp: Omit<ComponentProps<typeof CatchUpControl>, "cycleId"> | null;
  /** Absent when no day is left ahead for a rewrite to replace. */
  rewrite: Omit<ComponentProps<typeof RewriteRemainingControl>, "cycleId"> | null;
  reset: Omit<ComponentProps<typeof ResetPlanControl>, "cycleId"> | null;
  canEnd: boolean;
  /** Only for a plan nobody trained on; the server asks again on the tap. */
  canDelete: boolean;
};

/**
 * Every change to a live plan, behind the one ⋯ in the plan's header.
 *
 * Each item opens its flow in a sheet, so one change is in progress at a time
 * and the plan itself is what the page shows. The flows are the same
 * components the page used to stack, with their own preview, confirm and keep
 * steps; End and Delete open straight on their confirm, because the menu item
 * was the first tap.
 *
 * The sheet store keeps the body it was handed, so an open flow is handed the
 * page's fresh props whenever they change: after a swap or a rewrite the page
 * refreshes onto a new revision, and a second change from the same sheet has
 * to be asked against it. A flow the refreshed plan no longer offers is closed,
 * and leaving the plan closes whichever flow is open.
 */
export function PlanChangeMenu({
  cycleId,
  swap,
  catchUp,
  rewrite,
  reset,
  canEnd,
  canDelete,
}: PlanChangeMenuProps) {
  const [open, setOpen] = useState<{ flow: Flow; handle: SheetHandle } | null>(null);
  const openHandle = useRef<SheetHandle | null>(null);

  /**
   * A request in flight holds its sheet open: closed mid-request, the answer
   * would land nowhere, and a swap or rewrite that left this device's offline
   * copy behind would lose the one notice that says so.
   */
  const lockWhileBusy = useCallback((busy: boolean) => {
    openHandle.current?.lock(busy);
  }, []);

  /** The flow's sheet body as the page now stands, or null if it is not offered. */
  function body(flow: Flow): SheetRender | null {
    switch (flow) {
      case "swap":
        return swap === null
          ? null
          : () => (
              <div className="nx-plan-flow">
                <SwapDaysControl
                  cycleId={cycleId}
                  {...swap}
                  onBusyChange={lockWhileBusy}
                />
              </div>
            );
      case "catchUp":
        return catchUp === null
          ? null
          : () => (
              <div className="nx-plan-flow">
                <CatchUpControl
                  cycleId={cycleId}
                  {...catchUp}
                  onBusyChange={lockWhileBusy}
                />
              </div>
            );
      case "rewrite":
        return rewrite === null
          ? null
          : () => (
              <div className="nx-plan-flow">
                <RewriteRemainingControl
                  cycleId={cycleId}
                  {...rewrite}
                  onBusyChange={lockWhileBusy}
                />
              </div>
            );
      case "reset":
        return reset === null
          ? null
          : () => (
              <div className="nx-plan-flow">
                <ResetPlanControl
                  cycleId={cycleId}
                  {...reset}
                  onBusyChange={lockWhileBusy}
                />
              </div>
            );
      case "end":
      case "delete":
        return (flow === "end" ? canEnd : canDelete)
          ? (close) => (
              <div className="nx-plan-flow">
                <PlanExitControls
                  cycleId={cycleId}
                  canEnd={canEnd}
                  canDelete={canDelete}
                  exit={flow}
                  onClose={close}
                  onBusyChange={lockWhileBusy}
                />
              </div>
            )
          : null;
    }
  }

  // Runs after every render: the props only change when the page refreshes.
  // A flow the user already closed ignores the update.
  useEffect(() => {
    if (open === null) return;
    const render = body(open.flow);
    if (render === null) open.handle.close();
    else open.handle.update(render);
  });

  // The flow reports its requests to whichever sheet holds it now.
  useEffect(() => {
    openHandle.current = open?.handle ?? null;
  }, [open]);

  // Opening another flow, or leaving this plan, closes the one that was open.
  useEffect(() => {
    if (open === null) return;
    return () => open.handle.close();
  }, [open, cycleId]);

  function start(flow: Flow): void {
    const render = body(flow);
    const handle =
      render === null ? null : openSheet(render, { title: FLOW_TITLES[flow] });
    setOpen(handle === null ? null : { flow, handle });
  }

  /** The flows the page offers, in the order a lifter reaches for them. */
  const offered: { flow: Flow; icon: IconName; testId: string; on: boolean }[] = [
    { flow: "swap", icon: "shuffle", testId: "plan-change-swap", on: swap !== null },
    {
      flow: "catchUp",
      icon: "calendar",
      testId: "plan-change-catch-up",
      on: catchUp !== null,
    },
    {
      flow: "rewrite",
      icon: "pencil",
      testId: "plan-change-rewrite",
      on: rewrite !== null,
    },
    { flow: "reset", icon: "reset", testId: "plan-change-reset", on: reset !== null },
    { flow: "end", icon: "flag", testId: "plan-end-begin", on: canEnd },
    { flow: "delete", icon: "trash", testId: "plan-delete-begin", on: canDelete },
  ];
  const actions: ItemMenuAction[] = offered
    .filter((item) => item.on)
    .map(({ flow, icon, testId }) => ({
      key: flow,
      label: FLOW_TITLES[flow],
      icon,
      testId,
      danger: flow === "delete",
      onSelect: () => start(flow),
    }));

  return (
    <ItemMenu
      item="Change plan"
      label="Change plan"
      actions={actions}
      testId="plan-change-menu"
    />
  );
}
