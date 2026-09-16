"use client";

/**
 * An error line that renders nothing when there is no error.
 *
 * Presentation only: it takes a message and knows nothing about the form
 * library, so a caller drives it from `formState.errors`, a mutation error or
 * local state alike.
 */
export function FieldError({
  message,
  testId,
  id,
}: {
  /** Set when a control points at this message through `aria-describedby`. */
  id?: string | undefined;
  // `| undefined` is explicit because the project runs with
  // exactOptionalPropertyTypes, and every caller passes an error that may be
  // absent rather than omitting the prop.
  message?: string | undefined;
  testId: string;
}) {
  if (!message) return null;

  return (
    <span className="small err" data-testid={testId} role="alert" id={id}>
      {message}
    </span>
  );
}
