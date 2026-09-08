"use client";

import Link from "next/link";

import { Icon } from "@/components/icon";
import { CoachConversation } from "@/features/coach/coach-conversation";

/**
 * `/coach` — asking the coach about your own plan, full screen.
 *
 * The same conversation the floating panel hosts, given a whole screen: a deep
 * link that survives a reload, the honest explanation on a deployment with no
 * model behind the coach, and the roomy reading of a long answer. Everything
 * below the header belongs to `CoachConversation`; this file owns only the
 * frame and the way back to Today.
 */
export function CoachScreen({
  coachName,
  aiEnabled,
}: {
  coachName: string;
  /** Whether this deployment has a model behind the coach at all. */
  aiEnabled: boolean;
}) {
  return (
    <main className="page">
      <div className="hdr">
        <div>
          <h1>{coachName}</h1>
          <div className="sub">Ask about your plan, your log and what to do next</div>
        </div>
        <Link href="/today" className="iconbtn" aria-label="Today">
          <Icon name="house" />
        </Link>
      </div>

      <CoachConversation coachName={coachName} aiEnabled={aiEnabled} host="route" />
    </main>
  );
}
