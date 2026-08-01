import type { Request, Response } from "express";
import { asc, eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { accounts } from "../db/schema.js";
import {
  buildPayoffReminderState,
  buildPayoffRuleFormState,
  saveAccountForecastPayoffRule,
  skipPayoffRuleOccurrence
} from "../services/accountForecastPayoffRules.service.js";
import { Accounts } from "../services/accounts.service.js";
import { accountForecastPayoffRuleSchema, accountSchema, accountTypes, firstValidationMessage } from "../validation/forms.js";
import { archiveToggleHref } from "./archiveToggle.js";

const today = () => new Date().toISOString().slice(0, 10);
const toMoney = (value: number) => value.toFixed(2);

const queryFlag = (value: unknown, defaultValue: boolean) => {
  const lastValue = Array.isArray(value) ? value[value.length - 1] : value;
  if (lastValue === "true" || lastValue === "on") return true;
  if (lastValue === "false") return false;
  return defaultValue;
};

const accountGroupOrder = ["checking", "savings", "credit_card", "loan", "other"] as const;
const accountGroupLabels: Record<(typeof accountGroupOrder)[number], string> = {
  checking: "Checking",
  savings: "Savings",
  credit_card: "Credit Card",
  loan: "Loans",
  other: "Others"
};
const accountGroupKey = (type: string): (typeof accountGroupOrder)[number] =>
  type === "checking" || type === "savings" || type === "credit_card" || type === "loan" ? type : "other";

const payoffRuleBody = (body: Record<string, unknown>) => ({
  active: body.payoffRuleActive,
  sourceAccountId: body.payoffRuleSourceAccountId,
  unusedPaymentTransferAccountId: body.payoffRuleUnusedPaymentTransferAccountId,
  monthlyPaymentDay: body.payoffRuleMonthlyPaymentDay,
  maximumPayment: body.payoffRuleMaximumPayment,
  startDate: body.payoffRuleStartDate,
  endDate: body.payoffRuleEndDate
});

export const listAccounts = async (req: Request, res: Response) => {
  const showArchived = queryFlag(req.query.showArchived, false);
  const rows = await Accounts.list({ activeOnly: !showArchived });
  const groupedAccounts = rows.reduce<Array<{ type: string; label: string; accounts: typeof rows }>>((groups, account) => {
    const type = accountGroupKey(String(account.type));
    const group = groups.find((item) => item.type === type);
    if (group) {
      group.accounts.push(account);
    } else {
      groups.push({ type, label: accountGroupLabels[type], accounts: [account] });
    }
    return groups;
  }, []).sort((left, right) => accountGroupOrder.indexOf(left.type as (typeof accountGroupOrder)[number]) - accountGroupOrder.indexOf(right.type as (typeof accountGroupOrder)[number]));
  res.render("layout", {
    title: "Accounts",
    view: "accounts/index",
    accounts: rows,
    groupedAccounts,
    showArchived,
    archiveToggleHref: archiveToggleHref("/accounts", req.query, showArchived)
  });
};

export const newAccount = (_req: Request, res: Response) => {
  res.render("layout", {
    title: "New Account",
    view: "accounts/form",
    account: { startingInformationDate: today() },
    accountTypes,
    startingInformationState: { editable: true, warning: false, transactionCount: 0, statementCount: 0 },
    payoffRuleState: { eligible: false, rule: null, sourceAccounts: [], unusedPaymentTransferAccounts: [] },
    payoffReminder: null
  });
};

export const createAccount = async (req: Request, res: Response) => {
  const parsed = accountSchema.safeParse(req.body);
  if (!parsed.success) {
    req.flash("error", firstValidationMessage(parsed.error));
    res.status(422).render("layout", {
      title: "New Account",
      view: "accounts/form",
      account: req.body,
      accountTypes,
      startingInformationState: { editable: true, warning: false, transactionCount: 0, statementCount: 0 },
      payoffRuleState: { eligible: false, rule: null, sourceAccounts: [], unusedPaymentTransferAccounts: [] },
      payoffReminder: null
    });
    return;
  }

  const data = parsed.data;
  await Accounts.createAccount({
    name: data.name,
    type: data.type,
    startingInformation: {
      balance: toMoney(data.startingInformationBalance),
      date: data.startingInformationDate,
      notes: data.startingInformationNotes
    },
    displayOrder: data.displayOrder,
    notes: data.notes
  });
  req.flash("success", "Account created.");
  res.redirect("/accounts");
};

export const editAccount = async (req: Request, res: Response) => {
  const account = await Accounts.getAccount(req.params.id);
  if (!account) {
    req.flash("error", "Account not found.");
    res.redirect("/accounts");
    return;
  }

  res.render("layout", {
    title: "Edit Account",
    view: "accounts/form",
    account: account.data,
    accountTypes,
    startingInformationState: await account.canEditStartingInformation(),
    payoffRuleState: await buildPayoffRuleFormState(account.data),
    payoffReminder: await buildPayoffReminderState(account.data.id)
  });
};

export const updateAccount = async (req: Request, res: Response) => {
  const account = await Accounts.getAccount(req.params.id);
  if (!account) {
    req.flash("error", "Account not found.");
    res.redirect("/accounts");
    return;
  }

  const startingInformationState = await account.canEditStartingInformation();
  const parsed = accountSchema.safeParse(req.body);
  const payoffRuleParsed = accountForecastPayoffRuleSchema.safeParse(payoffRuleBody(req.body));
  if (!parsed.success) {
    req.flash("error", firstValidationMessage(parsed.error));
    res.status(422).render("layout", {
      title: "Edit Account",
      view: "accounts/form",
      account: { ...req.body, id: req.params.id, active: true },
      accountTypes,
      startingInformationState,
      payoffRuleState: await buildPayoffRuleFormState(account.data),
      payoffReminder: await buildPayoffReminderState(account.data.id)
    });
    return;
  }
  if (!payoffRuleParsed.success) {
    req.flash("error", firstValidationMessage(payoffRuleParsed.error));
    res.status(422).render("layout", {
      title: "Edit Account",
      view: "accounts/form",
      account: { ...req.body, id: req.params.id, active: true },
      accountTypes,
      startingInformationState,
      payoffRuleState: {
        ...(await buildPayoffRuleFormState(account.data)),
        rule: {
          id: null,
          targetAccountId: req.params.id,
          sourceAccountId: String(req.body.payoffRuleSourceAccountId ?? ""),
          unusedPaymentTransferAccountId: String(req.body.payoffRuleUnusedPaymentTransferAccountId ?? ""),
          active: req.body.payoffRuleActive === "on",
          monthlyPaymentDay: req.body.payoffRuleMonthlyPaymentDay || 1,
          maximumPayment: req.body.payoffRuleMaximumPayment || "",
          startDate: req.body.payoffRuleStartDate || today(),
          endDate: req.body.payoffRuleEndDate || ""
        }
      },
      payoffReminder: await buildPayoffReminderState(account.data.id)
    });
    return;
  }

  const data = parsed.data;
  const updateValues: Partial<typeof accounts.$inferInsert> = {
    name: data.name,
    type: data.type,
    displayOrder: data.displayOrder,
    notes: data.notes,
    updatedAt: new Date()
  };

  if (startingInformationState.editable) {
    updateValues.startingInformationBalance = toMoney(data.startingInformationBalance);
    updateValues.startingInformationDate = data.startingInformationDate;
    updateValues.startingInformationNotes = data.startingInformationNotes;
    updateValues.statementChainBalance = toMoney(data.startingInformationBalance);
  }

  try {
    await db.transaction(async (tx) => {
      await tx.update(accounts).set(updateValues).where(eq(accounts.id, req.params.id));
    });
    await saveAccountForecastPayoffRule(req.params.id, payoffRuleParsed.data);
  } catch (error) {
    req.flash("error", error instanceof Error ? error.message : "Could not update account.");
    res.status(422).render("layout", {
      title: "Edit Account",
      view: "accounts/form",
      account: { ...req.body, id: req.params.id, active: true },
      accountTypes,
      startingInformationState,
      payoffRuleState: await buildPayoffRuleFormState(account.data),
      payoffReminder: await buildPayoffReminderState(account.data.id)
    });
    return;
  }
  req.flash("success", "Account updated.");
  res.redirect("/accounts");
};

export const archiveAccount = async (req: Request, res: Response) => {
  await db.update(accounts).set({ active: false, updatedAt: new Date() }).where(eq(accounts.id, req.params.id));
  req.flash("success", "Account archived.");
  res.redirect("/accounts");
};

export const skipPayoffRule = async (req: Request, res: Response) => {
  try {
    await skipPayoffRuleOccurrence(req.params.id, String(req.body.payoffRuleId ?? ""));
    req.flash("success", "Auto-Pay skipped. Next scheduled payment advanced.");
    res.redirect(`/accounts/${req.params.id}/forecast`);
  } catch (error) {
    req.flash("error", error instanceof Error ? error.message : "Could not skip Auto-Pay.");
    res.redirect(`/accounts/${req.params.id}/edit`);
  }
};
