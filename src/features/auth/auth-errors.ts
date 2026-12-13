import { HttpError } from "@/lib/query/client";

const TECHNICAL_MESSAGES = new Set([
  "Request body failed validation.",
  "Body is not valid JSON.",
  "Could not read body.",
  "Request body is too large.",
  "Send the request body as JSON or multipart form data.",
]);

const RAW_STATUS_PATTERN = /^Request failed \(\d+\)$/;

function isTechnicalMessage(message: string): boolean {
  const trimmed = message.trim();
  return (
    trimmed === "" ||
    TECHNICAL_MESSAGES.has(trimmed) ||
    RAW_STATUS_PATTERN.test(trimmed)
  );
}

/**
 * Maps a sign-in failure to a plain sentence that never exposes validation
 * internals or reveals whether an account exists.
 */
export function formatLoginError(error: unknown): string {
  if (error instanceof HttpError) {
    if (error.status === 400 || error.status === 401 || error.status === 413) {
      return "Sign-in failed.";
    }
    if (error.status === 429 && !isTechnicalMessage(error.message)) {
      return error.message;
    }
    if (error.status >= 500 || isTechnicalMessage(error.message)) {
      return "Could not sign in right now. Try again.";
    }
    return error.message;
  }
  return "Could not sign in right now. Try again.";
}

/**
 * Maps a registration failure to a plain sentence, stripping server validation
 * boilerplate before it reaches the screen.
 */
export function formatRegisterError(error: unknown): string {
  if (error instanceof HttpError) {
    if (error.message === "Request body failed validation.") {
      return "Check your details and try again.";
    }
    if (error.status >= 500 || isTechnicalMessage(error.message)) {
      return "Could not create your account right now. Try again.";
    }
    return error.message;
  }
  return "Could not create your account right now. Try again.";
}
