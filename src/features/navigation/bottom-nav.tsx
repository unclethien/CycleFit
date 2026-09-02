"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

/**
 * The persistent four-tab bar (PRODUCT_SPEC §13, minus Inspiration until
 * Phase 6). Rendered by the `(app)` layout so every signed-in screen carries it
 * without any page knowing.
 *
 * Text labels only: the icon set is post-MVP. The `library-link` and
 * `history-link` test ids used to sit in Today's header; the specs that click
 * them now find them here.
 */

const TABS = [
  { href: "/today", label: "Today", testId: "nav-today" },
  { href: "/plan", label: "Plan", testId: "nav-plan" },
  { href: "/library", label: "Library", testId: "library-link" },
  { href: "/history", label: "History", testId: "history-link" },
] as const;

/** `/plan/abc` lights Plan; `/planning` would not. */
function isActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function BottomNav() {
  const pathname = usePathname();

  return (
    <nav
      aria-label="Primary"
      data-testid="bottom-nav"
      className="fixed inset-x-0 bottom-0 z-20 border-t border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] pb-[env(safe-area-inset-bottom)]"
    >
      <ul className="mx-auto flex max-w-md">
        {TABS.map((tab) => {
          const active = isActive(pathname, tab.href);
          return (
            <li key={tab.href} className="flex-1">
              <Link
                href={tab.href}
                aria-current={active ? "page" : undefined}
                data-testid={tab.testId}
                className={`flex min-h-[var(--bottom-nav-height)] items-center justify-center text-sm ${
                  active
                    ? "font-semibold text-[var(--color-accent)]"
                    : "text-[var(--color-ink-muted)]"
                }`}
              >
                {tab.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
