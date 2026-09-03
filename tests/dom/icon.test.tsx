import { readFileSync } from "node:fs";
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ICON_NAMES, Icon } from "@/components/icon";

/**
 * The icon set is one <svg> primitive over a table of paths, so what is worth
 * pinning is the primitive: every name renders, sizing follows the font unless
 * asked otherwise, and the svg is decorative by default.
 */

describe("Icon", () => {
  it("renders every name in the set, aliases included, as a decorative stroke svg", () => {
    expect(ICON_NAMES).toContain("done");
    for (const name of ICON_NAMES) {
      const { container, unmount } = render(<Icon name={name} />);
      const svg = container.querySelector("svg");
      expect(svg, name).not.toBeNull();
      expect(svg!.getAttribute("viewBox"), name).toBe("0 0 24 24");
      expect(svg!.getAttribute("aria-hidden"), name).toBe("true");
      expect(svg!.classList.contains("icn"), name).toBe(true);
      expect(svg!.children.length, name).toBeGreaterThan(0);
      unmount();
    }
  });

  it("follows the font size unless given pixels", () => {
    const { container } = render(
      <>
        <Icon name="flame" data-testid="em" />
        <Icon name="flame" size={28} data-testid="px" />
      </>,
    );
    const [em, px] = Array.from(container.querySelectorAll("svg"));
    expect(em!.style.width).toBe("");
    expect(px!.style.width).toBe("28px");
    expect(px!.style.height).toBe("28px");
    // The stylesheet is what makes the unsized icon 1em; pin that it still does.
    const css = readFileSync("src/app/globals.css", "utf8");
    expect(css).toMatch(/\.icn\s*\{[^}]*width:\s*1em;[^}]*height:\s*1em;/);
  });

  it("keeps a caller's class next to the shared one", () => {
    const { container } = render(<Icon name="check" className="lrow-k" />);
    expect(container.querySelector("svg")!.getAttribute("class")).toBe("icn lrow-k");
  });
});
