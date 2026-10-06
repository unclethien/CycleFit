import { uuidv7 } from "uuidv7";

import { db } from "@/server/db/client";
import {
  equipment,
  exerciseEquipment,
  exerciseMovementPatterns,
  exerciseSources,
  exercises,
  movementPatterns,
  userEquipment,
} from "@/server/db/schema";

/**
 * A treadmill, owned by the user, and the two cardio exercises it carries: the
 * plain walk or run a training day gets, and the 12-3-30 incline walk that is
 * kept for leg days.
 *
 * Seeded beside the fixture catalog rather than into it: the catalog's sizes
 * are asserted by other suites, and only the suites that plan the cardio block
 * need it. `resetCatalog` removes it with everything else.
 */
export async function seedOwnedTreadmill(
  userId: string,
): Promise<{ exerciseId: string; inclineWalkId: string }> {
  const sourceId = uuidv7();
  const equipmentId = uuidv7();
  const patternId = uuidv7();
  const exerciseId = uuidv7();
  const inclineWalkId = uuidv7();

  await db.insert(exerciseSources).values({
    id: sourceId,
    name: "Fixture Cardio",
    kind: "dataset",
    version: "1",
  });
  await db.insert(equipment).values({
    id: equipmentId,
    name: "Treadmill",
    slug: "treadmill",
    category: "commercial-gym",
  });
  await db
    .insert(movementPatterns)
    .values({ id: patternId, name: "Locomotion", slug: "locomotion" });
  const cardio = (id: string, name: string, slug: string) => ({
    id,
    name,
    slug,
    modality: "cardio" as const,
    difficulty: "beginner" as const,
    mechanics: "compound" as const,
    laterality: "bilateral" as const,
    category: "Cardio",
    bodyRegion: "Full Body",
    active: true,
    sourceId,
    externalSourceId: slug,
    sourceVersion: "1",
  });
  await db
    .insert(exercises)
    .values([
      cardio(exerciseId, "Treadmill Walk / Run", "treadmill-walk-run"),
      cardio(
        inclineWalkId,
        "Incline Treadmill Walk (12-3-30)",
        "incline-treadmill-walk-12-3-30",
      ),
    ]);
  await db.insert(exerciseEquipment).values(
    [exerciseId, inclineWalkId].map((id) => ({
      exerciseId: id,
      equipmentId,
      role: "primary" as const,
      quantity: 1,
    })),
  );
  await db.insert(exerciseMovementPatterns).values(
    [exerciseId, inclineWalkId].map((id) => ({
      exerciseId: id,
      movementPatternId: patternId,
      rank: 1,
    })),
  );
  await db.insert(userEquipment).values({ userId, equipmentId });

  return { exerciseId, inclineWalkId };
}
