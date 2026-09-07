---
title: The gateway that had to answer for its own spending
date: 2026-09-05
summary: "Shipped the real OmniRouter planner call: strict JSON output, one repair pass, and an ai_runs row honest about a repaired run's two receipts"
---

# The gateway that had to answer for its own spending

## What happened

Last phase of the AI first-cycle slice. The onboarding journey has shipped on
the deterministic template since this morning, so this was the rung above it:
`getAiGateway()` stopped throwing and started returning a gateway that posts an
OpenAI-compatible chat request to the user's own router.

Three files. `structured-output.ts` owns the exchange — strict schema in, one
repair pass when the answer does not parse, two retries on a failing or
unreachable server. `first-cycle-v1.ts` owns the words. `omnirouter-gateway.ts`
owns the run row.

## Three things that were not obvious

**The repair pass spends money twice.** The phase spec said `cost_metadata` is
`{ responseCost, requestId, usage }`, which reads fine until a run needs a
repair and that shape can only describe one of the two requests. Recording the
second and dropping the first would understate every repaired run in a cost
report nobody has written yet and therefore nobody would catch. The earlier
attempt now sits beside the final one under `priorAttempts`.

**A rejected answer is still worth fingerprinting.** I wrote a test asserting
`output_hash` is null when nothing usable came back, then had to admit the code
was right and the test was wrong. Two runs that produced byte-identical garbage
say the prompt is at fault; two that differ say the model is. Without the hash
neither question can be asked.

**A timeout is not a transport error.** The spec grouped them, and retrying a
45-second deadline twice is over two minutes of somebody watching a spinner
while the deterministic plan sits there already computed. Terminal, with the
reason written down next to it.

## The prompt does the arithmetic

Everything the gates check afterwards, the prompt states as settled fact: which
day offsets may hold a workout, which fields each exercise may carry, how the
minute estimate is measured. A plan refused by the schedule gate for a weekday
the model could simply have been handed is a prompt failure wearing a model's
clothes.

What the user typed travels as fenced data, and the closing marker is stripped
from their text, so the fence cannot be shut early.

## Decision

Ship code-complete. The one criterion left open needs a real model name in a
`.env.local` I never read and a router only the user can reach, so the live
smoke is theirs to run. Until it does, the strict-schema and header-name
assumptions rest on a probe from 2026-08-25 rather than on this code.

## Next steps

- User runs the live smoke, reports the resolved model and latency.
- If the router rejects the strict schema, the fix is the JSON-schema
  post-processor, not the Zod type.

> Historical work record — not durable authority. Prefer docs/specs/ADRs for current decisions.
