"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button, SelectRow, TextField } from "@/components/controls";
import { Icon } from "@/components/icon";
import {
  entryTitle,
  failureCopy,
  rungLabel,
  scoreLabel,
  statusLabel,
  statusTone,
} from "@/features/inspiration/status-copy";
import { openSheet } from "@/features/ui/sheet-store";
import {
  deleteInspiration,
  getInspiration,
  postCandidateDecision,
  postCandidateName,
} from "@/lib/inspiration/client";
import type {
  CandidateStatus,
  InspirationCandidate,
  InspirationDetail,
  NormalizedCandidate,
} from "@/lib/inspiration/contract";
import { EXERCISE_MODALITIES } from "@/lib/exercises/list-params";
import { isStaleAccountError } from "@/lib/query/account-fetch";
import { inspirationKeys } from "@/lib/query/keys";
import type { ExerciseTaxonomy } from "@/server/repositories/taxonomy";

/**
 * `/inspiration/[id]` — the decision screen.
 *
 * Everything above the buttons is evidence: the clip itself, what the model
 * said it saw in the words it said them in, and every exercise the matching
 * ladder found, with the rung and the score that found it. Nothing here
 * decides anything, and nothing reaches the `exercises` table until one of the
 * four buttons is pressed — which is the invariant this whole feature is built
 * around, so the screen never preselects an outcome, only a target.
 *
 * With no candidates at all — analysis off, unreachable, or empty — the same
 * screen offers the name form. That is not a degraded mode: naming the
 * exercise yourself runs the identical matching ladder and the identical four
 * outcomes.
 */

/** How a hand-authored exercise is measured, in the words the library uses. */
const MODALITY_LABELS: Record<(typeof EXERCISE_MODALITIES)[number], string> = {
  strength: "Strength — load and reps",
  bodyweight: "Bodyweight — reps",
  timed: "Timed — seconds",
  distance: "Distance — metres",
  cardio: "Cardio — time and distance",
  isometric: "Isometric — hold",
};

const MODALITY_OPTIONS = EXERCISE_MODALITIES.map((modality) => ({
  value: modality,
  label: MODALITY_LABELS[modality],
}));

/** `exercise_variants.relationship`, as a person would name it. */
const RELATIONSHIPS = [
  { value: "variation", label: "A variation of it" },
  { value: "progression", label: "A harder progression of it" },
  { value: "regression", label: "An easier regression of it" },
  { value: "equipment_swap", label: "The same move with other equipment" },
] as const;

type Relationship = (typeof RELATIONSHIPS)[number]["value"];

const CANDIDATE_STATUS_LABELS: Record<CandidateStatus, string> = {
  pending_review: "Waiting on you",
  linked: "Linked to an exercise",
  created_new: "Added as a new exercise",
  created_variant: "Added as a variant",
  rejected: "Rejected",
};

/**
 * The modality a candidate is offered with.
 *
 * Bodyweight when nothing but bodyweight was named, because that is what an
 * exercise filmed with no equipment is, and it keeps the picker from being a
 * required step on the common case. Everything else starts at strength and the
 * reader corrects it — a guess between timed, distance and cardio from a list
 * of muscles would be a coin toss.
 */
function defaultModality(
  normalized: NormalizedCandidate | null,
): (typeof EXERCISE_MODALITIES)[number] {
  const equipment = normalized?.equipmentSlugs ?? [];
  const bodyweightOnly =
    equipment.length === 0 || equipment.every((slug) => slug === "bodyweight");
  return bodyweightOnly ? "bodyweight" : "strength";
}

/** Every muscle the ladder resolved, primary first, without duplicates. */
function defaultMuscles(normalized: NormalizedCandidate | null): string[] {
  if (normalized === null) return [];
  return [
    ...new Set([...normalized.primaryMuscleSlugs, ...normalized.secondaryMuscleSlugs]),
  ];
}

