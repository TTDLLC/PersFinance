import type { Request, Response } from "express";
import { and, asc, desc, eq, inArray, isNull, or } from "drizzle-orm";
import { db } from "../db/index.js";
import { accounts, categories, payees, transactions } from "../db/schema.js";
import { Accounts } from "../services/accounts.service.js";
import { buildPayoffReminderState } from "../services/accountForecastPayoffRules.service.js";
import type { RegisterStatus } from "../services/account.service.js";
import {
  editableRegisterStatuses,
  findRegisterTransaction,
  getAccountRegister,
  normalizeRegisterStatuses,
  voidableRegisterStatuses
} from "../services/accountRegister.service.js";
import { formatTagNames, getTagsForTransactions, listTags, syncTransactionTags } from "../services/transactionTags.service.js";
import { resolvePayeeFormInput } from "../services/payeeInput.service.js";
import {
  firstValidationMessage,
  transactionSchema,
  transactionStatuses
} from "../validation/forms.js";

const today = () => new Date().toISOString().slice(0, 10);
const toMoney = (value: number) => value.toFixed(2);

const selectedStatuses = (value: unknown) => {
  const option = Array.isArray(value) ? value[value.length - 1] : value;
  if (option === "all") return ["entered", "pending", "cleared", "void"] satisfies RegisterStatus[];
  return normalizeRegisterStatuses(value);
};

const sortDirection = (value: unknown) => {
  const option = Array.isArray(value) ? value[value.length - 1] : value;
  return option === "asc" ? "asc" : "desc";
};

const selectedTagId = (value: unknown) => {
  const option = Array.isArray(value) ? value[value.length - 1] : value;
  return typeof option === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(option)
    ? option
    : undefined;
};

const getFormData = async (currentCategoryId?: string | null, currentPayeeId?: string | null) => ({
  categories: await db
    .select()
    .from(categories)
    .where(currentCategoryId ? or(eq(categories.active, true), eq(categories.id, currentCategoryId)) : eq(categories.active, true))
    .orderBy(desc(categories.active), asc(categories.name)),
  payees: await db
    .select()
    .from(payees)
    .where(currentPayeeId ? or(eq(payees.active, true), eq(payees.id, currentPayeeId)) : eq(payees.active, true))
    .orderBy(desc(payees.active), asc(payees.name)),
  statuses: transactionStatuses.filter((status) => status !== "void")
});

const getTransferAccounts = async (currentIds: string[] = []) =>
  db
    .select()
    .from(accounts)
    .where(currentIds.length ? or(eq(accounts.active, true), ...currentIds.map((id) => eq(accounts.id, id))) : eq(accounts.active, true))
    .orderBy(desc(accounts.active), asc(accounts.name));

const categoryIsSelectable = async (categoryId: string | null, existingCategoryId?: string | null) => {
  if (!categoryId) return true;
  const [category] = await db.select({ id: categories.id, active: categories.active }).from(categories).where(eq(categories.id, categoryId)).limit(1);
  return Boolean(category?.active || (existingCategoryId && category?.id === existingCategoryId));
};

const redirectToRegister = (accountId: string) => `/accounts/${accountId}/register`;

export const showAccountRegister = async (req: Request, res: Response) => {
  const register = await getAccountRegister(req.params.accountId, selectedStatuses(req.query.status), sortDirection(req.query.sort), selectedTagId(req.query.tagId));

  if (!register) {
    req.flash("error", "Account not found.");
    res.redirect("/accounts");
    return;
  }

  const tagOptions = await listTags();

  res.render("layout", {
    title: `${register.account.name} Register`,
    view: "accounts/register",
    register,
    payoffReminder: await buildPayoffReminderState(register.account.id),
    tagOptions,
    selectedTag: tagOptions.find((tag) => tag.id === register.selectedTagId) ?? null
  });
};

