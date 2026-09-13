"use client";

import { useState } from "react";

import { TextField } from "@/components/controls";

/**
 * A password input with a Show/Hide toggle.
 *
 * Shared by register, sign-in and the Settings sheet rather than repeated three
 * times: a twelve-character minimum typed blind on a phone keyboard is the
 * fastest way to lock yourself out of an account you just made, so the reveal
 * belongs to the field itself.
 *
 * `autoComplete` is required, not defaulted — `new-password` and
 * `current-password` are what make a password manager offer to save or fill,
 * and a wrong guess here is invisible until someone tries it on a phone.
 */
export function PasswordField({
  id,
  value,
  onChange,
  autoComplete,
  testId,
  invalid,
  describedBy,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: "new-password" | "current-password";
  testId: string;
  // Explicit `| undefined` for exactOptionalPropertyTypes: callers pass a flag
  // that may be absent rather than omitting the prop.
  invalid?: boolean | undefined;
  /**
   * The id of the message explaining a refusal, so a screen reader announces it
   * on the field rather than leaving it to be found further down the page.
   */
  describedBy?: string | undefined;
}) {
  const [visible, setVisible] = useState(false);

  return (
    <div className="relative flex items-center">
      <TextField
        id={id}
        type={visible ? "text" : "password"}
        className="pr-16"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        autoComplete={autoComplete}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        maxLength={256}
        aria-invalid={invalid ? "true" : "false"}
        aria-describedby={describedBy}
        data-testid={testId}
      />
      <button
        type="button"
        className="absolute right-3 small dim"
        aria-pressed={visible}
        aria-label={visible ? "Hide password" : "Show password"}
        onClick={() => setVisible((shown) => !shown)}
        data-testid={`${testId}-toggle`}
      >
        {visible ? "Hide" : "Show"}
      </button>
    </div>
  );
}
