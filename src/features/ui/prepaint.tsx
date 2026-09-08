"use client";

import { PREPAINT_SCRIPT } from "./prepaint-script";

/**
 * The pre-paint theme script, as a tag the browser will actually run.
 *
 * The script itself has to be inline in `<head>`: the browser runs it
 * synchronously while parsing the served HTML, which is the only moment early
 * enough to stop a returning light-theme user seeing a black flash.
 *
 * It is a Client Component for one reason. React renders the layout again in
 * the browser — hydration, and every soft navigation, rebuild it from the RSC
 * payload — and a `<script>` React creates that way never executes, so React
 * warns about it in development. Rendering the tag from the server only would
 * bake the executable `type` into the payload and keep the warning; rendering
 * it here means the ternary is evaluated a second time in the browser, where
 * the type comes out inert. The mismatch between the two renders is the point,
 * so the tag suppresses its own hydration warning: the DOM already holds the
 * script that ran, and React must keep it rather than replace it.
 *
 * The pattern is the one in the installed Next guide,
 * `next/dist/docs/01-app/02-guides/preventing-flash-before-hydration.md`.
 */
export function Prepaint() {
  return (
    <script
      type={typeof window === "undefined" ? "text/javascript" : "text/plain"}
      suppressHydrationWarning
      dangerouslySetInnerHTML={{ __html: PREPAINT_SCRIPT }}
    />
  );
}
