import "server-only";
import { and, asc, desc, eq, gte, ilike, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import type { DB } from "@/db";
import { accounts, categories, transactions, type Category } from "@/db/schema";

export type TxnFilters = {
  q?: string;
  category?: string;
  direction?: "debit" | "credit";
  status?: "review" | "confirmed";
  source?: "email" | "statement" | "manual";
  account?: string;
  from?: string;
  to?: string;
  limit?: number;
};

export async function listTransactions(db: DB, userId: string, f: TxnFilters) {
  const where: SQL[] = [eq(transactions.userId, userId), isNull(transactions.deletedAt)];
  if (f.q) {
    const like = `%${f.q.replace(/[%_]/g, "")}%`;
    where.push(or(ilike(transactions.counterpartyRaw, like), ilike(transactions.note, like), ilike(transactions.upiRef, like), sql`${f.q.toLowerCase()} = any(${transactions.tags})`)!);
  }
  if (f.category) where.push(eq(transactions.categoryId, f.category));
  if (f.direction) where.push(eq(transactions.direction, f.direction));
  if (f.source) where.push(eq(transactions.source, f.source));
  if (f.account) where.push(eq(transactions.accountId, f.account));
  if (f.status === "review") where.push(or(eq(transactions.status, "needs_review"), eq(transactions.possibleDuplicate, true))!);
  if (f.status === "confirmed") where.push(eq(transactions.status, "confirmed"));
  if (f.from) where.push(gte(transactions.txnDate, f.from));
  if (f.to) where.push(lte(transactions.txnDate, f.to));
  const limit = Math.min(Math.max(f.limit ?? 50, 10), 500);
  const rows = await db
    .select()
    .from(transactions)
    .where(and(...where))
    .orderBy(desc(transactions.occurredAt), desc(transactions.createdAt))
    .limit(limit + 1);
  return { rows: rows.slice(0, limit), hasMore: rows.length > limit, limit };
}

export async function listCategories(db: DB, userId: string, includeArchived = false): Promise<Category[]> {
  const where = includeArchived ? eq(categories.userId, userId) : and(eq(categories.userId, userId), eq(categories.isArchived, false));
  return db.select().from(categories).where(where).orderBy(asc(categories.sortOrder), asc(categories.name));
}

export async function listAccounts(db: DB, userId: string) {
  return db.select().from(accounts).where(eq(accounts.userId, userId));
}

/** Month totals for the home screen (full charts arrive with M3). Transfers excluded. */
export async function monthTotals(db: DB, userId: string, monthStart: string, monthEnd: string) {
  const rows = await db
    .select({ type: categories.type, direction: transactions.direction, total: sql<string>`coalesce(sum(${transactions.amountMinor}), 0)` })
    .from(transactions)
    .leftJoin(categories, eq(categories.id, transactions.categoryId))
    .where(
      and(
        eq(transactions.userId, userId),
        isNull(transactions.deletedAt),
        sql`${transactions.status} <> 'void'`,
        gte(transactions.txnDate, monthStart),
        lte(transactions.txnDate, monthEnd),
      ),
    )
    .groupBy(categories.type, transactions.direction);
  let income = 0, spending = 0, investing = 0;
  for (const r of rows) {
    const n = Number(r.total);
    const signed = r.direction === "debit" ? n : -n; // positive = money out
    if (r.type === "transfer") continue;
    if (r.type === "investment") investing += signed;
    else if (r.type === "income") income -= signed;
    else if (r.type === "expense") spending += signed; // credits in an expense category (cash-count "over") reduce spending
    else if (r.direction === "credit") income += n;
    else spending += n;
  }
  return { income, spending, investing, net: income - spending - investing };
}
