import Link from "next/link";

import { Icon } from "@/components/icon";

/**
 * The way into the importer from the history screen (PRODUCT_SPEC §27 journey
 * 36).
 *
 * A row rather than a button in the header: a person imports a history once,
 * usually on the day they arrive from another app, and the affordance belongs
 * beside the list it is about to fill rather than in the chrome of every
 * screen. It says what it is for, because "Import" alone reads as an app-level
 * data setting.
 *
 * Its own component, and a plain link, so it can sit at the top of the history
 * list without making that list a client component.
 */
export function HistoryImportLink() {
  return (
    <Link
      href="/history/import"
      className="nx-row"
      data-tappable="true"
      data-testid="history-import-link"
    >
      <span className="nx-row-icon">
        <Icon name="upload" />
      </span>
      <span className="nx-row-main">
        <span className="nx-row-title">Import a workout history</span>
        <span className="nx-row-sub">A CSV export from Strong</span>
      </span>
      <Icon name="chevronRight" />
    </Link>
  );
}
