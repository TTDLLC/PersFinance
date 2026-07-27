import { and, asc, eq, gt, inArray, isNull, lte, ne, or } from "drizzle-orm";
import { aliasedTable } from "drizzle-orm/alias";
import { db } from "../db/index.js";
import { accountForecastPayoffRules, accounts, categories, futureCommitments, payees, transactions } from "../db/schema.js";
import { advanceDueDate, isoToday } from "./futureCommitments.service.js";
import { listActiveScenarioIdsForAccount } from "./scenarios.service.js";

export const defaultProjectionWindowDays = 30;
export const projectionWindowOptions = [
  { value: 30, label: "30 days" },
  { value: 60, label: "60 days" },
  { value: 90, label: "90 days" },
  { value: 180, label: "180 days" },
  { value: 365, label: "365 days" },
  { value: 730, label: "2 years" },
  { value: 1825, label: "5 years" },
  { value: 3650, label: "10 years" }
] as const;
export const maxProjectionWindowDays = projectionWindowOptions[projectionWindowOptions.length - 1].value;
export const normalizeProjectionWindowDays = (windowDays: number | undefined) => {
  if (!Number.isFinite(windowDays)) return defaultProjectionWindowDays;
  const normalized = Math.trunc(Number(windowDays));
  if (normalized < 1) return defaultProjectionWindowDays;
  return Math.min(normalized, maxProjectionWindowDays);
};

export type ProjectionItemSource =
  | "future_commitment"
  | "transfer"
  | "future_transaction"
  | "scenario_commitment"
  | "calculated_payoff"
  | "calculated_payoff_unused_transfer";

export type ProjectionItem = {
  id: string;
  source: ProjectionItemSource;
  date: string;
  amount: string;
  runningBalance: string;
  name: string;
  payeeName: string | null;
  categoryName: string | null;
  status: string | null;
  transactionId: string | null;
  transferId: string | null;
  commitmentId: string | null;
  scenarioId: string | null;
  payoffRuleId: string | null;
  sourceAccountId: string | null;
  targetAccountId: string | null;
  targetBalanceBeforePayment: string | null;
  maximumPayment: string | null;
  sourceBalanceAfterPayment: string | null;
  targetBalanceAfterPayment: string | null;
  unusedPaymentTransferAccountId: string | null;
  unusedPaymentAmount: string | null;
};

export type AccountProjection = {
  account: {
    id: string;
    name: string;
    type: typeof accounts.$inferSelect.type;
  };
  asOfDate: string;
  windowDays: number;
  windowEndDate: string;
  projectionStartBalance: string;
  projectedEndingBalance: string;
  projectedLowBalance: string;
  projectedHighBalance: string;
  warningDates: string[];
  mode: "baseline" | "scenario";
  selectedScenarioIds: string[];
  items: ProjectionItem[];
};

type ProjectionInput = {
  windowDays?: number;
  asOfDate?: string;
  scenarioIds?: string[];
};

type RawProjectionItem = Omit<ProjectionItem, "amount" | "runningBalance"> & {
  accountId: string;
  amountCents: number;
  targetBalanceBeforePaymentCents?: number;
  maximumPaymentCents?: number;
  sourceBalanceAfterPaymentCents?: number;
  targetBalanceAfterPaymentCents?: number;
  unusedPaymentAmountCents?: number;
};

const sourceOrder: Record<ProjectionItemSource, number> = {
  future_commitment: 1,
  transfer: 2,
  future_transaction: 3,
  scenario_commitment: 4,
  calculated_payoff: 5,
  calculated_payoff_unused_transfer: 6
};

const assetAccountTypes = new Set<typeof accounts.$inferSelect.type>(["checking", "savings", "cash"]);
const liabilityAccountTypes = new Set<typeof accounts.$inferSelect.type>(["credit_card", "loan"]);
const transferFromAccounts = aliasedTable(accounts, "projection_transfer_from_accounts");
const transferToAccounts = aliasedTable(accounts, "projection_transfer_to_accounts");
const payoffSourceAccounts = aliasedTable(accounts, "projection_payoff_source_accounts");
const payoffTargetAccounts = aliasedTable(accounts, "projection_payoff_target_accounts");
const payoffUnusedTransferAccounts = aliasedTable(accounts, "projection_payoff_unused_transfer_accounts");

