/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/views/Settings.jsx, the Appearance section, with the swatch
 * colours from frontend/src/lib/format.js `ACCENTS`), licensed
 * AGPL-3.0-or-later; see NOTICE.md. Adapted: controlled by the settings form
 * rather than a store, and the swatches are a radio group.
 */
"use client";

import { Row, Section, Segmented, type SegmentedOption } from "@/components/controls";
import {
  ACCENTS,
  ACCENT_LABELS,
  THEME_LABELS,
  type Accent,
  type Theme,
} from "@/lib/settings/appearance";

/**
 * What each swatch is painted. These are the dark-theme accent values, fixed
 * on purpose: a swatch is a label for a choice, not a sample of the current
 * theme, and eight discs that recoloured themselves as you switched theme
 * would read as the choice changing under you.
 */
const SWATCHES: Record<Accent, string> = {
  lime: "#30d158",
  sky: "#0a84ff",
  orange: "#ff9f0a",
  violet: "#bf5af2",
  pink: "#ff375f",
  red: "#ff453a",
  teal: "#40c8e0",
  gold: "#ffd60a",
};

const THEME_OPTIONS: readonly SegmentedOption<Theme>[] = [
  { value: "dark", label: THEME_LABELS.dark, icon: "moon" },
  { value: "light", label: THEME_LABELS.light, icon: "sun" },
];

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
  return (
    <Section
      title="Appearance"
      footer="Previewed here as you pick; saved with the rest of your settings and applied wherever you sign in."
      testId="appearance"
    >
      <Row icon="moon" iconTint="var(--indigo)" title="Theme">
        <Segmented
          className="seg-inline"
          aria-label="Theme"
          testId="theme"
          options={THEME_OPTIONS}
          value={theme}
          onChange={onThemeChange}
        />
      </Row>
      <div
        className="lrow"
        style={{ flexDirection: "column", alignItems: "stretch", gap: 10 }}
      >
        <span className="lrow-t">Accent colour</span>
        <div className="swatches" role="radiogroup" aria-label="Accent colour">
          {ACCENTS.map((name) => (
            <button
              key={name}
              type="button"
              role="radio"
              aria-checked={name === accent}
              aria-label={ACCENT_LABELS[name]}
              className={name === accent ? "swatch on" : "swatch"}
              style={{ background: SWATCHES[name] }}
              data-testid={`pick-accent-${name}`}
              onClick={() => onAccentChange(name)}
            />
          ))}
        </div>
      </div>
    </Section>
  );
}
