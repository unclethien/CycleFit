import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";

import { AppearanceSection } from "@/features/settings/appearance-section";
import {
  ACCENTS,
  ACCENT_LABELS,
  type Accent,
  type Theme,
} from "@/lib/settings/appearance";

function Harness({ initialAccent = "lime" }: { initialAccent?: Accent }) {
  const [theme, setTheme] = useState<Theme>("dark");
  const [accent, setAccent] = useState<Accent>(initialAccent);
  return (
    <AppearanceSection
      theme={theme}
      accent={accent}
      onThemeChange={setTheme}
      onAccentChange={setAccent}
    />
  );
}

describe("AppearanceSection accent picker", () => {
  it("exposes one tab stop in the radiogroup and names each swatch after its accent", () => {
    render(<Harness initialAccent="sky" />);

    const group = screen.getByRole("radiogroup", { name: "Accent colour" });
    expect(group).toBeTruthy();

    const radios = screen.getAllByRole("radio");
    expect(radios).toHaveLength(ACCENTS.length);
    for (const accent of ACCENTS) {
      const radio = screen.getByRole("radio", { name: ACCENT_LABELS[accent] });
      expect(radio.getAttribute("aria-checked")).toBe(
        accent === "sky" ? "true" : "false",
      );
      expect(radio.tabIndex).toBe(accent === "sky" ? 0 : -1);
    }
  });

  it("moves focus and selection with arrow keys and wraps at both ends", async () => {
    const user = userEvent.setup();
    render(<Harness initialAccent="lime" />);

    const first = screen.getByRole("radio", { name: "Lime" });
    first.focus();

    await user.keyboard("{ArrowRight}");
    const second = screen.getByRole("radio", { name: "Sky" });
    expect(document.activeElement).toBe(second);
    expect(second.getAttribute("aria-checked")).toBe("true");
    expect(second.tabIndex).toBe(0);
    expect(first.tabIndex).toBe(-1);

    await user.keyboard("{ArrowDown}");
    const third = screen.getByRole("radio", { name: "Orange" });
    expect(document.activeElement).toBe(third);
    expect(third.getAttribute("aria-checked")).toBe("true");

    await user.keyboard("{ArrowLeft}{ArrowUp}");
    expect(document.activeElement).toBe(first);
    expect(first.getAttribute("aria-checked")).toBe("true");

    // Wrapping backward from the first swatch lands on the last.
    await user.keyboard("{ArrowLeft}");
    const last = screen.getByRole("radio", { name: ACCENT_LABELS[ACCENTS.at(-1)!] });
    expect(document.activeElement).toBe(last);
    expect(last.getAttribute("aria-checked")).toBe("true");
    expect(last.tabIndex).toBe(0);

    // Wrapping forward from the last swatch returns to the first.
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(first);
    expect(first.getAttribute("aria-checked")).toBe("true");
  });

  it("jumps to the first and last accent with Home and End", async () => {
    const user = userEvent.setup();
    render(<Harness initialAccent="sky" />);

    const first = screen.getByRole("radio", { name: ACCENT_LABELS[ACCENTS[0]!] });
    const last = screen.getByRole("radio", { name: ACCENT_LABELS[ACCENTS.at(-1)!] });
    screen.getByRole("radio", { name: "Sky" }).focus();

    await user.keyboard("{End}");
    expect(document.activeElement).toBe(last);
    expect(last.getAttribute("aria-checked")).toBe("true");

    await user.keyboard("{Home}");
    expect(document.activeElement).toBe(first);
    expect(first.getAttribute("aria-checked")).toBe("true");
  });

  it("turns left and right around when the page reads right to left", async () => {
    const user = userEvent.setup();
    document.documentElement.dir = "rtl";
    try {
      render(<Harness initialAccent="lime" />);
      const first = screen.getByRole("radio", { name: "Lime" });
      const second = screen.getByRole("radio", { name: "Sky" });
      first.focus();

      await user.keyboard("{ArrowLeft}");
      expect(document.activeElement).toBe(second);
      expect(second.getAttribute("aria-checked")).toBe("true");

      await user.keyboard("{ArrowRight}");
      expect(document.activeElement).toBe(first);

      // Down still means the next accent.
      await user.keyboard("{ArrowDown}");
      expect(document.activeElement).toBe(second);
    } finally {
      document.documentElement.removeAttribute("dir");
    }
  });
});
