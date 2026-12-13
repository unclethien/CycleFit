"use client";

import type { KeyboardEvent } from "react";

import { Row, Section, Segmented, type SegmentedOption } from "@/components/nx";
import {
  ACCENTS,
  ACCENT_LABELS,
  THEME_LABELS,
  type Accent,
  type Theme,
} from "@/lib/settings/appearance";

/**
 * Theme and accent, previewed as they are picked.
 *
 * An accent is a whole ramp, not one colour: it shades every trained day on
 * the graph, from a light session to a heavy one. So each swatch draws its
 * four shades, read from the same tokens the graph uses (the swatch carries
 * `data-accent`, which `world.css` resolves for the current theme), and a
 * pick shows what the graph will look like rather than a single chip.
 */

const THEME_OPTIONS: readonly SegmentedOption<Theme>[] = [
  { value: "dark", label: THEME_LABELS.dark, icon: "moon" },
  { value: "light", label: THEME_LABELS.light, icon: "sun" },
];

const SHADES = [1, 2, 3, 4] as const;

export function AppearanceSection({
  theme,
  accent,
  onThemeChange,
  onAccentChange,
}: {
  theme: Theme;
  accent: Accent;
  onThemeChange: (theme: Theme) => void;
  onAccentChange: (accent: Accent) => void;
}) {
  const selectedIndex = Math.max(0, ACCENTS.indexOf(accent));

  const onSwatchKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = {
      ArrowRight: 1,
      ArrowDown: 1,
      ArrowLeft: -1,
      ArrowUp: -1,
    }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const nextIndex = (selectedIndex + step + ACCENTS.length) % ACCENTS.length;
    onAccentChange(ACCENTS[nextIndex]!);
    event.currentTarget
      .querySelectorAll<HTMLButtonElement>('[role="radio"]')
      [nextIndex]?.focus();
  };

  return (
    <Section
      title="Appearance"
      footer="Previewed here as you pick; saved with the rest of your settings and applied wherever you sign in."
      testId="appearance"
    >
      <Row icon="moon" title="Theme">
        <Segmented
          aria-label="Theme"
          testId="theme"
          options={THEME_OPTIONS}
          value={theme}
          onChange={onThemeChange}
        />
      </Row>
      <div className="nx-accents">
        <span className="nx-accents-title">Accent colour</span>
        <div
          className="nx-swatches"
          role="radiogroup"
          aria-label="Accent colour"
          onKeyDown={onSwatchKeyDown}
        >
          {ACCENTS.map((name, index) => (
            <button
              key={name}
              type="button"
              role="radio"
              tabIndex={index === selectedIndex ? 0 : -1}
              aria-checked={name === accent}
              aria-label={ACCENT_LABELS[name]}
              className="nx-swatch"
              data-accent={name}
              data-testid={`pick-accent-${name}`}
              onClick={() => onAccentChange(name)}
            >
              <span className="nx-swatch-ramp" aria-hidden="true">
                {SHADES.map((shade) => (
                  <i key={shade} data-level={shade} />
                ))}
              </span>
              <span className="nx-swatch-name" aria-hidden="true">
                {ACCENT_LABELS[name]}
              </span>
            </button>
          ))}
        </div>
      </div>
    </Section>
  );
}
