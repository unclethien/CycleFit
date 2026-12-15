/**
 * A target's compact line ("3 × 8–12 · 60 kg"), said in words to a screen
 * reader ("3 sets of 8 to 12 at 60 kilograms"). The symbols read badly aloud,
 * so the span is one image named by the spoken form, as the logger's Last
 * column is; the text a sighted lifter reads is unchanged.
 */
export function TargetText({
  text,
  spoken,
  className,
  testId,
}: {
  text: string;
  spoken: string | null;
  className?: string | undefined;
  testId?: string | undefined;
}) {
  if (spoken === null || spoken === text)
    return (
      <span className={className} data-testid={testId}>
        {text}
      </span>
    );
  return (
    <span className={className} role="img" aria-label={spoken} data-testid={testId}>
      {text}
    </span>
  );
}