const toNumber = (value: string | number | null | undefined) => Number(value ?? 0);
const toCents = (value: string | number | null | undefined) => Math.round(toNumber(value) * 100);
const toMoney = (cents: number) => (cents / 100).toFixed(2);

const addDays = (date: string, days: number) => {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};

const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

const monthlyRuleDate = (year: number, month: number, day: number) => {
  const clampedDay = Math.min(day, daysInMonth(year, month));
  return `${year.toString().padStart(4, "0")}-${month.toString().padStart(2, "0")}-${clampedDay.toString().padStart(2, "0")}`;
};

const compareItems = (left: RawProjectionItem, right: RawProjectionItem) => {
  if (left.date !== right.date) return left.date.localeCompare(right.date);
  if (sourceOrder[left.source] !== sourceOrder[right.source]) {
    return sourceOrder[left.source] - sourceOrder[right.source];
  }
  const leftName = left.name || "";
  const rightName = right.name || "";
  if (leftName !== rightName) return leftName.localeCompare(rightName);
  return left.id.localeCompare(right.id);
};

const commitmentAccountFilter = (accountId: string) =>
  or(
    eq(futureCommitments.accountId, accountId),
    eq(futureCommitments.transferFromAccountId, accountId),
    eq(futureCommitments.transferToAccountId, accountId)
  );

const commitmentAmountCentsForAccount = (row: {
  kind: typeof futureCommitments.$inferSelect.kind;
  accountId: string | null;
  transferFromAccountId: string | null;
  transferFromAccountType: typeof accounts.$inferSelect.type | null;
  transferToAccountId: string | null;
  transferToAccountType: typeof accounts.$inferSelect.type | null;
  amount: string;
}, accountId: string) => {
  const amountCents = toCents(row.amount);
  if (row.kind === "transfer") {
    if (row.transferFromAccountId === accountId) return amountCents;
    if (row.transferToAccountId === accountId) return liabilityAccountTypes.has(row.transferToAccountType!) ? -Math.abs(amountCents) : Math.abs(amountCents);
  }
  return toCents(row.amount);
};

const commitmentName = (row: {
  kind: typeof futureCommitments.$inferSelect.kind;
  name: string;
  transferFromAccountName: string | null;
  transferToAccountName: string | null;
}) =>
  row.kind === "transfer"
    ? `${row.name}: ${row.transferFromAccountName ?? "From account"} → ${row.transferToAccountName ?? "To account"}`
    : row.name;

const getProjectionStartBalanceCents = async (accountId: string, statementChainBalance: string, asOfDate: string) => {
  const rows = await db
    .select({ amount: transactions.amount })
    .from(transactions)
    .where(
      and(
        eq(transactions.accountId, accountId),
        isNull(transactions.statementId),
        ne(transactions.status, "void"),
        lte(transactions.date, asOfDate)
      )
    );

  return rows.reduce((total, row) => total + toCents(row.amount), toCents(statementChainBalance));
};

