"use client";

import { Button } from "@/components/nx";
import { openSheet, type SheetHandle } from "@/features/ui/sheet-store";

/**
 * The licence sheet shows NOTICE.md as it is. The notice names where CycleFit's
 * design system and progression engine come from, and the licence they arrive
 * under asks that the derivation stays visible to the people using the app,
 * not only to the people reading the repository.
 */
export function LicenceSheet({ notice, close }: { notice: string; close: () => void }) {
  return (
    <div className="grid gap-4">
      <h3>Licence</h3>
      <pre className="nx-licence" data-testid="licence-text">
        {notice}
      </pre>
      <Button
        variant="ghost"
        className="w-full"
        onClick={close}
        data-testid="close-licence"
      >
        Close
      </Button>
    </div>
  );
}

export function openLicenceSheet(notice: string): SheetHandle {
  return openSheet((close) => <LicenceSheet notice={notice} close={close} />);
}
