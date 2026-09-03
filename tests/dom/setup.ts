import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

/**
 * Unmounts anything a test rendered.
 *
 * Without it, `screen` queries reach across tests: the previous test's DOM is
 * still attached to `document.body`, so a `getByRole` that should fail finds
 * the earlier render instead and the test passes for the wrong reason.
 */
afterEach(() => {
  cleanup();
});

/**
 * jsdom has no layout, so `window.scrollTo` only logs "not implemented". The
 * sheet stack calls it when it hands the page its scroll position back, which
 * is worth keeping in the component and not worth a warning per test.
 */
window.scrollTo = () => undefined;
