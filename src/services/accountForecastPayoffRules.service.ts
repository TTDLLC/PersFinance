import { and, asc, eq, ne, or } from "drizzle-orm";
import { db } from "../db/index.js";
import { accountForecastPayoffRules, accounts } from "../db/schema.js";
import { advanceDueDate, isoToday } from "./futureCommitments.service.js";
import { getAccountProjection } from "./projections.service.js";
import { createTransferRows, type TransferInput } from "./transfers.service.js";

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

const formatLongDate = (date: string) =>
  new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }).format(new Date(`${date}T00:00:00.000Z`));

const nextMonthlyDueDate = (date: string) => advanceDueDate(date, "monthly") ?? date;

type PayoffRuleWithAccounts = typeof accountForecastPayoffRules.$inferSelect & {
  targetAccountName: string;
  sourceAccountName: string;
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

const getActivePayoffRuleWithAccounts = async (targetAccountId: string): Promise<PayoffRuleWithAccounts | null> => {
  const [rule] = await db
    .select({
      id: accountForecastPayoffRules.id,
      targetAccountId: accountForecastPayoffRules.targetAccountId,
      sourceAccountId: accountForecastPayoffRules.sourceAccountId,
      unusedPaymentTransferAccountId: accountForecastPayoffRules.unusedPaymentTransferAccountId,
      active: accountForecastPayoffRules.active,
      monthlyPaymentDay: accountForecastPayoffRules.monthlyPaymentDay,
      maximumPayment: accountForecastPayoffRules.maximumPayment,
      startDate: accountForecastPayoffRules.startDate,
      nextDueDate: accountForecastPayoffRules.nextDueDate,
      endDate: accountForecastPayoffRules.endDate,
      createdAt: accountForecastPayoffRules.createdAt,
      updatedAt: accountForecastPayoffRules.updatedAt,
      targetAccountName: accounts.name,
      sourceAccountName: accounts.name
    })
    .from(accountForecastPayoffRules)
    .innerJoin(accounts, eq(accountForecastPayoffRules.targetAccountId, accounts.id))
    .where(and(eq(accountForecastPayoffRules.targetAccountId, targetAccountId), eq(accountForecastPayoffRules.active, true)))
    .limit(1);
  if (!rule) return null;

  const [source] = await db.select({ name: accounts.name }).from(accounts).where(eq(accounts.id, rule.sourceAccountId)).limit(1);
  return source ? { ...rule, sourceAccountName: source.name } : null;
};

const effectiveNextDueDate = (rule: Pick<typeof accountForecastPayoffRules.$inferSelect, "nextDueDate" | "startDate" | "monthlyPaymentDay">) =>
  rule.nextDueDate ?? calculateInitialPayoffRuleNextDueDate(rule.startDate, rule.monthlyPaymentDay);

export const buildPayoffReminderState = async (targetAccountId: string, today = isoToday()) => {
  const rule = await getActivePayoffRuleWithAccounts(targetAccountId);
  if (!rule) return null;
  const nextDueDate = effectiveNextDueDate(rule);
  const status = nextDueDate <= today ? "due" : "upcoming";
  const paymentUrl = `/accounts/${rule.targetAccountId}/register/transfers/new?payoffRuleId=${rule.id}`;
  const skipUrl = `/accounts/${rule.targetAccountId}/payoff-rule/skip`;
  return {
    ruleId: rule.id,
    targetAccountId: rule.targetAccountId,
    sourceAccountId: rule.sourceAccountId,
    nextDueDate,
    formattedNextDueDate: formatLongDate(nextDueDate),
    status,
    headline: status === "due" ? "Auto-Pay is due." : "Auto-Pay is active.",
    dateLabel: status === "due" ? "Scheduled payment:" : "Next scheduled payment:",
    primaryActionLabel: status === "due" ? "Pay" : "Enter Payment",
    paymentUrl,
    skipUrl,
    dismissible: status === "upcoming"
  };
};

export const buildPayoffTransferPrefill = async (targetAccountId: string, today = isoToday()) => {
  const rule = await getActivePayoffRuleWithAccounts(targetAccountId);
  if (!rule) return null;
  const projection = await getAccountProjection(targetAccountId, { asOfDate: today, windowDays: 3650 });
  const payoffItem = projection?.items.find((item) => item.source === "calculated_payoff" && item.payoffRuleId === rule.id);

  return {
    payoffRuleId: rule.id,
    date: today,
    amount: payoffItem ? Math.abs(Number(payoffItem.amount)).toFixed(2) : "",
    sourceAccountId: rule.sourceAccountId,
    destinationAccountId: rule.targetAccountId,
    status: "entered",
    notes: `Auto-Pay forecast payoff for ${rule.targetAccountName}`
  };
};

const advancePayoffRule = async (
  executor: Pick<typeof db, "select" | "update">,
  ruleId: string,
  targetAccountId: string
) => {
  const [rule] = await executor
    .select({
      id: accountForecastPayoffRules.id,
      targetAccountId: accountForecastPayoffRules.targetAccountId,
      nextDueDate: accountForecastPayoffRules.nextDueDate,
      startDate: accountForecastPayoffRules.startDate,
      monthlyPaymentDay: accountForecastPayoffRules.monthlyPaymentDay
    })
    .from(accountForecastPayoffRules)
    .where(and(eq(accountForecastPayoffRules.id, ruleId), eq(accountForecastPayoffRules.targetAccountId, targetAccountId)))
    .limit(1);
  if (!rule) throw new Error("Payoff rule not found.");
  const currentDueDate = effectiveNextDueDate(rule);
  const [updated] = await executor
    .update(accountForecastPayoffRules)
    .set({ nextDueDate: nextMonthlyDueDate(currentDueDate), updatedAt: new Date() })
    .where(eq(accountForecastPayoffRules.id, rule.id))
    .returning();
  return updated;
};

export const skipPayoffRuleOccurrence = async (targetAccountId: string, ruleId: string) =>
  db.transaction((tx) => advancePayoffRule(tx, ruleId, targetAccountId));

export const createPayoffTransferAndAdvance = async (targetAccountId: string, ruleId: string, input: TransferInput) =>
  db.transaction(async (tx) => {
    const transferId = await createTransferRows(tx, input);
    await advancePayoffRule(tx, ruleId, targetAccountId);
    return transferId;
  });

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
