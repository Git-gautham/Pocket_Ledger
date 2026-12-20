import { and, desc, eq, gte, inArray, isNull, lte, ne, sql } from "drizzle-orm";
import { z } from "zod";
import type { DB } from "@/db";
import { accounts, auditLog, cashCounts, categories, transactions, users } from "@/db/schema";
import { SYSTEM } from "@/db/seed";
import { istDateOf } from "@/lib/dates";

/* ── Balance (FR-CSH-5) ───────────────────────────────────────────────── */

export type CashBreakdown = {
  startingMinor: number;
  withdrawalsMinor: number;
  receivedMinor: number;
  spentMinor: number;
  adjustmentsMinor: number; // net: positive = booked as short (reduces balance)
  balanceMinor: number;
};

type CashRow = { direction: "debit" | "credit"; amountMinor: number; categoryName: string | null };

/**
 * Pure: balance = starting cash + withdrawals + cash received − cash spent − adjustments.
 * Withdrawals are Cash Withdrawal credits; adjustments are Cash: Unaccounted in either direction.
 */
export function computeCashBreakdown(startingMinor: number, rows: CashRow[]): CashBreakdown {
  let withdrawalsMinor = 0, receivedMinor = 0, spentMinor = 0, adjustmentsMinor = 0;
  for (const r of rows) {
    if (r.categoryName === SYSTEM.CASH_UNACCOUNTED) {
      adjustmentsMinor += r.direction === "debit" ? r.amountMinor : -r.amountMinor;
    } else if (r.direction === "credit") {
      if (r.categoryName === SYSTEM.CASH_WITHDRAWAL) withdrawalsMinor += r.amountMinor;
      else receivedMinor += r.amountMinor;
    } else {
      spentMinor += r.amountMinor;
    }
  }
  return {
    startingMinor,
    withdrawalsMinor,
    receivedMinor,
    spentMinor,
    adjustmentsMinor,
    balanceMinor: startingMinor + withdrawalsMinor + receivedMinor - spentMinor - adjustmentsMinor,
  };
}

export async function getCashAccount(db: DB, userId: string) {
  const [cash] = await db.select().from(accounts).where(and(eq(accounts.userId, userId), eq(accounts.type, "cash")));
  if (!cash) throw new Error("Cash Wallet is missing");
  return cash;
}

export async function cashBreakdown(db: DB, userId: string): Promise<CashBreakdown> {
  const cash = await getCashAccount(db, userId);
  const rows = await db
    .select({ direction: transactions.direction, amountMinor: transactions.amountMinor, categoryName: categories.name })
    .from(transactions)
    .leftJoin(categories, eq(categories.id, transactions.categoryId))
    .where(and(eq(transactions.accountId, cash.id), isNull(transactions.deletedAt), sql`${transactions.status} <> 'void'`));
  return computeCashBreakdown(cash.openingBalanceMinor, rows);
}

/* ── Quick entry sync (FR-CSH-3, FR-CSH-9) ────────────────────────────── */

export const cashEntrySchema = z.object({
  clientId: z.string().uuid(),
  /** Which account the entry is for. Older queued entries have none and are cash. */
  account: z.enum(["cash", "bank"]).optional(),
  direction: z.enum(["debit", "credit"]),
  amountMinor: z.number().int().positive().max(10_000_000_00),
  categoryId: z.string().uuid().nullable(),
  note: z.string().max(500).nullable().optional(),
  occurredAt: z.string().datetime({ offset: true }),
});
export type CashEntry = z.infer<typeof cashEntrySchema>;

/**
 * Idempotent by client UUID (E15): a replayed entry hits the unique (user_id, client_id) index
 * and is skipped. Returns every clientId that is now stored, so the client can clear its queue.
 *
 * Bank entries are the owner's own record of a payment whose alert hasn't arrived (or never will).
 * When the alert or a statement line for it comes later, it is matched to this entry instead of
 * being counted again (see recordParsed and the statement reconciler). A bank entry typed after
 * its alert already arrived is flagged as a possible duplicate.
 */
