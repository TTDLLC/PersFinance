ALTER TABLE "account_forecast_payoff_rules"
  ADD COLUMN IF NOT EXISTS "next_due_date" date;
--> statement-breakpoint
ALTER TABLE "account_forecast_payoff_rules"
  DROP CONSTRAINT IF EXISTS "account_forecast_payoff_rules_positive_maximum_payment_check";
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "account_forecast_payoff_rules"
    ADD CONSTRAINT "account_forecast_payoff_rules_nonnegative_maximum_payment_check"
    CHECK ("maximum_payment" >= 0);
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
