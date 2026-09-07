import { createHash } from "node:crypto";

// Research transport only: one attempt, no redirects, no persistence or retries.
export async function sendPilotRequest(artifact, credential) {
  const key = credential?.trim();
  if (!key) throw new Error("API key missing");
  const result = { ...artifact };
  const start = performance.now();
  try {
    const response = await fetch(artifact.endpoint, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify(artifact.request),
      redirect: "manual",
      signal: AbortSignal.timeout(180000),
    });
    result.status = response.status;
    result.contentType = response.headers.get("content-type");
    result.rawResponse = (await response.text()).split(key).join("[redacted]");
    result.rawResponseHash = createHash("sha256")
      .update(result.rawResponse)
      .digest("hex");
  } catch (error) {
    result.error = { name: error.name, code: error.cause?.code || "unavailable" };
    result.completionState = "unknown; no automatic replay";
  }
  result.wallMs = Math.round(performance.now() - start);
  return result;
}
