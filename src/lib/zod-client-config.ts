import { z } from "zod";

/**
 * Keeps Zod from compiling its validators with `new Function` in the browser.
 *
 * Zod probes for that ability at the first parse and falls back to plain
 * interpreters when it is refused, so nothing breaks under a content policy
 * that forbids `eval`; but the probe itself is reported as a violation on every
 * page, which buries a real one. Turning the compiled path off here means the
 * policy never has to be asked. Server-side schemas are untouched and keep the
 * faster path: Node has no such policy.
 *
 * Imported by `instrumentation-client.ts`, which runs before any other client
 * module. It has to: a schema decides at construction whether to compile, so
 * one built before this runs would still probe.
 */
z.config({ jitless: true });
