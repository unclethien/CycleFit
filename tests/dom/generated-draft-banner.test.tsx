import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { GeneratedDraftBanner } from "@/features/cycles/generated-draft-banner";

/**
 * The banner is the screen where a person is told what they are agreeing to,
 * so what is worth pinning is what it refuses to hide: the warnings, the fact
 * that nothing is live yet, and — when there is no model — the absence of an
 * offer to ask one again.
 */

const DRAFT = {
  summary: "A full-body cycle three days a week.",
  warnings: ["No carry exercises are available with the equipment on hand."],
};

function renderBanner(props: Partial<Parameters<typeof GeneratedDraftBanner>[0]> = {}) {
  const onRegenerate = vi.fn();

  render(
    <GeneratedDraftBanner
      source="deterministic"
      draft={DRAFT}
      aiEnabled={false}
      onRegenerate={onRegenerate}
      {...props}
    />,
  );

  return { onRegenerate };
}

describe("GeneratedDraftBanner", () => {
  it("names the source in words a person reads", () => {
    renderBanner();

    expect(screen.getByTestId("draft-source").textContent).toContain(
      "Starter template",
    );
    expect(screen.getByTestId("draft-source").textContent).not.toContain(
      "deterministic",
    );
  });

  it("shows the summary and every warning", () => {
    renderBanner({
      draft: { summary: DRAFT.summary, warnings: ["First gap", "Second gap"] },
    });

    expect(screen.getByTestId("draft-summary").textContent).toBe(DRAFT.summary);
    const warnings = screen.getByTestId("draft-warnings").textContent;
    expect(warnings).toContain("First gap");
    expect(warnings).toContain("Second gap");
  });

  it("says plainly when the plan could not open with the session that was asked for", () => {
    renderBanner({
      draft: { ...DRAFT, startWithUnmet: { requested: "Legs", actual: "Push" } },
    });

    expect(screen.getByTestId("start-with-unmet").textContent).toBe(
      "Couldn't start with Legs; this plan starts with Push.",
    );
  });

  it("has no such line for a draft that opened as asked", () => {
    renderBanner();

    expect(screen.queryByTestId("start-with-unmet")).toBeNull();
  });

  it("says nothing at all about a cycle the user wrote", () => {
    renderBanner({ source: "manual" });

    expect(screen.queryByTestId("draft-banner")).toBeNull();
  });

  it("still explains itself when the draft payload cannot be read", () => {
    renderBanner({ draft: null });

    expect(screen.getByTestId("draft-banner")).not.toBeNull();
    expect(screen.queryByTestId("draft-summary")).toBeNull();
  });

  it("leaves out the warning list when there is nothing to warn about", () => {
    renderBanner({ draft: { summary: DRAFT.summary, warnings: [] } });

    expect(screen.queryByTestId("draft-warnings")).toBeNull();
  });

  it("offers no regenerate when there is no model to ask", () => {
    renderBanner({ aiEnabled: false });

    expect(screen.queryByTestId("regenerate-cycle")).toBeNull();
  });

  it("asks again when a model is available", async () => {
    const user = userEvent.setup();
    const { onRegenerate } = renderBanner({ aiEnabled: true, source: "ai" });

    await user.click(screen.getByTestId("regenerate-cycle"));

    expect(onRegenerate).toHaveBeenCalledOnce();
    expect(screen.getByTestId("draft-source").textContent).toContain("Suggested by AI");
  });

  it("disables regenerate while it is planning and surfaces a failure", () => {
    renderBanner({ aiEnabled: true, regenerating: true, error: "Gateway is down." });

    expect(screen.getByTestId("regenerate-cycle").hasAttribute("disabled")).toBe(true);
    expect(screen.getByTestId("regenerate-error").textContent).toBe("Gateway is down.");
  });

  it("asks before throwing away a draft the user changed", async () => {
    const user = userEvent.setup();
    const { onRegenerate } = renderBanner({ aiEnabled: true, edited: true });

    await user.click(screen.getByTestId("regenerate-cycle"));

    expect(onRegenerate).not.toHaveBeenCalled();
    expect(screen.getByTestId("regenerate-confirm").textContent).toContain(
      "changes you made",
    );

    await user.click(screen.getByTestId("regenerate-confirmed"));

    expect(onRegenerate).toHaveBeenCalledOnce();
    expect(screen.queryByTestId("regenerate-confirm")).toBeNull();
  });

  it("keeps the changes when the user declines to regenerate", async () => {
    const user = userEvent.setup();
    const { onRegenerate } = renderBanner({ aiEnabled: true, edited: true });

    await user.click(screen.getByTestId("regenerate-cycle"));
    await user.click(screen.getByTestId("regenerate-keep"));

    expect(onRegenerate).not.toHaveBeenCalled();
    expect(screen.queryByTestId("regenerate-confirm")).toBeNull();
    expect(screen.getByTestId("regenerate-cycle")).not.toBeNull();
  });

  it("moves focus into the confirm, and back to Regenerate when the changes are kept", async () => {
    const user = userEvent.setup();
    renderBanner({ aiEnabled: true, edited: true });

    await user.click(screen.getByTestId("regenerate-cycle"));
    expect(document.activeElement).toBe(screen.getByTestId("regenerate-keep"));

    await user.click(screen.getByTestId("regenerate-keep"));
    expect(document.activeElement).toBe(screen.getByTestId("regenerate-cycle"));
  });

  it("does not ask about a draft nobody touched", async () => {
    const user = userEvent.setup();
    const { onRegenerate } = renderBanner({ aiEnabled: true, edited: false });

    await user.click(screen.getByTestId("regenerate-cycle"));

    expect(onRegenerate).toHaveBeenCalledOnce();
    expect(screen.queryByTestId("regenerate-confirm")).toBeNull();
  });

  it("shows the drafting bar while it plans again", () => {
    renderBanner({ aiEnabled: true, regenerating: true });

    expect(screen.getByTestId("drafting-progress")).not.toBeNull();
  });
});
