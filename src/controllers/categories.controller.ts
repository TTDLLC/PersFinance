import type { Request, Response } from "express";
import { and, asc, desc, eq, ne, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { categories, transactions } from "../db/schema.js";
import { getMergeSummary, mergeCategories } from "../services/entityMerge.service.js";
import { categorySchema, categoryTypes, firstValidationMessage } from "../validation/forms.js";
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
  const filters = [eq(categories.active, true), sql`lower(${categories.name}) = ${normalizeName(name)}`];
  if (exceptId) filters.push(ne(categories.id, exceptId));
  const [category] = await db.select({ id: categories.id }).from(categories).where(and(...filters)).limit(1);
  return Boolean(category);
};

const categoryUsageCount = async (categoryId: string) => {
  const [usage] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(transactions)
    .where(eq(transactions.categoryId, categoryId));
  return usage?.count ?? 0;
};

const categoryRows = async (showArchived: boolean, search: string) => {
  const filters = [
    showArchived ? undefined : eq(categories.active, true),
    search ? sql`lower(${categories.name}) like ${`%${search.toLowerCase()}%`}` : undefined
  ].filter((filter): filter is NonNullable<typeof filter> => Boolean(filter));
  return db
    .select({
      id: categories.id,
      name: categories.name,
      type: categories.type,
      displayOrder: categories.displayOrder,
      active: categories.active,
      usageCount: sql<number>`count(${transactions.id})::int`
    })
    .from(categories)
    .leftJoin(transactions, eq(transactions.categoryId, categories.id))
    .where(filters.length ? and(...filters) : undefined)
    .groupBy(categories.id)
    .orderBy(desc(categories.active), asc(categories.displayOrder), asc(categories.name));
};

export const listCategories = async (req: Request, res: Response) => {
  const showArchived = queryFlag(req.query.showArchived, false);
  const search = searchTerm(req.query.search);
  const rows = await categoryRows(showArchived, search);
  res.render("layout", {
    title: "Categories",
    view: "categories/index",
    categories: rows,
    search,
    showArchived,
    archiveToggleHref: archiveToggleHref("/categories", req.query, showArchived)
  });
};

export const newCategory = (_req: Request, res: Response) => {
  res.render("layout", { title: "New Category", view: "categories/form", category: {}, categoryTypes, usageCount: 0 });
};

export const createCategory = async (req: Request, res: Response) => {
  const parsed = categorySchema.safeParse(req.body);
  if (!parsed.success) {
    req.flash("error", firstValidationMessage(parsed.error));
    res.status(422).render("layout", { title: "New Category", view: "categories/form", category: req.body, categoryTypes });
    return;
  }

  const data = parsed.data;
  const [lastCategory] = await db
    .select({ displayOrder: categories.displayOrder })
    .from(categories)
    .orderBy(desc(categories.displayOrder))
    .limit(1);
  if (await activeNameExists(data.name)) {
    req.flash("error", "An active category with that name already exists.");
    res.status(422).render("layout", { title: "New Category", view: "categories/form", category: req.body, categoryTypes, usageCount: 0 });
    return;
  }

  await db.insert(categories).values({
    name: data.name,
    type: data.type,
    displayOrder: (lastCategory?.displayOrder ?? 0) + 1
  });
  req.flash("success", "Category created.");
  res.redirect("/categories");
};

export const editCategory = async (req: Request, res: Response) => {
  const [category] = await db.select().from(categories).where(eq(categories.id, req.params.id)).limit(1);
  if (!category) {
    req.flash("error", "Category not found.");
    res.redirect("/categories");
    return;
  }
  res.render("layout", { title: "Edit Category", view: "categories/form", category, categoryTypes, usageCount: await categoryUsageCount(category.id) });
};

export const updateCategory = async (req: Request, res: Response) => {
  const parsed = categorySchema.safeParse(req.body);
  if (!parsed.success) {
    req.flash("error", firstValidationMessage(parsed.error));
    res.status(422).render("layout", {
      title: "Edit Category",
      view: "categories/form",
      category: { ...req.body, id: req.params.id, active: true },
      categoryTypes,
      usageCount: await categoryUsageCount(req.params.id)
    });
    return;
  }

  const data = parsed.data;
  const [existing] = await db.select().from(categories).where(eq(categories.id, req.params.id)).limit(1);
  if (!existing) {
    req.flash("error", "Category not found.");
    res.redirect("/categories");
    return;
  }

  if (existing.active && (await activeNameExists(data.name, existing.id))) {
    req.flash("error", "An active category with that name already exists.");
    res.status(422).render("layout", {
      title: "Edit Category",
      view: "categories/form",
      category: { ...req.body, id: req.params.id, active: existing.active },
      categoryTypes,
      usageCount: await categoryUsageCount(existing.id)
    });
    return;
  }

  await db
    .update(categories)
    .set({
      name: data.name,
      type: data.type,
      updatedAt: new Date()
    })
    .where(eq(categories.id, req.params.id));
  req.flash("success", "Category updated.");
  res.redirect("/categories");
};

export const reorderCategories = async (req: Request, res: Response) => {
  const categoryIds: string[] = Array.isArray(req.body.categoryIds)
    ? req.body.categoryIds.map((value: unknown) => String(value))
    : [];
  const uniqueIds: string[] = [...new Set(categoryIds)];
  const activeRows = await db.select({ id: categories.id }).from(categories).where(eq(categories.active, true));
  const activeIds = new Set(activeRows.map((category) => category.id));

  if (uniqueIds.length !== activeIds.size || uniqueIds.some((id) => !activeIds.has(id))) {
    res.status(422).json({ error: "Category order is out of date. Refresh and try again." });
    return;
  }

  await db.transaction(async (tx) => {
    for (const [index, id] of uniqueIds.entries()) {
      await tx.update(categories).set({ displayOrder: index + 1, updatedAt: new Date() }).where(eq(categories.id, id));
    }
  });

  res.json({ ok: true });
};

export const archiveCategory = async (req: Request, res: Response) => {
  const usageCount = await categoryUsageCount(req.params.id);
  await db.update(categories).set({ active: false, updatedAt: new Date() }).where(eq(categories.id, req.params.id));
  req.flash("success", usageCount ? `Category archived. ${usageCount} transaction(s) keep this category historically.` : "Category archived.");
  res.redirect("/categories");
};

export const reviewCategoryMerge = async (req: Request, res: Response) => {
  try {
    const summary = await getMergeSummary("category", req.body.selectedCategoryIds);
    res.render("layout", {
      title: "Merge Categories",
      view: "categories/merge",
      summary,
      selectedCategoryIds: summary.candidates.map((category) => category.id)
    });
  } catch (error) {
    req.flash("error", error instanceof Error ? error.message : "Unable to start category merge.");
    res.redirect("/categories");
  }
};

export const confirmCategoryMerge = async (req: Request, res: Response) => {
  try {
    const result = await mergeCategories(req.body.selectedCategoryIds, req.body.survivorId);
    req.flash("success", `${result.mergedAwayIds.length} category(s) merged into ${result.survivor.name}.`);
    res.redirect("/categories?showArchived=true");
  } catch (error) {
    req.flash("error", error instanceof Error ? error.message : "Unable to merge categories.");
    res.redirect("/categories");
  }
};
