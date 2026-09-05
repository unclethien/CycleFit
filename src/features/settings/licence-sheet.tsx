"use client";

import { Button } from "@/components/controls";
import { openSheet, type SheetHandle } from "@/features/ui/sheet-store";

/**
 * The licence sheet shows NOTICE.md as it is. The notice names where CycleFit's
 * design system and progression engine come from, and the licence they arrive
 * under asks that the derivation stays visible to the people using the app,
 * not only to the people reading the repository.
 */
export function LicenceSheet({ notice, close }: { notice: string; close: () => void }) {
  return (
    <>
      <h3>Licence</h3>
      <pre className="licence-text" data-testid="licence-text">
        {notice}
      </pre>
      <div className="actions">
        <Button variant="ghost" onClick={close} data-testid="close-licence">
          Close
        </Button>
      </div>
    </>
  );
}

export function openLicenceSheet(notice: string): SheetHandle {
  return openSheet((close) => <LicenceSheet notice={notice} close={close} />);
}