export const newAccountRegisterTransaction = async (req: Request, res: Response) => {
  const account = await Accounts.getAccount(req.params.accountId);
  if (!account) {
    req.flash("error", "Account not found.");
    res.redirect("/accounts");
    return;
  }

  res.render("layout", {
    title: `New ${account.data.name} Transaction`,
    view: "accounts/register-form",
    account: account.data,
    transaction: {
      date: today(),
      accountId: account.id,
      status: "entered"
    },
    transfer: {
      date: today(),
      amount: "",
      sourceAccountId: account.id,
      destinationAccountId: "",
      status: "entered"
    },
    entryMode: req.query.mode === "transfer" ? "transfer" : "transaction",
    transferAccounts: await getTransferAccounts([account.id]),
    tagOptions: await listTags(),
    ...(await getFormData())
  });
};

export const createAccountRegisterTransaction = async (req: Request, res: Response) => {
  const account = await Accounts.getAccount(req.params.accountId);
  if (!account) {
    req.flash("error", "Account not found.");
    res.redirect("/accounts");
    return;
  }

  const formBody = await resolvePayeeFormInput(req.body);
  const parsed = transactionSchema.safeParse({ ...formBody, accountId: account.id });
  if (!parsed.success || parsed.data.status === "void" || !(await categoryIsSelectable(parsed.data.categoryId))) {
    req.flash(
      "error",
      parsed.success ? "Status must be entered, pending, or cleared; category must be active for new transactions." : firstValidationMessage(parsed.error)
    );
    res.status(422).render("layout", {
      title: `New ${account.data.name} Transaction`,
      view: "accounts/register-form",
      account: account.data,
      transaction: { ...req.body, accountId: account.id },
      transfer: {
        date: today(),
        amount: "",
        sourceAccountId: account.id,
        destinationAccountId: "",
        status: "entered"
      },
      entryMode: "transaction",
      transferAccounts: await getTransferAccounts([account.id]),
      tagOptions: await listTags(),
      ...(await getFormData())
    });
    return;
  }

  const data = parsed.data;
  await db.transaction(async (tx) => {
    const [transaction] = await tx
      .insert(transactions)
      .values({
        date: data.date,
        amount: toMoney(data.amount),
        accountId: account.id,
        payeeId: data.payeeId,
        description: data.description,
        categoryId: data.categoryId,
        status: data.status,
        notes: data.notes
      })
      .returning({ id: transactions.id });
    await syncTransactionTags(transaction.id, req.body.tagNames, tx);
  });

  req.flash("success", "Register transaction created.");
  res.redirect(redirectToRegister(account.id));
};

export const editAccountRegisterTransaction = async (req: Request, res: Response) => {
  const account = await Accounts.getAccount(req.params.accountId);
  const transaction = account ? await findRegisterTransaction(account.id, req.params.transactionId) : null;
  if (!account || !transaction) {
    req.flash("error", !account ? "Account not found." : "Register transaction not found.");
    res.redirect(!account ? "/accounts" : redirectToRegister(account.id));
    return;
  }

  if (!editableRegisterStatuses.includes(transaction.status as (typeof editableRegisterStatuses)[number]) || transaction.statementId) {
    req.flash("error", "Reconciled and void transactions are locked and cannot be edited.");
    res.redirect(redirectToRegister(account.id));
    return;
  }
  if (transaction.transferId) {
    res.redirect(`/accounts/${account.id}/register/transfers/${transaction.transferId}/edit`);
    return;
  }
  const tagMap = await getTagsForTransactions([transaction.id]);

  res.render("layout", {
    title: `Edit ${account.data.name} Transaction`,
    view: "accounts/register-form",
    account: account.data,
    transaction: { ...transaction, tagNames: formatTagNames(tagMap.get(transaction.id) ?? []) },
    tagOptions: await listTags(),
    ...(await getFormData(transaction.categoryId, transaction.payeeId))
  });
};

