import type { NextCycleRefreshOffer } from "@/domain/planning/validate-next-cycle";
import { refreshProposalSchema, type RefreshCandidate } from "@/lib/reviews/contract";

/**
 * The refresh offers a review is carrying, read back out of its actions.
 *
 * Read from the raw action rather than through the planner's target bundle: a
 * refresh proposal is a ranked list of exercises, not a set of targets, and the
 * bundle parser reads it as "proposes nothing" — which gate 13 would then
 * refuse for every row citing it.
 *
 * Pure, so the three readers derive the same offers from the same review: the
 * deterministic draft that applies the top candidate, the prompt that shows the
 * model the whole list, and the activation re-check that asks again, days
 * later, whether the plan still enacts decisions this review made.
 *
 * Blocked actions and empty proposals are dropped here. "Offered" means the
 * review said yes: a blocked refresh is the review explaining why it is not
 * swapping anything, and honouring it anyway would be enacting a decision the
 * classifier explicitly withheld.
 */

/** One action as the offers are read out of it; a stored row or a view fits. */
export type RefreshActionRow = {
  id: string;
  action: string;
  /** The exercise being replaced. */
  exerciseId: string | null;
  blocked: boolean;
  proposed: unknown;
  /** The review's own sentence about why the swap is due. */
  explanation?: string | undefined;
};

export type RefreshOffer = {
  actionId: string;
  /** The exercise this offer would replace. */
  exerciseId: string;
  /** Why it is due, in the review's words; empty when the row carried none. */
  why: string;
  /** Best first, as the review ranked them. */
  candidates: RefreshCandidate[];
};

export const REFRESH_ACTION_KIND = "refresh_exercise";

export function refreshOffersOf(actions: readonly RefreshActionRow[]): RefreshOffer[] {
  return actions.flatMap((action) => {
    if (action.action !== REFRESH_ACTION_KIND || action.blocked) return [];
    if (action.exerciseId === null) return [];

    const proposal = refreshProposalSchema.safeParse(action.proposed);
    if (!proposal.success || proposal.data.candidates.length === 0) return [];

    return [
      {
        actionId: action.id,
        exerciseId: action.exerciseId,
        why: action.explanation ?? "",
        candidates: proposal.data.candidates,
      },
    ];
  });
}

/** The same offers in the shape gate 13 reads. */
export function refreshGateOffers(
  offers: readonly RefreshOffer[],
): NextCycleRefreshOffer[] {
  return offers.map((offer) => ({
    actionId: offer.actionId,
    exerciseId: offer.exerciseId,
    candidates: new Map(
      offer.candidates.map((candidate) => [
        candidate.exerciseId,
        {
          sets: candidate.sets,
          repMin: candidate.repMin,
          repMax: candidate.repMax,
        },
      ]),
    ),
  }));
}

/** Every exercise id any offer lists, for the pool the gates check against. */
export function refreshCandidateIds(offers: readonly RefreshOffer[]): string[] {
  return [
    ...new Set(
      offers.flatMap((offer) =>
        offer.candidates.map((candidate) => candidate.exerciseId),
      ),
    ),
  ];
}