const getFutureTransactionItems = async (accountId: string, asOfDate: string, windowEndDate: string): Promise<RawProjectionItem[]> => {
  const rows = await db
    .select({
      id: transactions.id,
      date: transactions.date,
      amount: transactions.amount,
      status: transactions.status,
      description: transactions.description,
      payeeName: payees.name,
      categoryName: categories.name,
      transferId: transactions.transferId
    })
    .from(transactions)
    .leftJoin(payees, eq(transactions.payeeId, payees.id))
    .leftJoin(categories, eq(transactions.categoryId, categories.id))
    .where(
      and(
        eq(transactions.accountId, accountId),
        isNull(transactions.statementId),
        ne(transactions.status, "void"),
        gt(transactions.date, asOfDate),
        lte(transactions.date, windowEndDate)
      )
    )
    .orderBy(asc(transactions.date), asc(transactions.createdAt), asc(transactions.id));

  return rows.map((row) => ({
    id: row.id,
    accountId,
    source: row.transferId ? "transfer" : "future_transaction",
    date: row.date,
    amountCents: toCents(row.amount),
    name: row.description ?? (row.transferId ? "Transfer" : "Future transaction"),
    payeeName: row.payeeName,
    categoryName: row.categoryName,
    status: row.status,
    transactionId: row.id,
    transferId: row.transferId,
    commitmentId: null,
    scenarioId: null,
    payoffRuleId: null,
    sourceAccountId: null,
    targetAccountId: null,
    targetBalanceBeforePayment: null,
    maximumPayment: null,
    sourceBalanceAfterPayment: null,
    targetBalanceAfterPayment: null,
    unusedPaymentTransferAccountId: null,
    unusedPaymentAmount: null
  }));
};

const getFutureCommitmentItems = async (accountId: string, asOfDate: string, windowEndDate: string): Promise<RawProjectionItem[]> => {
  const rows = await db
    .select({
      id: futureCommitments.id,
      kind: futureCommitments.kind,
      name: futureCommitments.name,
      accountId: futureCommitments.accountId,
      transferFromAccountId: futureCommitments.transferFromAccountId,
      transferFromAccountName: transferFromAccounts.name,
      transferFromAccountType: transferFromAccounts.type,
      transferToAccountId: futureCommitments.transferToAccountId,
      transferToAccountName: transferToAccounts.name,
      transferToAccountType: transferToAccounts.type,
      amount: futureCommitments.amount,
      frequency: futureCommitments.frequency,
      nextDueDate: futureCommitments.nextDueDate,
      endDate: futureCommitments.endDate,
      payeeName: payees.name,
      categoryName: categories.name
    })
    .from(futureCommitments)
    .leftJoin(transferFromAccounts, eq(futureCommitments.transferFromAccountId, transferFromAccounts.id))
    .leftJoin(transferToAccounts, eq(futureCommitments.transferToAccountId, transferToAccounts.id))
    .leftJoin(payees, eq(futureCommitments.payeeId, payees.id))
    .leftJoin(categories, eq(futureCommitments.categoryId, categories.id))
    .where(
      and(
        commitmentAccountFilter(accountId),
        eq(futureCommitments.includeInBaseline, true),
        eq(futureCommitments.active, true),
        lte(futureCommitments.nextDueDate, windowEndDate)
      )
    );

  const items: RawProjectionItem[] = [];

  for (const row of rows) {
    let occurrenceDate = row.nextDueDate;
    while (occurrenceDate <= asOfDate) {
      const nextDueDate = advanceDueDate(occurrenceDate, row.frequency);
      if (!nextDueDate) {
        occurrenceDate = "";
        break;
      }
      occurrenceDate = nextDueDate;
    }

    while (occurrenceDate && occurrenceDate <= windowEndDate && (!row.endDate || occurrenceDate <= row.endDate)) {
      items.push({
        id: `${row.id}:${occurrenceDate}`,
        accountId,
        source: "future_commitment",
        date: occurrenceDate,
        amountCents: commitmentAmountCentsForAccount(row, accountId),
        name: commitmentName(row),
        payeeName: row.payeeName,
        categoryName: row.categoryName,
        status: null,
        transactionId: null,
        transferId: null,
        commitmentId: row.id,
        scenarioId: null,
        payoffRuleId: null,
        sourceAccountId: null,
        targetAccountId: null,
        targetBalanceBeforePayment: null,
        maximumPayment: null,
        sourceBalanceAfterPayment: null,
        targetBalanceAfterPayment: null,
        unusedPaymentTransferAccountId: null,
        unusedPaymentAmount: null
      });

      const nextDueDate = advanceDueDate(occurrenceDate, row.frequency);
      if (!nextDueDate) break;
      occurrenceDate = nextDueDate;
    }
  }

  return items;
};

