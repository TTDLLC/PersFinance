ALTER TABLE "tags" ADD COLUMN IF NOT EXISTS "normalized_name" text;--> statement-breakpoint
UPDATE "tags" SET "normalized_name" = lower(regexp_replace(btrim("name"), '\s+', ' ', 'g')) WHERE "normalized_name" IS NULL;--> statement-breakpoint
ALTER TABLE "tags" ALTER COLUMN "normalized_name" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "tags" ADD COLUMN IF NOT EXISTS "color" text DEFAULT 'gray' NOT NULL;--> statement-breakpoint
ALTER TABLE "tags" ADD COLUMN IF NOT EXISTS "description" text;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "tags_normalized_name_unique" ON "tags" USING btree ("normalized_name");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "transaction_tags" (
  "transaction_id" uuid NOT NULL,
  "tag_id" uuid NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "transaction_tags_transaction_id_tag_id_pk" PRIMARY KEY("transaction_id","tag_id")
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "transaction_tags" ADD CONSTRAINT "transaction_tags_transaction_id_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."transactions"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "transaction_tags" ADD CONSTRAINT "transaction_tags_tag_id_tags_id_fk" FOREIGN KEY ("tag_id") REFERENCES "public"."tags"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
