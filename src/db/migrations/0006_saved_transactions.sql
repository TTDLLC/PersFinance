CREATE TABLE "saved_transactions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "name" text NOT NULL,
  "account_id" uuid NOT NULL,
  "payee_id" uuid,
  "category_id" uuid,
  "default_amount" numeric(12, 2),
  "description" text,
  "notes" text,
  "display_order" integer DEFAULT 0 NOT NULL,
  "active" boolean DEFAULT true NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "saved_transactions_nonzero_default_amount_check" CHECK ("saved_transactions"."default_amount" is null or "saved_transactions"."default_amount" <> 0),
  CONSTRAINT "saved_transactions_payee_or_description_check" CHECK ("saved_transactions"."payee_id" is not null or nullif(btrim("saved_transactions"."description"), '') is not null)
);
--> statement-breakpoint
ALTER TABLE "saved_transactions" ADD CONSTRAINT "saved_transactions_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "saved_transactions" ADD CONSTRAINT "saved_transactions_payee_id_payees_id_fk" FOREIGN KEY ("payee_id") REFERENCES "public"."payees"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "saved_transactions" ADD CONSTRAINT "saved_transactions_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "saved_transactions_active_order_idx" ON "saved_transactions" USING btree ("active","display_order","name");
--> statement-breakpoint
CREATE INDEX "saved_transactions_account_idx" ON "saved_transactions" USING btree ("account_id");
