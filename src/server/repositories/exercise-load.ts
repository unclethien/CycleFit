import "server-only";
import { sql, type SQL } from "drizzle-orm";

import { LOADED_EQUIPMENT } from "@/lib/exercises/loaded-equipment";

export { LOADED_EQUIPMENT };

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
