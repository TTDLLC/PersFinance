CREATE TABLE IF NOT EXISTS "account_forecast_payoff_rules" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "target_account_id" uuid NOT NULL,
  "source_account_id" uuid NOT NULL,
  "active" boolean DEFAULT true NOT NULL,
  "monthly_payment_day" integer NOT NULL,
  "maximum_payment" numeric(12, 2) NOT NULL,
  "start_date" date NOT NULL,
  "end_date" date,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "account_forecast_payoff_rules_distinct_accounts_check" CHECK ("source_account_id" <> "target_account_id"),
  CONSTRAINT "account_forecast_payoff_rules_monthly_payment_day_check" CHECK ("monthly_payment_day" between 1 and 31),
  CONSTRAINT "account_forecast_payoff_rules_positive_maximum_payment_check" CHECK ("maximum_payment" > 0),
  CONSTRAINT "account_forecast_payoff_rules_date_range_check" CHECK ("end_date" is null or "end_date" >= "start_date")
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "account_forecast_payoff_rules" ADD CONSTRAINT "account_forecast_payoff_rules_target_account_id_accounts_id_fk" FOREIGN KEY ("target_account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "account_forecast_payoff_rules" ADD CONSTRAINT "account_forecast_payoff_rules_source_account_id_accounts_id_fk" FOREIGN KEY ("source_account_id") REFERENCES "public"."accounts"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "account_forecast_payoff_rules_target_idx" ON "account_forecast_payoff_rules" USING btree ("target_account_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "account_forecast_payoff_rules_source_idx" ON "account_forecast_payoff_rules" USING btree ("source_account_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "account_forecast_payoff_rules_active_target_unique" ON "account_forecast_payoff_rules" USING btree ("target_account_id") WHERE "active" = true;
