"use client";

import { useRef } from "react";

import { Icon, type IconName } from "@/components/icon";
import { Row } from "@/components/nx";
import { openSheet } from "@/features/ui/sheet-store";

export type ItemMenuAction = {
  key: string;
  label: string;
  icon?: IconName;
  /** Drawn in the danger text colour: removes something. */
  danger?: boolean;
  disabled?: boolean;
  /** Runs once the sheet has closed, so an action may open a sheet of its own. */
  onSelect: () => void;
  /** Defaults to `item-menu-<key>`. */
  testId?: string;
};

export type ItemMenuProps = {
  /** The item's name: the sheet's heading and the trigger's accessible name. */
  item: string;
  /** The trigger's accessible name when "More actions for <item>" reads wrong. */
  label?: string;
  actions: readonly ItemMenuAction[];
  disabled?: boolean;
  /** Stamps the trigger. */
  testId?: string;
};

/**
 * The one menu an item carries for everything beyond its main job.
 *
 * A 44px "more" button for the top-right of the item's head, named "More
 * actions for <item>". It opens a bottom sheet listing the actions, so the item
 * itself shows one control however many actions it has. The sheet closes
 * before the picked action runs, and Escape, the backdrop or a swipe closes it
 * with nothing run.
 */
export function ItemMenu({ item, label, actions, disabled, testId }: ItemMenuProps) {
  const trigger = useRef<HTMLButtonElement>(null);

  if (actions.length === 0) return null;

  const open = () => {
    openSheet((close) => (
      <>
        <h3>{item}</h3>
        <div className="nx-box">
          {actions.map((action) => (
            <Row
              key={action.key}
              icon={action.icon}
              title={action.label}
              danger={action.danger}
              disabled={action.disabled}
              testId={action.testId ?? `item-menu-${action.key}`}
              onClick={() => {
                close();
                // Back on the trigger before the action runs, so a sheet the
                // action opens returns focus here rather than to this row,
                // which is gone by the time that sheet closes.
                trigger.current?.focus({ preventScroll: true });
                action.onSelect();
              }}
            />
          ))}
        </div>
      </>
    ));
  };

  return (
    <button
      ref={trigger}
      type="button"
      className="nx-iconbtn"
      aria-label={label ?? `More actions for ${item}`}
      aria-haspopup="dialog"
      disabled={disabled}
      data-testid={testId}
      onClick={open}
    >
      <Icon name="more" />
    </button>
  );
}
