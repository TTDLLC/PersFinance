ALTER TABLE "tags" ADD COLUMN IF NOT EXISTS "color" text DEFAULT 'gray' NOT NULL;--> statement-breakpoint
ALTER TABLE "tags" ADD COLUMN IF NOT EXISTS "description" text;
