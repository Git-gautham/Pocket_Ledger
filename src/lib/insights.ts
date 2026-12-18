import { and, eq, gte, isNull, lte, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { budgets, categories, recurringItems, transactions, transactionSplits, type RuleCondition } from "@/db/schema";
import { spendAdjustments } from "@/lib/claims";
import { conditionMatches, type TxnFacts } from "@/lib/rules/engine";
import { normalizeCounterparty } from "@/lib/ingest/text";
import { todayIst } from "@/lib/dates";

/* ── Months ───────────────────────────────────────────────────────────── */

export type Month = { key: string; start: string; end: string; days: number; label: string; short: string };

/** "2026-12" → bounds of that calendar month (IST dates). Invalid input falls back to the current month. */
export function monthOf(key?: string | null): Month {
  const m = key && /^\d{4}-(0[1-9]|1[0-2])$/.test(key) ? key : todayIst().slice(0, 7);
  const [y, mo] = m.split("-").map(Number);
  const days = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  const d = new Date(Date.UTC(y, mo - 1, 1));
  return {
    key: m,
    start: `${m}-01`,
    end: `${m}-${String(days).padStart(2, "0")}`,
    days,
    label: d.toLocaleString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }),
    short: d.toLocaleString("en-IN", { month: "short", timeZone: "UTC" }),
  };
}

