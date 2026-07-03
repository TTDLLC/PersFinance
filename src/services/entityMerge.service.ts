import { asc, inArray, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import {
  categories,
  futureCommitments,
  payees,
  savedTransactions,
  scenarioAdjustments,
  transactions
} from "../db/schema.js";

export type MergeEntityKind = "payee" | "category";

export type MergeCandidate = {
  id: string;
  name: string;
  active: boolean;
};

export type MergeSummary = {
  candidates: MergeCandidate[];
  referenceCounts: {
    transactions: number;
    futureCommitments: number;
    scenarioAdjustments: number;
    savedTransactions: number;
    total: number;
  };
};

const compactUnique = (ids: unknown) => {
  const rawIds = Array.isArray(ids) ? ids : ids ? [ids] : [];
  return [...new Set(rawIds.map((id) => String(id)).filter(Boolean))];
};

const entityConfig = (kind: MergeEntityKind) =>
  kind === "payee"
    ? {
        label: "Payee",
        table: payees,
        idColumn: payees.id,
        nameColumn: payees.name,
        activeColumn: payees.active,
        references: {
          transactions: transactions.payeeId,
          futureCommitments: futureCommitments.payeeId,
          scenarioAdjustments: scenarioAdjustments.payeeId,
          savedTransactions: savedTransactions.payeeId
        }
      }
    : {
        label: "Category",
        table: categories,
        idColumn: categories.id,
        nameColumn: categories.name,
        activeColumn: categories.active,
        references: {
          transactions: transactions.categoryId,
          futureCommitments: futureCommitments.categoryId,
          scenarioAdjustments: scenarioAdjustments.categoryId,
          savedTransactions: savedTransactions.categoryId
        }
      };

const countReferences = async (kind: MergeEntityKind, ids: string[]) => {
  const transactionWhere = kind === "payee" ? inArray(transactions.payeeId, ids) : inArray(transactions.categoryId, ids);
  const commitmentWhere = kind === "payee" ? inArray(futureCommitments.payeeId, ids) : inArray(futureCommitments.categoryId, ids);
  const adjustmentWhere = kind === "payee" ? inArray(scenarioAdjustments.payeeId, ids) : inArray(scenarioAdjustments.categoryId, ids);
  const savedTransactionWhere = kind === "payee" ? inArray(savedTransactions.payeeId, ids) : inArray(savedTransactions.categoryId, ids);

  const [[transactionRow], [commitmentRow], [adjustmentRow], [savedTransactionRow]] = await Promise.all([
    db.select({ count: sql<number>`count(*)::int` }).from(transactions).where(transactionWhere),
    db.select({ count: sql<number>`count(*)::int` }).from(futureCommitments).where(commitmentWhere),
    db.select({ count: sql<number>`count(*)::int` }).from(scenarioAdjustments).where(adjustmentWhere),
    db.select({ count: sql<number>`count(*)::int` }).from(savedTransactions).where(savedTransactionWhere)
  ]);

  const transactionCount = transactionRow?.count ?? 0;
  const commitmentCount = commitmentRow?.count ?? 0;
  const adjustmentCount = adjustmentRow?.count ?? 0;
  const savedTransactionCount = savedTransactionRow?.count ?? 0;

  return {
    transactions: transactionCount,
    futureCommitments: commitmentCount,
    scenarioAdjustments: adjustmentCount,
    savedTransactions: savedTransactionCount,
    total: transactionCount + commitmentCount + adjustmentCount + savedTransactionCount
  };
};

export const getMergeSummary = async (kind: MergeEntityKind, rawIds: unknown): Promise<MergeSummary> => {
  const ids = compactUnique(rawIds);
  const config = entityConfig(kind);
  if (ids.length < 2) throw new Error(`Select at least two ${config.label.toLowerCase()}s to merge.`);

  const candidates = await db
    .select({
      id: config.idColumn,
      name: config.nameColumn,
      active: config.activeColumn
    })
    .from(config.table)
    .where(inArray(config.idColumn, ids))
    .orderBy(asc(config.nameColumn));

  if (candidates.length !== ids.length) throw new Error(`One or more selected ${config.label.toLowerCase()}s could not be found.`);

  return {
    candidates,
    referenceCounts: await countReferences(kind, ids)
  };
};

export const mergeEntities = async (kind: MergeEntityKind, rawIds: unknown, survivorId: unknown) => {
  const ids = compactUnique(rawIds);
  const survivor = String(survivorId || "");
  const config = entityConfig(kind);

  if (ids.length < 2) throw new Error(`Select at least two ${config.label.toLowerCase()}s to merge.`);
  if (!survivor || !ids.includes(survivor)) throw new Error(`Choose a surviving ${config.label.toLowerCase()} from the selected rows.`);

  const summary = await getMergeSummary(kind, ids);
  const mergedAwayIds = ids.filter((id) => id !== survivor);
  const survivorRow = summary.candidates.find((candidate) => candidate.id === survivor);
  if (!survivorRow) throw new Error(`Surviving ${config.label.toLowerCase()} not found.`);

  const now = new Date();

  await db.transaction(async (tx) => {
    if (kind === "payee") {
      await tx.update(transactions).set({ payeeId: survivor, updatedAt: now }).where(inArray(transactions.payeeId, mergedAwayIds));
      await tx.update(futureCommitments).set({ payeeId: survivor, updatedAt: now }).where(inArray(futureCommitments.payeeId, mergedAwayIds));
      await tx.update(scenarioAdjustments).set({ payeeId: survivor, updatedAt: now }).where(inArray(scenarioAdjustments.payeeId, mergedAwayIds));
      await tx.update(savedTransactions).set({ payeeId: survivor, updatedAt: now }).where(inArray(savedTransactions.payeeId, mergedAwayIds));
    } else {
      await tx.update(transactions).set({ categoryId: survivor, updatedAt: now }).where(inArray(transactions.categoryId, mergedAwayIds));
      await tx.update(futureCommitments).set({ categoryId: survivor, updatedAt: now }).where(inArray(futureCommitments.categoryId, mergedAwayIds));
      await tx.update(scenarioAdjustments).set({ categoryId: survivor, updatedAt: now }).where(inArray(scenarioAdjustments.categoryId, mergedAwayIds));
      await tx.update(savedTransactions).set({ categoryId: survivor, updatedAt: now }).where(inArray(savedTransactions.categoryId, mergedAwayIds));
    }
    if (kind === "payee") {
      await tx
        .update(payees)
        .set({ name: sql`${payees.name} || ' (merged ' || substring(${payees.id}::text, 1, 8) || ')'`, active: false, updatedAt: now })
        .where(inArray(payees.id, mergedAwayIds));
    } else {
      await tx.update(categories).set({ active: false, updatedAt: now }).where(inArray(categories.id, mergedAwayIds));
    }
  });

  return {
    ...summary,
    survivor: survivorRow,
    mergedAwayIds
  };
};

export const mergePayees = (rawIds: unknown, survivorId: unknown) => mergeEntities("payee", rawIds, survivorId);
export const mergeCategories = (rawIds: unknown, survivorId: unknown) => mergeEntities("category", rawIds, survivorId);
