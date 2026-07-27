import { and, asc, eq, ne, or } from "drizzle-orm";
import { db } from "../db/index.js";
import { accountForecastPayoffRules, accounts } from "../db/schema.js";

export const payoffRuleTargetAccountTypes = new Set<typeof accounts.$inferSelect.type>(["credit_card", "loan"]);
export const unusedPaymentTransferAccountTypes = new Set<typeof accounts.$inferSelect.type>(["checking", "savings", "cash", "other"]);

export type AccountForecastPayoffRuleFormInput = {
  active: boolean;
  sourceAccountId: string | null;
  unusedPaymentTransferAccountId: string | null;
  monthlyPaymentDay: number;
  maximumPayment: number | null;
  startDate: string | null;
  endDate: string | null;
};

const toMoney = (value: number) => value.toFixed(2);

const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

const scheduledDateForMonth = (year: number, month: number, day: number) => {
  const clampedDay = Math.min(day, daysInMonth(year, month));
  return `${year.toString().padStart(4, "0")}-${month.toString().padStart(2, "0")}-${clampedDay.toString().padStart(2, "0")}`;
};

export const calculateInitialPayoffRuleNextDueDate = (startDate: string, monthlyPaymentDay: number) => {
  const start = new Date(`${startDate}T00:00:00.000Z`);
  let year = start.getUTCFullYear();
  let month = start.getUTCMonth() + 1;
  let scheduledDate = scheduledDateForMonth(year, month, monthlyPaymentDay);

  if (scheduledDate < startDate) {
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
    scheduledDate = scheduledDateForMonth(year, month, monthlyPaymentDay);
  }

  return scheduledDate;
};

export const defaultAccountForecastPayoffRuleForm = (targetAccountId?: string) => ({
  id: null,
  targetAccountId: targetAccountId ?? null,
  sourceAccountId: "",
  unusedPaymentTransferAccountId: "",
  active: false,
  monthlyPaymentDay: 1,
  maximumPayment: "",
  startDate: new Date().toISOString().slice(0, 10),
  endDate: ""
});

export const isPayoffRuleEligibleTarget = (account: Pick<typeof accounts.$inferSelect, "type" | "active">) =>
  account.active && payoffRuleTargetAccountTypes.has(account.type);

export const isUnusedPaymentTransferAccount = (account: Pick<typeof accounts.$inferSelect, "type" | "active">) =>
  account.active && unusedPaymentTransferAccountTypes.has(account.type);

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

export const listUnusedPaymentTransferAccountOptions = async (currentDestinationAccountId?: string | null) =>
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
        currentDestinationAccountId
          ? or(eq(accounts.active, true), eq(accounts.id, currentDestinationAccountId))
          : eq(accounts.active, true),
        or(
          eq(accounts.type, "checking"),
          eq(accounts.type, "savings"),
          eq(accounts.type, "cash"),
          eq(accounts.type, "other")
        )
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
        unusedPaymentTransferAccountId: rule.unusedPaymentTransferAccountId ?? "",
        maximumPayment: rule.maximumPayment,
        endDate: rule.endDate ?? ""
      }
    : defaultAccountForecastPayoffRuleForm(account.id);

  return {
    eligible: isPayoffRuleEligibleTarget(account),
    rule: formRule,
    sourceAccounts: await listPayoffRuleSourceAccountOptions(account.id, rule?.sourceAccountId ?? null),
    unusedPaymentTransferAccounts: await listUnusedPaymentTransferAccountOptions(rule?.unusedPaymentTransferAccountId ?? null)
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
  const fallbackMaximumPayment = existing?.maximumPayment ?? "0.00";
  const startDate = input.startDate ?? fallbackStartDate;
  const values = {
    targetAccountId,
    sourceAccountId: input.sourceAccountId ?? existing?.sourceAccountId ?? "",
    unusedPaymentTransferAccountId: input.unusedPaymentTransferAccountId,
    active: input.active,
    monthlyPaymentDay: input.monthlyPaymentDay,
    maximumPayment: input.maximumPayment !== null ? toMoney(input.maximumPayment) : fallbackMaximumPayment,
    startDate,
    nextDueDate: existing?.nextDueDate ?? calculateInitialPayoffRuleNextDueDate(startDate, input.monthlyPaymentDay),
    endDate: input.endDate,
    updatedAt: new Date()
  };

  if (!values.sourceAccountId) {
    throw new Error("Paid from account is required when the payoff rule is enabled.");
  }
  if (values.sourceAccountId === targetAccountId) {
    throw new Error("Paid from account cannot be the same as the payoff account.");
  }
  if (values.unusedPaymentTransferAccountId === values.sourceAccountId) {
    throw new Error("Unused Payment Transfer must be different from the paid from account.");
  }

  if (values.active) {
    const [source, unusedDestination] = await Promise.all([
      db
        .select({ id: accounts.id, active: accounts.active })
        .from(accounts)
        .where(eq(accounts.id, values.sourceAccountId))
        .limit(1)
        .then((rows) => rows[0]),
      values.unusedPaymentTransferAccountId
        ? db
            .select({ id: accounts.id, type: accounts.type, active: accounts.active })
            .from(accounts)
            .where(eq(accounts.id, values.unusedPaymentTransferAccountId))
            .limit(1)
            .then((rows) => rows[0])
        : Promise.resolve(null)
    ]);
    if (!source || !source.active) {
      throw new Error("Paid from account must be an active account.");
    }
    if (unusedDestination && !isUnusedPaymentTransferAccount(unusedDestination)) {
      throw new Error("Unused Payment Transfer must be an active asset account.");
    }
    if (values.unusedPaymentTransferAccountId && !unusedDestination) {
      throw new Error("Unused Payment Transfer must be an active asset account.");
    }
  }

  if (!values.active && values.unusedPaymentTransferAccountId) {
    const [unusedDestination] = await db
      .select({ id: accounts.id, type: accounts.type, active: accounts.active })
      .from(accounts)
      .where(eq(accounts.id, values.unusedPaymentTransferAccountId))
      .limit(1);
    if (unusedDestination && !unusedPaymentTransferAccountTypes.has(unusedDestination.type)) {
      throw new Error("Unused Payment Transfer must be an asset account.");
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
