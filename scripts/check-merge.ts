import { and, eq, inArray } from "drizzle-orm";
import { db, pool } from "../src/db/index.js";
import {
  accounts,
  accountStatements,
  categories,
  futureCommitments,
  payees,
  savedTransactions,
  scenarioAccounts,
  scenarioAdjustments,
  scenarios,
  tags,
  transactionTags,
  transactions
} from "../src/db/schema.js";
import { Accounts } from "../src/services/accounts.service.js";
import { getAccountRegister } from "../src/services/accountRegister.service.js";
import { mergeCategories, mergePayees, mergeTags } from "../src/services/entityMerge.service.js";
import { getAccountProjection } from "../src/services/projections.service.js";

const accountName = "Merge Smoke Account";
const payeeNames = ["Merge Smoke Payee A", "Merge Smoke Payee B"];
const categoryNames = ["Merge Smoke Category A", "Merge Smoke Category B"];
const tagNames = ["Merge Smoke Tag A", "Merge Smoke Tag B"];
const scenarioName = "Merge Smoke Scenario";
const savedTransactionName = "Merge Smoke Saved Transaction";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const cleanup = async () => {
  const scenarioRows = await db.select({ id: scenarios.id }).from(scenarios).where(eq(scenarios.name, scenarioName));
  const scenarioIds = scenarioRows.map((scenario) => scenario.id);
  if (scenarioIds.length) {
    await db.delete(scenarioAdjustments).where(inArray(scenarioAdjustments.scenarioId, scenarioIds));
    await db.delete(scenarioAccounts).where(inArray(scenarioAccounts.scenarioId, scenarioIds));
    await db.delete(futureCommitments).where(inArray(futureCommitments.scenarioId, scenarioIds));
    await db.delete(scenarios).where(inArray(scenarios.id, scenarioIds));
  }

  const accountRows = await db.select({ id: accounts.id }).from(accounts).where(eq(accounts.name, accountName));
  const accountIds = accountRows.map((account) => account.id);
  if (accountIds.length) {
    await db.delete(savedTransactions).where(inArray(savedTransactions.accountId, accountIds));
    await db.delete(futureCommitments).where(inArray(futureCommitments.accountId, accountIds));
    await db.delete(transactions).where(inArray(transactions.accountId, accountIds));
    await db.delete(accountStatements).where(inArray(accountStatements.accountId, accountIds));
    await db.delete(accounts).where(inArray(accounts.id, accountIds));
  }

  await db.delete(payees).where(inArray(payees.name, payeeNames));
  await db.delete(categories).where(inArray(categories.name, categoryNames));
  await db.delete(tags).where(inArray(tags.name, tagNames));
};

