import Link from "next/link";

import { Icon } from "@/components/icon";

/**
 * The way into the conversation, under the name the user chose.
 *
 * One component for every screen that offers it (Today, the plan list, a
 * cycle) so the coach is called the same thing everywhere — the name is a
 * saved preference, and an entry point that says "Ask the coach" while the
 * screen it opens says "Kai" is the app disagreeing with itself. No new
 * bottom-nav slot: the coach is reached from the screens it can talk about.
 */
export function CoachEntry({
  coachName,
  subtitle,
  testId = "coach-entry",
}: {
  coachName: string;
  subtitle: string;
  testId?: string;
}) {
  return (
    <div className="list" style={{ marginBottom: 12 }}>
      <Link href="/coach" className="item" data-testid={testId}>
        <span className="lrow-i">
          <Icon name="sparkles" />
        </span>
        <div className="grow">
          <div className="tt">Ask {coachName}</div>
          <div className="ss">{subtitle}</div>
        </div>
        <Icon name="chevronRight" className="chev" />
      </Link>
    </div>
  );
}