const getScenarioCommitmentItems = async (accountId: string, asOfDate: string, windowEndDate: string, scenarioIds: string[]): Promise<RawProjectionItem[]> => {
  if (!scenarioIds.length) return [];

  const rows = await db
    .select({
      id: futureCommitments.id,
      scenarioId: futureCommitments.scenarioId,
      kind: futureCommitments.kind,
      name: futureCommitments.name,
      accountId: futureCommitments.accountId,
      transferFromAccountId: futureCommitments.transferFromAccountId,
      transferFromAccountName: transferFromAccounts.name,
      transferFromAccountType: transferFromAccounts.type,
      transferToAccountId: futureCommitments.transferToAccountId,
      transferToAccountName: transferToAccounts.name,
      transferToAccountType: transferToAccounts.type,
      amount: futureCommitments.amount,
      frequency: futureCommitments.frequency,
      nextDueDate: futureCommitments.nextDueDate,
      endDate: futureCommitments.endDate,
      payeeName: payees.name,
      categoryName: categories.name
    })
    .from(futureCommitments)
    .leftJoin(transferFromAccounts, eq(futureCommitments.transferFromAccountId, transferFromAccounts.id))
    .leftJoin(transferToAccounts, eq(futureCommitments.transferToAccountId, transferToAccounts.id))
    .leftJoin(payees, eq(futureCommitments.payeeId, payees.id))
    .leftJoin(categories, eq(futureCommitments.categoryId, categories.id))
    .where(
      and(
        commitmentAccountFilter(accountId),
        inArray(futureCommitments.scenarioId, scenarioIds),
        eq(futureCommitments.includeInBaseline, false),
        eq(futureCommitments.active, true),
        lte(futureCommitments.nextDueDate, windowEndDate)
      )
    );

  const items: RawProjectionItem[] = [];

  for (const row of rows) {
    let occurrenceDate = row.nextDueDate;
    while (occurrenceDate <= asOfDate) {
      const nextDueDate = advanceDueDate(occurrenceDate, row.frequency);
      if (!nextDueDate) {
        occurrenceDate = "";
        break;
      }
      occurrenceDate = nextDueDate;
    }

    while (occurrenceDate && occurrenceDate <= windowEndDate && (!row.endDate || occurrenceDate <= row.endDate)) {
      items.push({
        id: `${row.scenarioId}:${row.id}:${occurrenceDate}`,
        accountId,
        source: "scenario_commitment",
        date: occurrenceDate,
        amountCents: commitmentAmountCentsForAccount(row, accountId),
        name: commitmentName(row),
        payeeName: row.payeeName,
        categoryName: row.categoryName,
        status: null,
        transactionId: null,
        transferId: null,
        commitmentId: row.id,
        scenarioId: row.scenarioId,
        payoffRuleId: null,
        sourceAccountId: null,
        targetAccountId: null,
        targetBalanceBeforePayment: null,
        maximumPayment: null,
        sourceBalanceAfterPayment: null,
        targetBalanceAfterPayment: null,
        unusedPaymentTransferAccountId: null,
        unusedPaymentAmount: null
      });

      const nextDueDate = advanceDueDate(occurrenceDate, row.frequency);
      if (!nextDueDate) break;
      occurrenceDate = nextDueDate;
    }
  }

  return items;
};

type ProjectionAccount = Pick<typeof accounts.$inferSelect, "id" | "name" | "type" | "statementChainBalance">;

type ProjectionPayoffRule = {
  id: string;
  targetAccountId: string;
  targetAccountName: string;
  sourceAccountId: string;
  sourceAccountName: string;
  unusedPaymentTransferAccountId: string | null;
  unusedPaymentTransferAccountName: string | null;
  monthlyPaymentDay: number;
  maximumPayment: string;
  startDate: string;
  nextDueDate: string | null;
  endDate: string | null;
};

