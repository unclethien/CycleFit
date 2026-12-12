import "server-only";
import { isIP } from "node:net";
import { z } from "zod";

/**
 * Server-only environment contract (ARCHITECTURE.md "Env & config").
 *
 * Fail-fast at boot: an instance that starts with a bad secret or a missing
 * database URL is worse than one that refuses to start, because the failure
 * would otherwise surface mid-workout.
 *
 * The variable set here is the same one documented in
 * docs/TRUENAS_DEPLOYMENT.md "Environment reference" and `.env.example`.
 * Adding a variable means updating all three.
 */

const nonEmpty = (label: string) => z.string().trim().min(1, `${label} is required`);

/** `"false"`/`"0"`/`"no"` are all falsey; anything else present is truthy. */
const booleanish = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.enum(["true", "false", "1", "0", "yes", "no"]))
  .transform((value) => value === "true" || value === "1" || value === "yes");

const httpUrl = (label: string) =>
  z
    .string()
    .trim()
    .url(`${label} must be an absolute URL`)
    .refine(
      (value) => value.startsWith("http://") || value.startsWith("https://"),
      `${label} must use http:// or https://`,
    )
    // A trailing slash silently breaks WebAuthn origin comparison, which is an
    // exact string match — normalize instead of letting it fail at ceremony time.
    .transform((value) => value.replace(/\/+$/, ""));

