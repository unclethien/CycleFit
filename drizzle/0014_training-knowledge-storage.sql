CREATE TYPE "public"."knowledge_reuse_status" AS ENUM('pending', 'permitted', 'prohibited');--> statement-breakpoint
CREATE TYPE "public"."knowledge_source_status" AS ENUM('active', 'retracted');--> statement-breakpoint
CREATE TYPE "public"."knowledge_version_status" AS ENUM('draft', 'approved', 'retired');--> statement-breakpoint
CREATE TABLE "training_knowledge_cards" (
	"id" uuid PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "training_knowledge_cards_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "training_knowledge_citations" (
	"version_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"locator" text NOT NULL,
	CONSTRAINT "training_knowledge_citations_version_id_source_id_pk" PRIMARY KEY("version_id","source_id")
);
--> statement-breakpoint
CREATE TABLE "training_knowledge_sources" (
	"id" uuid PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"title" text NOT NULL,
	"url" text NOT NULL,
	"published_on" date,
	"accessed_on" date NOT NULL,
	"reuse_notes" text NOT NULL,
	"reuse_status" "knowledge_reuse_status" DEFAULT 'pending' NOT NULL,
	"status" "knowledge_source_status" DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "training_knowledge_sources_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "training_knowledge_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"card_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"content" jsonb NOT NULL,
	"content_hash" text NOT NULL,
	"status" "knowledge_version_status" DEFAULT 'draft' NOT NULL,
	"reviewed_by" text,
	"reviewer_qualification" text,
	"review_rationale" text,
	"reviewed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "training_knowledge_version_number_unique" UNIQUE("card_id","version"),
	CONSTRAINT "training_knowledge_version_content_unique" UNIQUE("card_id","content_hash"),
	CONSTRAINT "training_knowledge_version_positive" CHECK ("training_knowledge_versions"."version" > 0),
	CONSTRAINT "training_knowledge_review_required" CHECK ("training_knowledge_versions"."status" <> 'approved' OR (
    length(trim("training_knowledge_versions"."reviewed_by")) > 0 AND "training_knowledge_versions"."reviewed_by" IS NOT NULL AND
    length(trim("training_knowledge_versions"."reviewer_qualification")) > 0 AND "training_knowledge_versions"."reviewer_qualification" IS NOT NULL AND
    length(trim("training_knowledge_versions"."review_rationale")) > 0 AND "training_knowledge_versions"."review_rationale" IS NOT NULL AND "training_knowledge_versions"."reviewed_at" IS NOT NULL
  ))
);
--> statement-breakpoint
ALTER TABLE "training_knowledge_citations" ADD CONSTRAINT "training_knowledge_citations_version_id_training_knowledge_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."training_knowledge_versions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "training_knowledge_citations" ADD CONSTRAINT "training_knowledge_citations_source_id_training_knowledge_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."training_knowledge_sources"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "training_knowledge_versions" ADD CONSTRAINT "training_knowledge_versions_card_id_training_knowledge_cards_id_fk" FOREIGN KEY ("card_id") REFERENCES "public"."training_knowledge_cards"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "training_knowledge_citation_source_idx" ON "training_knowledge_citations" USING btree ("source_id");--> statement-breakpoint
CREATE UNIQUE INDEX "training_knowledge_one_approved_idx" ON "training_knowledge_versions" USING btree ("card_id") WHERE "training_knowledge_versions"."status" = 'approved';--> statement-breakpoint
CREATE INDEX "training_knowledge_status_idx" ON "training_knowledge_versions" USING btree ("status");
--> statement-breakpoint
-- Provenance is append-only. Direct database owners are trusted maintainers,
-- but an ordinary UPDATE must not rewrite evidence a draft may reference.
CREATE FUNCTION protect_training_knowledge_source() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Knowledge sources must be retained for provenance';
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'reuse_status']) IS DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['status', 'reuse_status']) THEN
    RAISE EXCEPTION 'Knowledge source metadata is immutable; create a new source';
  END IF;
  IF OLD.status = 'retracted' AND NEW.status <> 'retracted' THEN
    RAISE EXCEPTION 'Retracted knowledge sources cannot be restored';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER training_knowledge_source_immutable BEFORE UPDATE OR DELETE ON training_knowledge_sources
FOR EACH ROW EXECUTE FUNCTION protect_training_knowledge_source();
--> statement-breakpoint
CREATE FUNCTION protect_training_knowledge_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Knowledge versions must be retained for provenance';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' OR NEW.reviewed_by IS NOT NULL OR NEW.reviewed_at IS NOT NULL
       OR NEW.reviewer_qualification IS NOT NULL OR NEW.review_rationale IS NOT NULL THEN
      RAISE EXCEPTION 'Knowledge versions start as unreviewed drafts';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'reviewed_by', 'reviewed_at', 'reviewer_qualification', 'review_rationale']) IS DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['status', 'reviewed_by', 'reviewed_at', 'reviewer_qualification', 'review_rationale']) THEN
    RAISE EXCEPTION 'Knowledge version content is immutable; create a new version';
  END IF;
  IF OLD.status = 'retired' AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'Retired knowledge versions cannot be changed';
  END IF;
  IF OLD.status = 'approved' AND NEW.status NOT IN ('approved', 'retired') THEN
    RAISE EXCEPTION 'Approved knowledge can only be retired';
  END IF;
  IF OLD.status = 'draft' AND NEW.status = 'approved' THEN
    IF NEW.reviewed_at > now() THEN
      RAISE EXCEPTION 'Knowledge review cannot be future-dated';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM training_knowledge_citations WHERE version_id = NEW.id)
       OR EXISTS (
         SELECT 1 FROM training_knowledge_citations c
         JOIN training_knowledge_sources s ON s.id = c.source_id
         WHERE c.version_id = NEW.id AND (s.status <> 'active' OR s.reuse_status <> 'permitted')
       ) THEN
      RAISE EXCEPTION 'Approval requires active sources with permitted reuse';
    END IF;
  ELSIF (NEW.reviewed_by, NEW.reviewed_at, NEW.reviewer_qualification, NEW.review_rationale) IS DISTINCT FROM
        (OLD.reviewed_by, OLD.reviewed_at, OLD.reviewer_qualification, OLD.review_rationale) THEN
    RAISE EXCEPTION 'Knowledge review metadata is immutable outside approval';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER training_knowledge_version_immutable BEFORE INSERT OR UPDATE OR DELETE ON training_knowledge_versions
FOR EACH ROW EXECUTE FUNCTION protect_training_knowledge_version();
--> statement-breakpoint
CREATE FUNCTION protect_training_knowledge_citation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE version_status knowledge_version_status;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Knowledge citations are immutable; create a new version';
  END IF;
  SELECT status INTO version_status FROM training_knowledge_versions WHERE id = NEW.version_id FOR UPDATE;
  IF version_status IS DISTINCT FROM 'draft'::knowledge_version_status THEN
    RAISE EXCEPTION 'Citations can only be attached to draft knowledge';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER training_knowledge_citation_immutable BEFORE INSERT OR UPDATE OR DELETE ON training_knowledge_citations
FOR EACH ROW EXECUTE FUNCTION protect_training_knowledge_citation();
--> statement-breakpoint
CREATE FUNCTION protect_training_knowledge_card() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Knowledge card identities are immutable';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER training_knowledge_card_immutable BEFORE UPDATE OR DELETE ON training_knowledge_cards
FOR EACH ROW EXECUTE FUNCTION protect_training_knowledge_card();
