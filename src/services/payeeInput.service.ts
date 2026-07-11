import { sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { payees } from "../db/schema.js";

const normalizePayeeName = (name: string) => name.trim().replace(/\s+/g, " ");

export const resolvePayeeFormInput = async <T extends Record<string, unknown>>(body: T) => {
  if (typeof body.payeeId === "string" && body.payeeId) return body;
  if (typeof body.payeeName !== "string") return body;

  const name = normalizePayeeName(body.payeeName);
  if (!name) return body;

  const [existing] = await db
    .select({ id: payees.id })
    .from(payees)
    .where(sql`${payees.active} = true and lower(${payees.name}) = ${name.toLowerCase()}`)
    .limit(1);
  const payee = existing ?? (await db.insert(payees).values({ name }).returning({ id: payees.id }))[0];
  return { ...body, payeeId: payee.id };
};