const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),

    /** Public origin the app is served at; also the session cookie origin. */
    APP_URL: httpUrl("APP_URL"),

    /** Session/cookie signing secret. 32-byte base64 from `openssl rand -base64 32`. */
    AUTH_SECRET: nonEmpty("AUTH_SECRET").pipe(
      z.string().min(32, "AUTH_SECRET must be at least 32 characters"),
    ),

    /**
     * The PRECEDING `AUTH_SECRET`, kept only across a rotation.
     *
     * Time-budget preparation proofs are signed with `AUTH_SECRET` and may be
     * verified days later, when a workout performed offline finally syncs. Set
     * this to the old value before changing `AUTH_SECRET` and keep it until
     * every device has refreshed and drained; the verifier then tries current
     * then previous, under the preparation domain only. It authenticates no
     * user, opens no session and cannot confirm a workout recovery.
     */
    WORKOUT_PREPARATION_PREVIOUS_KEY: z
      .string()
      .trim()
      .min(32, "WORKOUT_PREPARATION_PREVIOUS_KEY must be at least 32 characters")
      .optional(),

    /**
     * WebAuthn Relying Party ID — the bare domain, no scheme, no port.
     * TRUENAS_DEPLOYMENT.md: changing this after passkeys exist breaks them.
     */
    PASSKEY_RP_ID: nonEmpty("PASSKEY_RP_ID").pipe(
      z
        .string()
        .regex(
          /^[a-z0-9.-]+$/i,
          "PASSKEY_RP_ID must be a bare domain (no scheme, no port, no path)",
        ),
    ),
    PASSKEY_RP_NAME: nonEmpty("PASSKEY_RP_NAME").default("CycleFit"),
    /** Exact origin passkey ceremonies must match: scheme + host (+ port). */
    PASSKEY_ORIGIN: httpUrl("PASSKEY_ORIGIN"),

    /**
     * How many reverse proxies in front of the app append to
     * `X-Forwarded-For`. Drives which hop the rate limiter trusts as the
     * client address.
     *
     * An appending proxy (nginx `proxy_add_x_forwarded_for`, the default in
     * Nginx Proxy Manager, Traefik and Caddy) puts the address it saw at the
     * END of the header, after anything the caller sent. So with one proxy the
     * last hop is the real client and everything before it is caller-supplied;
     * with two, the real client is second from the end. Counting from the
     * right is what makes the value unspoofable — a caller can prepend hops
     * but cannot append them.
     *
     * `0` means nothing trusted is in front: the header is ignored entirely
     * and direct callers share one bucket, which is the safe reading when the
     * app is exposed without a proxy.
     */
    TRUSTED_PROXY_HOPS: z.coerce
      .number()
      .int("TRUSTED_PROXY_HOPS must be a whole number")
      .min(0, "TRUSTED_PROXY_HOPS cannot be negative")
      .max(10, "TRUSTED_PROXY_HOPS above 10 is a configuration mistake")
      .default(1),

    /**
     * Whether the rate limiter believes `CF-Connecting-IP` as the client
     * address. Cloudflare overwrites that header, so behind a Cloudflare Tunnel
     * it is the real client; but anyone who reaches the app without going
     * through Cloudflare can send it too. Off (the default), the limiter uses
     * the `X-Forwarded-For` hop chosen by `TRUSTED_PROXY_HOPS`, which behind
     * the tunnel is the same address Cloudflare appended.
     *
     * This chooses which header to believe; it does not stop a direct caller,
     * who can forge `X-Forwarded-For` or `X-Real-IP` instead. Binding the port
     * to the address only the tunnel uses is what does that.
     */
    TRUST_CF_CONNECTING_IP: booleanish.default(false),

    /**
     * Optional shared secret for the empty-instance window. Unset (the default)
     * leaves first-user registration open, as it always was. Set, whoever
     * registers while the instance has no users must present it, typed into the
     * invite field, so a freshly published origin cannot be claimed by whoever
     * reaches it first. It plays no part once any user exists. The 200 ceiling
     * is the invite field's own.
     */
    SETUP_TOKEN: z
      .string()
      .trim()
      .min(16, "SETUP_TOKEN must be at least 16 characters")
      .max(200, "SETUP_TOKEN cannot exceed 200 characters")
      .optional(),

    /**
     * Optional bearer token for the reminder scheduler route
     * (`POST /api/internal/push/reminders`), which the host's cron job calls
     * from inside the container every few minutes. Unset (the default), the
     * route answers 404 and workout reminders are sent only when Today is
     * opened. Read per request, never at module load.
     */
    CRON_SECRET: z
      .string()
      .trim()
      .min(32, "CRON_SECRET must be at least 32 characters")
      .optional(),

    /**
     * Extra origins allowed to send state-changing requests, comma separated.
     *
     * A write must come from `APP_URL`'s own origin; anything else, including a
     * LAN address that reaches the same container, is refused with a 403. List
     * the extra origin here — `http://192.168.1.10:3000`, say — to use the app
     * through it. Each entry is a bare origin, no path. Unset means `APP_URL`
     * only, which is what a deployment behind one public hostname wants.
     */
    ALLOWED_ORIGINS: z
      .string()
      .trim()
      .transform((value) =>
        value
          .split(",")
          .map((entry) => entry.trim().replace(/\/+$/, ""))
          .filter((entry) => entry.length > 0),
      )
      .pipe(
        z.array(
          z.string().refine((entry) => {
            try {
              const parsed = new URL(entry);
              return (
                (parsed.protocol === "http:" || parsed.protocol === "https:") &&
                parsed.origin === entry
              );
            } catch {
              return false;
            }
          }, "ALLOWED_ORIGINS entries must be bare http(s) origins such as https://app.example.com"),
        ),
      )
      .default([]),

    /**
     * Per-user ceilings on calls that reach a model, counted separately for
     * planning, the coach and inspiration analysis. Generous on purpose: they
     * exist to stop a runaway client or a stolen session from running up the
     * gateway bill, not to ration normal use. Counted in memory, so a restart
     * resets them.
     */
    AI_USER_HOURLY_LIMIT: z.coerce
      .number()
      .int("AI_USER_HOURLY_LIMIT must be a whole number")
      .min(1, "AI_USER_HOURLY_LIMIT must be at least 1")
      .max(100_000, "AI_USER_HOURLY_LIMIT cannot exceed 100000")
      .default(120),
    AI_USER_DAILY_LIMIT: z.coerce
      .number()
      .int("AI_USER_DAILY_LIMIT must be a whole number")
      .min(1, "AI_USER_DAILY_LIMIT must be at least 1")
      .max(1_000_000, "AI_USER_DAILY_LIMIT cannot exceed 1000000")
      .default(600),

    DATABASE_URL: nonEmpty("DATABASE_URL").pipe(
      z.string().regex(/^postgres(ql)?:\/\//, "DATABASE_URL must be a postgres:// URL"),
    ),

    /**
     * Server-side ceilings on every pooled connection, so a hung statement or a
     * transaction abandoned mid-way cannot hold a connection and its row locks
     * forever. A lock wait counts as statement time, so a request queued behind
     * another user's long write fails with an error instead of hanging. No AI
     * call runs inside a transaction, so the idle-in-transaction ceiling never
     * cuts a model wait.
     */
    DB_STATEMENT_TIMEOUT_MS: z.coerce
      .number()
      .int("DB_STATEMENT_TIMEOUT_MS must be a whole number")
      .min(1_000, "DB_STATEMENT_TIMEOUT_MS must be at least 1000")
      .max(600_000, "DB_STATEMENT_TIMEOUT_MS cannot exceed 600000")
      .default(30_000),
    DB_IDLE_IN_TRANSACTION_TIMEOUT_MS: z.coerce
      .number()
      .int("DB_IDLE_IN_TRANSACTION_TIMEOUT_MS must be a whole number")
      .min(1_000, "DB_IDLE_IN_TRANSACTION_TIMEOUT_MS must be at least 1000")
      .max(600_000, "DB_IDLE_IN_TRANSACTION_TIMEOUT_MS cannot exceed 600000")
      .default(60_000),

    /**
     * AI boundary (AI_ARCHITECTURE.md). When ENABLE_AI is false there is no
     * gateway at all and the OmniRouter settings are never read, so they stay
     * optional — a CI run or an AI-less deploy must not need a real endpoint.
     */
    ENABLE_AI: booleanish.default(false),
    AI_GATEWAY_BASE_URL: httpUrl("AI_GATEWAY_BASE_URL").optional(),
    AI_GATEWAY_API_KEY: z.string().trim().min(1).optional(),

    /** Logical model ROLES resolved by OmniRouter — never provider model strings. */
    AI_PLANNER_MODEL: z.string().trim().min(1).optional(),
    AI_VIDEO_MODEL: z.string().trim().min(1).optional(),
    AI_FAST_MODEL: z.string().trim().min(1).optional(),
    AI_EMBEDDING_MODEL: z.string().trim().min(1).optional(),

    /**
     * How hard the planner role thinks before it writes, sent as
     * `reasoning_effort`. Unset sends nothing and leaves the provider's default.
     * Most of a plan's time is the writing, so this trims rather than halves it:
     * one measured Opus run took 105 s by default and 90 s at `low`.
     */
    AI_PLANNER_REASONING_EFFORT: z.enum(["low", "medium", "high"]).optional(),

    /**
     * How many tokens of input one coach turn may carry, counted at the rate in
     * `@/lib/coach/input-budget`. Unset keeps that module's default. A lever for
     * the operator, not a setting to reach for: the default (128 kB, about
     * 43.7k tokens) fits a personal trainer's second cycle on its first day and
     * the longest first plan, and a turn over the budget is
     * refused rather than truncated. The floor is the fixed part of the prompt
     * (rules, schema, repair reserve) with room for a plan; the ceiling is well
     * inside the window the fast role has.
     */
    COACH_INPUT_TOKEN_BUDGET: z.coerce
      .number()
      .int("COACH_INPUT_TOKEN_BUDGET must be a whole number")
      .min(8_000, "COACH_INPUT_TOKEN_BUDGET must be at least 8000")
      .max(100_000, "COACH_INPUT_TOKEN_BUDGET cannot exceed 100000")
      .optional(),

    /**
     * Embeddings are a SEPARATE boundary from the OmniRouter one above, and a
     * separate switch, because they are a different workload: local, high
     * volume, no reasoning, and needed in Phase 2 while the planner/video/fast
     * roles wait for Phase 5. See docs/DECISIONS/0007.
     *
     * ENABLE_AI stays false while this is true — `getAiGateway()` still
     * resolves to nothing for everything else.
     */
    ENABLE_EMBEDDINGS: booleanish.default(false),
    AI_EMBEDDING_BASE_URL: httpUrl("AI_EMBEDDING_BASE_URL").optional(),
    /** Tried only when the primary is unreachable. */
    AI_EMBEDDING_FALLBACK_BASE_URL: httpUrl(
      "AI_EMBEDDING_FALLBACK_BASE_URL",
    ).optional(),
    /** Optional: a self-hosted endpoint on a trusted network may need no key. */
    AI_EMBEDDING_API_KEY: z.string().trim().min(1).optional(),
    /** Deadline applied independently to the primary and fallback endpoints. */
    AI_EMBEDDING_TIMEOUT_MS: z.coerce
      .number()
      .int("AI_EMBEDDING_TIMEOUT_MS must be a whole number")
      .min(100, "AI_EMBEDDING_TIMEOUT_MS must be at least 100")
      .max(300_000, "AI_EMBEDDING_TIMEOUT_MS cannot exceed 300000")
      .default(30_000),

    /**
     * Web Push (docs/PWA.md). Off by default and the app is whole without it:
     * with the flag false the notification settings are hidden and nothing
     * reads the VAPID pair, so a deploy that never wants push needs no keys.
     *
     * The public key is deliberately not a `NEXT_PUBLIC_` variable — it is
     * served by an endpoint instead, so rotating the pair is a restart rather
     * than a rebuild of the client bundle.
     */
    ENABLE_PUSH: booleanish.default(false),
    VAPID_PUBLIC_KEY: z.string().trim().min(1).optional(),
    VAPID_PRIVATE_KEY: z.string().trim().min(1).optional(),
    /** `mailto:` or an https URL the push service can reach a human at. */
    VAPID_SUBJECT: z.string().trim().min(1).optional(),

    DEFAULT_TIMEZONE: nonEmpty("DEFAULT_TIMEZONE").default("America/Chicago"),

    /** In-container path media is written to — an app path, not a host path. */
    MEDIA_STORAGE_PATH: nonEmpty("MEDIA_STORAGE_PATH").default("/app/data/media"),

    /** Injected by the Docker build; also the service worker precache revision. */
    GIT_SHA: z.string().trim().min(1).default("dev"),
  })
  .superRefine((env, ctx) => {
    const appUrl = new URL(env.APP_URL);
    const passkeyOrigin = new URL(env.PASSKEY_ORIGIN);

    for (const [key, value, parsed] of [
      ["APP_URL", env.APP_URL, appUrl],
      ["PASSKEY_ORIGIN", env.PASSKEY_ORIGIN, passkeyOrigin],
    ] as const) {
      if (parsed.origin !== value) {
        ctx.addIssue({
          code: "custom",
          path: [key],
          message: `${key} must be an origin only (scheme, host, and optional port)`,
        });
      }

      const isLocalDevelopment =
        parsed.protocol === "http:" && parsed.hostname === "localhost";
      if (parsed.protocol !== "https:" && !isLocalDevelopment) {
        ctx.addIssue({
          code: "custom",
          path: [key],
          message: `${key} must use HTTPS except on localhost`,
        });
      }
    }

    if (appUrl.origin !== passkeyOrigin.origin) {
      ctx.addIssue({
        code: "custom",
        path: ["PASSKEY_ORIGIN"],
        message: "PASSKEY_ORIGIN must match APP_URL",
      });
    }

    if (isIP(env.PASSKEY_RP_ID) !== 0) {
      ctx.addIssue({
        code: "custom",
        path: ["PASSKEY_RP_ID"],
        message: "PASSKEY_RP_ID must be a domain name, not an IP address",
      });
    } else if (
      passkeyOrigin.hostname.toLowerCase() !== env.PASSKEY_RP_ID.toLowerCase()
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["PASSKEY_RP_ID"],
        message: "PASSKEY_RP_ID must match the PASSKEY_ORIGIN hostname",
      });
    }

    if (env.ENABLE_EMBEDDINGS) {
      // Semantic search is the only feature behind this flag, and it cannot
      // work without somewhere to send text and a model name to ask for.
      for (const key of ["AI_EMBEDDING_BASE_URL", "AI_EMBEDDING_MODEL"] as const) {
        if (!env[key]) {
          ctx.addIssue({
            code: "custom",
            path: [key],
            message: `${key} is required when ENABLE_EMBEDDINGS=true`,
          });
        }
      }
    }

    if (env.ENABLE_PUSH) {
      // A push send is signed with the VAPID pair and identified by the
      // subject; without all three the browser's push service rejects every
      // message, which would surface as notifications that silently never
      // arrive rather than as a boot failure.
      for (const key of [
        "VAPID_PUBLIC_KEY",
        "VAPID_PRIVATE_KEY",
        "VAPID_SUBJECT",
      ] as const) {
        if (!env[key]) {
          ctx.addIssue({
            code: "custom",
            path: [key],
            message: `${key} is required when ENABLE_PUSH=true`,
          });
        }
      }
    }

    if (!env.ENABLE_AI) return;

    // With AI on, a missing endpoint is a boot-time misconfiguration rather
    // than a runtime surprise on the first plan generation.
    const required = [
      "AI_GATEWAY_BASE_URL",
      "AI_GATEWAY_API_KEY",
      "AI_PLANNER_MODEL",
      "AI_VIDEO_MODEL",
      "AI_FAST_MODEL",
      "AI_EMBEDDING_MODEL",
    ] as const;

    for (const key of required) {
      if (!env[key]) {
        ctx.addIssue({
          code: "custom",
          path: [key],
          message: `${key} is required when ENABLE_AI=true`,
        });
      }
    }
  });