function TaxonomyChips({
  options,
  selected,
  onToggle,
  testIdPrefix,
}: {
  options: readonly { name: string; slug: string }[];
  selected: readonly string[];
  onToggle: (slug: string) => void;
  testIdPrefix: string;
}) {
  return (
    <div className="chips wrap">
      {options.map((option) => {
        const on = selected.includes(option.slug);
        return (
          <button
            key={option.slug}
            type="button"
            className={on ? "chip on" : "chip"}
            aria-pressed={on}
            onClick={() => {
              onToggle(option.slug);
            }}
            data-testid={`${testIdPrefix}-${option.slug}`}
          >
            {option.name}
          </button>
        );
      })}
    </div>
  );
}

/** The raw strings the model used, kept verbatim beside the resolved slugs. */
function RawChips({ candidate }: { candidate: InspirationCandidate }) {
  const raw = [
    candidate.movementPatternRaw,
    ...candidate.primaryMusclesRaw,
    ...candidate.secondaryMusclesRaw,
    ...candidate.equipmentRaw,
  ].filter((value): value is string => value !== null && value !== "");

  if (raw.length === 0) return null;

  return (
    <div className="chips wrap">
      {raw.map((value) => (
        <span className="chip" key={value}>
          {value}
        </span>
      ))}
    </div>
  );
}

function MatchList({ candidate }: { candidate: InspirationCandidate }) {
  const ranked = candidate.matchResults?.ranked ?? [];
  const names = new Map(candidate.matchedExercises.map((row) => [row.id, row]));

  if (ranked.length === 0) {
    return (
      <p className="small dim">
        Nothing in your library looks like this. Adding it as a new exercise is the
        honest outcome.
      </p>
    );
  }

  return (
    <div className="list">
      {ranked.map((match) => {
        const exercise = names.get(match.exerciseId);

        return (
          <div
            className="item"
            key={match.exerciseId}
            data-testid={`candidate-match-${match.exerciseId}`}
          >
            <div className="grow">
              <div className="tt">{exercise?.name ?? "An exercise you cannot see"}</div>
              <div className="ss">
                {rungLabel(match.rung)} · {scoreLabel(match.score)}
              </div>
            </div>
            {match.confident ? <span className="tag acc">Confident</span> : null}
          </div>
        );
      })}
    </div>
  );
}

/**
 * A candidate that has been decided.
 *
 * Kept on the screen rather than removed: the entry is the record of where an
 * exercise in the library came from, and a card that vanished on the decision
 * would leave the reader unsure which one they had just approved.
 */
function DecidedCandidate({ candidate }: { candidate: InspirationCandidate }) {
  return (
    <section className="card" data-testid={`candidate-${candidate.id}`}>
      <div className="row between" style={{ gap: 8 }}>
        <span className="t-head">{candidate.proposedName}</span>
        <span className="tag acc">{CANDIDATE_STATUS_LABELS[candidate.status]}</span>
      </div>
      {candidate.resolvedExercise === null ? null : (
        <Link
          href={`/library/${candidate.resolvedExercise.slug}`}
          className="btn ghost sm"
          data-testid={`candidate-exercise-${candidate.id}`}
        >
          Open {candidate.resolvedExercise.name}
          <Icon name="chevronRight" />
        </Link>
      )}
    </section>
  );
}

/**
 * One undecided candidate and its four outcomes.
 *
 * The two create outcomes share one set of pickers because they write the same
 * exercise row; only the variant adds a relationship to a base. A second copy
 * of the muscle chips would let the two forms disagree about the exercise they
 * are both about to insert.
 */
