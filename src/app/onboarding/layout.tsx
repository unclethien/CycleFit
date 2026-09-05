import type { ReactNode } from "react";

import { Sheets } from "@/features/ui/sheets";

/**
 * Onboarding sits outside the signed-in `(app)` group so it gets no tab bar —
 * there is nowhere to go until it is saved — but its pickers open sheets, and
 * the sheet host lives in that group's layout. Mount it here as well so a
 * movement-pattern row on the real route opens what it opens in the tests.
 */
export default function OnboardingLayout({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <Sheets />
    </>
  );
}