export function shiftMonth(key: string, delta: number): string {
  const [y, m] = key.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/* ── Spend definition ─────────────────────────────────────────────────── */
/*
 * Spending = expense-category (and uncategorized) debits minus credits in those categories.
 * Transfers are excluded; investments (SIP) are counted separately; income categories never
 * reduce spending. Void and deleted rows are ignored everywhere. A split transaction counts
 * once per part, in each part's category.
 *
 * "Net" (the default, FR-REI-6) also takes off friend repayments and refunds linked to an
 * expense, and what someone else owes or paid for it. "Gross" leaves those in.
 */
export type Basis = "net" | "gross";

/** One row per transaction, or per split part for split transactions. */
export function spendLines(db: DB, userId: string, from: string, to: string) {
  return db
    .select({
      direction: transactions.direction,
      txnDate: transactions.txnDate,
      categoryId: sql<string | null>`coalesce(${transactionSplits.categoryId}, ${transactions.categoryId})`.as("line_category_id"),
      amountMinor: sql<string>`coalesce(${transactionSplits.amountMinor}, ${transactions.amountMinor})`.as("line_amount_minor"),
    })
    .from(transactions)
    .leftJoin(transactionSplits, eq(transactionSplits.transactionId, transactions.id))
    .where(
      and(
        eq(transactions.userId, userId),
        isNull(transactions.deletedAt),
        sql`${transactions.status} <> 'void'`,
        gte(transactions.txnDate, from),
        lte(transactions.txnDate, to),
      ),
    )
    .as("l");
}

type Lines = ReturnType<typeof spendLines>;
// Credits reduce spending only inside expense categories; an uncategorized credit is income.
const signedOut = (l: Lines) =>
  sql<string>`sum(case when ${l.direction} = 'debit' then ${l.amountMinor} when ${categories.type} = 'expense' then -${l.amountMinor} else 0 end)`;

async function adjustments(db: DB, userId: string, from: string, to: string, basis: Basis) {
  return basis === "gross" ? [] : spendAdjustments(db, userId, from, to);
}

export type CategorySpend = { categoryId: string | null; name: string; color: string | null; amountMinor: number };

export async function categorySpend(db: DB, userId: string, from: string, to: string, basis: Basis = "net"): Promise<CategorySpend[]> {
  const l = spendLines(db, userId, from, to);
  const [rows, adj] = await Promise.all([
    db
      .select({ categoryId: l.categoryId, name: categories.name, color: categories.color, type: categories.type, total: signedOut(l) })
      .from(l)
      .leftJoin(categories, eq(categories.id, l.categoryId))
      .groupBy(l.categoryId, categories.name, categories.color, categories.type),
    adjustments(db, userId, from, to, basis),
  ]);
  const off = new Map<string | null, number>();
  for (const a of adj) off.set(a.categoryId, (off.get(a.categoryId) ?? 0) + a.amountMinor);
  return rows
    .filter((r) => r.type === "expense" || r.type == null)
    .map((r) => ({ categoryId: r.categoryId, name: r.name ?? "Uncategorized", color: r.color, amountMinor: Number(r.total) - (off.get(r.categoryId) ?? 0) }))
    .filter((r) => r.amountMinor > 0)
    .sort((a, b) => b.amountMinor - a.amountMinor);
}

export type DaySpend = { date: string; spendMinor: number; count: number };

/** Spending per day, zero-filled for every day of the range. */
export async function dailySpend(db: DB, userId: string, from: string, to: string, basis: Basis = "net"): Promise<DaySpend[]> {
  const l = spendLines(db, userId, from, to);
  const [rows, adj] = await Promise.all([
    db
      .select({ date: l.txnDate, total: signedOut(l), n: sql<number>`count(*)` })
      .from(l)
      .leftJoin(categories, eq(categories.id, l.categoryId))
      .where(sql`(${categories.type} = 'expense' or ${categories.type} is null)`)
      .groupBy(l.txnDate),
    adjustments(db, userId, from, to, basis),
  ]);
  const byDate = new Map(rows.map((r) => [r.date, { spend: Number(r.total), n: Number(r.n) }]));
  const off = new Map<string, number>();
  for (const a of adj) off.set(a.date, (off.get(a.date) ?? 0) + a.amountMinor);
  const out: DaySpend[] = [];
  for (let d = new Date(`${from}T00:00:00Z`); d <= new Date(`${to}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) {
    const key = d.toISOString().slice(0, 10);
    const v = byDate.get(key);
    out.push({ date: key, spendMinor: Math.max(0, (v?.spend ?? 0) - (off.get(key) ?? 0)), count: v?.n ?? 0 });
  }
  return out;
}

/** Income, spending, SIP and net savings for a range. Transfers (incl. settlements) are excluded. */
export async function monthTotals(db: DB, userId: string, from: string, to: string, basis: Basis = "net") {
  const l = spendLines(db, userId, from, to);
  const [rows, adj] = await Promise.all([
    db
      .select({ type: categories.type, direction: l.direction, total: sql<string>`coalesce(sum(${l.amountMinor}), 0)` })
      .from(l)
      .leftJoin(categories, eq(categories.id, l.categoryId))
      .groupBy(categories.type, l.direction),
    adjustments(db, userId, from, to, basis),
  ]);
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
  spending -= adj.reduce((s, a) => s + a.amountMinor, 0);
  return { income, spending, investing, net: income - spending - investing };
}

/** Transaction counts per day (all kinds), for the calendar's "n entries" hint. */
export async function dailyCounts(db: DB, userId: string, from: string, to: string): Promise<Map<string, number>> {
  const rows = await db
    .select({ date: transactions.txnDate, n: sql<number>`count(*)` })
    .from(transactions)
    .where(and(eq(transactions.userId, userId), isNull(transactions.deletedAt), sql`${transactions.status} <> 'void'`, gte(transactions.txnDate, from), lte(transactions.txnDate, to)))
    .groupBy(transactions.txnDate);
  return new Map(rows.map((r) => [r.date, Number(r.n)]));
}

/** Category spend for each of the last `n` months ending at `endKey`. */
export async function monthlyCategoryTrend(db: DB, userId: string, endKey: string, n = 6, basis: Basis = "net") {
  const months = Array.from({ length: n }, (_, i) => monthOf(shiftMonth(endKey, i - (n - 1))));
  const from = months[0].start, to = months[n - 1].end;
  const l = spendLines(db, userId, from, to);
  const monthExpr = sql<string>`to_char(${l.txnDate}, 'YYYY-MM')`;
  const [rows, adj] = await Promise.all([
    db
      .select({ month: monthExpr, categoryId: l.categoryId, name: categories.name, color: categories.color, type: categories.type, total: signedOut(l) })
      .from(l)
      .leftJoin(categories, eq(categories.id, l.categoryId))
      .groupBy(monthExpr, l.categoryId, categories.name, categories.color, categories.type),
    adjustments(db, userId, from, to, basis),
  ]);
  const off = new Map<string, number>();
  for (const a of adj) {
    const k = `${a.date.slice(0, 7)}|${a.categoryId ?? "none"}`;
    off.set(k, (off.get(k) ?? 0) + a.amountMinor);
  }
  const series = new Map<string, { categoryId: string | null; name: string; color: string | null; values: number[]; total: number }>();
  for (const r of rows) {
    if (!(r.type === "expense" || r.type == null)) continue;
    const key = r.categoryId ?? "none";
    const s = series.get(key) ?? { categoryId: r.categoryId, name: r.name ?? "Uncategorized", color: r.color, values: Array(n).fill(0), total: 0 };
    const idx = months.findIndex((m) => m.key === r.month);
    if (idx >= 0) {
      const v = Math.max(0, Number(r.total) - (off.get(`${r.month}|${key}`) ?? 0));
      s.values[idx] += v;
      s.total += v;
    }
    series.set(key, s);
  }
  return { months, series: [...series.values()].filter((s) => s.total > 0).sort((a, b) => b.total - a.total) };
}

/* ── Budgets (FR 5.9: bars only, no alerts) ───────────────────────────── */

export type BudgetRow = { id: string; categoryId: string | null; name: string; color: string | null; budgetMinor: number; spentMinor: number; ratio: number; state: "ok" | "near" | "over" };

export function budgetState(spent: number, budget: number): BudgetRow["state"] {
  if (budget <= 0) return "ok";
  if (spent >= budget) return "over";
  if (spent * 10 >= budget * 8) return "near";
  return "ok";
}

export async function budgetProgress(db: DB, userId: string, month: Month, spend: CategorySpend[], totalSpendMinor: number): Promise<BudgetRow[]> {
  const rows = await db
    .select({ id: budgets.id, categoryId: budgets.categoryId, amountMinor: budgets.amountMinor, name: categories.name, color: categories.color })
    .from(budgets)
    .leftJoin(categories, eq(categories.id, budgets.categoryId))
    .where(eq(budgets.userId, userId));
  const spentBy = new Map(spend.map((s) => [s.categoryId, s.amountMinor]));
  return rows
    .map((b) => {
      const spent = b.categoryId ? (spentBy.get(b.categoryId) ?? 0) : totalSpendMinor;
      return {
        id: b.id,
        categoryId: b.categoryId,
        name: b.categoryId ? (b.name ?? "Category") : "All spending",
        color: b.color,
        budgetMinor: b.amountMinor,
        spentMinor: spent,
        ratio: b.amountMinor > 0 ? spent / b.amountMinor : 0,
        state: budgetState(spent, b.amountMinor),
      };
    })
    .sort((a, b) => (a.categoryId === null ? -1 : b.categoryId === null ? 1 : b.ratio - a.ratio));
}

/* ── Recurring (5.8): status computed at read time ────────────────────── */

export type RecurringStatus = "received" | "upcoming" | "late" | "missing";
export type RecurringView = {
  id: string;
  name: string;
  expectedAmountMinor: number;
  amountTolerance: number;
  dayOfMonth: number;
  dayTolerance: number;
  categoryId: string | null;
  matcher: RuleCondition[];
  status: RecurringStatus;
  matchedTxnId: string | null;
  matchedAmountMinor: number | null;
  matchedDate: string | null;
};

type TxnLite = {
  id: string;
  direction: "debit" | "credit";
  amountMinor: number;
  txnDate: string;
  occurredAt: Date;
  counterpartyRaw: string | null;
  categoryId: string | null;
  channel: string | null;
  accountId: string;
  memo: string | null;
  note: string | null;
};

/** Pure: decide one item's status for a month, given that month's transactions and today's date. */
export function recurringStatus(
  item: { expectedAmountMinor: number; amountTolerance: number; dayOfMonth: number; dayTolerance: number; categoryId: string | null; matcher: RuleCondition[] },
  month: Month,
  txns: TxnLite[],
  today: string,
): { status: RecurringStatus; match: TxnLite | null } {
  const facts = (t: TxnLite): TxnFacts => ({
    direction: t.direction,
    amountMinor: t.amountMinor,
    counterpartyName: t.counterpartyRaw,
    counterpartyVpa: null,
    text: [t.counterpartyRaw, t.memo, t.note].filter(Boolean).join(" "),
    accountId: t.accountId,
    channel: t.channel,
    occurredAt: t.occurredAt,
    txnDate: t.txnDate,
  });
  const match =
    txns.find(
      (t) =>
        Math.abs(t.amountMinor - item.expectedAmountMinor) <= item.amountTolerance &&
        (item.matcher.length > 0 ? item.matcher.every((c) => conditionMatches(c, facts(t))) : item.categoryId != null && t.categoryId === item.categoryId),
    ) ?? null;
  if (match) return { status: "received", match };
  const dueDay = Math.min(item.dayOfMonth + item.dayTolerance, month.days);
  const due = `${month.key}-${String(dueDay).padStart(2, "0")}`;
  if (today > month.end) return { status: "missing", match: null };
  return { status: today > due ? "late" : "upcoming", match: null };
}

export async function recurringForMonth(db: DB, userId: string, month: Month, today = todayIst()): Promise<RecurringView[]> {
  const items = await db.select().from(recurringItems).where(eq(recurringItems.userId, userId));
  if (items.length === 0) return [];
  const txns = await db
    .select()
    .from(transactions)
    .where(and(eq(transactions.userId, userId), isNull(transactions.deletedAt), gte(transactions.txnDate, month.start), lte(transactions.txnDate, month.end)));
  const used = new Set<string>();
  return items
    .sort((a, b) => a.dayOfMonth - b.dayOfMonth)
    .map((it) => {
      const { status, match } = recurringStatus(it, month, txns.filter((t) => !used.has(t.id)), today);
      if (match) used.add(match.id);
      return {
        id: it.id,
        name: it.name,
        expectedAmountMinor: it.expectedAmountMinor,
        amountTolerance: it.amountTolerance,
        dayOfMonth: it.dayOfMonth,
        dayTolerance: it.dayTolerance,
        categoryId: it.categoryId,
        matcher: it.matcher,
        status,
        matchedTxnId: match?.id ?? null,
        matchedAmountMinor: match?.amountMinor ?? null,
        matchedDate: match?.txnDate ?? null,
      };
    });
}

export type RecurringSuggestion = { counterparty: string; direction: "debit" | "credit"; amountMinor: number; dayOfMonth: number; categoryId: string | null };

export type TrackedRecurring = { needles: string[]; categoryIds: Set<string> };

/**
 * Pure: a payee paid once or twice in each of the last 3 full months, same direction, amounts
 * within 10% of each other, suggests a recurring item (5.8 auto-detection). Payees already
 * tracked (by a name matcher, or by category for category-only items) are skipped.
 */
export function detectRecurring(txns: TxnLite[], monthKeys: string[], tracked: TrackedRecurring = { needles: [], categoryIds: new Set() }): RecurringSuggestion[] {
  const groups = new Map<string, TxnLite[]>();
  for (const t of txns) {
    if (!t.counterpartyRaw) continue;
    const key = `${t.direction}|${normalizeCounterparty(t.counterpartyRaw)}`;
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  const out: RecurringSuggestion[] = [];
  for (const [key, list] of groups) {
    const [direction, name] = key.split("|") as ["debit" | "credit", string];
    if (tracked.needles.some((n) => n && name.includes(n))) continue;
    const perMonth = monthKeys.map((m) => list.filter((t) => t.txnDate.startsWith(m)));
    // Monthly things happen once (twice at most); a daily canteen is not "recurring".
    if (perMonth.some((l) => l.length === 0 || l.length > 2)) continue;
    // Take the largest payment each month (the "main" one), then require them to be close.
    const picks = perMonth.map((l) => l.reduce((a, b) => (b.amountMinor > a.amountMinor ? b : a)));
    const amounts = picks.map((p) => p.amountMinor);
    const lo = Math.min(...amounts);
    const hi = Math.max(...amounts);
    if (hi * 10 > lo * 11) continue;
    const days = picks.map((p) => Number(p.txnDate.slice(8, 10))).sort((a, b) => a - b);
    const last = picks[picks.length - 1];
    if (last.categoryId && tracked.categoryIds.has(last.categoryId)) continue;
    out.push({ counterparty: last.counterpartyRaw!, direction, amountMinor: amounts[amounts.length - 1], dayOfMonth: days[1], categoryId: last.categoryId });
  }
  return out.sort((a, b) => b.amountMinor - a.amountMinor);
}

export async function recurringSuggestions(db: DB, userId: string, current: Month): Promise<RecurringSuggestion[]> {
  const keys = [shiftMonth(current.key, -3), shiftMonth(current.key, -2), shiftMonth(current.key, -1)];
  const txns = await db
    .select()
    .from(transactions)
    .where(
      and(
        eq(transactions.userId, userId),
        isNull(transactions.deletedAt),
        gte(transactions.txnDate, monthOf(keys[0]).start),
        lte(transactions.txnDate, monthOf(keys[2]).end),
        sql`${transactions.transferGroupId} is null`,
      ),
    );
  const items = await db
    .select({ matcher: recurringItems.matcher, categoryId: recurringItems.categoryId })
    .from(recurringItems)
    .where(eq(recurringItems.userId, userId));
  const tracked: TrackedRecurring = { needles: [], categoryIds: new Set() };
  for (const it of items) {
    const names = it.matcher.filter((c) => c.field === "name").map((c) => normalizeCounterparty(String(c.value)));
    tracked.needles.push(...names);
    if (it.matcher.length === 0 && it.categoryId) tracked.categoryIds.add(it.categoryId);
  }
  return detectRecurring(txns, keys, tracked);
}

/* ── Storage meter (3.3) ──────────────────────────────────────────────── */

export const FREE_STORAGE_BYTES = 1024 * 1024 * 1024; // Neon Free: 1 GB per project

export async function storageUsage(db: DB): Promise<{ bytes: number; ratio: number } | null> {
  try {
    const res = (await db.execute(sql`select pg_database_size(current_database())::bigint as size`)) as unknown as
      | { rows: { size: string | number }[] }
      | { size: string | number }[];
    const row = Array.isArray(res) ? res[0] : res.rows[0];
    const bytes = Number(row?.size ?? 0);
    return { bytes, ratio: bytes / FREE_STORAGE_BYTES };
  } catch {
    return null;
  }
}
