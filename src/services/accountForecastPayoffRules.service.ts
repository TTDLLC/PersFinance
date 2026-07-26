import { and, asc, eq, ne, or } from "drizzle-orm";
import { db } from "../db/index.js";
import { accountForecastPayoffRules, accounts } from "../db/schema.js";

export const payoffRuleTargetAccountTypes = new Set<typeof accounts.$inferSelect.type>(["credit_card", "loan"]);

export type AccountForecastPayoffRuleFormInput = {
  active: boolean;
  sourceAccountId: string | null;
  monthlyPaymentDay: number;
  maximumPayment: number | null;
  startDate: string | null;
  endDate: string | null;
};

const toMoney = (value: number) => value.toFixed(2);

export const defaultAccountForecastPayoffRuleForm = (targetAccountId?: string) => ({
  id: null,
  targetAccountId: targetAccountId ?? null,
  sourceAccountId: "",
  active: false,
  monthlyPaymentDay: 1,
  maximumPayment: "",
  startDate: new Date().toISOString().slice(0, 10),
  endDate: ""
});

export const isPayoffRuleEligibleTarget = (account: Pick<typeof accounts.$inferSelect, "type" | "active">) =>
  account.active && payoffRuleTargetAccountTypes.has(account.type);

export const getAccountForecastPayoffRule = async (targetAccountId: string) => {
  const [rule] = await db
    .select()
    .from(accountForecastPayoffRules)
    .where(eq(accountForecastPayoffRules.targetAccountId, targetAccountId))
    .orderBy(asc(accountForecastPayoffRules.createdAt))
    .limit(1);
  return rule ?? null;
};

export const listPayoffRuleSourceAccountOptions = async (targetAccountId: string, currentSourceAccountId?: string | null) =>
  db
    .select({
      id: accounts.id,
      name: accounts.name,
      type: accounts.type,
      active: accounts.active
    })
    .from(accounts)
    .where(
      and(
        ne(accounts.id, targetAccountId),
        currentSourceAccountId
          ? or(eq(accounts.active, true), eq(accounts.id, currentSourceAccountId))
          : eq(accounts.active, true)
      )
    )
    .orderBy(asc(accounts.name));

export const buildPayoffRuleFormState = async (
  account: Pick<typeof accounts.$inferSelect, "id" | "type" | "active">
) => {
  const rule = await getAccountForecastPayoffRule(account.id);
  const formRule = rule
    ? {
        ...rule,
        sourceAccountId: rule.sourceAccountId,
        maximumPayment: rule.maximumPayment,
        endDate: rule.endDate ?? ""
      }
    : defaultAccountForecastPayoffRuleForm(account.id);

  return {
    eligible: isPayoffRuleEligibleTarget(account),
    rule: formRule,
    sourceAccounts: await listPayoffRuleSourceAccountOptions(account.id, rule?.sourceAccountId ?? null)
  };
};

export const saveAccountForecastPayoffRule = async (
  targetAccountId: string,
  input: AccountForecastPayoffRuleFormInput
) => {
  const [target] = await db
    .select({ id: accounts.id, type: accounts.type, active: accounts.active })
    .from(accounts)
    .where(eq(accounts.id, targetAccountId))
    .limit(1);
  if (!target) throw new Error("Account not found.");
  if (!isPayoffRuleEligibleTarget(target)) return null;

  const existing = await getAccountForecastPayoffRule(targetAccountId);
  if (!input.active && !existing) return null;

  const fallbackStartDate = existing?.startDate ?? new Date().toISOString().slice(0, 10);
  const fallbackMaximumPayment = existing?.maximumPayment ?? "1.00";
  const values = {
    targetAccountId,
    sourceAccountId: input.sourceAccountId ?? existing?.sourceAccountId ?? "",
    active: input.active,
    monthlyPaymentDay: input.monthlyPaymentDay,
    maximumPayment: input.maximumPayment !== null ? toMoney(input.maximumPayment) : fallbackMaximumPayment,
    startDate: input.startDate ?? fallbackStartDate,
    endDate: input.endDate,
    updatedAt: new Date()
  };

  if (!values.sourceAccountId) {
    throw new Error("Paid from account is required when the payoff rule is enabled.");
  }
  if (values.sourceAccountId === targetAccountId) {
    throw new Error("Paid from account cannot be the same as the payoff account.");
  }

  if (values.active) {
    const [source] = await db
      .select({ id: accounts.id, active: accounts.active })
      .from(accounts)
      .where(eq(accounts.id, values.sourceAccountId))
      .limit(1);
    if (!source || !source.active) {
      throw new Error("Paid from account must be an active account.");
    }
  }

  if (existing) {
    const [updated] = await db
      .update(accountForecastPayoffRules)
      .set(values)
      .where(eq(accountForecastPayoffRules.id, existing.id))
      .returning();
    return updated;
  }

  const [created] = await db
    .insert(accountForecastPayoffRules)
    .values({
      ...values,
      createdAt: new Date()
    })
    .returning();
  return created;
};
