-- Return to the current singleton-source writer after a rollback window.
-- Stop every application writer before running this transaction.
LOCK TABLE "exercise_sources", "exercises", "exercise_media", "external_references" IN SHARE ROW EXCLUSIVE MODE;

DO $$
DECLARE
  survivor_id uuid;
BEGIN
  SELECT "id"
  INTO survivor_id
  FROM "exercise_sources"
  WHERE "kind" = 'user'
  ORDER BY "created_at", "id"
  LIMIT 1;

  IF survivor_id IS NULL THEN
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "external_references" er
    JOIN "exercise_sources" es ON es."id" = er."source_id"
    WHERE es."kind" = 'user'
    GROUP BY er."entity_type", er."external_id"
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'duplicate user sources own conflicting external references; resolve them before enforcing singleton provenance';
  END IF;

  UPDATE "exercises"
  SET "source_id" = survivor_id
  WHERE "source_id" IN (
    SELECT "id" FROM "exercise_sources" WHERE "kind" = 'user'
  )
    AND "source_id" IS DISTINCT FROM survivor_id;

  UPDATE "exercise_media"
  SET "source_id" = survivor_id
  WHERE "source_id" IN (
    SELECT "id" FROM "exercise_sources" WHERE "kind" = 'user'
  )
    AND "source_id" IS DISTINCT FROM survivor_id;

  UPDATE "external_references"
  SET "source_id" = survivor_id
  WHERE "source_id" IN (
    SELECT "id" FROM "exercise_sources" WHERE "kind" = 'user'
  )
    AND "source_id" IS DISTINCT FROM survivor_id;

  DELETE FROM "exercise_sources"
  WHERE "kind" = 'user'
    AND "id" IS DISTINCT FROM survivor_id;
END $$;

CREATE UNIQUE INDEX "exercise_sources_one_user_idx"
  ON "exercise_sources" USING btree ("kind")
  WHERE kind = 'user';
