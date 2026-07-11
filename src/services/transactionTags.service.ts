import { asc, eq, inArray, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { tags, transactionTags } from "../db/schema.js";

type Db = typeof db;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Client = Db | Tx;

export type TransactionTag = {
  id: string;
  name: string;
  normalizedName: string;
  color: string;
  description: string | null;
  active: boolean;
};

const normalizeTagName = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();

export const parseTagNames = (value: unknown) => {
  const raw = Array.isArray(value) ? value.join(",") : typeof value === "string" ? value : "";
  const seen = new Set<string>();
  const parsed: { name: string; normalizedName: string }[] = [];

  for (const part of raw.split(",")) {
    const name = part.trim().replace(/\s+/g, " ");
    const normalizedName = normalizeTagName(name);
    if (!normalizedName || seen.has(normalizedName)) continue;
    seen.add(normalizedName);
    parsed.push({ name, normalizedName });
  }

  return parsed;
};

export const formatTagNames = (items: readonly Pick<TransactionTag, "name">[]) => items.map((tag) => tag.name).join(", ");

export const listTags = async () =>
  db
    .select({
      id: tags.id,
      name: tags.name,
      normalizedName: tags.normalizedName,
      color: tags.color,
      description: tags.description,
      active: tags.active
    })
    .from(tags)
    .where(eq(tags.active, true))
    .orderBy(asc(tags.name));

export const getTagsForTransactions = async (transactionIds: string[]) => {
  if (!transactionIds.length) return new Map<string, TransactionTag[]>();

  const rows = await db
    .select({
      transactionId: transactionTags.transactionId,
      id: tags.id,
      name: tags.name,
      normalizedName: tags.normalizedName,
      color: tags.color,
      description: tags.description,
      active: tags.active
    })
    .from(transactionTags)
    .innerJoin(tags, eq(transactionTags.tagId, tags.id))
    .where(inArray(transactionTags.transactionId, transactionIds))
    .orderBy(asc(tags.name));

  const grouped = new Map<string, TransactionTag[]>();
  for (const row of rows) {
    const current = grouped.get(row.transactionId) ?? [];
    current.push({
      id: row.id,
      name: row.name,
      normalizedName: row.normalizedName,
      color: row.color,
      description: row.description,
      active: row.active
    });
    grouped.set(row.transactionId, current);
  }
  return grouped;
};

const ensureTags = async (client: Client, tagInputs: ReturnType<typeof parseTagNames>) => {
  const ensured: TransactionTag[] = [];

  for (const tag of tagInputs) {
    const [row] = await client
      .insert(tags)
      .values({ name: tag.name, normalizedName: tag.normalizedName, color: "gray" })
      .onConflictDoUpdate({
        target: tags.normalizedName,
        set: { name: sql`excluded.name`, active: true, updatedAt: new Date() }
      })
      .returning({
        id: tags.id,
        name: tags.name,
        normalizedName: tags.normalizedName,
        color: tags.color,
        description: tags.description,
        active: tags.active
      });
    ensured.push(row);
  }

  return ensured;
};

export const syncTransactionTags = async (transactionId: string, tagNames: unknown, client: Client = db) => {
  const tagInputs = parseTagNames(tagNames);
  const ensured = await ensureTags(client, tagInputs);

  await client.delete(transactionTags).where(eq(transactionTags.transactionId, transactionId));

  if (ensured.length) {
    await client.insert(transactionTags).values(
      ensured.map((tag) => ({
        transactionId,
        tagId: tag.id
      }))
    );
  }

  return ensured;
};
