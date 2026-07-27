import { eq, inArray, like } from "drizzle-orm";
import { db, pool } from "../src/db/index.js";
import { accountForecastPayoffRules, accounts, accountStatements, futureCommitments, scenarios, transactions } from "../src/db/schema.js";
import {
  buildPayoffReminderState,
  buildPayoffTransferPrefill,
  createPayoffTransferAndAdvance,
  saveAccountForecastPayoffRule,
  skipPayoffRuleOccurrence
} from "../src/services/accountForecastPayoffRules.service.js";
import { Accounts } from "../src/services/accounts.service.js";
import { createScenario } from "../src/services/scenarios.service.js";
import { createScenarioCommitment } from "../src/services/futureCommitments.service.js";
import { getAccountProjection } from "../src/services/projections.service.js";

const accountPrefix = "Payoff Rule Smoke";
const scenarioPrefix = "Payoff Rule Scenario";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
  console.log(`  [ok] ${message}`);
}

const assertSafeDatabase = () => {
  const url = process.env.DATABASE_URL ?? "";
  if (!url || /persfinance_dev/i.test(url)) {
    throw new Error("Refusing to run payoff-rule checks against persfinance_dev. Provide an isolated DATABASE_URL.");
  }
};

const cleanup = async () => {
  const scenarioRows = await db.select({ id: scenarios.id }).from(scenarios).where(like(scenarios.name, `${scenarioPrefix}%`));
  const scenarioIds = scenarioRows.map((row) => row.id);
  if (scenarioIds.length) {
    await db.delete(futureCommitments).where(inArray(futureCommitments.scenarioId, scenarioIds));
    await db.delete(scenarios).where(inArray(scenarios.id, scenarioIds));
  }

  const accountRows = await db.select({ id: accounts.id }).from(accounts).where(like(accounts.name, `${accountPrefix}%`));
  const accountIds = accountRows.map((row) => row.id);
  if (accountIds.length) {
    await db.delete(accountForecastPayoffRules).where(inArray(accountForecastPayoffRules.targetAccountId, accountIds));
    await db.delete(transactions).where(inArray(transactions.accountId, accountIds));
    await db.delete(accountStatements).where(inArray(accountStatements.accountId, accountIds));
    await db.delete(accounts).where(inArray(accounts.id, accountIds));
  }
};

const createAccount = async (name: string, type: typeof accounts.$inferInsert.type, balance: string) =>
  Accounts.createAccount({
    name,
    type,
    startingInformation: { balance, date: "2026-01-01" }
  });

const createRule = async (
  targetAccountId: string,
  sourceAccountId: string,
  options: Partial<typeof accountForecastPayoffRules.$inferInsert> = {}
) => {
  const [rule] = await db
    .insert(accountForecastPayoffRules)
    .values({
      targetAccountId,
      sourceAccountId,
      active: true,
      monthlyPaymentDay: 20,
      maximumPayment: "1500.00",
      startDate: "2026-01-01",
      endDate: null,
      ...options
    })
    .returning();
  return rule;
};