function CandidateCard({
  candidate,
  taxonomy,
  onDecide,
  deciding,
  error,
}: {
  candidate: InspirationCandidate;
  taxonomy: ExerciseTaxonomy;
  onDecide: (decision: Decision) => void;
  deciding: boolean;
  error: string | null;
}) {
  const matches = candidate.matchResults?.ranked ?? [];
  const [target, setTarget] = useState(matches[0]?.exerciseId ?? "");
  const [base, setBase] = useState(matches[0]?.exerciseId ?? "");
  const [relationship, setRelationship] = useState<Relationship>("variation");
  const [modality, setModality] = useState(defaultModality(candidate.normalized));
  const [pattern, setPattern] = useState(
    candidate.normalized?.movementPatternSlug ?? "",
  );
  const [muscleSlugs, setMuscleSlugs] = useState(defaultMuscles(candidate.normalized));
  const [equipmentSlugs, setEquipmentSlugs] = useState(
    candidate.normalized?.equipmentSlugs ?? [],
  );

  const matchOptions = candidate.matchedExercises.filter((exercise) =>
    matches.some((match) => match.exerciseId === exercise.id),
  );
  /**
   * Both creates need a muscle and a movement pattern.
   *
   * The pattern is not a nicety: the planner buckets a cycle by movement
   * pattern and reads the exercise's rank-1 row, so an exercise created without
   * one can never be planned — which is the reason for approving it. The ladder
   * fills it in when it resolved one, and otherwise the reader picks.
   */
  const canCreate = muscleSlugs.length > 0 && pattern !== "";

  function toggle(
    setter: (update: (current: string[]) => string[]) => void,
    slug: string,
  ): void {
    setter((current) =>
      current.includes(slug)
        ? current.filter((entry) => entry !== slug)
        : [...current, slug],
    );
  }

  return (
    <section className="card" data-testid={`candidate-${candidate.id}`}>
      <div className="row between" style={{ gap: 8 }}>
        <span className="t-head">{candidate.proposedName}</span>
        <span className="tag">{scoreLabel(candidate.confidence)} sure</span>
      </div>

      <p className="small dim">
        {candidate.fromModel
          ? "Read from the media by the model."
          : "Named by you, matched against your library."}
        {candidate.segment === null
          ? ""
          : ` Seen from ${String(Math.round(candidate.segment.startSeconds))}s to ${String(
              Math.round(candidate.segment.endSeconds),
            )}s.`}
      </p>

      <RawChips candidate={candidate} />

      {candidate.benefits.length === 0 ? null : (
        <ul className="small dim">
          {candidate.benefits.map((benefit) => (
            <li key={benefit}>{benefit}</li>
          ))}
        </ul>
      )}

      {candidate.normalized === null ||
      candidate.normalized.unresolved.length === 0 ? null : (
        <p className="small dim">
          Not in your taxonomy:{" "}
          {candidate.normalized.unresolved.map((entry) => entry.value).join(", ")}. Pick
          what fits below; nothing new is invented for you.
        </p>
      )}

      <h4 className="sec">What it looks like in your library</h4>
      <MatchList candidate={candidate} />

      {error === null ? null : (
        <p
          className="small err"
          role="alert"
          data-testid={`candidate-error-${candidate.id}`}
        >
          {error}
        </p>
      )}

      {matchOptions.length === 0 ? null : (
        <>
          <h4 className="sec">It is one of these</h4>
          <div className="sect-b">
            <SelectRow
              title="Link to"
              value={target}
              options={matchOptions.map((exercise) => ({
                value: exercise.id,
                label: exercise.name,
              }))}
              onChange={setTarget}
              sheetTitle="Which exercise is it?"
              testId="link-target"
            />
          </div>
          <Button
            variant="primary"
            icon="link"
            disabled={deciding || target === ""}
            onClick={() => {
              onDecide({ outcome: "link", exerciseId: target });
            }}
            data-testid="candidate-link"
          >
            Link to this exercise
          </Button>
        </>
      )}

      <h4 className="sec">Or add it to your library</h4>

      <div className="q">
        <span className="lbl">How is it measured?</span>
        <div className="sect-b">
          <SelectRow
            title="Measured as"
            value={modality}
            options={MODALITY_OPTIONS}
            onChange={setModality}
            sheetTitle="How is it measured?"
            testId="modality"
          />
        </div>
      </div>

      <div className="q">
        <span className="lbl">Movement pattern</span>
        <div className="sect-b">
          <SelectRow
            title="Pattern"
            value={pattern}
            options={[
              // Only while nothing is chosen: a row reading blank says nothing,
              // and once a pattern is picked there is no reason to offer a way
              // back to unset.
              ...(pattern === "" ? [{ value: "", label: "Choose a pattern" }] : []),
              ...taxonomy.movementPatterns.map((option) => ({
                value: option.slug,
                label: option.name,
              })),
            ]}
            onChange={setPattern}
            sheetTitle="Which pattern is it?"
            testId="candidate-pattern"
          />
        </div>
        <p className="small dim">
          {pattern === ""
            ? "Pick a pattern before adding it — the planner places an exercise by its pattern."
            : "The planner places an exercise in a cycle by its pattern."}
        </p>
      </div>

      <div className="q">
        <span className="lbl">Muscles</span>
        <TaxonomyChips
          options={taxonomy.muscles}
          selected={muscleSlugs}
          onToggle={(slug) => {
            toggle(setMuscleSlugs, slug);
          }}
          testIdPrefix="pick-muscle"
        />
        {muscleSlugs.length > 0 ? null : (
          <p className="small dim">Pick at least one muscle before adding it.</p>
        )}
      </div>

      <div className="q">
        <span className="lbl">Equipment (optional)</span>
        <TaxonomyChips
          options={taxonomy.equipment}
          selected={equipmentSlugs}
          onToggle={(slug) => {
            toggle(setEquipmentSlugs, slug);
          }}
          testIdPrefix="pick-equipment"
        />
      </div>

      <Button
        variant="tinted"
        icon="plus"
        disabled={deciding || !canCreate}
        onClick={() => {
          onDecide({
            outcome: "create_new",
            modality,
            movementPatternSlug: pattern,
            muscleSlugs,
            equipmentSlugs,
          });
        }}
        data-testid="candidate-create"
      >
        Add as a new exercise
      </Button>

      {matchOptions.length === 0 ? null : (
        <>
          <div style={{ height: 8 }} />
          <div className="sect-b">
            <SelectRow
              title="Based on"
              value={base}
              options={matchOptions.map((exercise) => ({
                value: exercise.id,
                label: exercise.name,
              }))}
              onChange={setBase}
              sheetTitle="Which exercise is it based on?"
              testId="variant-base"
            />
            <SelectRow
              title="Relationship"
              value={relationship}
              options={RELATIONSHIPS}
              onChange={setRelationship}
              sheetTitle="How does it relate?"
              testId="variant-relationship"
            />
          </div>
          <Button
            variant="tinted"
            icon="shuffle"
            disabled={deciding || !canCreate || base === ""}
            onClick={() => {
              onDecide({
                outcome: "create_variant",
                baseExerciseId: base,
                relationship,
                modality,
                movementPatternSlug: pattern,
                muscleSlugs,
                equipmentSlugs,
              });
            }}
            data-testid="candidate-variant"
          >
            Add as a variant
          </Button>
        </>
      )}

      <div style={{ height: 8 }} />
      <Button
        variant="ghost"
        icon="xmark"
        disabled={deciding}
        onClick={() => {
          onDecide({ outcome: "reject" });
        }}
        data-testid="candidate-reject"
      >
        Not an exercise
      </Button>
    </section>
  );
}

