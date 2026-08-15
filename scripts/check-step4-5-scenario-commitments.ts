import bcrypt from "bcryptjs";
import { eq, inArray, like } from "drizzle-orm";
import { app } from "../src/app.js";
import { db, pool } from "../src/db/index.js";
import { accounts, accountStatements, futureCommitments, scenarios, transactions, users } from "../src/db/schema.js";
import { Accounts } from "../src/services/accounts.service.js";
import { getOverdueCommitments, getScenarioCreditDebitSummary, listScenarioCommitments } from "../src/services/futureCommitments.service.js";
import { getAccountProjection } from "../src/services/projections.service.js";

const scenarioPrefix = "Step 4.5 Smoke Scenario";
const commitmentPrefix = "Step 4.5 Smoke Commitment";
const accountPrefix = "Step 4.5 Smoke";
const testUserEmail = "step45-smoke@example.com";
const testPassword = "step45-smoke-password";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
  console.log(`  [ok] ${message}`);
}

const cleanup = async () => {
  const scenarioRows = await db.select({ id: scenarios.id }).from(scenarios).where(like(scenarios.name, `${scenarioPrefix}%`));
  const scenarioIds = scenarioRows.map((row) => row.id);
  if (scenarioIds.length) await db.delete(scenarios).where(inArray(scenarios.id, scenarioIds));
  await db.delete(futureCommitments).where(like(futureCommitments.name, `${commitmentPrefix}%`));
  const smokeAccounts = await db.select({ id: accounts.id }).from(accounts).where(inArray(accounts.name, [
    `${accountPrefix} Checking`,
    `${accountPrefix} Savings`
  ]));
  const smokeIds = smokeAccounts.map((row) => row.id);
  if (smokeIds.length) {
    await db.delete(transactions).where(inArray(transactions.accountId, smokeIds));
    await db.delete(accountStatements).where(inArray(accountStatements.accountId, smokeIds));
    await db.delete(accounts).where(inArray(accounts.id, smokeIds));
  }
  await db.delete(users).where(eq(users.email, testUserEmail));
};

const startServer = () =>
  new Promise<{ close: () => Promise<void>; baseUrl: string }>((resolve) => {
    const server = app.listen(0, () => {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Could not start test server.");
      resolve({
        baseUrl: `http://127.0.0.1:${address.port}`,
        close: () => new Promise((closeResolve) => server.close(() => closeResolve()))
      });
    });
  });

const postForm = async (url: string, cookie: string, body: URLSearchParams) =>
  fetch(url, {
    method: "POST",
    redirect: "manual",
    headers: {
      cookie,
      "content-type": "application/x-www-form-urlencoded"
    },
    body: body.toString()
  });

const login = async (baseUrl: string) => {
  const response = await fetch(`${baseUrl}/login`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ email: testUserEmail, password: testPassword }).toString()
  });
  const cookie = response.headers.get("set-cookie")?.split(";")[0];
  if (!cookie) throw new Error("Login did not return a session cookie.");
  return cookie;
};

const getHtml = async (url: string, cookie: string) => {
  const response = await fetch(url, { headers: { cookie } });
  const html = await response.text();
  return { response, html };
};

const countRows = async (accountId: string) => {
  const [transactionRows, statementRows, accountRows] = await Promise.all([
    db.select({ id: transactions.id }).from(transactions).where(eq(transactions.accountId, accountId)),
    db.select({ id: accountStatements.id }).from(accountStatements).where(eq(accountStatements.accountId, accountId)),
    db.select({ id: accounts.id }).from(accounts)
  ]);
  return {
    transactions: transactionRows.length,
    statements: statementRows.length,
    accounts: accountRows.length
  };
};