export async function recordCashEntries(db: DB, userId: string, entries: CashEntry[]): Promise<{ stored: string[]; created: number }> {
  if (entries.length === 0) return { stored: [], created: 0 };
  const cash = await getCashAccount(db, userId);
  const userAccounts = await db.select().from(accounts).where(and(eq(accounts.userId, userId), eq(accounts.type, "bank")));
  const bank = userAccounts.find((a) => a.isActive) ?? userAccounts[0] ?? null;
  const cats = await db.select().from(categories).where(eq(categories.userId, userId));
  const byId = new Map(cats.map((c) => [c.id, c]));
  const uncategorized = cats.find((c) => c.name === SYSTEM.UNCATEGORIZED)?.id ?? null;
  const familyFriends = cats.find((c) => c.name === SYSTEM.FAMILY_FRIENDS)?.id ?? null;
  const now = Date.now();

  let created = 0;
  await db.transaction(async (tx) => {
    for (const e of entries) {
      const isBank = e.account === "bank" && bank != null;
      let occurredAt = new Date(e.occurredAt);
      // A device clock far in the future is clamped to now rather than rejected.
      if (occurredAt.getTime() > now + 36 * 3_600_000) occurredAt = new Date(now);
      const txnDate = istDateOf(occurredAt);
      const cat = e.categoryId ? byId.get(e.categoryId) : undefined;
      const categoryId = cat ? cat.id : e.direction === "credit" ? familyFriends : uncategorized;

      let possibleDuplicate = false;
      if (isBank) {
        const [twin] = await tx
          .select({ id: transactions.id })
          .from(transactions)
          .where(
            and(
              eq(transactions.userId, userId),
              eq(transactions.accountId, bank.id),
              ne(transactions.source, "manual"),
              eq(transactions.direction, e.direction),
              eq(transactions.amountMinor, e.amountMinor),
              gte(transactions.txnDate, shiftDay(txnDate, -1)),
              lte(transactions.txnDate, shiftDay(txnDate, 1)),
              isNull(transactions.deletedAt),
              sql`${transactions.status} <> 'void'`,
            ),
          )
          .limit(1);
        possibleDuplicate = Boolean(twin);
      }

      const [row] = await tx
        .insert(transactions)
        .values({
          userId,
          accountId: isBank ? bank.id : cash.id,
          direction: e.direction,
          amountMinor: e.amountMinor,
          occurredAt,
          txnDate,
          channel: isBank ? null : "CASH",
          note: e.note?.trim() || null,
          categoryId,
          categorySource: cat ? "manual" : "default",
          source: "manual",
          clientId: e.clientId,
          status: "confirmed",
          possibleDuplicate,
        })
        .onConflictDoNothing()
        .returning({ id: transactions.id });
      if (row) {
        created++;
        await tx.insert(auditLog).values({ userId, entity: "transaction", entityId: row.id, action: "created", after: { via: isBank ? "quick_bank" : "quick_cash" }, actor: "user" });
      }
    }
  });
  const ids = entries.map((e) => e.clientId);
  const stored = await db
    .select({ clientId: transactions.clientId })
    .from(transactions)
    .where(and(eq(transactions.userId, userId), inArray(transactions.clientId, ids)));
  return { stored: stored.map((s) => s.clientId!).filter(Boolean), created };
}

function shiftDay(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Category chips: most used on cash in the last 90 days first, then the rest in seed order. */
export async function cashCategoryOrder(db: DB, userId: string): Promise<string[]> {
  const since = new Date(Date.now() - 90 * 86_400_000);
  const cash = await getCashAccount(db, userId);
  const rows = await db
    .select({ categoryId: transactions.categoryId, n: sql<number>`count(*)`, last: sql<Date>`max(${transactions.occurredAt})` })
    .from(transactions)
    .where(and(eq(transactions.accountId, cash.id), isNull(transactions.deletedAt), gte(transactions.occurredAt, since)))
    .groupBy(transactions.categoryId)
    .orderBy(desc(sql`count(*)`), desc(sql`max(${transactions.occurredAt})`));
  return rows.map((r) => r.categoryId).filter((x): x is string => Boolean(x));
}

/* ── Weekly cash count (FR-CSH-4.3, FR-CSH-6) ─────────────────────────── */

/** Pure: what to book when the owner counts their cash. */
export function cashCountAdjustment(expectedMinor: number, countedMinor: number): { direction: "debit" | "credit"; amountMinor: number } | null {
  const diff = countedMinor - expectedMinor;
  if (diff === 0) return null;
  return diff < 0 ? { direction: "debit", amountMinor: -diff } : { direction: "credit", amountMinor: diff };
}

export async function recordCashCount(db: DB, userId: string, countedMinor: number, at = new Date()) {
  if (!Number.isSafeInteger(countedMinor) || countedMinor < 0) throw new Error("Counted cash must be zero or more");
  const cash = await getCashAccount(db, userId);
  const { balanceMinor: expectedMinor } = await cashBreakdown(db, userId);
  const adj = cashCountAdjustment(expectedMinor, countedMinor);
  const [unaccounted] = await db
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.userId, userId), eq(categories.name, SYSTEM.CASH_UNACCOUNTED)));

  return db.transaction(async (tx) => {
    let adjustmentTransactionId: string | null = null;
    if (adj) {
      const [t] = await tx
        .insert(transactions)
        .values({
          userId,
          accountId: cash.id,
          direction: adj.direction,
          amountMinor: adj.amountMinor,
          occurredAt: at,
          txnDate: istDateOf(at),
          channel: "CASH",
          memo: adj.direction === "debit" ? "Cash count: short" : "Cash count: over",
          categoryId: unaccounted?.id ?? null,
          categorySource: "default",
          source: "manual",
          status: "confirmed",
        })
        .returning({ id: transactions.id });
      adjustmentTransactionId = t.id;
      await tx.insert(auditLog).values({ userId, entity: "transaction", entityId: t.id, action: "created", after: { via: "cash_count", expectedMinor, countedMinor }, actor: "user" });
    }
    const [count] = await tx
      .insert(cashCounts)
      .values({ userId, countedAt: at, countedMinor, expectedMinor, adjustmentTransactionId })
      .returning();
    return { count, adjustment: adj };
  });
}

export async function lastCashCount(db: DB, userId: string) {
  const [last] = await db.select().from(cashCounts).where(eq(cashCounts.userId, userId)).orderBy(desc(cashCounts.countedAt)).limit(1);
  return last ?? null;
}

/** FR-CSH-6: due when the last count (or, before any count, the account's creation) is over 7 days old. */
export async function cashCountDue(db: DB, userId: string, now = new Date()): Promise<{ due: boolean; days: number | null; lastAt: Date | null }> {
  const [last, [u]] = await Promise.all([
    lastCashCount(db, userId),
    db.select({ createdAt: users.createdAt }).from(users).where(eq(users.id, userId)),
  ]);
  const since = last?.countedAt ?? u.createdAt;
  const days = Math.floor((now.getTime() - since.getTime()) / 86_400_000);
  return { due: days >= 7, days: last ? days : null, lastAt: last?.countedAt ?? null };
}
