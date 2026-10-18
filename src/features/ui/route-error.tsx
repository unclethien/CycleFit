"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";

import { Button } from "@/components/nx";

/**
 * What a signed-in screen shows when its server render throws: a database
 * that blinked, a deploy mid-restart, a request the network cut.
 *
 * It replaces only the screen. The tab bar, the sheets and the coach stay where
 * they are because the boundary sits below the layout, so the way back to
 * Today is always one tap away. `retry` asks the router to fetch and render the
 * segment again, which is the right answer to a blip and a harmless one to
 * anything else.
 *
 * Announced as an alert and given focus on arrival: a screen that changed to an
 * error under a screen reader or a keyboard would otherwise leave them on
 * nothing.
 */
export type RouteErrorProps = {
  error: Error & { digest?: string };
  retry: () => void;
};

export function RouteError({ retry }: RouteErrorProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);

  return (
    <main className="nx-page" data-testid="route-error">
      <section className="nx-box" role="alert">
        <div className="nx-box-head">
          <h1
            ref={heading}
            tabIndex={-1}
            className="text-[length:var(--nx-fs-box-head)] font-semibold outline-none"
          >
            This screen could not load
          </h1>
        </div>
        <div className="grid justify-items-start gap-3 p-3">
          <p className="text-[length:var(--nx-fs-secondary)] leading-snug text-nx-muted">
            Nothing you logged is lost. It may be a bad connection or a moment of
            trouble on the server, so trying again often works.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="primary"
              icon="reset"
              onClick={() => retry()}
              data-testid="route-error-retry"
            >
              Retry
            </Button>
            <Link href="/today" className="nx-btn" data-testid="route-error-today">
              <span>Back to Today</span>
            </Link>
          </div>
        </div>
      </section>
    </main>
  );
}
