import { formatRestrictionImpactSentence } from "@/domain/planning/restriction-impact";
import { findRestrictionImpact } from "@/server/repositories/planning-candidates";

/**
 * Summarises what each active movement-pattern restriction keeps out of a
 * lifter's plans, rendered above the editor for draft cycles only.
 *
 * Counts are computed on load from the lifter's current equipment, visible
 * exercises and restricted patterns so every sentence speaks in the present
 * tense. Free-text notes filter nothing and do not appear here.
 */
export async function DraftRestrictionsNote({ userId }: { userId: string }) {
  const items = await findRestrictionImpact(userId);
  if (items.length === 0) return null;

  return (
    <aside
      aria-label="Kept out of your plans"
      className="nx-draft-restrictions"
      data-testid="draft-restrictions-note"
    >
      <div className="nx-box">
        <h2 className="nx-box-head">Kept out of your plans</h2>
        <ul className="nx-draft-restrictions-list">
          {items.map((item) => (
            <li key={item.patternSlug} className="nx-box-text">
              {formatRestrictionImpactSentence(item)}
            </li>
          ))}
        </ul>
      </div>
    </aside>
  );
}
