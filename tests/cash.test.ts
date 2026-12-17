import { randomBytes, randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { and, eq, isNull } from "drizzle-orm";
import { createDb, type DB } from "@/db";
import { runMigrations } from "@/db/migrate";
import { ensureUserSeeded } from "@/db/seed";
import { accounts, categories, transactions, users } from "@/db/schema";
import {
  cashBreakdown,
  cashCountAdjustment,
  cashCountDue,
  computeCashBreakdown,
  recordCashCount,
  recordCashEntries,
  type CashEntry,
} from "@/lib/cash";
import { ingestRawEmail } from "@/lib/ingest/service";
import { monthTotals } from "@/lib/queries";
import { readFileSync } from "node:fs";
import path from "node:path";

process.env.APP_ENCRYPTION_KEY = randomBytes(32).toString("base64");

describe("cash maths (pure)", () => {
  it("balance = start + withdrawals + received − spent − adjustments", () => {
    const b = computeCashBreakdown(50000, [
      { direction: "credit", amountMinor: 200000, categoryName: "Cash Withdrawal" },
      { direction: "credit", amountMinor: 30000, categoryName: "Family & Friends" },
      { direction: "debit", amountMinor: 4500, categoryName: "Lunch & Food" },
      { direction: "debit", amountMinor: 1000, categoryName: "Cash: Unaccounted" },
      { direction: "credit", amountMinor: 200, categoryName: "Cash: Unaccounted" },
    ]);
    expect(b).toEqual({
      startingMinor: 50000,
      withdrawalsMinor: 200000,
      receivedMinor: 30000,
      spentMinor: 4500,
      adjustmentsMinor: 800,
      balanceMinor: 50000 + 200000 + 30000 - 4500 - 800,
    });
  });

  it("count adjustment direction", () => {
    expect(cashCountAdjustment(10000, 10000)).toBeNull();
    expect(cashCountAdjustment(10000, 9000)).toEqual({ direction: "debit", amountMinor: 1000 });
    expect(cashCountAdjustment(10000, 10550)).toEqual({ direction: "credit", amountMinor: 550 });
  });
});

describe("cash on PGlite", () => {
  let db: DB;
  let userId: string;
  let lunch: string;

  beforeAll(async () => {
    db = await createDb("pglite:memory");
    await runMigrations(db, "pglite:memory");
    userId = await ensureUserSeeded(db, "owner@example.com");
    await db.update(accounts).set({ openingBalanceMinor: 50000 }).where(and(eq(accounts.userId, userId), eq(accounts.type, "cash")));
    await db.update(accounts).set({ lastDigits: "516" }).where(and(eq(accounts.userId, userId), eq(accounts.type, "bank")));
    await db.update(users).set({ trackingStartDate: "2026-01-01" }).where(eq(users.id, userId));
    [{ id: lunch }] = await db.select({ id: categories.id }).from(categories).where(and(eq(categories.userId, userId), eq(categories.name, "Lunch & Food")));
  });

  const entry = (o: Partial<CashEntry> = {}): CashEntry => ({
    clientId: randomUUID(),
    direction: "debit",
    amountMinor: 4000,
    categoryId: lunch,
    note: "tea",
    occurredAt: "2026-12-17T09:00:00+05:30",
    ...o,
  });

  it("offline entries sync once, even when replayed or shuffled (E15)", async () => {
    const batch = [entry(), entry({ amountMinor: 2000 }), entry({ direction: "credit", amountMinor: 10000, categoryId: null })];
    const first = await recordCashEntries(db, userId, batch);
    expect(first.created).toBe(3);
    const replay = await recordCashEntries(db, userId, [...batch].reverse());
    expect(replay.created).toBe(0);
    expect(replay.stored.sort()).toEqual(batch.map((b) => b.clientId).sort());
    const cashTx = await db.select().from(transactions).where(and(eq(transactions.userId, userId), isNull(transactions.deletedAt)));
    expect(cashTx).toHaveLength(3);
    expect(cashTx.find((t) => t.direction === "credit")!.categorySource).toBe("default");
    expect(cashTx.every((t) => t.txnDate === "2026-12-17")).toBe(true);
  });

  it("an unknown category falls back instead of losing the entry", async () => {
    const out = await recordCashEntries(db, userId, [entry({ categoryId: randomUUID() })]);
    expect(out.created).toBe(1);
  });

  it("balance includes ATM withdrawals from email", async () => {
    const atm = readFileSync(path.join(import.meta.dirname, "fixtures/emails/a3-pos-debit.eml"), "utf8").replace("POS txn", "ATM txn").replace("<a3-fixture@", "<atm-cash@");
    expect((await ingestRawEmail(db, userId, atm, new Date())).status).toBe("parsed");
    const b = await cashBreakdown(db, userId);
    // 500 start + 336 ATM + 100 received − 40 − 20 − 40 spent
    expect(b.balanceMinor).toBe(50000 + 33600 + 10000 - 4000 - 2000 - 4000);
  });

  it("weekly count books the gap as Cash: Unaccounted and resets the balance", async () => {
    const before = await cashBreakdown(db, userId);
    const counted = before.balanceMinor - 1500;
    const at = new Date("2026-12-17T12:00:00+05:30");
    const due0 = await cashCountDue(db, userId, new Date(Date.now() + 8 * 86_400_000));
    expect(due0.due).toBe(true);
    const out = await recordCashCount(db, userId, counted, at);
    expect(out.adjustment).toEqual({ direction: "debit", amountMinor: 1500 });
    expect((await cashBreakdown(db, userId)).balanceMinor).toBe(counted);
    expect((await cashCountDue(db, userId, new Date("2026-12-20T12:00:00+05:30"))).due).toBe(false);
    expect((await cashCountDue(db, userId, new Date("2026-12-25T12:00:00+05:30"))).due).toBe(true);
    const over = await recordCashCount(db, userId, counted + 300, at);
    expect(over.adjustment).toEqual({ direction: "credit", amountMinor: 300 });
    expect((await cashBreakdown(db, userId)).balanceMinor).toBe(counted + 300);
  });

  it("month totals: transfers excluded, cash-count corrections reduce spending", async () => {
    const t = await monthTotals(db, userId, "2026-12-01", "2026-12-31");
    // spending: 40 + 20 + 40 (fallback uncategorized) + 15 short − 3 over; income: 100. ATM transfer excluded.
    expect(t.spending).toBe(4000 + 2000 + 4000 + 1500 - 300);
    expect(t.income).toBe(10000);
  });
});
