"use client";

import { Button } from "@/components/controls";
import { useExercisePreference } from "@/features/exercises/use-exercise-preference";

/**
 * "Favourite" and "Not for me" on the library detail page.
 *
 * A client island inside a Server Component: the page is a read-only catalog
 * render, and these two buttons are the only thing on it that writes. The
 * stored verdict arrives as a prop rather than being fetched again — the server
 * already read it for this render, so a second request on mount would only show
 * the same answer a moment later.
 *
 * What the two flags mean is deliberately asymmetric. A dislike is a veto: the
 * review stops offering the exercise and brings a rotation of it forward. A
 * favourite is a brake: it holds a rotation back, but it cannot pull an
 * exercise past the equipment, restriction and pain filters that decide what
 * may be planned at all.
 */

export function ExercisePreferenceToggle({
  exerciseId,
  favorite,
  disliked,
}: {
  exerciseId: string;
  favorite: boolean;
  disliked: boolean;
}) {
  const { flags, save } = useExercisePreference(exerciseId, { favorite, disliked });

  return (
    <div className="detail-tags" data-testid="exercise-preference">
      <Button
        variant={flags.favorite ? "primary" : "plain"}
        size="sm"
        icon={flags.favorite ? "starFill" : "star"}
        aria-pressed={flags.favorite}
        disabled={save.isPending}
        data-testid="exercise-favorite"
        onClick={() => save.mutate({ favorite: !flags.favorite })}
      >
        Favourite
      </Button>
      <Button
        variant={flags.disliked ? "danger" : "plain"}
        size="sm"
        icon="xmark"
        aria-pressed={flags.disliked}
        disabled={save.isPending}
        data-testid="exercise-disliked"
        onClick={() => save.mutate({ disliked: !flags.disliked })}
      >
        Not for me
      </Button>
      {save.isError ? (
        <p className="small err" role="alert" data-testid="exercise-preference-error">
          That did not save. {save.error.message}
        </p>
      ) : null}
    </div>
  );
}
