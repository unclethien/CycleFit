import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import {
  equipment,
  movementRestrictions,
  plannedExercises,
  trainingCycles,
  userEquipment,
  userProfiles,
  users,
  workoutDays,
  workoutSessions,
} from "@/server/db/schema";
import { apiError } from "@/server/http/request";
import { onboardingSchema } from "@/lib/onboarding/profile";
import type { PreferencesInput } from "@/lib/settings/preferences";
import { DEFAULT_COACH_PREFERENCES } from "@/lib/coach/preferences";
import { saveOnboarding } from "@/server/repositories/profile";
import { resetCatalog, seedCatalog } from "../fixtures/exercise-catalog";
import { seedPlan } from "../fixtures/workout-plan";

/**
 * Settings at the HTTP boundary, against real Postgres.
 *
 * What is worth proving: that one PUT replaces every value together, that
 * it touches nothing onboarding owns (the onboarded stamp, the goal, the
 * restrictions), that the rest bounds are enforced server-side, and that the
 * equipment writer it shares with onboarding refuses an unknown slug whole.
 * Only the auth guard is mocked.
 */

const signedInUser = { id: "", displayName: "Lifter", isAdmin: false };
let authenticated = true;
let catalog: Awaited<ReturnType<typeof seedCatalog>>;

vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: () =>
    Promise.resolve(
      authenticated
        ? { ok: true, user: signedInUser }
        : { ok: false, response: apiError("unauthorized", "Sign in required.") },
    ),
}));

const { GET, PUT } = await import("@/app/api/settings/preferences/route");

function put(body: unknown): Request {
  return new Request("http://localhost/api/settings/preferences", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function validInput(overrides: Partial<PreferencesInput> = {}): PreferencesInput {
  return {
    unitSystem: "metric",
    effortScale: "rpe",
    restTimerDefaultSeconds: 90,
    wakeLockEnabled: false,
    equipmentSlugs: ["dumbbell"],
    theme: "light",
    accent: "sky",
    ...overrides,
  };
}

/**
 * The profile columns `onboard()` leaves behind.
 *
 * A PUT that omits them echoes the body it was sent, while the read that
 * follows carries the preserved values — so the two are deliberately not the
 * same object in the assertions below.
 */
const ONBOARDED_PROFILE = {
  primaryGoal: "Get stronger",
  trainingExperience: "intermediate",
  timezone: "America/Chicago",
  // Onboarding asks for a height now, and a settings save leaves it alone.
  heightCm: 178,
};

/** The answers onboarding wrote, so a settings save has something to leave alone. */
async function onboard(): Promise<Date> {
  const { onboardedAt } = await saveOnboarding(
    signedInUser.id,
    onboardingSchema.parse({
      unitSystem: "imperial",
      effortScale: "rir",
      primaryGoal: "Get stronger",
      trainingExperience: "intermediate",
      heightCm: 178,
      bodyweightKg: 82.5,
      availableDays: [1, 3, 5],
      maxWorkoutMinutes: 60,
      equipmentSlugs: ["barbell", "dumbbell"],
      restrictions: [{ description: "No overhead pressing" }],
    }),
  );
  return onboardedAt;
}

async function storedProfile() {
  const [row] = await db
    .select({
      unitSystem: userProfiles.unitSystem,
      effortScale: userProfiles.effortScale,
      restTimerDefaultSeconds: userProfiles.restTimerDefaultSeconds,
      wakeLockEnabled: userProfiles.wakeLockEnabled,
      theme: userProfiles.theme,
      accent: userProfiles.accent,
      coachName: userProfiles.coachName,
      coachPersonality: userProfiles.coachPersonality,
      coachResponseLength: userProfiles.coachResponseLength,
      onboardedAt: userProfiles.onboardedAt,
      primaryGoal: userProfiles.primaryGoal,
      trainingExperience: userProfiles.trainingExperience,
      timezone: userProfiles.timezone,
      heightCm: userProfiles.heightCm,
      availableDays: userProfiles.availableDays,
      workoutsPerWeek: userProfiles.workoutsPerWeek,
    })
    .from(userProfiles)
    .where(eq(userProfiles.userId, signedInUser.id));
  return row;
}

async function storedEquipmentSlugs(): Promise<string[]> {
  const rows = await db
    .select({ slug: equipment.slug })
    .from(userEquipment)
    .innerJoin(equipment, eq(equipment.id, userEquipment.equipmentId))
    .where(eq(userEquipment.userId, signedInUser.id))
    .orderBy(equipment.slug);
  return rows.map((row) => row.slug);
}

beforeEach(async () => {
  await db.delete(users);
  await resetCatalog();
  catalog = await seedCatalog();

  authenticated = true;
  signedInUser.id = uuidv7();

  await db.insert(users).values({
    id: signedInUser.id,
    username: "preferences-route-1",
    displayName: "Lifter",
    isAdmin: false,
  });
  // Registration creates this row; the tests insert users directly, so they
  // create it too or every save would update zero rows and pass for the wrong
  // reason.
  await db.insert(userProfiles).values({ userId: signedInUser.id });
});

afterAll(async () => {
  await pool.end();
});

describe("GET /api/settings/preferences", () => {
  it("returns the registration defaults and the equipment catalog", async () => {
    const body = await (await GET()).json();

    expect(body.preferences).toEqual({
      ...DEFAULT_COACH_PREFERENCES,
      unitSystem: "imperial",
      effortScale: "rir",
      restTimerDefaultSeconds: 120,
      wakeLockEnabled: true,
      equipmentSlugs: [],
      theme: "dark",
      accent: "lime",
      availableDays: null,
      workoutsPerWeek: null,
      // Written at registration from `DEFAULT_TIMEZONE`. The goal and the
      // experience are absent rather than null: nothing has answered them, and
      // the form has nothing to seed from.
      timezone: "America/Chicago",
    });
    expect(body.equipment).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ slug: "barbell", category: "commercial-gym" }),
        expect.objectContaining({ slug: "bodyweight", category: "bodyweight" }),
      ]),
    );
  });

  it("refuses an anonymous caller", async () => {
    authenticated = false;
    expect((await GET()).status).toBe(401);
  });
});