export const updateAccountRegisterTransaction = async (req: Request, res: Response) => {
  const account = await Accounts.getAccount(req.params.accountId);
  const existing = account ? await findRegisterTransaction(account.id, req.params.transactionId) : null;
  if (!account || !existing) {
    req.flash("error", !account ? "Account not found." : "Register transaction not found.");
    res.redirect(!account ? "/accounts" : redirectToRegister(account.id));
    return;
  }

  if (!editableRegisterStatuses.includes(existing.status as (typeof editableRegisterStatuses)[number]) || existing.statementId) {
    req.flash("error", "Reconciled and void transactions are locked and cannot be edited.");
    res.redirect(redirectToRegister(account.id));
    return;
  }
  if (existing.transferId) {
    req.flash("error", "Transfers must be edited through the transfer workflow.");
    res.redirect(redirectToRegister(account.id));
    return;
  }

  const formBody = await resolvePayeeFormInput(req.body);
  const parsed = transactionSchema.safeParse({ ...formBody, accountId: account.id });
  if (!parsed.success || parsed.data.status === "void" || !(await categoryIsSelectable(parsed.data.categoryId, existing.categoryId))) {
    req.flash(
      "error",
      parsed.success ? "Status must be entered, pending, or cleared; category must be active unless already assigned." : firstValidationMessage(parsed.error)
    );
    res.status(422).render("layout", {
      title: `Edit ${account.data.name} Transaction`,
      view: "accounts/register-form",
      account: account.data,
      transaction: { ...req.body, id: existing.id, accountId: account.id },
      tagOptions: await listTags(),
      ...(await getFormData(existing.categoryId, existing.payeeId))
    });
    return;
  }

  const data = parsed.data;
  await db.transaction(async (tx) => {
    await tx
      .update(transactions)
      .set({
        date: data.date,
        amount: toMoney(data.amount),
        payeeId: data.payeeId,
        description: data.description,
        categoryId: data.categoryId,
        status: data.status,
        notes: data.notes,
        updatedAt: new Date()
      })
      .where(eq(transactions.id, existing.id));
    await syncTransactionTags(existing.id, req.body.tagNames, tx);
  });

  req.flash("success", "Register transaction updated.");
  res.redirect(redirectToRegister(account.id));
};

export const voidAccountRegisterTransaction = async (req: Request, res: Response) => {
  const account = await Accounts.getAccount(req.params.accountId);
  const transaction = account ? await findRegisterTransaction(account.id, req.params.transactionId) : null;
  if (!account || !transaction) {
    req.flash("error", !account ? "Account not found." : "Register transaction not found.");
    res.redirect(!account ? "/accounts" : redirectToRegister(account.id));
    return;
  }

  if (!voidableRegisterStatuses.includes(transaction.status as (typeof voidableRegisterStatuses)[number]) || transaction.statementId) {
    req.flash("error", "Reconciled transactions cannot be voided.");
    res.redirect(redirectToRegister(account.id));
    return;
  }
  if (transaction.transferId) {
    req.flash("error", "Transfers must be deleted through the transfer workflow.");
    res.redirect(redirectToRegister(account.id));
    return;
  }

  await db.update(transactions).set({ status: "void", updatedAt: new Date() }).where(eq(transactions.id, transaction.id));
  req.flash("success", "Register transaction voided.");
  res.redirect(redirectToRegister(account.id));
};

export const bulkUpdateRegisterStatus = async (req: Request, res: Response) => {
  const account = await Accounts.getAccount(req.params.accountId);
  if (!account) {
    req.flash("error", "Account not found.");
    res.redirect("/accounts");
    return;
  }

  const status = typeof req.body.status === "string" ? req.body.status : "";
  const rawIds: unknown[] = Array.isArray(req.body.selectedTransactionIds) ? req.body.selectedTransactionIds : [req.body.selectedTransactionIds];
  const selectedTransactionIds = [...new Set(rawIds.filter((id): id is string => typeof id === "string" && id.length > 0))];

  if (!["entered", "pending", "cleared"].includes(status) || !selectedTransactionIds.length) {
    req.flash("error", "Select transactions and choose Entered, Pending, or Cleared.");
    res.redirect(redirectToRegister(account.id));
    return;
  }

  await db
    .update(transactions)
    .set({ status: status as (typeof editableRegisterStatuses)[number], updatedAt: new Date() })
    .where(
      and(
        eq(transactions.accountId, account.id),
        inArray(transactions.id, selectedTransactionIds),
        isNull(transactions.statementId),
        inArray(transactions.status, [...editableRegisterStatuses])
      )
    );

  req.flash("success", "Selected transaction statuses updated.");
  res.redirect(redirectToRegister(account.id));
};
