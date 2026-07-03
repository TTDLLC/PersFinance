import { asc, desc, eq, or } from "drizzle-orm";
import { db } from "../db/index.js";
import { accounts, categories, payees, savedTransactions } from "../db/schema.js";

const toNumberOrBlank = (value: string | number | null | undefined) => (value === null || value === undefined ? "" : Number(value).toFixed(2));

export const listActiveSavedTransactions = async () =>
  db
    .select({
      id: savedTransactions.id,
      name: savedTransactions.name,
      accountId: savedTransactions.accountId,
      accountName: accounts.name,
      payeeName: payees.name,
      categoryName: categories.name,
      defaultAmount: savedTransactions.defaultAmount,
      description: savedTransactions.description,
      displayOrder: savedTransactions.displayOrder
    })
    .from(savedTransactions)
    .leftJoin(accounts, eq(savedTransactions.accountId, accounts.id))
    .leftJoin(payees, eq(savedTransactions.payeeId, payees.id))
    .leftJoin(categories, eq(savedTransactions.categoryId, categories.id))
    .where(eq(savedTransactions.active, true))
    .orderBy(asc(savedTransactions.displayOrder), asc(savedTransactions.name));

export const findSavedTransaction = async (id: string) => {
  const [row] = await db.select().from(savedTransactions).where(eq(savedTransactions.id, id)).limit(1);
  return row ?? null;
};

export const savedTransactionFormData = async (
  currentAccountId?: string | null,
  currentCategoryId?: string | null,
  currentPayeeId?: string | null
) => ({
  accounts: await db
    .select()
    .from(accounts)
    .where(currentAccountId ? or(eq(accounts.active, true), eq(accounts.id, currentAccountId)) : eq(accounts.active, true))
    .orderBy(desc(accounts.active), asc(accounts.name)),
  categories: await db
    .select()
    .from(categories)
    .where(currentCategoryId ? or(eq(categories.active, true), eq(categories.id, currentCategoryId)) : eq(categories.active, true))
    .orderBy(desc(categories.active), asc(categories.name)),
  payees: await db
    .select()
    .from(payees)
    .where(currentPayeeId ? or(eq(payees.active, true), eq(payees.id, currentPayeeId)) : eq(payees.active, true))
    .orderBy(desc(payees.active), asc(payees.name))
});

export const savedTransactionToRegisterDraft = (savedTransaction: NonNullable<Awaited<ReturnType<typeof findSavedTransaction>>>, date: string) => ({
  date,
  accountId: savedTransaction.accountId,
  payeeId: savedTransaction.payeeId,
  categoryId: savedTransaction.categoryId,
  amount: toNumberOrBlank(savedTransaction.defaultAmount),
  description: savedTransaction.description,
  notes: savedTransaction.notes,
  status: "entered"
});

