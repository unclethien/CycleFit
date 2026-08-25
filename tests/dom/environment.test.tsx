import { render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import userEvent from "@testing-library/user-event";

/**
 * Proves the `dom` project itself works: JSX compiles, React 19 renders into
 * jsdom, state updates flush, and `cleanup` runs between tests. Every other
 * test in this directory depends on all four, and a failure here should read as
 * "the harness is broken", not as a defect in the component under test.
 */

function Counter() {
  const [count, setCount] = useState(0);
  return (
    <button type="button" onClick={() => setCount(count + 1)}>
      count {count}
    </button>
  );
}

describe("dom test environment", () => {
  it("renders a component and flushes a state update from a click", async () => {
    const user = userEvent.setup();
    render(<Counter />);

    await user.click(screen.getByRole("button", { name: "count 0" }));

    expect(screen.getByRole("button", { name: "count 1" })).toBeDefined();
  });

  it("starts from an empty document, so the previous render is gone", () => {
    expect(screen.queryByRole("button")).toBeNull();
  });
});
