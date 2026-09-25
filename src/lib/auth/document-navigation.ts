/**
 * Replaces the whole document with a same-origin path.
 *
 * The one place the account lifecycle leaves a document. A replacement rather
 * than a pushed entry, so Back does not return to a page rendered for the
 * account that just left. Kept in its own module so a test that renders the
 * real providers can observe it; jsdom does not navigate.
 */
export function replaceDocumentLocation(destination: string): void {
  window.location.replace(destination);
}