/** The four outcomes, as the decision route reads them. */
type Decision =
  | { outcome: "link"; exerciseId: string }
  | {
      outcome: "create_variant";
      baseExerciseId: string;
      relationship: Relationship;
      modality: string;
      movementPatternSlug: string;
      muscleSlugs: string[];
      equipmentSlugs: string[];
    }
  | {
      outcome: "create_new";
      modality: string;
      movementPatternSlug: string;
      muscleSlugs: string[];
      equipmentSlugs: string[];
    }
  | { outcome: "reject" };

/** The form that stands in for the model: you saw the clip, you name it. */
function NameForm({ inspirationId }: { inspirationId: string }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");

  const save = useMutation({
    mutationFn: (typed: string) => postCandidateName(inspirationId, { name: typed }),
    onSuccess: () => {
      setName("");
      void queryClient.invalidateQueries({ queryKey: inspirationKeys.all });
    },
  });

  return (
    <section className="card">
      <h2>Name the exercise</h2>
      <p className="small dim">
        Type what this is and it is matched against your library, exactly as an analysed
        clip would be.
      </p>
      <TextField
        type="text"
        placeholder="e.g. Bulgarian split squat"
        maxLength={120}
        value={name}
        onChange={(event) => {
          setName(event.target.value);
        }}
        aria-label="Exercise name"
        data-testid="candidate-name"
      />
      {save.isError && !isStaleAccountError(save.error) ? (
        <p className="small err" role="alert" data-testid="candidate-name-error">
          {save.error.message === "" ? "Could not save that name." : save.error.message}
        </p>
      ) : null}
      <Button
        variant="primary"
        disabled={name.trim() === "" || save.isPending}
        onClick={() => {
          save.mutate(name.trim());
        }}
        data-testid="candidate-name-submit"
      >
        {save.isPending ? "Matching…" : "Match it"}
      </Button>
    </section>
  );
}

