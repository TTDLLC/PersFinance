ALTER TABLE "account_forecast_payoff_rules"
  ADD COLUMN IF NOT EXISTS "unused_payment_transfer_account_id" uuid;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "account_forecast_payoff_rules" ADD CONSTRAINT "account_forecast_payoff_rules_unused_payment_transfer_account_id_accounts_id_fk" FOREIGN KEY ("unused_payment_transfer_account_id") REFERENCES "public"."accounts"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "account_forecast_payoff_rules_unused_transfer_idx" ON "account_forecast_payoff_rules" USING btree ("unused_payment_transfer_account_id");
