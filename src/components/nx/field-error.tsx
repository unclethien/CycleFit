"use client";

/**
 * The line under a field that explains what is wrong with it; nothing at all
 * when nothing is.
 *
 * It takes a message and knows nothing about where it came from, so a form's
 * errors, a failed request and local state all drive it the same way.
 */
export function FieldError({
  message,
  testId,
  id,
}: {
  /** For a control that points here through `aria-describedby`. */
  id?: string | undefined;
  // `| undefined` spelled out: the project runs with exactOptionalPropertyTypes
  // and callers pass an error that may be absent.
  message?: string | undefined;
  testId: string;
}) {
  if (!message) return null;
  return (
    <span className="nx-field-error" role="alert" id={id} data-testid={testId}>
      {message}
    </span>
  );
}
