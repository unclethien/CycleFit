"use client";

import { useRouter } from "next/navigation";

import { Button, FieldError } from "@/components/nx";
import { useGenerateFirstCycle } from "@/lib/cycles/generate";
import { isStaleAccountError } from "@/lib/query/account-fetch";

/**
 * "Generate my first cycle", for the plan screen with nothing on it.
 *
 * The empty state's other route — writing fourteen days by hand — is a real
 * afternoon's work, so this is the primary action and the manual builder is
 * the one beside it. It is the same request onboarding makes; a user who
 * skipped past it there can reach it here.
 */

export function GenerateFirstCycleButton() {
  const router = useRouter();
  const generate = useGenerateFirstCycle();

  return (
    <>
      <FieldError
        message={
          generate.isError && !isStaleAccountError(generate.error)
            ? generate.error.message
            : undefined
        }
        testId="generate-error"
      />

      <Button
        variant="primary"
        className="nx-go"
        icon="sparkles"
        disabled={generate.isPending}
        data-testid="generate-cycle"
        onClick={() => {
          generate
            .mutateAsync({})
            .then((generated) => {
              router.push(`/plan/${generated.cycleId}`);
              router.refresh();
            })
            .catch(() => undefined);
        }}
      >
        {generate.isPending ? "Planning your first cycle…" : "Generate my first cycle"}
      </Button>
    </>
  );
}