export type Env = z.infer<typeof envSchema>;

/**
 * `next build` imports every route module to collect page data, which reaches
 * this module and would demand a full, valid environment at image-build time.
 * Baking real secrets into a Docker layer to satisfy a compile step is exactly
 * what should not happen, so the build phase gets placeholders instead.
 *
 * This does not weaken the boot guarantee: the server process starts outside
 * this phase and re-runs the real validation, so a misconfigured deploy still
 * fails immediately and loudly. Only compilation is exempt.
 */
const BUILD_PHASE_PLACEHOLDERS = {
  APP_URL: "http://localhost:3000",
  AUTH_SECRET: "build-phase-placeholder-not-a-real-secret",
  PASSKEY_RP_ID: "localhost",
  PASSKEY_ORIGIN: "http://localhost:3000",
  DATABASE_URL: "postgres://build:build@localhost:5432/build",
} as const;

/**
 * Drops variables that are present but empty.
 *
 * docker-compose interpolation writes `FOO: ${FOO:-}` as an empty string rather
 * than leaving the variable unset, so every optional variable arrives as `""`.
 * Zod's `.optional()` only accepts `undefined`, so without this an AI-less
 * deploy fails its boot complaining that AI_GATEWAY_BASE_URL is not a URL —
 * which was the observed failure the first time this stack came up under
 * compose.
 *
 * Required variables that arrive empty are reported as missing, which is both
 * true and a clearer message than a format complaint.
 */
