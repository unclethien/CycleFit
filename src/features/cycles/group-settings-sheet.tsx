/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/views/RoutineEdit.jsx, the superset link), licensed
 * AGPL-3.0-or-later; see NOTICE.md. Adapted: a CycleFit group is a record with
 * a kind, a label, rounds and a rest, so it gets a sheet of its own instead of
 * a toggle on the row; exercises join it from their own settings sheet.
 */
"use client";

import { useWatch } from "react-hook-form";

import { Button, SelectRow, Stepper, TextField } from "@/components/controls";
import { openSheet, type SheetHandle } from "@/features/ui/sheet-store";
import { groupTitle } from "@/lib/cycles/describe";
import {
  EXERCISE_GROUP_KIND_HINTS,
  EXERCISE_GROUP_KIND_LABELS,
} from "@/lib/cycles/labels";
import { EXERCISE_GROUP_KINDS } from "@/lib/cycles/plan-input";

import type { EditorForm } from "./exercise-settings-sheet";

const KIND_OPTIONS = EXERCISE_GROUP_KINDS.map((kind) => ({
  value: kind,
  label: EXERCISE_GROUP_KIND_LABELS[kind],
  subtitle: EXERCISE_GROUP_KIND_HINTS[kind],
}));

export type GroupSettingsSheetProps = {
  form: EditorForm;
  dayIndex: number;
  groupIndex: number;
  onRemove: () => void;
  close: () => void;
  /**
   * Passed on to the kind selector, which opens a sheet of its own.
   *
   * Closing this sheet removes this sheet only, so an owner that has to be
   * sure nothing can still write into the plan needs that handle too.
   */
  onOpenSheet?: ((handle: SheetHandle) => void) | undefined;
};

export function GroupSettingsSheet({
  form,
  dayIndex,
  groupIndex,
  onRemove,
  close,
  onOpenSheet,
}: GroupSettingsSheetProps) {
  const base = `days.${dayIndex}.groups.${groupIndex}` as const;
  const group = useWatch({ control: form.control, name: base });

  if (group === undefined) return null;

  const id = `${dayIndex}-${groupIndex}`;
  const write = { shouldDirty: true } as const;

  return (
    <div data-testid={`group-settings-${id}`}>
      <h3>{groupTitle(group, groupIndex)}</h3>
      <div className="small dim sheet-sub">Day {dayIndex + 1}</div>

      <div className="sect-b">
        <SelectRow
          icon="link"
          title="Kind"
          sheetTitle="Group kind"
          testId={`group-kind-${id}`}
          value={group.kind ?? "normal"}
          options={KIND_OPTIONS}
          onChange={(value) => form.setValue(`${base}.kind`, value, write)}
          onOpenSheet={onOpenSheet}
        />
      </div>

      <div className="q sect-note">
        <label className="lbl" htmlFor={`group-label-${id}`}>
          Label (optional)
        </label>
        <TextField
          id={`group-label-${id}`}
          maxLength={8}
          placeholder="A"
          value={group.label ?? ""}
          onChange={(event) =>
            form.setValue(
              `${base}.label`,
              event.target.value === "" ? null : event.target.value,
              write,
            )
          }
          data-testid={`group-label-${id}`}
        />
      </div>

      <div className="row cfgrow">
        <Stepper
          label="Rounds"
          testId={`group-rounds-${id}`}
          value={group.rounds ?? null}
          step={1}
          decimal={false}
          nullable
          onChange={(value) => form.setValue(`${base}.rounds`, value, write)}
        />
        <Stepper
          label="Rest after (s)"
          testId={`group-rest-${id}`}
          value={group.restSecondsAfter ?? null}
          step={15}
          decimal={false}
          nullable
          onChange={(value) => form.setValue(`${base}.restSecondsAfter`, value, write)}
        />
      </div>
      <p className="small dim sect-note">
        Put exercises in this group from each exercise’s own settings; they run
        back-to-back.
      </p>

      <Button
        variant="primary"
        icon="check"
        onClick={close}
        data-testid={`group-done-${id}`}
      >
        Done
      </Button>
      <div style={{ height: 8 }} />
      <Button
        variant="danger"
        icon="trash"
        onClick={() => {
          close();
          onRemove();
        }}
        data-testid={`remove-group-${id}`}
      >
        Remove group
      </Button>
    </div>
  );
}

export function openGroupSettings(
  props: Omit<GroupSettingsSheetProps, "close">,
): SheetHandle {
  return openSheet((close) => <GroupSettingsSheet {...props} close={close} />);
}
