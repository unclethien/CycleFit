import "server-only";
import { sql, type SQL } from "drizzle-orm";

/**
 * The equipment that puts an external load on a movement, by catalogue slug.
 *
 * One closed list, because nothing else on the device can say whether a set
 * with reps and no weight is a slip: the catalogue files many bench, box, band
 * and bar moves as strength, and an exercise's name is no evidence. A value not
 * listed here (bodyweight, bands, benches, boxes, bars, rings, sliders, balls to
 * lean on, cardio machines, and anything the catalogue adds later) means "not
 * loaded", so the logger asks nothing rather than asking wrongly. An exercise
 * takes a load when any of its equipment, primary or secondary, is listed: a
 * slider lunge holding a kettlebell is loaded by the kettlebell.
 *
 * Doubtful values are left out on purpose: a tyre, a sledgehammer and an
 * Indian club have a fixed weight the lifter rarely knows, and battle ropes
 * carry none.
 */
export const LOADED_EQUIPMENT: readonly string[] = [
  "barbell",
  "bulgarian-bag",
  "cable",
  "clubbell",
  "dumbbell",
  "ez-bar",
  "heavy-sandbag",
  "kettlebell",
  "landmine",
  "macebell",
  "medicine-ball",
  "sandbag",
  "slam-ball",
  "sled",
  "trap-bar",
  "wall-ball",
  "weight-plate",
];

/**
 * Whether the exercise named by `exerciseId` takes a load. Raw SQL naming the
 * outer row, for the reason `demoVideos` gives.
 */
export function takesLoad(exerciseId: SQL): SQL<boolean> {
  return sql<boolean>`exists (
    select 1
    from exercise_equipment xe
    join equipment q on q.id = xe.equipment_id
    where xe.exercise_id = ${exerciseId}
      and q.slug in (${sql.join(
        LOADED_EQUIPMENT.map((slug) => sql`${slug}`),
        sql`, `,
      )})
  )`;
}
