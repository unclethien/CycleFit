import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import {
  bodyweightEntries,
  movementRestrictions,
  userEquipment,
  userProfiles,
  users,
} from "@/server/db/schema";
import { DEFAULT_COACH_PREFERENCES } from "@/lib/coach/preferences";
import { env } from "@/server/env";
import { apiError } from "@/server/http/request";
import type { OnboardingInput } from "@/lib/onboarding/profile";
import { saveOnboarding } from "@/server/repositories/profile";
import { loadPlanningContext } from "@/server/services/planning-context";
import { resetCatalog, seedCatalog } from "../fixtures/exercise-catalog";

/**
 * Onboarding at the HTTP boundary, against real Postgres.
 *
 * The three writes are one answer to one question, so most of what is worth
 * proving here is about atomicity and replacement semantics rather than about
 * any single column: that a rejected submission leaves nothing behind, that
 * re-submitting edits rather than accumulates, and that an unchecked equipment
 * box actually removes the row. Only the auth guard is mocked.
 */

const signedInUser = { id: "", displayName: "Lifter", isAdmin: false };
let authenticated = true;

vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: () =>
    Promise.resolve(
      authenticated
        ? { ok: true, user: signedInUser }
        : { ok: false, response: apiError("unauthorized", "Sign in required.") },
    ),
}));

const { GET, PUT } = await import("@/app/api/onboarding/route");
const { GET: STATUS } = await import("@/app/api/onboarding/status/route");

function put(body: unknown): Request {
  return new Request("http://localhost/api/onboarding", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function validInput(overrides: Partial<OnboardingInput> = {}): OnboardingInput {
  return {
    unitSystem: "imperial",
    effortScale: "rir",
    primaryGoal: "Get stronger without wrecking my shoulder",
    trainingExperience: "intermediate",
    heightCm: 178,
    bodyweightKg: 82.5,
    noveltyPreference: "balanced",
    availableDays: [1, 3, 5],
    maxWorkoutMinutes: 60,
    equipmentSlugs: ["barbell", "dumbbell"],
    restrictions: [
      { description: "No overhead pressing", movementPatternSlug: "vertical-pull" },
      { description: "No deep knee flexion" },
    ],
    ...overrides,
  };
}

async function storedZone(): Promise<string | undefined> {
  const [row] = await db
    .select({ timezone: userProfiles.timezone })
    .from(userProfiles)
    .where(eq(userProfiles.userId, signedInUser.id));
  return row?.timezone;
}

async function storedHeightCm(userId: string): Promise<number | null | undefined> {
  const [row] = await db
    .select({ heightCm: userProfiles.heightCm })
    .from(userProfiles)
    .where(eq(userProfiles.userId, userId));
  return row?.heightCm;
}

async function storedWeighIns(userId: string) {
  return db
    .select({
      measuredOn: bodyweightEntries.measuredOn,
      weightKg: bodyweightEntries.weightKg,
    })
    .from(bodyweightEntries)
    .where(eq(bodyweightEntries.userId, userId))
    .orderBy(bodyweightEntries.measuredOn);
}

async function storedRestrictions(userId: string) {
  return db
    .select({
      description: movementRestrictions.description,
      movementPatternId: movementRestrictions.movementPatternId,
      active: movementRestrictions.active,
    })
    .from(movementRestrictions)
    .where(eq(movementRestrictions.userId, userId))
    .orderBy(movementRestrictions.createdAt, movementRestrictions.id);
}

beforeEach(async () => {
  await db.delete(users);
  await resetCatalog();
  await seedCatalog();

  authenticated = true;
  signedInUser.id = uuidv7();

  await db.insert(users).values({
    id: signedInUser.id,
    username: "onboarding-route-1",
    displayName: "Lifter",
    isAdmin: false,
  });
  // Registration creates this row (src/server/auth/webauthn.ts); the tests
  // insert users directly, so they have to create it too or every save would
  // update zero rows and pass for the wrong reason.
  await db.insert(userProfiles).values({ userId: signedInUser.id });
});

afterAll(async () => {
  await pool.end();
});

describe("GET /api/onboarding", () => {
  it("reports a registered user as not yet onboarded", async () => {
    const body = await (await GET()).json();

    expect(body.state.onboardedAt).toBeNull();
    expect(body.state.workoutsPerWeek).toBeNull();
    expect(body.state.equipmentSlugs).toEqual([]);
    expect(body.state.restrictions).toEqual([]);
  });

  it("returns the catalogs the form renders from", async () => {
    const body = await (await GET()).json();

    expect(body.equipment.map((row: { slug: string }) => row.slug)).toEqual(
      expect.arrayContaining(["barbell", "dumbbell", "bodyweight"]),
    );
    // The picker groups by bucket, so the read has to carry it.
    expect(body.equipment).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ slug: "barbell", category: "commercial-gym" }),
        expect.objectContaining({ slug: "bodyweight", category: "bodyweight" }),
      ]),
    );
    expect(body.movementPatterns.map((row: { slug: string }) => row.slug)).toEqual(
      expect.arrayContaining(["horizontal-push", "vertical-pull", "squat"]),
    );
  });

  it("refuses an anonymous caller", async () => {
    authenticated = false;
    expect((await GET()).status).toBe(401);
  });
});