function DeleteConfirm({
  onConfirm,
  close,
}: {
  onConfirm: () => Promise<unknown>;
  close: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  return (
    <div data-testid="inspiration-delete-confirm">
      <h3>Delete this inspiration?</h3>
      <p className="small dim sheet-sub">
        The media file and every candidate go with it. Exercises you already approved
        stay in your library.
      </p>
      {error === null ? null : (
        <p className="small err" role="alert">
          {error}
        </p>
      )}
      <Button
        variant="danger"
        icon="trash"
        disabled={busy}
        data-testid="inspiration-delete-confirmed"
        onClick={() => {
          setBusy(true);
          setError(null);
          onConfirm()
            .then(() => {
              close();
            })
            .catch((cause: unknown) => {
              // Asked for an account that has since left; nothing to say here.
              if (isStaleAccountError(cause)) return;
              setError(cause instanceof Error ? cause.message : "Could not delete it.");
              setBusy(false);
            });
        }}
      >
        {busy ? "Deleting…" : "Delete"}
      </Button>
      <div style={{ height: 8 }} />
      <Button
        variant="ghost"
        onClick={close}
        data-autofocus
        data-testid="inspiration-delete-cancel"
      >
        Keep it
      </Button>
    </div>
  );
}

function MediaPreview({ detail }: { detail: InspirationDetail }) {
  if (detail.media === null) {
    return (
      <p className="muted small" data-testid="inspiration-no-media">
        No media is attached to this entry yet.
      </p>
    );
  }

  if (detail.media.kind === "video") {
    // No caption track: this is a clip the reader saved or filmed, and there is
    // nothing to caption it from. The exercise is named in text beside it.
    return (
      <div className="exmedia">
        <video
          controls
          playsInline
          preload="metadata"
          src={detail.media.url}
          // The shared media box styles an `img`; a video takes the same
          // rectangle rather than a stylesheet rule for one screen.
          style={{ width: "100%", height: 320, display: "block" }}
          data-testid="inspiration-media"
        />
      </div>
    );
  }

  return (
    <div className="exmedia" data-testid="inspiration-media">
      {/* eslint-disable-next-line @next/next/no-img-element -- user media served
          by the app's own private route; next/image would re-encode it and
          needs a configured loader for this path. */}
      <img src={detail.media.url} alt="The media you saved" />
    </div>
  );
}

export function InspirationReviewScreen({
  inspirationId,
  taxonomy,
}: {
  inspirationId: string;
  taxonomy: ExerciseTaxonomy;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [decidingId, setDecidingId] = useState<string | null>(null);

  const detail = useQuery({
    queryKey: inspirationKeys.detail(inspirationId),
    queryFn: ({ signal }) => getInspiration(inspirationId, signal),
  });

  const decide = useMutation({
    mutationFn: ({
      candidateId,
      decision,
    }: {
      candidateId: string;
      decision: Decision;
    }) => postCandidateDecision(candidateId, decision),
    onSuccess: () => {
      // The decision may have written an exercise, so the library's lists are
      // out of date too — and the inbox card's status chip just moved.
      void queryClient.invalidateQueries({ queryKey: inspirationKeys.all });
    },
  });

  const remove = useMutation({
    mutationFn: () => deleteInspiration(inspirationId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: inspirationKeys.all });
      router.push("/inspiration");
    },
  });

  const entry = detail.data ?? null;
  const candidates = entry?.candidates ?? [];
  const undecided = candidates.filter(
    (candidate) => candidate.status === "pending_review",
  );

  return (
    <main className="page" data-testid="inspiration-review">
      <div className="hdr back">
        <Link href="/inspiration" className="iconbtn" aria-label="Back to the inbox">
          <Icon name="chevronLeft" />
        </Link>
        <div className="grow">
          <h1>{entry === null ? "Inspiration" : entryTitle(entry)}</h1>
          <div className="sub">{entry === null ? "Loading…" : statusLabel(entry)}</div>
        </div>
        {entry === null ? null : (
          <button
            type="button"
            className="iconbtn"
            aria-label="Delete this inspiration"
            data-testid="inspiration-delete"
            onClick={() => {
              openSheet((close) => (
                <DeleteConfirm onConfirm={() => remove.mutateAsync()} close={close} />
              ));
            }}
          >
            <Icon name="trash" />
          </button>
        )}
      </div>

      {detail.isPending ? (
        <p className="muted small" data-testid="inspiration-loading">
          Loading…
        </p>
      ) : null}

      {detail.isError ? (
        <p className="muted small" data-testid="inspiration-load-error">
          Could not load this inspiration. It needs a connection.
        </p>
      ) : null}

      {entry === null ? null : (
        <>
          <section className="card">
            <div className="row between" style={{ gap: 8 }}>
              <span className="t-head">What you saved</span>
              <span className={statusTone(entry)}>{statusLabel(entry)}</span>
            </div>
            <MediaPreview detail={entry} />
            {entry.sourceUrl === null ? null : (
              <p className="small dim">{entry.sourceUrl}</p>
            )}
            {entry.notes === null || entry.notes === "" ? null : (
              <p className="small">{entry.notes}</p>
            )}
            {entry.failureReason === null ? null : (
              <p className="small err" role="alert" data-testid="inspiration-failure">
                {failureCopy(entry.failureReason)}
              </p>
            )}
          </section>

          {candidates.length === 0 ? (
            entry.status === "failed" ? (
              <p className="muted small" data-testid="inspiration-nothing-to-review">
                There is nothing to review on this entry.
              </p>
            ) : (
              <NameForm inspirationId={inspirationId} />
            )
          ) : (
            candidates.map((candidate) =>
              candidate.status === "pending_review" ? (
                <CandidateCard
                  key={candidate.id}
                  candidate={candidate}
                  taxonomy={taxonomy}
                  deciding={decidingId === candidate.id && decide.isPending}
                  error={
                    decide.isError &&
                    !isStaleAccountError(decide.error) &&
                    decidingId === candidate.id
                      ? decide.error.message === ""
                        ? "Could not record that decision."
                        : decide.error.message
                      : null
                  }
                  onDecide={(decision) => {
                    setDecidingId(candidate.id);
                    decide.mutate({ candidateId: candidate.id, decision });
                  }}
                />
              ) : (
                <DecidedCandidate key={candidate.id} candidate={candidate} />
              ),
            )
          )}

          {candidates.length > 0 && undecided.length === 0 ? (
            <p className="muted small" data-testid="inspiration-all-decided">
              Every exercise on this entry has been decided.
            </p>
          ) : null}
        </>
      )}
    </main>
  );
}
