import type { Request, Response } from "express";
import { and, asc, desc, eq, ne, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { tags, transactionTags } from "../db/schema.js";
import { getMergeSummary, mergeTags } from "../services/entityMerge.service.js";
import { firstValidationMessage, tagColors, tagSchema } from "../validation/forms.js";
import { archiveToggleHref } from "./archiveToggle.js";

const queryFlag = (value: unknown, defaultValue: boolean) => {
  const lastValue = Array.isArray(value) ? value[value.length - 1] : value;
  if (lastValue === "true" || lastValue === "on") return true;
  if (lastValue === "false") return false;
  return defaultValue;
};

const searchTerm = (value: unknown) => {
  const lastValue = Array.isArray(value) ? value[value.length - 1] : value;
  return typeof lastValue === "string" ? lastValue.trim() : "";
};

const normalizeName = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();

const activeNameExists = async (name: string, exceptId?: string) => {
  const filters = [eq(tags.active, true), eq(tags.normalizedName, normalizeName(name))];
  if (exceptId) filters.push(ne(tags.id, exceptId));
  const [tag] = await db.select({ id: tags.id }).from(tags).where(and(...filters)).limit(1);
  return Boolean(tag);
};

const tagUsageCount = async (tagId: string) => {
  const [usage] = await db
    .select({ count: sql<number>`count(distinct ${transactionTags.transactionId})::int` })
    .from(transactionTags)
    .where(eq(transactionTags.tagId, tagId));
  return usage?.count ?? 0;
};

export const listTags = async (req: Request, res: Response) => {
  const showArchived = queryFlag(req.query.showArchived, false);
  const search = searchTerm(req.query.search);
  const filters = [
    showArchived ? undefined : eq(tags.active, true),
    search ? sql`lower(${tags.name}) like ${`%${search.toLowerCase()}%`}` : undefined
  ].filter((filter): filter is NonNullable<typeof filter> => Boolean(filter));

  const rows = await db
    .select({
      id: tags.id,
      name: tags.name,
      color: tags.color,
      description: tags.description,
      active: tags.active,
      usageCount: sql<number>`count(distinct ${transactionTags.transactionId})::int`
    })
    .from(tags)
    .leftJoin(transactionTags, eq(transactionTags.tagId, tags.id))
    .where(filters.length ? and(...filters) : undefined)
    .groupBy(tags.id)
    .orderBy(desc(tags.active), asc(tags.name));

  res.render("layout", {
    title: "Tags",
    view: "tags/index",
    tags: rows,
    search,
    showArchived,
    archiveToggleHref: archiveToggleHref("/tags", req.query, showArchived)
  });
};

export const newTag = (_req: Request, res: Response) => {
  res.render("layout", { title: "New Tag", view: "tags/form", tag: { color: "gray" }, tagColors, usageCount: 0 });
};

export const createTag = async (req: Request, res: Response) => {
  const parsed = tagSchema.safeParse(req.body);
  if (!parsed.success || (parsed.success && (await activeNameExists(parsed.data.name)))) {
    req.flash("error", parsed.success ? "An active tag with that name already exists." : firstValidationMessage(parsed.error));
    res.status(422).render("layout", { title: "New Tag", view: "tags/form", tag: req.body, tagColors, usageCount: 0 });
    return;
  }

  const data = parsed.data;
  await db.insert(tags).values({
    name: data.name,
    normalizedName: normalizeName(data.name),
    color: data.color,
    description: data.description
  });
  req.flash("success", "Tag created.");
  res.redirect("/tags");
};

export const editTag = async (req: Request, res: Response) => {
  const [tag] = await db.select().from(tags).where(eq(tags.id, req.params.id)).limit(1);
  if (!tag) {
    req.flash("error", "Tag not found.");
    res.redirect("/tags");
    return;
  }

  res.render("layout", { title: "Edit Tag", view: "tags/form", tag, tagColors, usageCount: await tagUsageCount(tag.id) });
};

export const updateTag = async (req: Request, res: Response) => {
  const parsed = tagSchema.safeParse(req.body);
  const [existing] = await db.select().from(tags).where(eq(tags.id, req.params.id)).limit(1);
  if (!existing) {
    req.flash("error", "Tag not found.");
    res.redirect("/tags");
    return;
  }

  if (!parsed.success || (existing.active && (await activeNameExists(parsed.data.name, existing.id)))) {
    req.flash("error", parsed.success ? "An active tag with that name already exists." : firstValidationMessage(parsed.error));
    res.status(422).render("layout", {
      title: "Edit Tag",
      view: "tags/form",
      tag: { ...req.body, id: existing.id, active: existing.active },
      tagColors,
      usageCount: await tagUsageCount(existing.id)
    });
    return;
  }

  const data = parsed.data;
  await db
    .update(tags)
    .set({
      name: data.name,
      normalizedName: normalizeName(data.name),
      color: data.color,
      description: data.description,
      updatedAt: new Date()
    })
    .where(eq(tags.id, existing.id));
  req.flash("success", "Tag updated.");
  res.redirect("/tags");
};

export const archiveTag = async (req: Request, res: Response) => {
  const usageCount = await tagUsageCount(req.params.id);
  await db.update(tags).set({ active: false, updatedAt: new Date() }).where(eq(tags.id, req.params.id));
  req.flash("success", usageCount ? `Tag archived. ${usageCount} transaction(s) keep this tag historically.` : "Tag archived.");
  res.redirect("/tags");
};

export const deleteTag = async (req: Request, res: Response) => {
  const usageCount = await tagUsageCount(req.params.id);
  if (usageCount) {
    req.flash("error", `This tag is used by ${usageCount} transaction(s). Merge it into another tag, mark it inactive, or cancel.`);
    res.redirect("/tags");
    return;
  }

  await db.delete(tags).where(eq(tags.id, req.params.id));
  req.flash("success", "Unused tag deleted.");
  res.redirect("/tags");
};

export const reviewTagMerge = async (req: Request, res: Response) => {
  try {
    const summary = await getMergeSummary("tag", req.body.selectedTagIds);
    res.render("layout", {
      title: "Merge Tags",
      view: "tags/merge",
      summary,
      selectedTagIds: summary.candidates.map((tag) => tag.id)
    });
  } catch (error) {
    req.flash("error", error instanceof Error ? error.message : "Unable to start tag merge.");
    res.redirect("/tags");
  }
};

export const confirmTagMerge = async (req: Request, res: Response) => {
  try {
    const result = await mergeTags(req.body.selectedTagIds, req.body.survivorId);
    req.flash("success", `${result.mergedAwayIds.length} tag(s) merged into ${result.survivor.name}.`);
    res.redirect("/tags?showArchived=true");
  } catch (error) {
    req.flash("error", error instanceof Error ? error.message : "Unable to merge tags.");
    res.redirect("/tags");
  }
};
