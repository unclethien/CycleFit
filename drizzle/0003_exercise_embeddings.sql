CREATE TABLE "exercise_embeddings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"exercise_id" uuid NOT NULL,
	"embedding_model" text NOT NULL,
	"embedding_dimensions" integer NOT NULL,
	"embedding" vector(4096) NOT NULL,
	"content_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "exercise_embeddings_exercise_id_model_key" UNIQUE("exercise_id","embedding_model")
);
--> statement-breakpoint
ALTER TABLE "exercise_embeddings" ADD CONSTRAINT "exercise_embeddings_exercise_id_exercises_id_fk" FOREIGN KEY ("exercise_id") REFERENCES "public"."exercises"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "exercise_embeddings_model_idx" ON "exercise_embeddings" USING btree ("embedding_model");