function withoutEmptyValues(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  // Copy-then-delete rather than build-up: Next augments ProcessEnv so that
  // NODE_ENV is a required property, and an empty object literal does not
  // satisfy that type.
  const result: Record<string, string | undefined> = { ...source };

  for (const [key, value] of Object.entries(result)) {
    if (typeof value === "string" && value.trim() === "") delete result[key];
  }

  return result as NodeJS.ProcessEnv;
}

function loadEnv(): Env {
  const isBuildPhase = process.env.NEXT_PHASE === "phase-production-build";
  const provided = withoutEmptyValues(process.env);

  const source: NodeJS.ProcessEnv = isBuildPhase
    ? { ...BUILD_PHASE_PLACEHOLDERS, ...provided }
    : provided;

  const parsed = envSchema.safeParse(source);

  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `  - ${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("\n");

    // Values are deliberately never echoed — several of these are secrets.
    throw new Error(
      `Invalid environment configuration:\n${details}\n\n` +
        `See .env.example and docs/TRUENAS_DEPLOYMENT.md "Environment reference".`,
    );
  }

  return parsed.data;
}

export const env: Env = loadEnv();

/** True once the deployment is a real HTTPS origin — gates `Secure` cookies. */
export const isSecureOrigin = env.APP_URL.startsWith("https://");