const main = async () => {
  assertSafeDatabase();
  await cleanup();

  try {
    const source = await createAccount(`${accountPrefix} Source`, "checking", "1000.00");
    const fullCard = await createAccount(`${accountPrefix} Full Card`, "credit_card", "900.00");
    const partialCard = await createAccount(`${accountPrefix} Partial Card`, "credit_card", "2100.00");
    const zeroCard = await createAccount(`${accountPrefix} Zero Card`, "credit_card", "0.00");
    const creditCard = await createAccount(`${accountPrefix} Credit Card`, "credit_card", "-25.00");
    const inactiveCard = await createAccount(`${accountPrefix} Inactive Card`, "credit_card", "900.00");
    const unlimitedCard = await createAccount(`${accountPrefix} Unlimited Card`, "credit_card", "2100.00");
    const nextDueCard = await createAccount(`${accountPrefix} Next Due Card`, "credit_card", "100.00");
    const shortMonthNextDueCard = await createAccount(`${accountPrefix} Short Month Next Due Card`, "credit_card", "100.00");
    const overdueCard = await createAccount(`${accountPrefix} Overdue Card`, "credit_card", "500.00");
    const todayDueCard = await createAccount(`${accountPrefix} Today Due Card`, "credit_card", "300.00");
    const futureDueCard = await createAccount(`${accountPrefix} Future Due Card`, "credit_card", "400.00");
    const skipCard = await createAccount(`${accountPrefix} Skip Card`, "credit_card", "250.00");
    const payCard = await createAccount(`${accountPrefix} Pay Card`, "credit_card", "350.00");
    const archivedSource = await createAccount(`${accountPrefix} Archived Source`, "checking", "500.00");
    const emergencyFund = await createAccount(`${accountPrefix} Emergency Fund`, "savings", "100.00");
    const otherAsset = await createAccount(`${accountPrefix} Other Asset`, "other", "25.00");
    await db.update(accounts).set({ active: false }).where(eq(accounts.id, archivedSource.id));

    const fullRule = await saveAccountForecastPayoffRule(fullCard.data.id, {
      active: true,
      sourceAccountId: source.data.id,
      unusedPaymentTransferAccountId: null,
      monthlyPaymentDay: 20,
      maximumPayment: 1500,
      startDate: "2026-01-01",
      endDate: null
    });
    assert(fullRule?.nextDueDate === "2026-01-20", "New payoff rules should receive an initial next due date.");
    const fullProjection = await getAccountProjection(fullCard.data.id, { asOfDate: "2026-06-15", windowDays: 30 });
    assert(fullProjection?.items.some((item) => item.source === "calculated_payoff" && item.amount === "-900.00"), "Full payoff below cap should generate the exact amount owed.");
    assert(fullProjection?.projectedEndingBalance === "0.00", "Full payoff should bring target balance to zero.");

    await createRule(partialCard.data.id, source.data.id, { maximumPayment: "1500.00" });
    const partialProjection = await getAccountProjection(partialCard.data.id, { asOfDate: "2026-06-15", windowDays: 30 });
    assert(partialProjection?.items.some((item) => item.amount === "-1500.00"), "Partial payoff should be capped at maximum payment.");
    assert(partialProjection?.projectedEndingBalance === "600.00", "Partial payoff should leave the unpaid target balance.");
    const sourceProjection = await getAccountProjection(source.data.id, { asOfDate: "2026-06-15", windowDays: 30 });
    assert(sourceProjection?.projectedEndingBalance === "-1400.00", "Source account should decrease for multiple payoff rules and may project negative.");

    await createRule(unlimitedCard.data.id, source.data.id, { maximumPayment: "0.00" });
    const unlimitedProjection = await getAccountProjection(unlimitedCard.data.id, { asOfDate: "2026-06-15", windowDays: 30 });
    assert(unlimitedProjection?.items.some((item) => item.source === "calculated_payoff" && item.amount === "-2100.00" && item.maximumPayment === "0.00"), "Maximum payment of zero should pay the full projected payable balance.");
    assert(unlimitedProjection?.projectedEndingBalance === "0.00", "Unlimited payoff should bring the target balance to zero.");

    const nextDueRule = await saveAccountForecastPayoffRule(nextDueCard.data.id, {
      active: true,
      sourceAccountId: source.data.id,
      unusedPaymentTransferAccountId: null,
      monthlyPaymentDay: 20,
      maximumPayment: 0,
      startDate: "2026-01-21",
      endDate: null
    });
    assert(nextDueRule?.nextDueDate === "2026-02-20", "Initial next due date should advance to the next month when the payment day has passed.");

    const shortMonthNextDueRule = await saveAccountForecastPayoffRule(shortMonthNextDueCard.data.id, {
      active: true,
      sourceAccountId: source.data.id,
      unusedPaymentTransferAccountId: null,
      monthlyPaymentDay: 31,
      maximumPayment: 0,
      startDate: "2026-02-01",
      endDate: null
    });
    assert(shortMonthNextDueRule?.nextDueDate === "2026-02-28", "Initial next due date should clamp to the final calendar day for short months.");

    const overdueRule = await createRule(overdueCard.data.id, source.data.id, { nextDueDate: "2026-05-20", maximumPayment: "500.00" });
    const overdueProjection = await getAccountProjection(overdueCard.data.id, { asOfDate: "2026-06-15", windowDays: 30 });
    assert(overdueProjection?.items.some((item) => item.source === "calculated_payoff" && item.date === "2026-05-20"), "Overdue payoff should remain on its original scheduled date.");

    await createRule(todayDueCard.data.id, source.data.id, { nextDueDate: "2026-06-15", maximumPayment: "300.00" });
    const todayDueProjection = await getAccountProjection(todayDueCard.data.id, { asOfDate: "2026-06-15", windowDays: 30 });
    assert(todayDueProjection?.items.some((item) => item.source === "calculated_payoff" && item.date === "2026-06-15"), "Payoff due today should be generated today.");

    const futureDueRule = await createRule(futureDueCard.data.id, source.data.id, { nextDueDate: "2026-08-05", maximumPayment: "400.00" });
    const futureReminder = await buildPayoffReminderState(futureDueCard.data.id, "2026-07-27");
    assert(futureReminder?.status === "upcoming" && futureReminder.formattedNextDueDate === "August 5, 2026", "Future payoff reminder should show an upcoming Auto-Pay notice.");
    const dueReminder = await buildPayoffReminderState(todayDueCard.data.id, "2026-06-15");
    assert(dueReminder?.status === "due" && dueReminder.formattedNextDueDate === "June 15, 2026", "Due payoff reminder should show a due Auto-Pay notice.");

    const skipRule = await createRule(skipCard.data.id, source.data.id, { nextDueDate: "2026-06-05", maximumPayment: "250.00" });
    const beforeSkipTransactionCount = await db.select({ id: transactions.id }).from(transactions);
    const skippedRule = await skipPayoffRuleOccurrence(skipCard.data.id, skipRule.id);
    const afterSkipTransactionCount = await db.select({ id: transactions.id }).from(transactions);
    assert(skippedRule?.nextDueDate === "2026-07-05", "Skip should advance the payoff next due date by one month.");
    assert(beforeSkipTransactionCount.length === afterSkipTransactionCount.length, "Skip should not create transactions.");

    const payRule = await createRule(payCard.data.id, source.data.id, { nextDueDate: "2026-06-05", maximumPayment: "350.00" });
    const payPrefill = await buildPayoffTransferPrefill(payCard.data.id, "2026-06-15");
    assert(
      payPrefill?.sourceAccountId === source.data.id &&
      payPrefill.destinationAccountId === payCard.data.id &&
      payPrefill.amount === "350.00" &&
      payPrefill.date === "2026-06-15",
      "Pay should prefill the normal transfer workflow with source, target, amount, and today."
    );
    const beforePayRows = await db.select({ id: transactions.id }).from(transactions).where(inArray(transactions.accountId, [source.data.id, payCard.data.id]));
    await createPayoffTransferAndAdvance(payCard.data.id, payRule.id, {
      date: "2026-06-15",
      amount: 350,
      sourceAccountId: source.data.id,
      destinationAccountId: payCard.data.id,
      status: "entered",
      notes: "Auto-Pay smoke"
    });
    const [advancedPayRule] = await db.select().from(accountForecastPayoffRules).where(eq(accountForecastPayoffRules.id, payRule.id));
    const afterPayRows = await db.select({ id: transactions.id }).from(transactions).where(inArray(transactions.accountId, [source.data.id, payCard.data.id]));
    assert(advancedPayRule?.nextDueDate === "2026-07-05", "Successful Pay should advance the payoff next due date.");
    assert(afterPayRows.length === beforePayRows.length + 2, "Successful Pay should create one linked transfer through the normal transaction workflow.");

    await createRule(zeroCard.data.id, source.data.id);
    const zeroProjection = await getAccountProjection(zeroCard.data.id, { asOfDate: "2026-06-15", windowDays: 30 });
    assert(!zeroProjection?.items.some((item) => item.source === "calculated_payoff"), "Zero target balance should not generate a payoff.");

    await createRule(creditCard.data.id, source.data.id);
    const creditProjection = await getAccountProjection(creditCard.data.id, { asOfDate: "2026-06-15", windowDays: 30 });
    assert(!creditProjection?.items.some((item) => item.source === "calculated_payoff"), "Credit balance should not generate a payoff.");

    await createRule(inactiveCard.data.id, source.data.id, { active: false });
    const inactiveProjection = await getAccountProjection(inactiveCard.data.id, { asOfDate: "2026-06-15", windowDays: 30 });
    assert(!inactiveProjection?.items.some((item) => item.source === "calculated_payoff"), "Inactive rule should not generate a payoff.");

    const archivedSourceCard = await createAccount(`${accountPrefix} Archived Source Card`, "credit_card", "300.00");
    await createRule(archivedSourceCard.data.id, archivedSource.id);
    const archivedSourceProjection = await getAccountProjection(archivedSourceCard.data.id, { asOfDate: "2026-06-15", windowDays: 30 });
    assert(!archivedSourceProjection?.items.some((item) => item.source === "calculated_payoff"), "Rule with archived source account should not generate a payoff.");

    const datedCard = await createAccount(`${accountPrefix} Dated Card`, "credit_card", "500.00");
    await createRule(datedCard.data.id, source.data.id, { startDate: "2026-07-01", endDate: "2026-07-31" });
    const beforeStartProjection = await getAccountProjection(datedCard.data.id, { asOfDate: "2026-06-15", windowDays: 10 });
    assert(!beforeStartProjection?.items.some((item) => item.source === "calculated_payoff"), "Start date outside the window should suppress payoff occurrences.");
    const inRangeProjection = await getAccountProjection(datedCard.data.id, { asOfDate: "2026-06-15", windowDays: 45 });
    assert(inRangeProjection?.items.some((item) => item.date === "2026-07-20"), "Start and end dates should allow in-range payoff occurrences.");
    const afterEndProjection = await getAccountProjection(datedCard.data.id, { asOfDate: "2026-07-21", windowDays: 45 });
    assert(!afterEndProjection?.items.some((item) => item.source === "calculated_payoff"), "End date should suppress later monthly occurrences.");

    const sameDayCard = await createAccount(`${accountPrefix} Same Day Card`, "credit_card", "1000.00");
    const [sameDayCharge] = await db
      .insert(transactions)
      .values({
        accountId: sameDayCard.data.id,
        date: "2026-06-20",
        amount: "400.00",
        status: "entered",
        description: "Same-day charge"
      })
      .returning();
    await createRule(sameDayCard.data.id, source.data.id);
    const sameDayProjection = await getAccountProjection(sameDayCard.data.id, { asOfDate: "2026-06-15", windowDays: 30 });
    const sameDayPayoff = sameDayProjection?.items.find((item) => item.source === "calculated_payoff");
    assert(sameDayPayoff?.targetBalanceBeforePayment === "1400.00", "Payoff should execute after ordinary same-day activity.");
    assert(sameDayProjection?.projectedEndingBalance === "0.00", "Same-day full payoff should include earlier same-day activity.");

    await db.update(transactions).set({ amount: "200.00" }).where(eq(transactions.id, sameDayCharge.id));
    const recalculatedProjection = await getAccountProjection(sameDayCard.data.id, { asOfDate: "2026-06-15", windowDays: 30 });
    const recalculatedPayoff = recalculatedProjection?.items.find((item) => item.source === "calculated_payoff");
    assert(recalculatedPayoff?.amount === "-1200.00", "Forecast recalculation should respond to changed future transactions.");

    const scenarioCard = await createAccount(`${accountPrefix} Scenario Card`, "credit_card", "1000.00");
    await createRule(scenarioCard.data.id, source.data.id);
    const scenario = await createScenario({ name: `${scenarioPrefix} Activity`, active: true });
    await createScenarioCommitment({
      scenarioId: scenario.id,
      name: "Scenario charge",
      accountId: scenarioCard.data.id,
      amount: "600.00",
      frequency: "once",
      nextDueDate: "2026-06-20",
      startDate: "2026-06-20",
      endDate: "2026-06-20",
      active: true
    });
    const scenarioProjection = await getAccountProjection(scenarioCard.data.id, {
      asOfDate: "2026-06-15",
      windowDays: 30,
      scenarioIds: [scenario.id]
    });
    const scenarioPayoff = scenarioProjection?.items.find((item) => item.source === "calculated_payoff");
    assert(scenarioPayoff?.amount === "-1500.00" && scenarioProjection?.projectedEndingBalance === "100.00", "Scenario activity should affect inherited payoff calculation.");

    const shortMonthCard = await createAccount(`${accountPrefix} Short Month Card`, "credit_card", "100.00");
    await createRule(shortMonthCard.data.id, source.data.id, { monthlyPaymentDay: 31, startDate: "2026-01-01" });
    const shortMonthProjection = await getAccountProjection(shortMonthCard.data.id, { asOfDate: "2026-02-01", windowDays: 30 });
    assert(shortMonthProjection?.items.some((item) => item.date === "2026-02-28"), "Payment days beyond month length should use the final calendar day.");

    const unchangedAccount = await createAccount(`${accountPrefix} No Rule Checking`, "checking", "75.00");
    const unchangedProjection = await getAccountProjection(unchangedAccount.data.id, { asOfDate: "2026-06-15", windowDays: 30 });
    assert(unchangedProjection?.projectedEndingBalance === "75.00" && unchangedProjection.items.length === 0, "Existing forecasts without rules should remain unchanged.");

    const noRedirectCard = await createAccount(`${accountPrefix} No Redirect Card`, "credit_card", "900.00");
    const redirectCard = await createAccount(`${accountPrefix} Redirect Card`, "credit_card", "900.00");
    await createRule(noRedirectCard.data.id, source.data.id, { maximumPayment: "1500.00" });
    await createRule(redirectCard.data.id, source.data.id, {
      maximumPayment: "1500.00",
      unusedPaymentTransferAccountId: emergencyFund.data.id
    });
    const beforeRedirectTransactionCount = await db.select({ id: transactions.id }).from(transactions);
    const noRedirectProjection = await getAccountProjection(noRedirectCard.data.id, { asOfDate: "2026-06-15", windowDays: 30 });
    const redirectProjection = await getAccountProjection(redirectCard.data.id, { asOfDate: "2026-06-15", windowDays: 30 });
    const noRedirectPayoff = noRedirectProjection?.items.find((item) => item.source === "calculated_payoff");
    const redirectPayoff = redirectProjection?.items.find((item) => item.source === "calculated_payoff");
    assert(noRedirectPayoff?.date === redirectPayoff?.date, "Unused transfer should not change the payoff date.");
    assert(noRedirectPayoff?.amount === redirectPayoff?.amount, "Unused transfer should not change the calculated auto-payoff amount.");
    assert(noRedirectProjection?.projectedEndingBalance === redirectProjection?.projectedEndingBalance, "Unused transfer should not change principal reduction on the payoff account.");
    assert(!noRedirectProjection?.items.some((item) => item.source === "calculated_payoff_unused_transfer"), "Unconfigured rules should not generate unused-payment transfer rows.");
    assert(!redirectProjection?.items.some((item) => item.source === "calculated_payoff_unused_transfer"), "Payoff target projection should not show the separate destination-side unused transfer row.");

    const emergencyProjection = await getAccountProjection(emergencyFund.data.id, { asOfDate: "2026-06-15", windowDays: 30 });
    assert(emergencyProjection?.items.some((item) => item.source === "calculated_payoff_unused_transfer" && item.amount === "600.00"), "Unused transfer destination account should receive the unused payment amount.");
    assert(emergencyProjection?.projectedEndingBalance === "700.00", "Destination asset balance should increase by the unused payment amount.");
    const redirectSourceProjection = await getAccountProjection(source.data.id, { asOfDate: "2026-06-15", windowDays: 30 });
    assert(redirectSourceProjection?.items.some((item) => item.source === "calculated_payoff_unused_transfer" && item.amount === "-600.00"), "Source account should decrease by the unused payment transfer amount.");
    const redirectSourceItemTotal = redirectSourceProjection?.items.reduce((total, item) => total + Number(item.amount), 0) ?? 0;
    assert(((Number(redirectSourceProjection?.projectionStartBalance ?? 0)) + redirectSourceItemTotal).toFixed(2) === redirectSourceProjection?.projectedEndingBalance, "Source ending balance should remain internally consistent after unused transfers.");
    assert(Number(redirectSourceProjection?.items.find((item) => item.source === "calculated_payoff_unused_transfer" && item.amount === "-600.00")?.amount ?? 0) + 600 === 0, "Unused transfer source and destination sides should net to zero.");

    const sharedDestinationCard = await createAccount(`${accountPrefix} Shared Destination Card`, "credit_card", "300.00");
    await createRule(sharedDestinationCard.data.id, source.data.id, {
      maximumPayment: "500.00",
      unusedPaymentTransferAccountId: emergencyFund.data.id
    });
    const sharedEmergencyProjection = await getAccountProjection(emergencyFund.data.id, { asOfDate: "2026-06-15", windowDays: 30 });
    const sharedUnusedTotal = sharedEmergencyProjection?.items
      .filter((item) => item.source === "calculated_payoff_unused_transfer")
      .reduce((total, item) => total + Number(item.amount), 0);
    assert(sharedUnusedTotal === 800, "Multiple payoff accounts may redirect unused payment amounts to the same destination account.");

    const otherAssetCard = await createAccount(`${accountPrefix} Other Asset Redirect Card`, "credit_card", "100.00");
    await saveAccountForecastPayoffRule(otherAssetCard.data.id, {
      active: true,
      sourceAccountId: source.data.id,
      unusedPaymentTransferAccountId: otherAsset.data.id,
      monthlyPaymentDay: 20,
      maximumPayment: 250,
      startDate: "2026-01-01",
      endDate: null
    });
    const otherAssetProjection = await getAccountProjection(otherAsset.data.id, { asOfDate: "2026-06-15", windowDays: 30 });
    assert(otherAssetProjection?.items.some((item) => item.source === "calculated_payoff_unused_transfer" && item.amount === "150.00"), "Other asset-type accounts should be valid unused-payment destinations.");

    let rejectedLiabilityDestination = false;
    try {
      await saveAccountForecastPayoffRule(await createAccount(`${accountPrefix} Bad Destination Card`, "credit_card", "100.00").then((item) => item.data.id), {
        active: true,
        sourceAccountId: source.data.id,
        unusedPaymentTransferAccountId: partialCard.data.id,
        monthlyPaymentDay: 20,
        maximumPayment: 250,
        startDate: "2026-01-01",
        endDate: null
      });
    } catch (_error) {
      rejectedLiabilityDestination = true;
    }
    assert(rejectedLiabilityDestination, "Credit cards and loans should be rejected as unused-payment transfer destinations.");

    let rejectedSourceAsDestination = false;
    try {
      await saveAccountForecastPayoffRule(await createAccount(`${accountPrefix} Source Destination Card`, "credit_card", "100.00").then((item) => item.data.id), {
        active: true,
        sourceAccountId: source.data.id,
        unusedPaymentTransferAccountId: source.data.id,
        monthlyPaymentDay: 20,
        maximumPayment: 250,
        startDate: "2026-01-01",
        endDate: null
      });
    } catch (_error) {
      rejectedSourceAsDestination = true;
    }
    assert(rejectedSourceAsDestination, "Unused Payment Transfer should be different from the paid from account.");

    const afterRedirectTransactionCount = await db.select({ id: transactions.id }).from(transactions);
    assert(beforeRedirectTransactionCount.length === afterRedirectTransactionCount.length, "Unused payment transfers should not create transactions.");
  } finally {
    await cleanup();
    await pool.end();
  }
};

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
