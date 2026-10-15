import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ItemMenu } from "@/components/ui/item-menu";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";

/**
 * The one menu an item carries for everything beyond its main job: a 44px
 * trigger named for the item, and a sheet listing the actions.
 */

afterEach(() => {
  resetUi();
});

function setup(
  props: Partial<React.ComponentProps<typeof ItemMenu>> = {},
  actions = {
    substitute: vi.fn(),
    pain: vi.fn(),
    remove: vi.fn(),
  },
) {
  render(
    <>
      <ItemMenu
        item="Back squat"
        actions={[
          {
            key: "substitute",
            label: "Substitute",
            icon: "shuffle",
            onSelect: actions.substitute,
          },
          { key: "pain", label: "Flag pain", icon: "flag", onSelect: actions.pain },
          {
            key: "remove",
            label: "Remove set",
            icon: "minus",
            danger: true,
            onSelect: actions.remove,
          },
        ]}
        {...props}
      />
      <Sheets />
    </>,
  );
  return actions;
}

describe("ItemMenu", () => {
  it("names its trigger for the item and keeps the sheet shut until it is pressed", () => {
    setup();
    const trigger = screen.getByRole("button", { name: "More actions for Back squat" });
    expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");
    expect(trigger.classList.contains("nx-iconbtn")).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens a sheet that lists every action under the item's name", async () => {
    setup();
    await userEvent.click(
      screen.getByRole("button", { name: "More actions for Back squat" }),
    );

    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("heading", { name: "Back squat" })).not.toBeNull();
    const labels = within(dialog)
      .getAllByRole("button")
      .map((button) => button.textContent);
    expect(labels).toEqual(["Substitute", "Flag pain", "Remove set"]);
    expect(
      within(dialog)
        .getByRole("button", { name: "Remove set" })
        .getAttribute("data-danger"),
    ).toBe("true");
  });

  it("closes the sheet and then runs the action that was picked, only that one", async () => {
    const actions = setup();
    await userEvent.click(
      screen.getByRole("button", { name: "More actions for Back squat" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Flag pain" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(actions.pain).toHaveBeenCalledTimes(1);
    expect(actions.substitute).not.toHaveBeenCalled();
    expect(actions.remove).not.toHaveBeenCalled();
  });

  it("closes on Escape without running anything and returns focus to the trigger", async () => {
    const actions = setup();
    const trigger = screen.getByRole("button", { name: "More actions for Back squat" });
    await userEvent.click(trigger);
    expect(screen.getByRole("dialog")).not.toBeNull();

    await userEvent.keyboard("{Escape}");

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(actions.substitute).not.toHaveBeenCalled();
    expect(actions.pain).not.toHaveBeenCalled();
    expect(actions.remove).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(trigger);
  });

  it("leaves a disabled action inert and the sheet open", async () => {
    const onSelect = vi.fn();
    render(
      <>
        <ItemMenu
          item="Bench press"
          actions={[{ key: "remove", label: "Remove set", disabled: true, onSelect }]}
        />
        <Sheets />
      </>,
    );
    await userEvent.click(
      screen.getByRole("button", { name: "More actions for Bench press" }),
    );
    const action = screen.getByRole("button", { name: "Remove set" });
    expect((action as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(action);

    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).not.toBeNull();
  });

  it("stamps the trigger and each action with their test ids", async () => {
    setup({ testId: "menu-squat" });
    await userEvent.click(screen.getByTestId("menu-squat"));
    // The sheet's rows carry `item-menu-<key>` unless the action brings its own.
    expect(screen.getByTestId("item-menu-substitute")).not.toBeNull();
  });

  it("can be switched off as a whole, and draws nothing with no actions", () => {
    const { rerender } = render(
      <ItemMenu
        item="Row"
        disabled
        actions={[{ key: "a", label: "A", onSelect: () => undefined }]}
      />,
    );
    expect(
      (
        screen.getByRole("button", {
          name: "More actions for Row",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);

    act(() => {
      rerender(<ItemMenu item="Row" actions={[]} />);
    });
    expect(screen.queryByRole("button")).toBeNull();
  });
});