describe("GET /api/onboarding/status", () => {
  /**
   * `/today` asks this on every open, and it is where the coach entry point
   * gets both facts it cannot guess: the name the user chose, and whether this
   * deployment has a model behind the coach at all.
   */
  it("carries the saved coach name and whether the coach exists here", async () => {
    await db
      .update(userProfiles)
      .set({ coachName: "Rina" })
      .where(eq(userProfiles.userId, signedInUser.id));

    const body = await (
      await STATUS(new Request("http://localhost/api/onboarding/status"))
    ).json();

    expect(body.onboarded).toBe(false);
    expect(body.unitSystem).toBe("imperial");
    expect(body.coachName).toBe("Rina");
    expect(body.aiEnabled).toBe(env.ENABLE_AI);
  });

  it("falls back to the default name for a user with no profile row", async () => {
    await db.delete(userProfiles).where(eq(userProfiles.userId, signedInUser.id));

    const body = await (
      await STATUS(new Request("http://localhost/api/onboarding/status"))
    ).json();

    expect(body.coachName).toBe(DEFAULT_COACH_PREFERENCES.coachName);
  });

  it("refuses an anonymous caller", async () => {
    authenticated = false;
    expect(
      (await STATUS(new Request("http://localhost/api/onboarding/status"))).status,
    ).toBe(401);
  });
});