const main = async () => {
  console.log("[step4.5] start");
  await cleanup();

  const checking = await Accounts.createAccount({
    name: `${accountPrefix} Checking`,
    type: "checking",
    startingInformation: { balance: "1000.00", date: "2026-06-01" }
  });
  const savings = await Accounts.createAccount({
    name: `${accountPrefix} Savings`,
    type: "savings",
    startingInformation: { balance: "300.00", date: "2026-06-01" }
  });
  await db.insert(users).values({
    email: testUserEmail,
    passwordHash: await bcrypt.hash(testPassword, 4),
    displayName: "Step 4.5 Smoke"
  });

  const server = await startServer();
  try {
    const cookie = await login(server.baseUrl);

    const normalCommitmentResponse = await postForm(
      `${server.baseUrl}/commitments`,
      cookie,
      new URLSearchParams({
        name: `${commitmentPrefix} Baseline`,
        accountId: checking.id,
        amount: "-25.00",
        frequency: "monthly",
        nextDueDate: "2026-06-20",
        startDate: "2026-06-20",
        endDate: "",
        notes: "",
        payeeId: "",
        categoryId: "",
        active: "true"
      })
    );
    assert(normalCommitmentResponse.status === 302, "Normal Future Commitment creation should redirect.");
    const [normalCommitment] = await db.select().from(futureCommitments).where(eq(futureCommitments.name, `${commitmentPrefix} Baseline`));
    assert(normalCommitment?.includeInBaseline === true && normalCommitment.scenarioId === null, "Normal Future Commitment should default into baseline.");

    const newScenario = await getHtml(`${server.baseUrl}/scenarios/new`, cookie);
    assert(newScenario.response.status === 200 && !newScenario.html.includes('name="accountIds"'), "New scenario form should not require account checkboxes.");
    assert(newScenario.html.includes(">Next</button>"), "New scenario setup should use Next as the primary action.");

    const createScenarioResponse = await postForm(
      `${server.baseUrl}/scenarios`,
      cookie,
      new URLSearchParams({
        name: `${scenarioPrefix} Vacation`,
        description: "Vacation planning",
        notes: "Track hypothetical costs",
        active: "on"
      })
    );
    assert(createScenarioResponse.status === 302, "Scenario metadata creation should redirect.");
    const [scenario] = await db.select().from(scenarios).where(eq(scenarios.name, `${scenarioPrefix} Vacation`));
    assert(scenario, "Scenario should be created with metadata only.");

    const createItemResponse = await postForm(
      `${server.baseUrl}/scenarios/${scenario.id}/items`,
      cookie,
      new URLSearchParams({
        name: `${commitmentPrefix} Resort`,
        accountId: checking.id,
        amount: "-100.00",
        frequency: "monthly",
        nextDueDate: "2026-06-20",
        startDate: "2026-06-20",
        endDate: "2026-08-20",
        notes: "Scenario-only lodging",
        payeeId: "",
        categoryId: "",
        active: "true"
      })
    );
    assert(createItemResponse.status === 302, "Scenario item creation should redirect.");
    let [scenarioItem] = await listScenarioCommitments(scenario.id);
    assert(scenarioItem.accountId === checking.id && scenarioItem.includeInBaseline === false, "Scenario item should be scenario-only by default.");

    const detail = await getHtml(`${server.baseUrl}/scenarios/${scenario.id}`, cookie);
    assert(detail.html.includes(`${commitmentPrefix} Resort`) && detail.html.includes("Scenario Only"), "Scenario detail should show scenario item and status.");
    assert(detail.html.includes(`${accountPrefix} Checking`), "Scenario detail should derive linked accounts from scenario items.");
    assert(detail.html.includes("Promote Selected"), "Scenario detail should use the bulk Promote Selected workflow.");
    assert(!detail.html.includes(`/scenarios/${scenario.id}/items/${scenarioItem.id}/promote`), "Scenario detail should not show a redundant per-item Promote action.");
    assert(detail.html.includes('name="showArchived" value="true"'), "Scenario detail should offer a Show Archived checkbox.");
    assert(!detail.html.includes('name="showArchived" value="true" checked'), "Scenario detail should leave Show Archived unchecked by default.");

    const archivedItemName = `${commitmentPrefix} Archived`;
    const createArchivedItemResponse = await postForm(
      `${server.baseUrl}/scenarios/${scenario.id}/items`,
      cookie,
      new URLSearchParams({
        name: archivedItemName,
        accountId: checking.id,
        amount: "-999.00",
        frequency: "once",
        nextDueDate: "2026-06-25",
        startDate: "2026-06-25",
        endDate: "",
        notes: "Archived display filter fixture",
        payeeId: "",
        categoryId: "",
        active: "true"
      })
    );
    assert(createArchivedItemResponse.status === 302, "Second scenario item creation should redirect.");
    const archivedItem = (await listScenarioCommitments(scenario.id)).find((item) => item.name === archivedItemName);
    assert(archivedItem, "Archived scenario item fixture should exist before archiving.");
    const archiveItemResponse = await postForm(`${server.baseUrl}/scenarios/${scenario.id}/items/${archivedItem.id}/archive`, cookie, new URLSearchParams());
    assert(archiveItemResponse.status === 302, "Scenario item archive should redirect.");

    const defaultArchivedFilterDetail = await getHtml(`${server.baseUrl}/scenarios/${scenario.id}`, cookie);
    assert(defaultArchivedFilterDetail.html.includes(`${commitmentPrefix} Resort`), "Active scenario items should remain visible by default.");
    assert(!defaultArchivedFilterDetail.html.includes(archivedItemName), "Archived scenario items should be hidden by default.");
    const shownArchivedFilterDetail = await getHtml(`${server.baseUrl}/scenarios/${scenario.id}?showArchived=true`, cookie);
    assert(shownArchivedFilterDetail.html.includes(archivedItemName), "Show Archived should reveal archived scenario items.");
    assert(shownArchivedFilterDetail.html.includes('name="showArchived" value="true" checked'), "Show Archived checkbox should be checked when enabled.");
    assert(shownArchivedFilterDetail.html.includes("Archived"), "Revealed archived scenario items should keep archived visual indication.");
    const hiddenAgainDetail = await getHtml(`${server.baseUrl}/scenarios/${scenario.id}`, cookie);
    assert(!hiddenAgainDetail.html.includes(archivedItemName), "Turning Show Archived off should hide archived scenario items again.");

    const summaryScenarioResponse = await postForm(
      `${server.baseUrl}/scenarios`,
      cookie,
      new URLSearchParams({
        name: `${scenarioPrefix} Summary`,
        description: "Credit debit summary",
        notes: "Summary calculation fixture",
        active: "on"
      })
    );
    assert(summaryScenarioResponse.status === 302, "Scenario summary fixture creation should redirect.");
    const [summaryScenario] = await db.select().from(scenarios).where(eq(scenarios.name, `${scenarioPrefix} Summary`));
    assert(summaryScenario, "Scenario summary fixture should be created.");

    const summaryItems = [
      { name: "One-time credit", amount: "100.00", frequency: "once", nextDueDate: "2026-08-15", startDate: "2026-08-15", endDate: "" },
      { name: "One-time debit", amount: "-40.00", frequency: "once", nextDueDate: "2026-08-20", startDate: "2026-08-20", endDate: "" },
      { name: "Finite recurring debit", amount: "-10.00", frequency: "monthly", nextDueDate: "2026-08-15", startDate: "2026-08-15", endDate: "2026-10-15" },
      { name: "Open-ended recurring credit", amount: "5.00", frequency: "biweekly", nextDueDate: "2026-08-15", startDate: "2026-08-15", endDate: "" },
      { name: "Long horizon recurring credit", amount: "10.00", frequency: "yearly", nextDueDate: "2026-08-15", startDate: "2026-08-15", endDate: "2028-12-15" },
      { name: "Archived summary credit", amount: "999.00", frequency: "once", nextDueDate: "2026-08-15", startDate: "2026-08-15", endDate: "" }
    ];

    for (const item of summaryItems) {
      const response = await postForm(
        `${server.baseUrl}/scenarios/${summaryScenario.id}/items`,
        cookie,
        new URLSearchParams({
          name: item.name,
          accountId: checking.id,
          amount: item.amount,
          frequency: item.frequency,
          nextDueDate: item.nextDueDate,
          startDate: item.startDate,
          endDate: item.endDate,
          notes: "",
          payeeId: "",
          categoryId: "",
          active: "true"
        })
      );
      assert(response.status === 302, `Scenario summary item ${item.name} creation should redirect.`);
    }

    const summaryArchivedItem = (await listScenarioCommitments(summaryScenario.id)).find((item) => item.name === "Archived summary credit");
    assert(summaryArchivedItem, "Archived summary item fixture should exist before archiving.");
    await postForm(`${server.baseUrl}/scenarios/${summaryScenario.id}/items/${summaryArchivedItem.id}/archive`, cookie, new URLSearchParams());
    const summaryPromotedItem = (await listScenarioCommitments(summaryScenario.id)).find((item) => item.name === "One-time credit");
    assert(summaryPromotedItem, "Promoted summary item fixture should exist before promotion.");
    const summaryPromoteResponse = await postForm(
      `${server.baseUrl}/scenarios/${summaryScenario.id}/items/promote`,
      cookie,
      new URLSearchParams({ itemIds: summaryPromotedItem.id })
    );
    assert(summaryPromoteResponse.status === 302, "Promoted summary item should redirect.");
    const creditDebitSummary = await getScenarioCreditDebitSummary(summaryScenario.id);
    assert(creditDebitSummary.credit === "435.00", "Credit summary should include one-time, finite/open-ended recurring, and promoted active items.");
    assert(creditDebitSummary.debit === "70.00", "Debit summary should include active negative items as a positive total and exclude archived items.");
    assert(creditDebitSummary.recurrenceHorizon === "12/15/2028", "Recurring summary label should use the later scenario-wide horizon.");
    const summaryDetail = await getHtml(`${server.baseUrl}/scenarios/${summaryScenario.id}`, cookie);
    assert(summaryDetail.html.includes("Credit") && summaryDetail.html.includes("$435.00"), "Scenario detail should render the Credit total.");
    assert(summaryDetail.html.includes("Debit") && summaryDetail.html.includes("$70.00"), "Scenario detail should render the Debit total.");
    assert(summaryDetail.html.includes("Recurring items calculated to 12/15/2028"), "Scenario detail should render the recurrence horizon label.");
    assert(!summaryDetail.html.includes("$999.00"), "Scenario detail summary should not include archived item totals.");

    const commitmentsBeforePromotion = await getHtml(`${server.baseUrl}/commitments`, cookie);
    assert(!commitmentsBeforePromotion.html.includes(`${commitmentPrefix} Resort`), "Future Commitments list should hide scenario-only items.");

    const beforeCounts = await countRows(checking.id);
    const baseline = await getAccountProjection(checking.id, { asOfDate: "2026-06-17", windowDays: 90 });
    assert(!baseline?.items.some((item) => item.name === `${commitmentPrefix} Resort`), "Baseline forecast should exclude scenario-only item.");

    const scenarioProjection = await getAccountProjection(checking.id, {
      asOfDate: "2026-06-17",
      windowDays: 90,
      scenarioIds: [scenario.id]
    });
    assert(scenarioProjection?.mode === "scenario", "Selecting scenario should enable scenario projection mode.");
    assert(
      scenarioProjection?.items.filter((item) => item.source === "scenario_commitment" && item.name === `${commitmentPrefix} Resort`).length === 3,
      "Recurring scenario item should generate overlay occurrences only when selected."
    );
    assert(
      !scenarioProjection?.items.some((item) => item.name === archivedItemName),
      "Archived scenario items should not affect scenario calculations."
    );

    const dueBeforePromotion = await getOverdueCommitments(checking.id, "2026-06-21");
    assert(!dueBeforePromotion.some((item) => item.id === scenarioItem.id), "Due checks should ignore scenario-only items.");

    const promoteResponse = await postForm(`${server.baseUrl}/scenarios/${scenario.id}/items/promote`, cookie, new URLSearchParams({ itemIds: scenarioItem.id }));
    assert(promoteResponse.status === 302, "Promote Selected for one scenario item should redirect.");
    [scenarioItem] = await listScenarioCommitments(scenario.id);
    assert(scenarioItem.includeInBaseline === true, "Promoting should set includeInBaseline=true without duplicating the row.");
    const detailAfterPromotion = await getHtml(`${server.baseUrl}/scenarios/${scenario.id}`, cookie);
    assert(detailAfterPromotion.html.includes("1 scenario item was promoted to Future Commitments."), "Single promotion should show singular success count.");
    assert(detailAfterPromotion.html.includes(`${commitmentPrefix} Resort`) && detailAfterPromotion.html.includes("Promoted"), "Promoted scenario item should remain visible and marked promoted.");
    assert(detailAfterPromotion.html.includes(`/scenarios/${scenario.id}/items/${scenarioItem.id}`), "Promoted scenario item should show View.");
    assert(!detailAfterPromotion.html.includes(`/scenarios/${scenario.id}/items/${scenarioItem.id}/edit`), "Promoted scenario item should not show Edit.");
    assert(!detailAfterPromotion.html.includes(`/scenarios/${scenario.id}/items/${scenarioItem.id}/archive`), "Promoted scenario item should not show Archive.");
    assert(!detailAfterPromotion.html.includes(`value="${scenarioItem.id}" form="scenario-item-selection-form"`), "Promoted scenario item should not receive a checkbox.");
    const duplicatePromotion = await postForm(`${server.baseUrl}/scenarios/${scenario.id}/items/promote`, cookie, new URLSearchParams({ itemIds: scenarioItem.id }));
    assert(duplicatePromotion.status === 302, "Duplicate bulk promotion submission should redirect without creating duplicates.");

    const commitmentsAfterPromotion = await getHtml(`${server.baseUrl}/commitments`, cookie);
    assert(commitmentsAfterPromotion.html.includes(`${commitmentPrefix} Resort`), "Future Commitments list should show promoted scenario item.");
    assert(commitmentsAfterPromotion.html.includes(`Scenario: ${scenario.name}`), "Promoted scenario item should show a scenario badge.");
    const forecastAfterPromotion = await getHtml(`${server.baseUrl}/accounts/${checking.id}/forecast`, cookie);
    assert(!forecastAfterPromotion.html.includes(`${scenarioPrefix} Vacation`), "Forecast page should not offer promoted-only scenarios as overlay options.");

    const promotedBaseline = await getAccountProjection(checking.id, { asOfDate: "2026-06-17", windowDays: 90 });
    assert(
      promotedBaseline?.items.filter((item) => item.source === "future_commitment" && item.name === `${commitmentPrefix} Resort`).length === 3,
      "Promoted item should appear in baseline forecast."
    );
    const promotedScenarioProjection = await getAccountProjection(checking.id, {
      asOfDate: "2026-06-17",
      windowDays: 90,
      scenarioIds: [scenario.id]
    });
    assert(promotedScenarioProjection?.mode === "baseline", "Promoted-only scenario selection should fall back to baseline mode.");
    assert(promotedScenarioProjection?.selectedScenarioIds.length === 0, "Promoted-only scenario IDs should be rejected as no-op overlays.");
    assert(
      promotedScenarioProjection?.items.filter((item) => item.source === "scenario_commitment" && item.name === `${commitmentPrefix} Resort`).length === 0,
      "Promoted item should not double-count as a scenario overlay item."
    );
    assert(
      promotedScenarioProjection?.items.filter((item) => item.source === "future_commitment" && item.name === `${commitmentPrefix} Resort`).length === 3,
      "Promoted item should remain in selected-scenario projections through baseline."
    );

    const dueAfterPromotion = await getOverdueCommitments(checking.id, "2026-06-21");
    assert(dueAfterPromotion.some((item) => item.id === scenarioItem.id), "Due checks should include promoted scenario items.");

    const afterCounts = await countRows(checking.id);
    assert(beforeCounts.transactions === afterCounts.transactions, "Projection and promotion should not create transactions.");
    assert(beforeCounts.statements === afterCounts.statements, "Projection and promotion should not create statements.");
    assert(beforeCounts.accounts === afterCounts.accounts, "Projection and promotion should not create accounts.");

    const register = await getHtml(`${server.baseUrl}/accounts/${checking.id}/register`, cookie);
    assert(register.response.status === 200, "Register should still load.");
    assert(!register.html.includes(`${commitmentPrefix} Resort`), "Scenario commitment should not appear in register until entered through normal baseline workflow.");

    const savingsProjection = await getAccountProjection(savings.id, {
      asOfDate: "2026-06-17",
      windowDays: 90,
      scenarioIds: [scenario.id]
    });
    assert(savingsProjection?.mode === "baseline", "Scenario should not be selectable for unrelated accounts.");
  } finally {
    await server.close();
    await cleanup();
    await pool.end();
  }
};

main()
  .then(() => {
    console.log("[step4.5] complete");
  })
  .catch((error) => {
    console.error("[step4.5] failed", error);
    process.exitCode = 1;
  });