const main = async () => {
  await cleanup();

  const account = await Accounts.createAccount({
    name: accountName,
    type: "checking",
    startingInformation: { balance: "1000.00", date: "2026-01-01" }
  });
  const [survivingPayee, mergedPayee] = await db.insert(payees).values(payeeNames.map((name) => ({ name }))).returning();
  const [survivingCategory, mergedCategory] = await db
    .insert(categories)
    .values(categoryNames.map((name, index) => ({ name, type: "expense" as const, displayOrder: 900 + index })))
    .returning();
  const [survivingTag, mergedTag] = await db
    .insert(tags)
    .values(tagNames.map((name, index) => ({ name, normalizedName: name.toLowerCase(), color: index === 0 ? "blue" : "green" })))
    .returning();
  const [scenario] = await db.insert(scenarios).values({ name: scenarioName }).returning();
  await db.insert(scenarioAccounts).values({ scenarioId: scenario.id, accountId: account.id });

  await db.insert(transactions).values([
    {
      accountId: account.id,
      date: "2026-07-01",
      amount: "-25.00",
      status: "cleared",
      payeeId: mergedPayee.id,
      categoryId: mergedCategory.id,
      description: "Merge cleared transaction"
    },
    {
      accountId: account.id,
      date: "2026-07-02",
      amount: "-10.00",
      status: "entered",
      payeeId: survivingPayee.id,
      categoryId: survivingCategory.id,
      description: "Merge entered transaction"
    }
  ]);
  const [taggedTransaction] = await db
    .select({ id: transactions.id })
    .from(transactions)
    .where(eq(transactions.description, "Merge cleared transaction"))
    .limit(1);
  await db.insert(transactionTags).values({ transactionId: taggedTransaction.id, tagId: mergedTag.id });
  await db.insert(futureCommitments).values([
    {
      name: "Merge Smoke Baseline Commitment",
      accountId: account.id,
      payeeId: mergedPayee.id,
      categoryId: mergedCategory.id,
      amount: "-40.00",
      frequency: "once",
      nextDueDate: "2026-07-10",
      startDate: "2026-07-01"
    },
    {
      name: "Merge Smoke Scenario Commitment",
      accountId: account.id,
      scenarioId: scenario.id,
      includeInBaseline: false,
      payeeId: mergedPayee.id,
      categoryId: mergedCategory.id,
      amount: "-15.00",
      frequency: "once",
      nextDueDate: "2026-07-11",
      startDate: "2026-07-01"
    }
  ]);
  await db.insert(scenarioAdjustments).values({
    scenarioId: scenario.id,
    accountId: account.id,
    date: "2026-07-12",
    amount: "-12.00",
    payeeId: mergedPayee.id,
    categoryId: mergedCategory.id,
    description: "Merge scenario adjustment"
  });
  await db.insert(savedTransactions).values({
    name: savedTransactionName,
    accountId: account.id,
    payeeId: mergedPayee.id,
    categoryId: mergedCategory.id,
    defaultAmount: "-8.00",
    description: "Merge saved transaction"
  });

  const beforeRegister = await getAccountRegister(account.id);
  const beforeProjection = await getAccountProjection(account.id, { asOfDate: "2026-07-01", windowDays: 20, scenarioIds: [scenario.id] });
  assert(beforeRegister, "Register should load before merge.");
  assert(beforeProjection, "Projection should load before merge.");

  const beforeSummary = JSON.stringify(beforeRegister.balanceSummary);
  const beforeRegisterAmounts = beforeRegister.rows.map((row) => `${row.date}:${row.amount}:${row.balance ?? ""}`).join("|");
  const beforeProjectionAmounts = beforeProjection.items.map((item) => `${item.date}:${item.amount}:${item.runningBalance}`).join("|");

  await mergePayees([survivingPayee.id, mergedPayee.id], survivingPayee.id);
  await mergeCategories([survivingCategory.id, mergedCategory.id], survivingCategory.id);
  await mergeTags([survivingTag.id, mergedTag.id], survivingTag.id);

  const afterRegister = await getAccountRegister(account.id);
  const afterProjection = await getAccountProjection(account.id, { asOfDate: "2026-07-01", windowDays: 20, scenarioIds: [scenario.id] });
  assert(afterRegister, "Register should load after merge.");
  assert(afterProjection, "Projection should load after merge.");

  assert(JSON.stringify(afterRegister.balanceSummary) === beforeSummary, "Register totals should remain unchanged after merge.");
  assert(afterRegister.rows.map((row) => `${row.date}:${row.amount}:${row.balance ?? ""}`).join("|") === beforeRegisterAmounts, "Register row amounts and balances should remain unchanged after merge.");
  assert(afterProjection.items.map((item) => `${item.date}:${item.amount}:${item.runningBalance}`).join("|") === beforeProjectionAmounts, "Forecast amounts and projected balances should remain unchanged after merge.");

  const [mergedPayeeRow] = await db.select().from(payees).where(eq(payees.id, mergedPayee.id)).limit(1);
  const [mergedCategoryRow] = await db.select().from(categories).where(eq(categories.id, mergedCategory.id)).limit(1);
  const [mergedTagRow] = await db.select().from(tags).where(eq(tags.id, mergedTag.id)).limit(1);
  assert(mergedPayeeRow && !mergedPayeeRow.active, "Merged-away payee should be archived.");
  assert(mergedCategoryRow && !mergedCategoryRow.active, "Merged-away category should be archived.");
  assert(mergedTagRow && !mergedTagRow.active, "Merged-away tag should be archived.");

  const oldPayeeReferences = await Promise.all([
    db.select({ id: transactions.id }).from(transactions).where(eq(transactions.payeeId, mergedPayee.id)),
    db.select({ id: futureCommitments.id }).from(futureCommitments).where(eq(futureCommitments.payeeId, mergedPayee.id)),
    db.select({ id: scenarioAdjustments.id }).from(scenarioAdjustments).where(eq(scenarioAdjustments.payeeId, mergedPayee.id)),
    db.select({ id: savedTransactions.id }).from(savedTransactions).where(eq(savedTransactions.payeeId, mergedPayee.id))
  ]);
  const oldCategoryReferences = await Promise.all([
    db.select({ id: transactions.id }).from(transactions).where(eq(transactions.categoryId, mergedCategory.id)),
    db.select({ id: futureCommitments.id }).from(futureCommitments).where(eq(futureCommitments.categoryId, mergedCategory.id)),
    db.select({ id: scenarioAdjustments.id }).from(scenarioAdjustments).where(eq(scenarioAdjustments.categoryId, mergedCategory.id)),
    db.select({ id: savedTransactions.id }).from(savedTransactions).where(eq(savedTransactions.categoryId, mergedCategory.id))
  ]);

  assert(oldPayeeReferences.every((rows) => rows.length === 0), "Merged-away payee should have no remaining references.");
  assert(oldCategoryReferences.every((rows) => rows.length === 0), "Merged-away category should have no remaining references.");
  const oldTagReferences = await db.select({ transactionId: transactionTags.transactionId }).from(transactionTags).where(eq(transactionTags.tagId, mergedTag.id));
  const newTagReferences = await db
    .select({ transactionId: transactionTags.transactionId })
    .from(transactionTags)
    .where(and(eq(transactionTags.tagId, survivingTag.id), eq(transactionTags.transactionId, taggedTransaction.id)));
  assert(oldTagReferences.length === 0, "Merged-away tag should have no remaining associations.");
  assert(newTagReferences.length === 1, "Surviving tag should keep merged transaction associations.");

  const [savedTransaction] = await db
    .select()
    .from(savedTransactions)
    .where(and(eq(savedTransactions.name, savedTransactionName), eq(savedTransactions.accountId, account.id)))
    .limit(1);
  assert(savedTransaction?.payeeId === survivingPayee.id, "Saved transaction should reference surviving payee.");
  assert(savedTransaction?.categoryId === survivingCategory.id, "Saved transaction should reference surviving category.");

  await cleanup();
};

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