describe("PUT /api/onboarding", () => {
  it("keeps the stored effort scale when the answer omits it", async () => {
    const { effortScale: _scale, ...withoutScale } = validInput();
    const response = await PUT(put(withoutScale));
    expect(response.status).toBe(200);

    const [profile] = await db
      .select({ effortScale: userProfiles.effortScale })
      .from(userProfiles)
      .where(eq(userProfiles.userId, signedInUser.id));
    // The column's registration default: nothing asks for it any more.
    expect(profile?.effortScale).toBe("rir");
  });

  it("writes the profile, the equipment and the restrictions together", async () => {
    const response = await PUT(put(validInput()));
    expect(response.status).toBe(200);

    const [profile] = await db
      .select()
      .from(userProfiles)
      .where(eq(userProfiles.userId, signedInUser.id));

    expect(profile?.onboardedAt).toBeInstanceOf(Date);
    expect(profile?.unitSystem).toBe("imperial");
    expect(profile?.effortScale).toBe("rir");
    expect(profile?.trainingExperience).toBe("intermediate");
    expect(profile?.availableDays).toEqual([1, 3, 5]);
    expect(profile?.workoutsPerWeek).toBeNull();
    expect(profile?.maxWorkoutMinutes).toBe(60);

    const equipmentRows = await db
      .select()
      .from(userEquipment)
      .where(eq(userEquipment.userId, signedInUser.id));
    expect(equipmentRows).toHaveLength(2);

    const restrictions = await storedRestrictions(signedInUser.id);
    expect(restrictions).toHaveLength(2);
    expect(restrictions[0]?.movementPatternId).not.toBeNull();
    // A restriction the user could not map to a pattern is still recorded.
    expect(restrictions[1]?.movementPatternId).toBeNull();
  });

  it("keeps the registration zone when the client sends none", async () => {
    // An older form, or a device that will not report its zone. Onboarding must
    // still succeed — the field is optional precisely so it cannot block it.
    expect((await PUT(put(validInput()))).status).toBe(200);
    expect(await storedZone()).toBe(env.DEFAULT_TIMEZONE);
  });

  it("stores the device zone when the client sends one", async () => {
    const response = await PUT(put(validInput({ timezone: "Asia/Tokyo" })));

    expect(response.status).toBe(200);
    // The column every "what is today" decision reads: the snapshot, the
    // planner, the rest-day rotation and the coach's context.
    expect(await storedZone()).toBe("Asia/Tokyo");
  });

  it("rejects a zone the planner could not do date math with, without onboarding", async () => {
    const response = await PUT(put(validInput({ timezone: "Mars/Olympus_Mons" })));

    expect(response.status).toBe(400);
    const [profile] = await db
      .select({
        timezone: userProfiles.timezone,
        onboardedAt: userProfiles.onboardedAt,
      })
      .from(userProfiles)
      .where(eq(userProfiles.userId, signedInUser.id));
    expect(profile?.timezone).toBe(env.DEFAULT_TIMEZONE);
    expect(profile?.onboardedAt).toBeNull();
  });

  it("replaces equipment as a set, so unchecking removes the row", async () => {
    await PUT(put(validInput()));
    await PUT(put(validInput({ equipmentSlugs: ["dumbbell"] })));

    const body = await (await GET()).json();
    expect(body.state.equipmentSlugs).toEqual(["dumbbell"]);
  });

  it("deactivates the previous restrictions rather than deleting them", async () => {
    await PUT(put(validInput()));
    await PUT(
      put(validInput({ restrictions: [{ description: "Shoulder is fine now" }] })),
    );

    const all = await storedRestrictions(signedInUser.id);
    // The two originals survive as history; only the new one is active.
    expect(all).toHaveLength(3);
    expect(all.filter((row) => row.active)).toHaveLength(1);

    const body = await (await GET()).json();
    expect(body.state.restrictions).toEqual([
      { description: "Shoulder is fine now", movementPatternSlug: null },
    ]);
  });

  it("re-submitting updates the same profile row rather than adding one", async () => {
    await PUT(put(validInput()));
    await PUT(put(validInput({ unitSystem: "metric", maxWorkoutMinutes: 45 })));

    const rows = await db
      .select()
      .from(userProfiles)
      .where(eq(userProfiles.userId, signedInUser.id));

    expect(rows).toHaveLength(1);
    expect(rows[0]?.unitSystem).toBe("metric");
    expect(rows[0]?.maxWorkoutMinutes).toBe(45);
  });

  it("sorts and de-duplicates the available days", async () => {
    await PUT(put(validInput({ availableDays: [5, 1, 5, 3] })));

    const [profile] = await db
      .select({ availableDays: userProfiles.availableDays })
      .from(userProfiles)
      .where(eq(userProfiles.userId, signedInUser.id));

    expect(profile?.availableDays).toEqual([1, 3, 5]);
  });

  it("stores and returns the explicit weekly count independently of availability", async () => {
    const response = await PUT(
      put(validInput({ availableDays: [5, 1, 3, 1], workoutsPerWeek: 2 })),
    );
    expect(response.status).toBe(200);
    const body = await (await GET()).json();
    expect(body.state.availableDays).toEqual([1, 3, 5]);
    expect(body.state.workoutsPerWeek).toBe(2);
  });

  it("preserves the stored count when an older onboarding client omits it", async () => {
    expect((await PUT(put(validInput({ workoutsPerWeek: 2 })))).status).toBe(200);
    expect((await PUT(put(validInput({ availableDays: [0, 2, 4, 6] })))).status).toBe(
      200,
    );
    const body = await (await GET()).json();
    expect(body.state.availableDays).toEqual([0, 2, 4, 6]);
    expect(body.state.workoutsPerWeek).toBe(2);
  });

  it("atomically rejects legacy availability changes that invalidate the stored count", async () => {
    expect((await PUT(put(validInput({ workoutsPerWeek: 3 })))).status).toBe(200);
    const before = (await (await GET()).json()).state;
    const restrictions = await storedRestrictions(signedInUser.id);
    const response = await PUT(
      put(
        validInput({
          availableDays: [1, 5],
          primaryGoal: "Changed goal",
          equipmentSlugs: [],
          restrictions: [],
        }),
      ),
    );
    expect(response.status).toBe(400);
    expect((await (await GET()).json()).state).toEqual(before);
    expect(await storedRestrictions(signedInUser.id)).toEqual(restrictions);
  });

  it("clears an explicit count to the legacy schedule when null is submitted", async () => {
    expect((await PUT(put(validInput({ workoutsPerWeek: 3 })))).status).toBe(200);
    expect(
      (await PUT(put(validInput({ availableDays: [1, 5], workoutsPerWeek: null }))))
        .status,
    ).toBe(200);
    const body = await (await GET()).json();
    expect(body.state.availableDays).toEqual([1, 5]);
    expect(body.state.workoutsPerWeek).toBeNull();
  });

  it("rejects a count exceeding distinct availability without onboarding the user", async () => {
    expect(
      (await PUT(put(validInput({ availableDays: [1, 3, 1, 3], workoutsPerWeek: 3 }))))
        .status,
    ).toBe(400);
    const body = await (await GET()).json();
    expect(body.state.onboardedAt).toBeNull();
    expect(body.state.workoutsPerWeek).toBeNull();
    expect(body.state.equipmentSlugs).toEqual([]);
    expect(await storedRestrictions(signedInUser.id)).toEqual([]);
  });

  it("rejects a payload the form would have refused, without writing", async () => {
    const response = await PUT(put(validInput({ availableDays: [2] })));

    expect(response.status).toBe(400);

    const [profile] = await db
      .select({ onboardedAt: userProfiles.onboardedAt })
      .from(userProfiles)
      .where(eq(userProfiles.userId, signedInUser.id));
    expect(profile?.onboardedAt).toBeNull();
  });

  it("refuses the whole submission when an equipment slug is unknown", async () => {
    const response = await PUT(
      put(validInput({ equipmentSlugs: ["barbell", "trebuchet"] })),
    );

    expect(response.status).toBe(400);
    expect((await response.json()).error.details).toEqual(["trebuchet"]);

    // The profile write and the equipment write share a transaction, so a
    // rejected slug must leave the user exactly as un-onboarded as before.
    const [profile] = await db
      .select({ onboardedAt: userProfiles.onboardedAt })
      .from(userProfiles)
      .where(eq(userProfiles.userId, signedInUser.id));
    expect(profile?.onboardedAt).toBeNull();

    const equipmentRows = await db
      .select()
      .from(userEquipment)
      .where(eq(userEquipment.userId, signedInUser.id));
    expect(equipmentRows).toEqual([]);
  });

  it("refuses an unknown movement-pattern slug the same way", async () => {
    const response = await PUT(
      put(
        validInput({
          restrictions: [{ description: "No lunges", movementPatternSlug: "lunge" }],
        }),
      ),
    );

    expect(response.status).toBe(400);
    expect(await storedRestrictions(signedInUser.id)).toEqual([]);
  });

  it("names the equipment slug when both slug kinds are unknown", async () => {
    // Equipment is validated before movement patterns, so a submission wrong
    // in both places reports the equipment slug — pinned so the shared
    // equipment writer cannot quietly reorder the checks.
    const response = await PUT(
      put(
        validInput({
          equipmentSlugs: ["barbell", "trebuchet"],
          restrictions: [{ description: "No lunges", movementPatternSlug: "lunge" }],
        }),
      ),
    );

    expect(response.status).toBe(400);
    expect((await response.json()).error.details).toEqual(["trebuchet"]);
  });

  it("keeps one user's onboarding out of another's", async () => {
    const otherId = uuidv7();
    await db.insert(users).values({
      id: otherId,
      username: "onboarding-route-2",
      displayName: "Someone else",
    });
    await db.insert(userProfiles).values({ userId: otherId });

    await PUT(put(validInput()));

    const theirEquipment = await db
      .select()
      .from(userEquipment)
      .where(eq(userEquipment.userId, otherId));
    expect(theirEquipment).toEqual([]);

    const [theirProfile] = await db
      .select({ onboardedAt: userProfiles.onboardedAt })
      .from(userProfiles)
      .where(eq(userProfiles.userId, otherId));
    expect(theirProfile?.onboardedAt).toBeNull();
  });

  it("leaves another user's active restrictions alone when this one saves", async () => {
    const otherId = uuidv7();
    await db.insert(users).values({
      id: otherId,
      username: "onboarding-route-3",
      displayName: "Someone else",
    });
    await db.insert(userProfiles).values({ userId: otherId });
    await db
      .insert(movementRestrictions)
      .values({ userId: otherId, description: "Theirs" });

    await PUT(put(validInput()));

    const stillActive = await db
      .select()
      .from(movementRestrictions)
      .where(
        and(
          eq(movementRestrictions.userId, otherId),
          eq(movementRestrictions.active, true),
        ),
      );
    expect(stillActive).toHaveLength(1);
  });

  it("writes the height and today's weigh-in from one submission", async () => {
    const response = await PUT(
      put(validInput({ heightCm: 178, bodyweightKg: 82.5, timezone: "Europe/Berlin" })),
    );
    expect(response.status).toBe(200);

    expect(await storedHeightCm(signedInUser.id)).toBe(178);

    const entries = await storedWeighIns(signedInUser.id);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.weightKg).toBe("82.50");
    expect(entries[0]?.measuredOn).toBe(
      new Intl.DateTimeFormat("en-CA", {
        timeZone: "Europe/Berlin",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date()),
    );
  });

  it("replaces today's weigh-in on a re-submission rather than adding one", async () => {
    await PUT(put(validInput({ bodyweightKg: 82.5 })));
    await PUT(put(validInput({ bodyweightKg: 81 })));

    // The upsert the check-in applier uses, for the reason onboarding is a PUT:
    // submitting twice in a day is one reading, corrected.
    const entries = await storedWeighIns(signedInUser.id);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.weightKg).toBe("81.00");
  });

  it("keeps the cardio toggle when a submission does not mention it", async () => {
    expect(
      (await PUT(put(validInput({ maxWorkoutMinutes: 90, includeCardio: true }))))
        .status,
    ).toBe(200);
    const { includeCardio: _cardio, ...without } = validInput({
      maxWorkoutMinutes: 90,
    });
    expect((await PUT(put(without))).status).toBe(200);

    const [row] = await db
      .select({ includeCardio: userProfiles.includeCardio })
      .from(userProfiles)
      .where(eq(userProfiles.userId, signedInUser.id));
    expect(row?.includeCardio).toBe(true);

    expect(
      (await PUT(put(validInput({ maxWorkoutMinutes: 90, includeCardio: false }))))
        .status,
    ).toBe(200);
    const [off] = await db
      .select({ includeCardio: userProfiles.includeCardio })
      .from(userProfiles)
      .where(eq(userProfiles.userId, signedInUser.id));
    expect(off?.includeCardio).toBe(false);
  });

  it("round-trips the rest preference, and keeps it when a submission does not mention it", async () => {
    expect((await (await GET()).json()).state.restPreference).toBe("standard");

    expect((await PUT(put(validInput({ restPreference: "long" })))).status).toBe(200);
    expect((await (await GET()).json()).state.restPreference).toBe("long");

    const { restPreference: _rest, ...without } = validInput();
    expect((await PUT(put(without))).status).toBe(200);
    expect((await (await GET()).json()).state.restPreference).toBe("long");

    expect((await PUT(put(validInput({ restPreference: "short" })))).status).toBe(200);
    expect((await (await GET()).json()).state.restPreference).toBe("short");
  });

  it("refuses a rest the planner does not know, without writing", async () => {
    await PUT(put(validInput({ restPreference: "long" })));

    const response = await PUT(
      put({ ...validInput(), restPreference: "never" } as unknown as OnboardingInput),
    );

    expect(response.status).toBe(400);
    expect((await (await GET()).json()).state.restPreference).toBe("long");
  });

  it("defaults a profile that never chose a rest to the standard one, and checks the column", async () => {
    // The registration row was written without the column: the default is the
    // rest every plan wrote before there was a choice.
    const [row] = await db
      .select({ restPreference: userProfiles.restPreference })
      .from(userProfiles)
      .where(eq(userProfiles.userId, signedInUser.id));
    expect(row?.restPreference).toBe("standard");

    // The database is the last line for a writer that skips the validator.
    await expect(
      pool.query("update user_profiles set rest_preference = $1 where user_id = $2", [
        "never",
        signedInUser.id,
      ]),
    ).rejects.toThrow(/user_profiles_rest_preference_check/);
  });

  it("hands the planner the chosen rest", async () => {
    await PUT(put(validInput({ restPreference: "short" })));

    const planning = await loadPlanningContext(signedInUser.id);
    expect(planning?.profile.restPreference).toBe("short");
  });

  it("refuses a submission carrying neither, without writing", async () => {
    const { heightCm: _height, bodyweightKg: _weight, ...without } = validInput();

    expect((await PUT(put(without))).status).toBe(400);

    expect(await storedHeightCm(signedInUser.id)).toBeNull();
    expect(await storedWeighIns(signedInUser.id)).toEqual([]);
  });

  it("dates the weigh-in in the profile's zone, not the server's", async () => {
    const otherId = uuidv7();
    await db.insert(users).values({
      id: otherId,
      username: "onboarding-route-4",
      displayName: "Someone else",
    });
    await db.insert(userProfiles).values({ userId: otherId });

    await PUT(put(validInput({ bodyweightKg: 80, timezone: "Pacific/Kiritimati" })));
    const east = signedInUser.id;
    signedInUser.id = otherId;
    await PUT(put(validInput({ bodyweightKg: 80, timezone: "Pacific/Niue" })));

    // UTC+14 and UTC-11 are twenty-five hours apart, so their calendar dates
    // differ at every instant of the year. A writer using the server's zone or
    // UTC for both would give these two the same date.
    const [eastEntry] = await storedWeighIns(east);
    const [westEntry] = await storedWeighIns(otherId);
    expect(eastEntry?.measuredOn).toBeDefined();
    expect(westEntry?.measuredOn).toBeDefined();
    expect(eastEntry?.measuredOn).not.toBe(westEntry?.measuredOn);
  });

  it("refuses a height the column would not take, without writing", async () => {
    const response = await PUT(put(validInput({ heightCm: 300 })));

    expect(response.status).toBe(400);
    expect(await storedHeightCm(signedInUser.id)).toBeNull();
  });

  it("refuses a weight no person has, without writing", async () => {
    // The human bound, not the column's: numeric(5,2) would hold 3 kg happily.
    expect((await PUT(put(validInput({ bodyweightKg: 3 })))).status).toBe(400);
    expect((await PUT(put(validInput({ bodyweightKg: 900 })))).status).toBe(400);
    expect(await storedWeighIns(signedInUser.id)).toEqual([]);
  });

  it("refuses an anonymous caller", async () => {
    authenticated = false;
    expect((await PUT(put(validInput()))).status).toBe(401);
  });
});

describe("saveOnboarding atomicity", () => {
  it("rolls the profile back when a later write in the same save fails", async () => {
    // Called past the Route Handler on purpose. Every check the endpoint runs
    // happens before the first write, so nothing reaching it through HTTP can
    // fail halfway — and the transaction exists for the failures that are not
    // validation: a not-null violation, a lost connection, a constraint nobody
    // anticipated. A null description is the cheapest stand-in for those.
    const input = {
      ...validInput(),
      restrictions: [{ description: null as unknown as string }],
    };

    await expect(saveOnboarding(signedInUser.id, input as never)).rejects.toBeDefined();

    const [profile] = await db
      .select({ onboardedAt: userProfiles.onboardedAt })
      .from(userProfiles)
      .where(eq(userProfiles.userId, signedInUser.id));

    // The profile update and the equipment insert both ran before the failing
    // write. Without one transaction around them, this user would be onboarded
    // with restrictions they never got to record.
    expect(profile?.onboardedAt).toBeNull();

    expect(
      await db
        .select()
        .from(userEquipment)
        .where(eq(userEquipment.userId, signedInUser.id)),
    ).toEqual([]);
  });
});
