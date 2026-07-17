import bcrypt from "bcryptjs";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { app } from "../src/app.js";
import { db, pool } from "../src/db/index.js";
import { accounts, accountStatements, categories, payees, transactions, users } from "../src/db/schema.js";
import { Accounts } from "../src/services/accounts.service.js";
import { getAccountRegister } from "../src/services/accountRegister.service.js";
import { calendarDaysBefore, getLocalBusinessDate, isStatementAttentionNeeded } from "../src/services/businessDate.service.js";

const testPrefix = "Reconciliation Improvements Smoke";
const testUserEmail = "reconciliation-improvements-smoke@example.com";
const testPassword = "reconciliation-improvements-password";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const dateDaysAgo = (days: number, businessDate = getLocalBusinessDate()) => {
  const [year, month, day] = businessDate.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day - days));
  return date.toISOString().slice(0, 10);
};

const cleanup = async () => {
  const staleAccounts = await db.select({ id: accounts.id }).from(accounts).where(sql`${accounts.name} like ${`${testPrefix}%`}`);
  const accountIds = staleAccounts.map((account) => account.id);
  if (accountIds.length) {
    await db.delete(transactions).where(inArray(transactions.accountId, accountIds));
    await db.delete(accountStatements).where(inArray(accountStatements.accountId, accountIds));
    await db.delete(accounts).where(inArray(accounts.id, accountIds));
  }
  await db.delete(categories).where(sql`${categories.name} like ${`${testPrefix}%`}`);
  await db.delete(payees).where(sql`${payees.name} like ${`${testPrefix}%`}`);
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

const createAccount = (name: string, displayOrder: number) =>
  Accounts.createAccount({
    name: `${testPrefix} ${name}`,
    type: "checking",
    startingInformation: { balance: "100.00", date: dateDaysAgo(60) },
    displayOrder
  });

const addStatement = async (accountId: string, statementDate: string, endingBalance = "100.00", notes?: string | null) => {
  const [statement] = await db
    .insert(accountStatements)
    .values({
      accountId,
      statementDate,
      previousStatementId: "initial",
      startingBalance: "100.00",
      endingBalance,
      reconciledBalance: endingBalance,
      reconciled: true,
      notes: notes ?? null
    })
    .returning({ id: accountStatements.id });
  assert(statement, "Statement fixture should be created.");
  await db
    .update(accounts)
    .set({
      statementChainBalance: endingBalance,
      lastReconciledDate: statementDate,
      lastReconciledStatementId: statement.id,
      updatedAt: new Date()
    })
    .where(eq(accounts.id, accountId));
  return statement.id;
};

const accountSection = (html: string, accountId: string) => {
  const marker = `/accounts/${accountId}/register`;
  const start = html.lastIndexOf("<tr", html.indexOf(marker));
  const end = html.indexOf("</tr>", html.indexOf(marker));
  assert(start >= 0 && end > start, `Could not isolate account row for ${accountId}.`);
  return html.slice(start, end);
};

const snapshotIntegrity = async (accountId: string) => {
  const statementRows = await db
    .select({
      id: accountStatements.id,
      startingBalance: accountStatements.startingBalance,
      endingBalance: accountStatements.endingBalance
    })
    .from(accountStatements)
    .where(eq(accountStatements.accountId, accountId));
  const transactionRows = await db
    .select({ id: transactions.id, statementId: transactions.statementId })
    .from(transactions)
    .where(eq(transactions.accountId, accountId));
  const [reconciledCount] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(transactions)
    .where(and(eq(transactions.accountId, accountId), isNotNull(transactions.statementId)));
  return { statementRows, transactionRows, reconciledCount: reconciledCount?.count ?? 0 };
};

const main = async () => {
  await cleanup();

  const passwordHash = await bcrypt.hash(testPassword, 4);
  await db.insert(users).values({ email: testUserEmail, passwordHash, displayName: "Reconciliation Improvements Smoke" });

  const [payee] = await db.insert(payees).values({ name: `${testPrefix} Payee` }).returning({ id: payees.id });
  const [category] = await db.insert(categories).values({ name: `${testPrefix} Category`, type: "expense" }).returning({ id: categories.id });
  assert(payee && category, "Payee and category fixtures should be created.");

  try {
    const detroitNearMidnight = new Date("2026-07-17T03:30:00.000Z");
    assert(getLocalBusinessDate(detroitNearMidnight) === "2026-07-16", "Business date should use America/Detroit, not UTC.");
    assert(calendarDaysBefore("2026-06-16", "2026-07-16") === 30, "Calendar comparison should treat exactly 30 days as 30.");
    assert(!isStatementAttentionNeeded("2026-06-16", "2026-07-16"), "Exactly 30 days old should not need attention.");
    assert(isStatementAttentionNeeded("2026-06-15", "2026-07-16"), "31 days old should need attention.");

    const noStatement = await createAccount("No Statement", 900);
    const staleStatement = await createAccount("Thirty One Days", 901);
    const exactStatement = await createAccount("Thirty Days", 902);
    const recentStatement = await createAccount("Recent", 903);
    const registerStale = await createAccount("Register Stale", 904);
    const registerExact = await createAccount("Register Exact", 905);
    const registerRecent = await createAccount("Register Recent", 906);
    const notesAccount = await createAccount("Notes", 907);
    const blankNotesAccount = await createAccount("Blank Notes", 908);
    const integrityAccount = await createAccount("Integrity", 909);
    const whitespaceRouteAccount = await createAccount("Whitespace Route Notes", 910);

    await addStatement(staleStatement.id, dateDaysAgo(31));
    await addStatement(exactStatement.id, dateDaysAgo(30));
    await addStatement(recentStatement.id, dateDaysAgo(7));
    await addStatement(registerStale.id, dateDaysAgo(31));
    await addStatement(registerExact.id, dateDaysAgo(30));
    await addStatement(registerRecent.id, dateDaysAgo(5));
    const blankStatementId = await addStatement(blankNotesAccount.id, dateDaysAgo(1), "100.00", "   ");
    await addStatement(integrityAccount.id, dateDaysAgo(20));

    const existingNullStatementId = await addStatement(notesAccount.id, dateDaysAgo(20), "100.00", null);
    const [existingNullStatement] = await db
      .select({ notes: accountStatements.notes })
      .from(accountStatements)
      .where(eq(accountStatements.id, existingNullStatementId));
    assert(existingNullStatement?.notes === null, "Migration/schema should permit null notes for existing statements.");

    const emptyResult = await notesAccount.reconcileStatement({
      statementDate: dateDaysAgo(10),
      endingBalance: 100,
      selectedTransactionIds: [],
      notes: null
    });
    const [emptyNoteStatement] = await db
      .select({ notes: accountStatements.notes })
      .from(accountStatements)
      .where(eq(accountStatements.id, emptyResult.statementId));
    assert(emptyNoteStatement?.notes === null, "Reconciliation should complete without notes and store null.");

    const [noteTransaction] = await db
      .insert(transactions)
      .values({
        accountId: notesAccount.id,
        payeeId: payee.id,
        categoryId: category.id,
        date: dateDaysAgo(3),
        amount: "25.00",
        status: "cleared",
        description: "Transaction for noted statement"
      })
      .returning({ id: transactions.id });
    assert(noteTransaction, "Noted reconciliation transaction should be created.");
    const noteText = "Line one\nLine two <script>alert(\"x\")</script>";
    const notedResult = await notesAccount.reconcileStatement({
      statementDate: dateDaysAgo(2),
      endingBalance: 125,
      selectedTransactionIds: [noteTransaction.id],
      notes: noteText
    });
    const [notedStatement] = await db
      .select({ notes: accountStatements.notes, endingBalance: accountStatements.endingBalance })
      .from(accountStatements)
      .where(eq(accountStatements.id, notedResult.statementId));
    assert(notedStatement?.notes === noteText, "Reconciliation with notes should persist the submitted text.");
    assert(notedStatement.endingBalance === "125.00", "Adding notes must not change reconciliation math.");

    const beforeIntegrity = await snapshotIntegrity(integrityAccount.id);
    await integrityAccount.reconcileStatement({
      statementDate: dateDaysAgo(1),
      endingBalance: 100,
      selectedTransactionIds: [],
      notes: "Integrity note on new statement"
    });
    const afterIntegrity = await snapshotIntegrity(integrityAccount.id);
    assert(afterIntegrity.statementRows.length === beforeIntegrity.statementRows.length + 1, "Integrity reconciliation should only add one statement row.");
    assert(
      beforeIntegrity.statementRows.every((beforeRow) =>
        afterIntegrity.statementRows.some(
          (afterRow) =>
            afterRow.id === beforeRow.id &&
            afterRow.startingBalance === beforeRow.startingBalance &&
            afterRow.endingBalance === beforeRow.endingBalance
        )
      ),
      "Adding notes must not rewrite existing statement IDs or balances."
    );
    assert(
      JSON.stringify(afterIntegrity.transactionRows) === JSON.stringify(beforeIntegrity.transactionRows) &&
        afterIntegrity.reconciledCount === beforeIntegrity.reconciledCount,
      "Adding notes must not alter existing transaction statement assignments or reconciled transaction counts."
    );

    const staleRegister = await getAccountRegister(registerStale.id);
    const exactRegister = await getAccountRegister(registerExact.id);
    const recentRegister = await getAccountRegister(registerRecent.id);
    assert(staleRegister?.lastReconciledNeedsAttention, "31-day-old reconciliation date should receive danger styling.");
    assert(!exactRegister?.lastReconciledNeedsAttention, "30-day-old reconciliation date should retain normal styling.");
    assert(!recentRegister?.lastReconciledNeedsAttention, "Recent reconciliation date should retain normal styling.");

    const server = await startServer();
    try {
      const cookie = await login(server.baseUrl);
      const whitespaceNotesResponse = await fetch(`${server.baseUrl}/accounts/${whitespaceRouteAccount.id}/reconcile`, {
        method: "POST",
        redirect: "manual",
        headers: {
          cookie,
          "content-type": "application/x-www-form-urlencoded"
        },
        body: new URLSearchParams({
          statementDate: dateDaysAgo(1),
          endingBalance: "100.00",
          notes: "   "
        }).toString()
      });
      const whitespaceStatementLocation = whitespaceNotesResponse.headers.get("location");
      assert(
        whitespaceNotesResponse.status === 302 && Boolean(whitespaceStatementLocation),
        "Reconciliation route should complete with whitespace-only notes."
      );
      const whitespaceStatementId = whitespaceStatementLocation?.split("/").pop() ?? "";
      const [whitespaceStatement] = await db
        .select({ notes: accountStatements.notes })
        .from(accountStatements)
        .where(eq(accountStatements.id, whitespaceStatementId));
      assert(whitespaceStatement?.notes === null, "Whitespace-only reconciliation notes should normalize to null through the completion route.");

      const accountsResponse = await fetch(`${server.baseUrl}/accounts`, { headers: { cookie } });
      const accountsHtml = await accountsResponse.text();
      assert(accountsResponse.status === 200, "Accounts route should load.");
      assert(accountSection(accountsHtml, noStatement.id).includes(`href="/accounts/${noStatement.id}/statements">Statement</a>`), "Account with no statements should show Statement.");
      assert(accountSection(accountsHtml, staleStatement.id).includes(`href="/accounts/${staleStatement.id}/statements">Statement</a>`), "31-day-old latest statement should show Statement.");
      const noStatementRow = accountSection(accountsHtml, noStatement.id);
      assert(
        noStatementRow.indexOf(">Statement</a>") < noStatementRow.indexOf(">Register</a>") &&
          noStatementRow.indexOf(">Register</a>") < noStatementRow.indexOf(">Forecast</a>") &&
          noStatementRow.indexOf(">Forecast</a>") < noStatementRow.indexOf(">New Entry</a>"),
        "Statement action should appear first when shown."
      );
      assert(!accountSection(accountsHtml, exactStatement.id).includes(">Statement</a>"), "Exactly 30-day-old latest statement should not show Statement.");
      assert(!accountSection(accountsHtml, recentStatement.id).includes(">Statement</a>"), "Recent latest statement should not show Statement.");
      const recentStatementRow = accountSection(accountsHtml, recentStatement.id);
      assert(
        recentStatementRow.indexOf(">Register</a>") < recentStatementRow.indexOf(">Forecast</a>") &&
          recentStatementRow.indexOf(">Forecast</a>") < recentStatementRow.indexOf(">New Entry</a>"),
        "Accounts without statement attention should keep the primary action order."
      );

      const staleRegisterResponse = await fetch(`${server.baseUrl}/accounts/${registerStale.id}/register`, { headers: { cookie } });
      const staleRegisterHtml = await staleRegisterResponse.text();
      assert(staleRegisterHtml.includes('<p class="danger-text">') && staleRegisterHtml.includes(`Reconciled on ${dateDaysAgo(31)}`), "Stale register date should render with danger styling.");
      const exactRegisterHtml = await (await fetch(`${server.baseUrl}/accounts/${registerExact.id}/register`, { headers: { cookie } })).text();
      const recentRegisterHtml = await (await fetch(`${server.baseUrl}/accounts/${registerRecent.id}/register`, { headers: { cookie } })).text();
      assert(!exactRegisterHtml.includes('<p class="danger-text">'), "30-day-old register date should render normally.");
      assert(!recentRegisterHtml.includes('<p class="danger-text">'), "Recent register date should render normally.");

      const reconcileResponse = await fetch(`${server.baseUrl}/accounts/${notesAccount.id}/reconcile`, { headers: { cookie } });
      const reconcileHtml = await reconcileResponse.text();
      assert(
        reconcileHtml.indexOf("reconciliation-summary") < reconcileHtml.indexOf('name="notes"') &&
          reconcileHtml.indexOf('name="notes"') < reconcileHtml.indexOf("reconciliation-actions"),
        "Reconciliation notes field should sit directly beneath the balance summary."
      );

      const notedDetailResponse = await fetch(`${server.baseUrl}/accounts/${notesAccount.id}/statements/${notedResult.statementId}`, { headers: { cookie } });
      const notedDetailHtml = await notedDetailResponse.text();
      assert(notedDetailHtml.includes("<h2>Notes</h2>"), "Statement detail should display saved notes.");
      assert(notedDetailHtml.includes("Line one\nLine two"), "Statement detail should preserve entered line breaks.");
      assert(notedDetailHtml.includes("&lt;script&gt;alert(&#34;x&#34;)&lt;/script&gt;"), "Statement detail should escape notes content.");
      assert(!notedDetailHtml.includes("<script>alert"), "Statement detail must not render arbitrary notes HTML.");

      const blankDetailHtml = await (await fetch(`${server.baseUrl}/accounts/${blankNotesAccount.id}/statements/${blankStatementId}`, { headers: { cookie } })).text();
      assert(!blankDetailHtml.includes("<h2>Notes</h2>"), "Statement detail should hide blank notes.");
      const nullDetailHtml = await (await fetch(`${server.baseUrl}/accounts/${notesAccount.id}/statements/${emptyResult.statementId}`, { headers: { cookie } })).text();
      assert(!nullDetailHtml.includes("<h2>Notes</h2>"), "Statement detail should hide null notes.");
      const whitespaceDetailHtml = await (await fetch(`${server.baseUrl}${whitespaceStatementLocation}`, { headers: { cookie } })).text();
      assert(!whitespaceDetailHtml.includes("<h2>Notes</h2>"), "Statement detail should hide whitespace-normalized notes.");
    } finally {
      await server.close();
    }
  } finally {
    await cleanup();
    await pool.end();
  }
};

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