const getApplicablePayoffRules = async (accountId: string, asOfDate: string, windowEndDate: string): Promise<ProjectionPayoffRule[]> =>
  db
    .select({
      id: accountForecastPayoffRules.id,
      targetAccountId: accountForecastPayoffRules.targetAccountId,
      targetAccountName: payoffTargetAccounts.name,
      sourceAccountId: accountForecastPayoffRules.sourceAccountId,
      sourceAccountName: payoffSourceAccounts.name,
      unusedPaymentTransferAccountId: accountForecastPayoffRules.unusedPaymentTransferAccountId,
      unusedPaymentTransferAccountName: payoffUnusedTransferAccounts.name,
      monthlyPaymentDay: accountForecastPayoffRules.monthlyPaymentDay,
      maximumPayment: accountForecastPayoffRules.maximumPayment,
      startDate: accountForecastPayoffRules.startDate,
      nextDueDate: accountForecastPayoffRules.nextDueDate,
      endDate: accountForecastPayoffRules.endDate
    })
    .from(accountForecastPayoffRules)
    .innerJoin(payoffTargetAccounts, eq(accountForecastPayoffRules.targetAccountId, payoffTargetAccounts.id))
    .innerJoin(payoffSourceAccounts, eq(accountForecastPayoffRules.sourceAccountId, payoffSourceAccounts.id))
    .leftJoin(payoffUnusedTransferAccounts, eq(accountForecastPayoffRules.unusedPaymentTransferAccountId, payoffUnusedTransferAccounts.id))
    .where(
      and(
        eq(accountForecastPayoffRules.active, true),
        eq(payoffTargetAccounts.active, true),
        eq(payoffSourceAccounts.active, true),
        or(isNull(accountForecastPayoffRules.unusedPaymentTransferAccountId), eq(payoffUnusedTransferAccounts.active, true)),
        or(
          eq(accountForecastPayoffRules.targetAccountId, accountId),
          eq(accountForecastPayoffRules.sourceAccountId, accountId),
          eq(accountForecastPayoffRules.unusedPaymentTransferAccountId, accountId)
        ),
        lte(accountForecastPayoffRules.startDate, windowEndDate),
        or(isNull(accountForecastPayoffRules.endDate), gt(accountForecastPayoffRules.endDate, asOfDate))
      )
    )
    .orderBy(asc(accountForecastPayoffRules.monthlyPaymentDay), asc(accountForecastPayoffRules.id));

const getLegacyRuleOccurrenceDates = (rule: ProjectionPayoffRule, asOfDate: string, windowEndDate: string) => {
  const dates: string[] = [];
  const start = new Date(`${asOfDate}T00:00:00.000Z`);
  const end = new Date(`${windowEndDate}T00:00:00.000Z`);
  let year = start.getUTCFullYear();
  let month = start.getUTCMonth() + 1;

  while (year < end.getUTCFullYear() || (year === end.getUTCFullYear() && month <= end.getUTCMonth() + 1)) {
    const occurrenceDate = monthlyRuleDate(year, month, rule.monthlyPaymentDay);
    if (
      occurrenceDate > asOfDate &&
      occurrenceDate <= windowEndDate &&
      occurrenceDate >= rule.startDate &&
      (!rule.endDate || occurrenceDate <= rule.endDate)
    ) {
      dates.push(occurrenceDate);
    }

    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }

  return dates;
};

const getRuleOccurrenceDates = (rule: ProjectionPayoffRule, asOfDate: string, windowEndDate: string) => {
  if (!rule.nextDueDate) return getLegacyRuleOccurrenceDates(rule, asOfDate, windowEndDate);

  const dates: string[] = [];
  let occurrenceDate = rule.nextDueDate;
  while (occurrenceDate < rule.startDate) {
    const advancedDate = advanceDueDate(occurrenceDate, "monthly");
    if (!advancedDate || advancedDate === occurrenceDate) return dates;
    occurrenceDate = advancedDate;
  }
  if (rule.endDate && occurrenceDate > rule.endDate) return dates;

  while (occurrenceDate <= windowEndDate) {
    if (
      occurrenceDate <= windowEndDate &&
      (!rule.endDate || occurrenceDate <= rule.endDate)
    ) {
      dates.push(occurrenceDate);
    }

    const advancedDate = advanceDueDate(occurrenceDate, "monthly");
    if (!advancedDate || advancedDate === occurrenceDate) break;
    occurrenceDate = advancedDate;
  }

  return dates;
};