describe("PUT /api/settings/preferences", () => {
  it("round-trips coach choices and preserves them through legacy settings and onboarding saves", async () => {
    await onboard();
    const coach = {
      coachName: "<b>River</b>",
      coachPersonality: "calm",
      coachResponseLength: "detailed",
    } as const;
    const response = await PUT(
      put(validInput({ ...coach, coachName: `  ${coach.coachName}  ` })),
    );
    expect(response.status).toBe(200);
    expect((await response.json()).preferences).toMatchObject(coach);
    expect(await storedProfile()).toMatchObject(coach);
    expect((await (await GET()).json()).preferences).toMatchObject(coach);

    // Existing clients know none of the coach keys; both writers share the lock.
    expect((await PUT(put(validInput({ theme: "dark" })))).status).toBe(200);
    await onboard();
    expect(await storedProfile()).toMatchObject(coach);
    expect((await (await GET()).json()).preferences).toMatchObject(coach);

    const partial = await PUT(put(validInput({ coachPersonality: "direct" })));
    expect(partial.status).toBe(200);
    expect((await partial.json()).preferences).toMatchObject({
      ...coach,
      coachPersonality: "direct",
    });
  });

  it("serializes a legacy onboarding writer with a coach preference update", async () => {
    await onboard();
    const coach = {
      coachName: "River",
      coachPersonality: "energetic",
      coachResponseLength: "detailed",
    } as const;
    const [response] = await Promise.all([PUT(put(validInput(coach))), onboard()]);
    expect(response.status).toBe(200);
    expect(await storedProfile()).toMatchObject(coach);
  });

  it.each([
    { coachName: "" },
    { coachName: " " },
    { coachName: "K".repeat(41) },
    { coachName: "Kai\n" },
    { coachName: "Kai\u0085" },
    { coachName: null },
    { coachPersonality: "reckless" },
    { coachResponseLength: "unlimited" },
  ])("rejects invalid coach input atomically: %j", async (coach) => {
    await onboard();
    const before = await storedProfile();
    const response = await PUT(put({ ...validInput(), ...coach }));
    expect(response.status).toBe(400);
    expect(await storedProfile()).toEqual(before);
    expect(await storedEquipmentSlugs()).toEqual(["barbell", "dumbbell"]);
  });

  it("backs coach enum and name bounds with database checks", async () => {
    await expect(
      pool.query("update user_profiles set coach_personality = $1 where user_id = $2", [
        "reckless",
        signedInUser.id,
      ]),
    ).rejects.toThrow(/user_profiles_coach_personality_check/);
    await expect(
      pool.query(
        "update user_profiles set coach_response_length = $1 where user_id = $2",
        ["unlimited", signedInUser.id],
      ),
    ).rejects.toThrow(/user_profiles_coach_response_length_check/);
    await expect(
      pool.query("update user_profiles set coach_name = $1 where user_id = $2", [
        "K".repeat(41),
        signedInUser.id,
      ]),
    ).rejects.toThrow(/user_profiles_coach_name_check/);
  });

  it("replaces the columns and the equipment set together", async () => {
    await onboard();

    const response = await PUT(put(validInput()));
    expect(response.status).toBe(200);
    expect((await response.json()).preferences).toEqual({
      ...DEFAULT_COACH_PREFERENCES,
      ...validInput(),
      availableDays: [1, 3, 5],
      workoutsPerWeek: null,
    });

    expect(await storedProfile()).toMatchObject({
      unitSystem: "metric",
      effortScale: "rpe",
      restTimerDefaultSeconds: 90,
      wakeLockEnabled: false,
      theme: "light",
      accent: "sky",
    });
    // Barbell was unticked: replaced as a set, so the row is gone.
    expect(await storedEquipmentSlugs()).toEqual(["dumbbell"]);

    const read = await (await GET()).json();
    expect(read.preferences).toEqual({
      ...DEFAULT_COACH_PREFERENCES,
      ...validInput(),
      availableDays: [1, 3, 5],
      workoutsPerWeek: null,
      // Untouched by a PUT that omitted them, and read back beside the rest.
      ...ONBOARDED_PROFILE,
    });
  });

  it("keeps the stored effort scale when a save omits it", async () => {
    await onboard();
    expect((await storedProfile())?.effortScale).toBe("rir");

    const { effortScale: _scale, ...withoutScale } = validInput();
    const response = await PUT(put(withoutScale));
    expect(response.status).toBe(200);
    expect(await response.json()).not.toHaveProperty("preferences.effortScale");

    expect(await storedProfile()).toMatchObject({
      unitSystem: "metric",
      effortScale: "rir",
      restTimerDefaultSeconds: 90,
    });
    // Still readable for the snapshot, which carries it for old history.
    expect((await (await GET()).json()).preferences.effortScale).toBe("rir");
  });

  it("stores the profile fields it is sent and reads them back", async () => {
    await onboard();

    const response = await PUT(
      put(
        validInput({
          primaryGoal: "  Squat 405  ",
          trainingExperience: "advanced",
          timezone: "Europe/Berlin",
        }),
      ),
    );
    expect(response.status).toBe(200);

    expect(await storedProfile()).toMatchObject({
      primaryGoal: "Squat 405",
      trainingExperience: "advanced",
      timezone: "Europe/Berlin",
    });

    const read = await (await GET()).json();
    expect(read.preferences).toMatchObject({
      primaryGoal: "Squat 405",
      trainingExperience: "advanced",
      timezone: "Europe/Berlin",
    });
  });

  it("preserves the stored profile fields when a client omits them", async () => {
    await onboard();
    await PUT(
      put(
        validInput({
          primaryGoal: "Squat 405",
          trainingExperience: "advanced",
          timezone: "Europe/Berlin",
        }),
      ),
    );

    // The same PUT an older client sends: every field it knows about, none of
    // the three. Omission preserves rather than blanking, and it rides the same
    // row lock as the coach and schedule fields.
    expect((await PUT(put(validInput()))).status).toBe(200);

    expect(await storedProfile()).toMatchObject({
      primaryGoal: "Squat 405",
      trainingExperience: "advanced",
      timezone: "Europe/Berlin",
    });
  });

  it("refuses a zone the planner could not do date math with", async () => {
    await onboard();

    const response = await PUT(put(validInput({ timezone: "Mars/Olympus_Mons" })));

    expect(response.status).toBe(400);
    // Refused whole: the row still carries the zone registration wrote, because
    // every "what is today" decision in the app reads this column.
    expect((await storedProfile())?.timezone).toBe("America/Chicago");
  });

  it("stores a height for a profile that never had one and reads it back", async () => {
    await onboard();

    expect((await PUT(put(validInput({ heightCm: 178 })))).status).toBe(200);
    expect((await storedProfile())?.heightCm).toBe(178);

    const read = await (await GET()).json();
    expect(read.preferences).toMatchObject({ heightCm: 178 });
  });

  it("preserves the stored height when a client omits it", async () => {
    await onboard();
    await PUT(put(validInput({ heightCm: 178 })));

    // The PUT an older client sends: every field it knows about, not this one.
    expect((await PUT(put(validInput()))).status).toBe(200);
    expect((await storedProfile())?.heightCm).toBe(178);
  });

  it("refuses a height outside the recorded range and writes nothing", async () => {
    await onboard();
    await PUT(put(validInput({ heightCm: 178 })));

    const response = await PUT(put(validInput({ heightCm: 300, theme: "dark" })));

    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe("bad_request");
    // Refused whole, so the rest of the submission did not land either.
    expect(await storedProfile()).toMatchObject({ heightCm: 178, theme: "light" });
  });

  it("backs the height range with a database check for writers that skip the validator", async () => {
    await onboard();

    await expect(
      db
        .update(userProfiles)
        .set({ heightCm: 300 })
        .where(eq(userProfiles.userId, signedInUser.id)),
    ).rejects.toThrow();
  });

  it("refuses a blank goal rather than clearing the stored one", async () => {
    await onboard();

    expect((await PUT(put(validInput({ primaryGoal: "" })))).status).toBe(400);
    expect((await PUT(put(validInput({ primaryGoal: "   " })))).status).toBe(400);
    expect((await storedProfile())?.primaryGoal).toBe("Get stronger");
  });

  it("round-trips a normalized schedule without changing onboarding, active plans or history", async () => {
    const onboardedAt = await onboard();
    const plan = await seedPlan({ userId: signedInUser.id, catalog });
    await db.insert(workoutSessions).values({
      id: uuidv7(),
      userId: signedInUser.id,
      cycleId: plan.cycleId,
      workoutDayId: plan.dayIdByOffset[0],
      status: "completed",
      startedAt: new Date("2026-08-24T17:00:00Z"),
      completedAt: new Date("2026-08-24T18:00:00Z"),
      notes: "Original workout",
    });
    const readTraining = async () => ({
      cycles: await db
        .select()
        .from(trainingCycles)
        .where(eq(trainingCycles.userId, signedInUser.id)),
      days: await db
        .select()
        .from(workoutDays)
        .where(eq(workoutDays.cycleId, plan.cycleId))
        .orderBy(workoutDays.id),
      prescriptions: await db
        .select()
        .from(plannedExercises)
        .innerJoin(workoutDays, eq(workoutDays.id, plannedExercises.workoutDayId))
        .where(eq(workoutDays.cycleId, plan.cycleId))
        .orderBy(plannedExercises.id),
      sessions: await db
        .select()
        .from(workoutSessions)
        .where(eq(workoutSessions.userId, signedInUser.id)),
      restrictions: await db
        .select()
        .from(movementRestrictions)
        .where(eq(movementRestrictions.userId, signedInUser.id)),
    });
    const before = await readTraining();
    const response = await PUT(
      put(validInput({ availableDays: [5, 1, 3, 1], workoutsPerWeek: 2 })),
    );
    expect(response.status).toBe(200);
    const expected = {
      ...DEFAULT_COACH_PREFERENCES,
      ...validInput(),
      availableDays: [1, 3, 5],
      workoutsPerWeek: 2,
    };
    expect((await response.json()).preferences).toEqual(expected);
    expect((await (await GET()).json()).preferences).toEqual({
      ...expected,
      ...ONBOARDED_PROFILE,
    });
    expect(await storedProfile()).toMatchObject({
      availableDays: [1, 3, 5],
      workoutsPerWeek: 2,
      onboardedAt,
      primaryGoal: "Get stronger",
    });
    expect(await readTraining()).toEqual(before);
  });

  it("preserves both saved schedule fields when an old client omits them", async () => {
    await onboard();
    expect(
      (await PUT(put(validInput({ availableDays: [0, 2, 4, 6], workoutsPerWeek: 3 }))))
        .status,
    ).toBe(200);
    const response = await PUT(put(validInput({ theme: "dark" })));
    expect(response.status).toBe(200);
    const expected = {
      ...DEFAULT_COACH_PREFERENCES,
      ...validInput({ theme: "dark" }),
      availableDays: [0, 2, 4, 6],
      workoutsPerWeek: 3,
    };
    expect((await response.json()).preferences).toEqual(expected);
    expect((await (await GET()).json()).preferences).toEqual({
      ...expected,
      ...ONBOARDED_PROFILE,
    });
  });

  it("refuses an availability-only update that invalidates the saved count atomically", async () => {
    await onboard();
    expect((await PUT(put(validInput({ workoutsPerWeek: 3 })))).status).toBe(200);
    const before = await storedProfile();
    const response = await PUT(
      put(
        validInput({
          availableDays: [1, 5],
          unitSystem: "imperial",
          equipmentSlugs: ["barbell"],
        }),
      ),
    );
    expect(response.status).toBe(400);
    expect(await storedProfile()).toEqual(before);
    expect(await storedEquipmentSlugs()).toEqual(["dumbbell"]);
  });

  it("checks a count-only update against saved availability", async () => {
    await onboard();
    const before = await storedProfile();
    expect((await PUT(put(validInput({ workoutsPerWeek: 4 })))).status).toBe(400);
    expect(await storedProfile()).toEqual(before);
    expect(await storedEquipmentSlugs()).toEqual(["barbell", "dumbbell"]);
  });

  it("allows clearing the count while reducing availability", async () => {
    await onboard();
    expect((await PUT(put(validInput({ workoutsPerWeek: 3 })))).status).toBe(200);
    const response = await PUT(
      put(validInput({ availableDays: [1, 5], workoutsPerWeek: null })),
    );
    expect(response.status).toBe(200);
    const expected = {
      ...DEFAULT_COACH_PREFERENCES,
      ...validInput(),
      availableDays: [1, 5],
      workoutsPerWeek: null,
    };
    expect((await response.json()).preferences).toEqual(expected);
    expect((await (await GET()).json()).preferences).toEqual({
      ...expected,
      ...ONBOARDED_PROFILE,
    });
  });

  it("rejects a count without any stored availability", async () => {
    const before = await storedProfile();
    expect((await PUT(put(validInput({ workoutsPerWeek: 2 })))).status).toBe(400);
    expect(await storedProfile()).toEqual(before);
    expect(await storedEquipmentSlugs()).toEqual([]);
  });

  it("leaves what onboarding owns untouched", async () => {
    const onboardedAt = await onboard();

    await PUT(put(validInput()));

    const profile = await storedProfile();
    // Changing a preference later must never read as "never onboarded" and send
    // the user back through the setup screen.
    expect(profile?.onboardedAt).toEqual(onboardedAt);
    expect(profile?.primaryGoal).toBe("Get stronger");

    const restrictions = await db
      .select({ description: movementRestrictions.description })
      .from(movementRestrictions)
      .where(
        and(
          eq(movementRestrictions.userId, signedInUser.id),
          eq(movementRestrictions.active, true),
        ),
      );
    expect(restrictions).toEqual([{ description: "No overhead pressing" }]);
  });

  it("refuses a rest default outside one second to one hour", async () => {
    expect((await PUT(put(validInput({ restTimerDefaultSeconds: 0 })))).status).toBe(
      400,
    );
    expect((await PUT(put(validInput({ restTimerDefaultSeconds: 3601 })))).status).toBe(
      400,
    );
    expect((await PUT(put(validInput({ restTimerDefaultSeconds: 3600 })))).status).toBe(
      200,
    );

    // The two refusals wrote nothing; the accepted one is what stands.
    expect((await storedProfile())?.restTimerDefaultSeconds).toBe(3600);
  });

  it("refuses an accent the stylesheet has no block for", async () => {
    await onboard();

    const response = await PUT(put({ ...validInput(), accent: "chartreuse" }));

    expect(response.status).toBe(400);
    // Refused at the validator, so the check constraint never fired and the
    // row still carries the registration defaults.
    expect(await storedProfile()).toMatchObject({
      theme: "dark",
      accent: "lime",
      unitSystem: "imperial",
    });
  });

  it("is backed by a check constraint for writers that skip the validator", async () => {
    // The validator is the first line; the database is the last. A future
    // writer that bypasses `preferencesSchema` still cannot store a name the
    // CSS has no block for.
    // Straight through `pg`, so the message is Postgres's own rather than the
    // query wrapper's.
    await expect(
      pool.query("update user_profiles set accent = $1 where user_id = $2", [
        "chartreuse",
        signedInUser.id,
      ]),
    ).rejects.toThrow(/user_profiles_accent_check/);
  });

  it("refuses the whole submission when an equipment slug is unknown", async () => {
    await onboard();

    const response = await PUT(
      put(validInput({ equipmentSlugs: ["dumbbell", "trebuchet"] })),
    );

    expect(response.status).toBe(400);
    expect((await response.json()).error.details).toEqual(["trebuchet"]);

    // Same transaction as the column update: nothing moved.
    expect(await storedProfile()).toMatchObject({
      unitSystem: "imperial",
      restTimerDefaultSeconds: 120,
    });
    expect(await storedEquipmentSlugs()).toEqual(["barbell", "dumbbell"]);
  });

  it("refuses an anonymous caller", async () => {
    authenticated = false;
    expect((await PUT(put(validInput()))).status).toBe(401);
  });
});
