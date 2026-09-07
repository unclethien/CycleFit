import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { sendPilotRequest } from "./pilot-transport.mjs";

const artifact = {
  endpoint: "http://research.invalid/api/chat/completions",
  request: { model: "test-only" },
};

test("transport makes one non-redirecting request and redacts credential echoes", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls++;
    assert.equal(url, artifact.endpoint);
    assert.equal(options.redirect, "manual");
    assert.equal(options.headers.Authorization, "Bearer synthetic-test-secret");
    assert.equal(options.body, JSON.stringify(artifact.request));
    return new Response("echo synthetic-test-secret", { status: 200 });
  });
  const result = await sendPilotRequest(artifact, " synthetic-test-secret ");
  assert.equal(calls, 1);
  assert.equal(result.rawResponse, "echo [redacted]");
  assert.equal(
    result.rawResponseHash,
    createHash("sha256").update(result.rawResponse).digest("hex"),
  );
  assert.equal(artifact.rawResponse, undefined);
});

test("redirect and network uncertainty are preserved without retries or leaked error messages", async (t) => {
  let calls = 0;
  const stub = t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return new Response(null, {
      status: 302,
      headers: { location: "http://outside.invalid" },
    });
  });
  assert.equal((await sendPilotRequest(artifact, "test-secret")).status, 302);
  assert.equal(calls, 1);
  stub.mock.mockImplementation(async () => {
    calls++;
    throw new Error("sensitive error text");
  });
  const failed = await sendPilotRequest(artifact, "test-secret");
  assert.equal(calls, 2);
  assert.equal(failed.completionState, "unknown; no automatic replay");
  assert.equal(JSON.stringify(failed).includes("sensitive error text"), false);
});

test("missing credentials fail before transport", async (t) => {
  const stub = t.mock.method(globalThis, "fetch", () => {
    throw new Error("must not call");
  });
  await assert.rejects(sendPilotRequest(artifact, " "), /API key missing/);
  assert.equal(stub.mock.callCount(), 0);
});
