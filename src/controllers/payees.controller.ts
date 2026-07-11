import type { Request, Response } from "express";
import { and, asc, desc, eq, ne, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { payees, transactions } from "../db/schema.js";
import { getMergeSummary, mergePayees } from "../services/entityMerge.service.js";
import { firstValidationMessage, payeeSchema } from "../validation/forms.js";
import { archiveToggleHref } from "./archiveToggle.js";

const queryFlag = (value: unknown, defaultValue: boolean) => {
  const lastValue = Array.isArray(value) ? value[value.length - 1] : value;
  if (lastValue === "true" || lastValue === "on") return true;
  if (lastValue === "false") return false;
  return defaultValue;
};

const normalizeName = (name: string) => name.trim().toLowerCase();

const searchTerm = (value: unknown) => {
  const lastValue = Array.isArray(value) ? value[value.length - 1] : value;
  return typeof lastValue === "string" ? lastValue.trim() : "";
};

const activeNameExists = async (name: string, exceptId?: string) => {
  const filters = [eq(payees.active, true), sql`lower(${payees.name}) = ${normalizeName(name)}`];
  if (exceptId) filters.push(ne(payees.id, exceptId));
  const [payee] = await db.select({ id: payees.id }).from(payees).where(and(...filters)).limit(1);
  return Boolean(payee);
};

export const listPayees = async (req: Request, res: Response) => {
  const showArchived = queryFlag(req.query.showArchived, false);
  const search = searchTerm(req.query.search);
  const filters = [
    showArchived ? undefined : eq(payees.active, true),
    search ? sql`lower(${payees.name}) like ${`%${search.toLowerCase()}%`}` : undefined
  ].filter((filter): filter is NonNullable<typeof filter> => Boolean(filter));
  const rows = await db
    .select({
      id: payees.id,
      name: payees.name,
      notes: payees.notes,
      active: payees.active,
      usageCount: sql<number>`count(${transactions.id})::int`
    })
    .from(payees)
    .leftJoin(transactions, eq(transactions.payeeId, payees.id))
    .where(filters.length ? and(...filters) : undefined)
    .groupBy(payees.id)
    .orderBy(desc(payees.active), asc(payees.name));

  res.render("layout", {
    title: "Payees",
    view: "payees/index",
    payees: rows,
    search,
    showArchived,
    archiveToggleHref: archiveToggleHref("/payees", req.query, showArchived)
  });
};

export const newPayee = (_req: Request, res: Response) => {
  res.render("layout", { title: "New Payee", view: "payees/form", payee: {} });
};

export const createPayee = async (req: Request, res: Response) => {
  const parsed = payeeSchema.safeParse(req.body);
  if (!parsed.success || (parsed.success && await activeNameExists(parsed.data.name))) {
    req.flash("error", parsed.success ? "An active payee with that name already exists." : firstValidationMessage(parsed.error));
    res.status(422).render("layout", { title: "New Payee", view: "payees/form", payee: req.body });
    return;
  }

  await db.insert(payees).values(parsed.data);
  req.flash("success", "Payee created.");
  res.redirect("/payees");
};

export const editPayee = async (req: Request, res: Response) => {
  const [payee] = await db.select().from(payees).where(eq(payees.id, req.params.id)).limit(1);
  if (!payee) {
    req.flash("error", "Payee not found.");
    res.redirect("/payees");
    return;
  }

  res.render("layout", { title: "Edit Payee", view: "payees/form", payee });
};

export const updatePayee = async (req: Request, res: Response) => {
  const parsed = payeeSchema.safeParse(req.body);
  const [existing] = await db.select().from(payees).where(eq(payees.id, req.params.id)).limit(1);
  if (!existing) {
    req.flash("error", "Payee not found.");
    res.redirect("/payees");
    return;
  }

  if (!parsed.success || (existing.active && await activeNameExists(parsed.data.name, existing.id))) {
    req.flash("error", parsed.success ? "An active payee with that name already exists." : firstValidationMessage(parsed.error));
    res.status(422).render("layout", {
      title: "Edit Payee",
      view: "payees/form",
      payee: { ...req.body, id: existing.id, active: existing.active }
    });
    return;
  }

  await db.update(payees).set({ ...parsed.data, updatedAt: new Date() }).where(eq(payees.id, existing.id));
  req.flash("success", "Payee updated.");
  res.redirect("/payees");
};

export const archivePayee = async (req: Request, res: Response) => {
  await db.update(payees).set({ active: false, updatedAt: new Date() }).where(eq(payees.id, req.params.id));
  req.flash("success", "Payee archived. Historical transactions keep their payee.");
  res.redirect("/payees");
};

export const reviewPayeeMerge = async (req: Request, res: Response) => {
  try {
    const summary = await getMergeSummary("payee", req.body.selectedPayeeIds);
    res.render("layout", {
      title: "Merge Payees",
      view: "payees/merge",
      summary,
      selectedPayeeIds: summary.candidates.map((payee) => payee.id)
    });
  } catch (error) {
    req.flash("error", error instanceof Error ? error.message : "Unable to start payee merge.");
    res.redirect("/payees");
  }
};

export const confirmPayeeMerge = async (req: Request, res: Response) => {
  try {
    const result = await mergePayees(req.body.selectedPayeeIds, req.body.survivorId);
    req.flash("success", `${result.mergedAwayIds.length} payee(s) merged into ${result.survivor.name}.`);
    res.redirect("/payees?showArchived=true");
  } catch (error) {
    req.flash("error", error instanceof Error ? error.message : "Unable to merge payees.");
    res.redirect("/payees");
  }
};
