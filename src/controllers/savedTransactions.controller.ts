import type { Request, Response } from "express";
import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { payees, savedTransactions } from "../db/schema.js";
import { Accounts } from "../services/accounts.service.js";
import {
  findSavedTransaction,
  savedTransactionFormData,
  savedTransactionToRegisterDraft
} from "../services/savedTransactions.service.js";
import { resolvePayeeFormInput } from "../services/payeeInput.service.js";
import { listTags } from "../services/transactionTags.service.js";
import {
  firstValidationMessage,
  savedTransactionSchema,
  transactionSchema,
  transactionStatuses
} from "../validation/forms.js";

const today = () => new Date().toISOString().slice(0, 10);
const toMoney = (value: number | null) => (value === null ? null : value.toFixed(2));

const inferredSavedTransactionName = async (body: Record<string, unknown>) => {
  const explicitName = typeof body.savedTransactionName === "string" ? body.savedTransactionName.trim() : "";
  if (explicitName) return explicitName;

  if (typeof body.payeeId === "string" && body.payeeId) {
    const [{ name } = { name: "" }] = await db
      .select({ name: payees.name })
      .from(payees)
      .where(eq(payees.id, body.payeeId))
      .limit(1);
    if (name) return name;
  }

  const description = typeof body.description === "string" ? body.description.trim() : "";
  return description || "Saved Transaction";
};

export const createSavedTransactionFromRegister = async (req: Request, res: Response) => {
  const account = await Accounts.getAccount(req.params.accountId);
  if (!account) {
    req.flash("error", "Account not found.");
    res.redirect("/accounts");
    return;
  }

  const formBody = await resolvePayeeFormInput(req.body);
  const parsed = transactionSchema.safeParse({ ...formBody, accountId: account.id, status: req.body.status || "entered" });
  if (!parsed.success) {
    req.flash("error", firstValidationMessage(parsed.error));
    res.redirect(`/accounts/${account.id}/register/new`);
    return;
  }

  const data = parsed.data;
  const name = await inferredSavedTransactionName(req.body);
  await db.insert(savedTransactions).values({
    name,
    accountId: account.id,
    payeeId: data.payeeId,
    categoryId: data.categoryId,
    defaultAmount: toMoney(data.amount),
    description: data.description,
    notes: data.notes
  });

  req.flash("success", "Saved transaction created.");
  res.redirect("/dashboard");
};

export const enterSavedTransaction = async (req: Request, res: Response) => {
  const savedTransaction = await findSavedTransaction(req.params.id);
  const account = savedTransaction ? await Accounts.getAccount(savedTransaction.accountId) : null;
  if (!savedTransaction || !savedTransaction.active || !account) {
    req.flash("error", "Saved transaction not found.");
    res.redirect("/dashboard");
    return;
  }

  res.render("layout", {
    title: `Enter ${savedTransaction.name}`,
    view: "accounts/register-form",
    account: account.data,
    transaction: savedTransactionToRegisterDraft(savedTransaction, today()),
    transfer: {
      date: today(),
      amount: "",
      sourceAccountId: account.id,
      destinationAccountId: "",
      status: "entered"
    },
    entryMode: "transaction",
    transferAccounts: [],
    statuses: transactionStatuses.filter((status) => status !== "void"),
    tagOptions: await listTags(),
    ...(await savedTransactionFormData(account.id, savedTransaction.categoryId, savedTransaction.payeeId))
  });
};

export const editSavedTransaction = async (req: Request, res: Response) => {
  const savedTransaction = await findSavedTransaction(req.params.id);
  if (!savedTransaction) {
    req.flash("error", "Saved transaction not found.");
    res.redirect("/dashboard");
    return;
  }

  res.render("layout", {
    title: "Edit Saved Transaction",
    view: "saved-transactions/form",
    savedTransaction,
    ...(await savedTransactionFormData(savedTransaction.accountId, savedTransaction.categoryId, savedTransaction.payeeId))
  });
};

export const updateSavedTransaction = async (req: Request, res: Response) => {
  const existing = await findSavedTransaction(req.params.id);
  if (!existing) {
    req.flash("error", "Saved transaction not found.");
    res.redirect("/dashboard");
    return;
  }

  const parsed = savedTransactionSchema.safeParse(req.body);
  if (!parsed.success) {
    req.flash("error", firstValidationMessage(parsed.error));
    res.status(422).render("layout", {
      title: "Edit Saved Transaction",
      view: "saved-transactions/form",
      savedTransaction: { ...req.body, id: existing.id, active: existing.active },
      ...(await savedTransactionFormData(existing.accountId, existing.categoryId, existing.payeeId))
    });
    return;
  }

  const data = parsed.data;
  await db
    .update(savedTransactions)
    .set({
      name: data.name,
      accountId: data.accountId,
      payeeId: data.payeeId,
      categoryId: data.categoryId,
      defaultAmount: toMoney(data.defaultAmount),
      description: data.description,
      notes: data.notes,
      displayOrder: data.displayOrder,
      updatedAt: new Date()
    })
    .where(eq(savedTransactions.id, existing.id));

  req.flash("success", "Saved transaction updated.");
  res.redirect("/dashboard");
};

export const deleteSavedTransaction = async (req: Request, res: Response) => {
  await db.update(savedTransactions).set({ active: false, updatedAt: new Date() }).where(eq(savedTransactions.id, req.params.id));
  req.flash("success", "Saved transaction deleted.");
  res.redirect("/dashboard");
};