const getProjectionAccounts = async (accountIds: string[]): Promise<ProjectionAccount[]> => {
  const uniqueIds = [...new Set(accountIds)];
  if (!uniqueIds.length) return [];
  return db
    .select({
      id: accounts.id,
      name: accounts.name,
      type: accounts.type,
      statementChainBalance: accounts.statementChainBalance
    })
    .from(accounts)
    .where(inArray(accounts.id, uniqueIds));
};

const getOrdinaryItemsForAccounts = async (
  accountIds: string[],
  asOfDate: string,
  windowEndDate: string,
  scenarioIds: string[]
) => {
  const batches = await Promise.all(
    accountIds.map(async (id) => [
      ...(await getFutureCommitmentItems(id, asOfDate, windowEndDate)),
      ...(await getFutureTransactionItems(id, asOfDate, windowEndDate)),
      ...(await getScenarioCommitmentItems(id, asOfDate, windowEndDate, scenarioIds))
    ])
  );
  return batches.flat().sort(compareItems);
};

export const getAccountProjection = async (accountId: string, input: ProjectionInput = {}): Promise<AccountProjection | null> => {
  const [account] = await db
    .select({
      id: accounts.id,
      name: accounts.name,
      type: accounts.type,
      statementChainBalance: accounts.statementChainBalance
    })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .limit(1);

  if (!account) return null;

  const asOfDate = input.asOfDate ?? isoToday();
  const windowDays = normalizeProjectionWindowDays(input.windowDays);
  const windowEndDate = addDays(asOfDate, windowDays);
  const selectedScenarioIds = await listActiveScenarioIdsForAccount(account.id, (input.scenarioIds ?? []).filter(Boolean));
  const payoffRules = await getApplicablePayoffRules(account.id, asOfDate, windowEndDate);
  const projectionAccounts = await getProjectionAccounts([
    account.id,
    ...payoffRules.flatMap((rule) => [
      rule.sourceAccountId,
      rule.targetAccountId,
      rule.unusedPaymentTransferAccountId
    ].filter((id): id is string => Boolean(id)))
  ]);
  const projectionAccountIds = projectionAccounts.map((item) => item.id);
  const accountMap = new Map(projectionAccounts.map((item) => [item.id, item]));
  const selectedAccount = accountMap.get(account.id) ?? account;
  const startBalanceEntries = await Promise.all(
    projectionAccounts.map(async (item) => [item.id, await getProjectionStartBalanceCents(item.id, item.statementChainBalance, asOfDate)] as const)
  );
  const runningBalances = new Map(startBalanceEntries);
  const projectionStartBalanceCents = runningBalances.get(account.id) ?? 0;
  const allItems = await getOrdinaryItemsForAccounts(projectionAccountIds, asOfDate, windowEndDate, selectedScenarioIds);
  const ordinaryItemsByDate = new Map<string, RawProjectionItem[]>();
  for (const item of allItems) {
    const itemsForDate = ordinaryItemsByDate.get(item.date) ?? [];
    itemsForDate.push(item);
    ordinaryItemsByDate.set(item.date, itemsForDate);
  }
  const payoffRulesByDate = new Map<string, ProjectionPayoffRule[]>();
  for (const rule of payoffRules) {
    for (const date of getRuleOccurrenceDates(rule, asOfDate, windowEndDate)) {
      const rulesForDate = payoffRulesByDate.get(date) ?? [];
      rulesForDate.push(rule);
      payoffRulesByDate.set(date, rulesForDate);
    }
  }
  const projectionDates = [...new Set([...ordinaryItemsByDate.keys(), ...payoffRulesByDate.keys()])].sort();

  let selectedRunningBalanceCents = projectionStartBalanceCents;
  let projectedLowBalanceCents = projectionStartBalanceCents;
  let projectedHighBalanceCents = projectionStartBalanceCents;
  const warningDates = new Set<string>();
  const warnOnNegativeBalance = assetAccountTypes.has(selectedAccount.type);
  const projectedItems: ProjectionItem[] = [];

  const pushSelectedItem = (item: RawProjectionItem) => {
    selectedRunningBalanceCents = runningBalances.get(account.id) ?? selectedRunningBalanceCents;
    projectedLowBalanceCents = Math.min(projectedLowBalanceCents, selectedRunningBalanceCents);
    projectedHighBalanceCents = Math.max(projectedHighBalanceCents, selectedRunningBalanceCents);
    if (warnOnNegativeBalance && selectedRunningBalanceCents < 0) warningDates.add(item.date);

    projectedItems.push({
      id: item.id,
      source: item.source,
      date: item.date,
      amount: toMoney(item.amountCents),
      runningBalance: toMoney(selectedRunningBalanceCents),
      name: item.name,
      payeeName: item.payeeName,
      categoryName: item.categoryName,
      status: item.status,
      transactionId: item.transactionId,
      transferId: item.transferId,
      commitmentId: item.commitmentId,
      scenarioId: item.scenarioId,
      payoffRuleId: item.payoffRuleId,
      sourceAccountId: item.sourceAccountId,
      targetAccountId: item.targetAccountId,
      targetBalanceBeforePayment: item.targetBalanceBeforePaymentCents === undefined ? null : toMoney(item.targetBalanceBeforePaymentCents),
      maximumPayment: item.maximumPaymentCents === undefined ? null : toMoney(item.maximumPaymentCents),
      sourceBalanceAfterPayment: item.sourceBalanceAfterPaymentCents === undefined ? null : toMoney(item.sourceBalanceAfterPaymentCents),
      targetBalanceAfterPayment: item.targetBalanceAfterPaymentCents === undefined ? null : toMoney(item.targetBalanceAfterPaymentCents),
      unusedPaymentTransferAccountId: item.unusedPaymentTransferAccountId,
      unusedPaymentAmount: item.unusedPaymentAmountCents === undefined ? null : toMoney(item.unusedPaymentAmountCents)
    });
  };

  for (const date of projectionDates) {
    for (const item of ordinaryItemsByDate.get(date) ?? []) {
      runningBalances.set(item.accountId, (runningBalances.get(item.accountId) ?? 0) + item.amountCents);
      if (item.accountId === account.id) pushSelectedItem(item);
    }

    for (const rule of (payoffRulesByDate.get(date) ?? []).sort((left, right) => left.id.localeCompare(right.id))) {
      const targetBalanceBeforePaymentCents = runningBalances.get(rule.targetAccountId) ?? 0;
      if (targetBalanceBeforePaymentCents <= 0) continue;

      const maximumPaymentCents = toCents(rule.maximumPayment);
      const paymentCents = maximumPaymentCents === 0 ? targetBalanceBeforePaymentCents : Math.min(targetBalanceBeforePaymentCents, maximumPaymentCents);
      if (paymentCents <= 0) continue;

      const sourceBalanceAfterPaymentCents = (runningBalances.get(rule.sourceAccountId) ?? 0) - paymentCents;
      const targetBalanceAfterPaymentCents = targetBalanceBeforePaymentCents - paymentCents;
      runningBalances.set(rule.sourceAccountId, sourceBalanceAfterPaymentCents);
      runningBalances.set(rule.targetAccountId, targetBalanceAfterPaymentCents);

      const sourceItem: RawProjectionItem = {
        id: `${rule.id}:${date}:source`,
        accountId: rule.sourceAccountId,
        source: "calculated_payoff",
        date,
        amountCents: -paymentCents,
        name: `Calculated Forecast Payoff: ${rule.targetAccountName}`,
        payeeName: null,
        categoryName: null,
        status: null,
        transactionId: null,
        transferId: null,
        commitmentId: null,
        scenarioId: null,
        payoffRuleId: rule.id,
        sourceAccountId: rule.sourceAccountId,
        targetAccountId: rule.targetAccountId,
        targetBalanceBeforePayment: null,
        maximumPayment: null,
        sourceBalanceAfterPayment: null,
        targetBalanceAfterPayment: null,
        unusedPaymentTransferAccountId: null,
        unusedPaymentAmount: null,
        targetBalanceBeforePaymentCents,
        maximumPaymentCents,
        sourceBalanceAfterPaymentCents,
        targetBalanceAfterPaymentCents
      };
      const targetItem: RawProjectionItem = {
        ...sourceItem,
        id: `${rule.id}:${date}:target`,
        accountId: rule.targetAccountId,
        amountCents: -paymentCents,
        name: `Calculated Forecast Payoff: ${rule.sourceAccountName} → ${rule.targetAccountName}`
      };

      if (account.id === sourceItem.accountId) pushSelectedItem(sourceItem);
      if (account.id === targetItem.accountId) pushSelectedItem(targetItem);

      const unusedPaymentCents = maximumPaymentCents - paymentCents;
      if (unusedPaymentCents > 0 && rule.unusedPaymentTransferAccountId && rule.unusedPaymentTransferAccountName) {
        const sourceAfterUnusedTransferCents = (runningBalances.get(rule.sourceAccountId) ?? 0) - unusedPaymentCents;
        const destinationAfterUnusedTransferCents = (runningBalances.get(rule.unusedPaymentTransferAccountId) ?? 0) + unusedPaymentCents;
        runningBalances.set(rule.sourceAccountId, sourceAfterUnusedTransferCents);
        runningBalances.set(rule.unusedPaymentTransferAccountId, destinationAfterUnusedTransferCents);

        const unusedSourceItem: RawProjectionItem = {
          id: `${rule.id}:${date}:unused-source`,
          accountId: rule.sourceAccountId,
          source: "calculated_payoff_unused_transfer",
          date,
          amountCents: -unusedPaymentCents,
          name: `Calculated Forecast Payoff Unused Payment Transfer: ${rule.unusedPaymentTransferAccountName}`,
          payeeName: null,
          categoryName: null,
          status: null,
          transactionId: null,
          transferId: null,
          commitmentId: null,
          scenarioId: null,
          payoffRuleId: rule.id,
          sourceAccountId: rule.sourceAccountId,
          targetAccountId: rule.targetAccountId,
          targetBalanceBeforePayment: null,
          maximumPayment: null,
          sourceBalanceAfterPayment: null,
          targetBalanceAfterPayment: null,
          unusedPaymentTransferAccountId: rule.unusedPaymentTransferAccountId,
          unusedPaymentAmount: null,
          unusedPaymentAmountCents: unusedPaymentCents
        };
        const unusedDestinationItem: RawProjectionItem = {
          ...unusedSourceItem,
          id: `${rule.id}:${date}:unused-destination`,
          accountId: rule.unusedPaymentTransferAccountId,
          amountCents: unusedPaymentCents,
          name: `Calculated Forecast Payoff Unused Payment Transfer: ${rule.targetAccountName} → ${rule.unusedPaymentTransferAccountName}`
        };

        if (account.id === unusedSourceItem.accountId) pushSelectedItem(unusedSourceItem);
        if (account.id === unusedDestinationItem.accountId) pushSelectedItem(unusedDestinationItem);
      }
    }
  }

  return {
    account: {
      id: account.id,
      name: account.name,
      type: account.type
    },
    asOfDate,
    windowDays,
    windowEndDate,
    projectionStartBalance: toMoney(projectionStartBalanceCents),
    projectedEndingBalance: toMoney(selectedRunningBalanceCents),
    projectedLowBalance: toMoney(projectedLowBalanceCents),
    projectedHighBalance: toMoney(projectedHighBalanceCents),
    warningDates: [...warningDates],
    mode: selectedScenarioIds.length ? "scenario" : "baseline",
    selectedScenarioIds,
    items: projectedItems
  };
};
