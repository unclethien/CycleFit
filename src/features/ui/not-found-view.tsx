import Link from "next/link";

/**
 * What a link to nothing shows: a deleted draft, a workout that was discarded,
 * an address typed wrong. Shared by the signed-in boundary, which keeps the tab
 * bar around it, and the root one, which has nothing around it, so in both the
 * way back is on the screen itself and does not depend on a bar.
 *
 * A server component with no data, so it renders wherever the router lands on
 * it. Nothing is cached for it: offline, a document the service worker does not
 * hold is answered with `/~offline`, which also leads back to Today.
 */
export function NotFoundView() {
  return (
    <main className="nx-page" data-testid="not-found">
      <section className="nx-box">
        <div className="nx-box-head">
          <h1 className="text-[length:var(--nx-fs-box-head)] font-semibold">
            That page is not here
          </h1>
        </div>
        <div className="grid justify-items-start gap-3 p-3">
          <p className="text-[length:var(--nx-fs-secondary)] leading-snug text-nx-muted">
            The link may be old, or what it pointed to was deleted. Nothing you logged
            is lost.
          </p>
          <div className="flex flex-wrap gap-2">
            <Link
              href="/today"
              className="nx-btn"
              data-variant="primary"
              data-testid="not-found-today"
            >
              <span>Go to Today</span>
            </Link>
            <Link href="/plan" className="nx-btn" data-testid="not-found-plan">
              <span>Open Plan</span>
            </Link>
          </div>
        </div>
      </section>
    </main>
  );
}
