import "server-only";
import { and, asc, desc, eq, gte, ilike, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import type { DB } from "@/db";
import { accounts, categories, counterparties, transactions, type Category, type Transaction } from "@/db/schema";
import { linkableCondition } from "@/lib/claims";

export type TxnFilters = {
  q?: string;
  category?: string;
  direction?: "debit" | "credit";
  status?: "review" | "confirmed" | "linkable";
  source?: "email" | "statement" | "manual";
  audit?: "audited" | "edited_after_audit" | "none";
  account?: string;
  from?: string;
  to?: string;
  limit?: number;
};

/** A transaction plus its payee's full name, when one is saved (see txnTitle). */
export type TxnRow = Transaction & { counterpartyName: string | null };

export async function listTransactions(db: DB, userId: string, f: TxnFilters) {
  const where: SQL[] = [eq(transactions.userId, userId), isNull(transactions.deletedAt)];
  if (f.q) {
    const like = `%${f.q.replace(/[%_]/g, "")}%`;
    where.push(or(ilike(transactions.counterpartyRaw, like), ilike(counterparties.displayName, like), ilike(transactions.note, like), ilike(transactions.upiRef, like), sql`${f.q.toLowerCase()} = any(${transactions.tags})`)!);
  }
  if (f.category) where.push(eq(transactions.categoryId, f.category));
  if (f.direction) where.push(eq(transactions.direction, f.direction));
  if (f.source) where.push(eq(transactions.source, f.source));
  if (f.account) where.push(eq(transactions.accountId, f.account));
  if (f.status === "review") where.push(or(eq(transactions.status, "needs_review"), eq(transactions.possibleDuplicate, true))!);
  if (f.status === "confirmed") where.push(eq(transactions.status, "confirmed"));
  if (f.status === "linkable") where.push(linkableCondition());
  if (f.audit) where.push(eq(transactions.reconciliationState, f.audit));
  if (f.from) where.push(gte(transactions.txnDate, f.from));
  if (f.to) where.push(lte(transactions.txnDate, f.to));
  const limit = Math.min(Math.max(f.limit ?? 50, 10), 500);
  const found = await db
    .select({ t: transactions, counterpartyName: counterparties.displayName })
    .from(transactions)
    .leftJoin(counterparties, eq(counterparties.id, transactions.counterpartyId))
    .where(and(...where))
    .orderBy(desc(transactions.occurredAt), desc(transactions.createdAt))
    .limit(limit + 1);
  const rows: TxnRow[] = found.map((r) => ({ ...r.t, counterpartyName: r.counterpartyName }));
  return { rows: rows.slice(0, limit), hasMore: rows.length > limit, limit };
}

export async function listCategories(db: DB, userId: string, includeArchived = false): Promise<Category[]> {
  const where = includeArchived ? eq(categories.userId, userId) : and(eq(categories.userId, userId), eq(categories.isArchived, false));
  return db.select().from(categories).where(where).orderBy(asc(categories.sortOrder), asc(categories.name));
}

export async function listAccounts(db: DB, userId: string) {
  return db.select().from(accounts).where(eq(accounts.userId, userId));
}

export { monthTotals } from "@/lib/insights";
