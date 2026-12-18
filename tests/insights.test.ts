import { beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { createDb, type DB } from "@/db";
import { runMigrations } from "@/db/migrate";
import { ensureUserSeeded } from "@/db/seed";
import { accounts, budgets, categories, recurringItems, transactions } from "@/db/schema";
import {
  budgetProgress,
  budgetState,
  categorySpend,
  dailySpend,
  detectRecurring,
  monthOf,
  monthlyCategoryTrend,
  recurringForMonth,
  recurringStatus,
  shiftMonth,
  storageUsage,
} from "@/lib/insights";
import { monthTotals } from "@/lib/queries";

describe("months (pure)", () => {
  it("bounds, labels and shifting", () => {
    const m = monthOf("2027-02");
    expect(m).toMatchObject({ key: "2027-02", start: "2027-02-01", end: "2027-02-28", days: 28 });
    expect(monthOf("2028-02").days).toBe(29);
    expect(shiftMonth("2027-01", -1)).toBe("2026-12");
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(monthOf("garbage").key).toMatch(/^\d{4}-\d{2}$/);
  });

  it("budget state thresholds", () => {
    expect(budgetState(7900, 10000)).toBe("ok");
    expect(budgetState(8000, 10000)).toBe("near");
    expect(budgetState(10000, 10000)).toBe("over");
  });
});

describe("recurring (pure)", () => {
  const month = monthOf("2026-12");
  const txn = (over: Partial<Parameters<typeof recurringStatus>[2][number]>) => ({
    id: "t1",
    direction: "debit" as const,
    amountMinor: 1200000,
    txnDate: "2026-12-05",
    occurredAt: new Date("2026-12-05T10:00:00+05:30"),
    counterpartyRaw: "RAMESH KUMAR",
    categoryId: null,
    channel: "UPI",
    accountId: "a",
    memo: null,
    note: null,
    ...over,
  });
  const rent = { expectedAmountMinor: 1200000, amountTolerance: 0, dayOfMonth: 5, dayTolerance: 3, categoryId: null, matcher: [{ field: "name" as const, op: "contains" as const, value: "ramesh" }] };

  it("received when a matching payment exists", () => {
    expect(recurringStatus(rent, month, [txn({})], "2026-12-10").status).toBe("received");
  });
  it("upcoming before the due window closes, late after, missing once the month is over", () => {
    expect(recurringStatus(rent, month, [], "2026-12-07").status).toBe("upcoming");
    expect(recurringStatus(rent, month, [], "2026-12-09").status).toBe("late");
    expect(recurringStatus(rent, month, [], "2027-01-02").status).toBe("missing");
  });
  it("respects the amount tolerance", () => {
    expect(recurringStatus(rent, month, [txn({ amountMinor: 1250000 })], "2026-12-10").status).toBe("late");
    expect(recurringStatus({ ...rent, amountTolerance: 50000 }, month, [txn({ amountMinor: 1250000 })], "2026-12-10").status).toBe("received");
  });

  it("detects a payee seen 3 months running at a steady amount", () => {
    const list = [
      txn({ id: "a", txnDate: "2026-09-04", amountMinor: 49900, counterpartyRaw: "NETFLIX" }),
      txn({ id: "b", txnDate: "2026-10-04", amountMinor: 49900, counterpartyRaw: "Netflix" }),
      txn({ id: "c", txnDate: "2026-11-05", amountMinor: 52000, counterpartyRaw: "NETFLIX" }),
      // Petrol pump: every month but amounts swing too much.
      txn({ id: "d", txnDate: "2026-09-10", amountMinor: 40000, counterpartyRaw: "HP PUMP" }),
      txn({ id: "e", txnDate: "2026-10-10", amountMinor: 90000, counterpartyRaw: "HP PUMP" }),
      txn({ id: "f", txnDate: "2026-11-10", amountMinor: 40000, counterpartyRaw: "HP PUMP" }),
      // Canteen: steady amounts, but many times a month.
      ...["09", "10", "11"].flatMap((m) => [3, 4, 5].map((d) => txn({ id: `c${m}${d}`, txnDate: `2026-${m}-0${d}`, amountMinor: 6000, counterpartyRaw: "CANTEEN" }))),
      // Only two months.
      txn({ id: "g", txnDate: "2026-10-01", amountMinor: 1000, counterpartyRaw: "GYM" }),
      txn({ id: "h", txnDate: "2026-11-01", amountMinor: 1000, counterpartyRaw: "GYM" }),
    ];
    const found = detectRecurring(list, ["2026-09", "2026-10", "2026-11"]);
    expect(found.map((f) => f.counterparty)).toEqual(["NETFLIX"]);
    expect(found[0]).toMatchObject({ direction: "debit", amountMinor: 52000, dayOfMonth: 4 });
    // Already tracked by a "payee contains" matcher, or by category.
    expect(detectRecurring(list, ["2026-09", "2026-10", "2026-11"], { needles: ["NETFL"], categoryIds: new Set() })).toEqual([]);
    const withCat = list.map((t) => (t.counterpartyRaw === "NETFLIX" || t.counterpartyRaw === "Netflix" ? { ...t, categoryId: "subs" } : t));
    expect(detectRecurring(withCat, ["2026-09", "2026-10", "2026-11"], { needles: [], categoryIds: new Set(["subs"]) })).toEqual([]);
  });
});

describe("insights on PGlite", () => {
  let db: DB;
  let userId: string;
  let bank: string;
  const cat: Record<string, string> = {};

  beforeAll(async () => {
    db = await createDb("pglite:memory");
    await runMigrations(db, "pglite:memory");
    userId = await ensureUserSeeded(db, "owner@example.com");
    [{ id: bank }] = await db.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.userId, userId), eq(accounts.type, "bank")));
    for (const c of await db.select().from(categories).where(eq(categories.userId, userId))) cat[c.name] = c.id;

    const add = (date: string, direction: "debit" | "credit", rupees: number, category: string, payee = "X") =>
      db.insert(transactions).values({
        userId,
        accountId: bank,
        direction,
        amountMinor: rupees * 100,
        occurredAt: new Date(`${date}T12:00:00+05:30`),
        txnDate: date,
        source: "manual",
        categoryId: cat[category],
        counterpartyRaw: payee,
      });
    await add("2026-12-01", "credit", 50000, "Stipend");
    await add("2026-12-02", "debit", 300, "Lunch & Food");
    await add("2026-12-02", "debit", 200, "Lunch & Food");
    await add("2026-12-03", "debit", 1000, "Petrol");
    await add("2026-12-03", "credit", 100, "Lunch & Food"); // refund inside an expense category
    await add("2026-12-04", "debit", 5000, "SIP");
    await add("2026-12-05", "debit", 2000, "Own-account Transfer");
    await add("2026-12-05", "debit", 12000, "Bills & Recharge", "RAMESH KUMAR");
    await add("2026-11-05", "debit", 12000, "Bills & Recharge", "RAMESH KUMAR");
    await add("2026-10-15", "debit", 800, "Petrol");
    const [deleted] = await db
      .insert(transactions)
      .values({ userId, accountId: bank, direction: "debit", amountMinor: 999900, occurredAt: new Date("2026-12-06T12:00:00+05:30"), txnDate: "2026-12-06", source: "manual", categoryId: cat["Shopping"], deletedAt: new Date() })
      .returning();
    expect(deleted.id).toBeTruthy();
  });

  it("seeds the categories this test relies on", () => {
    for (const n of ["Stipend", "Lunch & Food", "Petrol", "SIP", "Own-account Transfer", "Bills & Recharge", "Shopping"]) expect(cat[n], n).toBeTruthy();
  });

  it("category spend nets refunds, skips transfers, income, SIP and deleted rows", async () => {
    const m = monthOf("2026-12");
    const spend = await categorySpend(db, userId, m.start, m.end);
    expect(spend.map((s) => [s.name, s.amountMinor])).toEqual([
      ["Bills & Recharge", 1200000],
      ["Petrol", 100000],
      ["Lunch & Food", 40000],
    ]);
    const totals = await monthTotals(db, userId, m.start, m.end);
    expect(spend.reduce((s, r) => s + r.amountMinor, 0)).toBe(totals.spending);
    expect(totals.investing).toBe(500000);
    expect(totals.income).toBe(5000000);
  });

  it("daily spend is zero-filled for every day", async () => {
    const m = monthOf("2026-12");
    const days = await dailySpend(db, userId, m.start, m.end);
    expect(days).toHaveLength(31);
    expect(days.find((d) => d.date === "2026-12-02")?.spendMinor).toBe(50000);
    expect(days.find((d) => d.date === "2026-12-03")?.spendMinor).toBe(90000);
    expect(days.find((d) => d.date === "2026-12-04")?.spendMinor).toBe(0); // SIP is not spending
    expect(days.find((d) => d.date === "2026-12-20")?.spendMinor).toBe(0);
  });

  it("six-month trend lines up values with months", async () => {
    const t = await monthlyCategoryTrend(db, userId, "2026-12", 6);
    expect(t.months.map((m) => m.key)).toEqual(["2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"]);
    const petrol = t.series.find((s) => s.name === "Petrol")!;
    expect(petrol.values).toEqual([0, 0, 0, 80000, 0, 100000]);
    expect(t.series[0].name).toBe("Bills & Recharge");
  });

  it("budgets compare against the month's spend; overall budget uses total spending", async () => {
    await db.insert(budgets).values([
      { userId, categoryId: cat["Lunch & Food"], amountMinor: 45000 },
      { userId, categoryId: cat["Petrol"], amountMinor: 50000 },
      { userId, categoryId: null, amountMinor: 2000000 },
    ]);
    const m = monthOf("2026-12");
    const spend = await categorySpend(db, userId, m.start, m.end);
    const totals = await monthTotals(db, userId, m.start, m.end);
    const rows = await budgetProgress(db, userId, m, spend, totals.spending);
    expect(rows[0]).toMatchObject({ name: "All spending", spentMinor: totals.spending, state: "ok" });
    expect(rows.find((r) => r.name === "Petrol")).toMatchObject({ spentMinor: 100000, state: "over" });
    expect(rows.find((r) => r.name === "Lunch & Food")).toMatchObject({ spentMinor: 40000, state: "near" });
  });

  it("recurring status reads the month's transactions", async () => {
    await db.insert(recurringItems).values([
      { userId, name: "Rent", expectedAmountMinor: 1200000, dayOfMonth: 5, dayTolerance: 3, matcher: [{ field: "name", op: "contains", value: "ramesh" }] },
      { userId, name: "Internet", expectedAmountMinor: 70000, dayOfMonth: 10, dayTolerance: 2, categoryId: cat["Shopping"], matcher: [] },
    ]);
    const dec = await recurringForMonth(db, userId, monthOf("2026-12"), "2026-12-17");
    expect(dec.map((r) => [r.name, r.status])).toEqual([
      ["Rent", "received"],
      ["Internet", "late"], // the only Shopping row is deleted
    ]);
    const jan = await recurringForMonth(db, userId, monthOf("2027-01"), "2026-12-17");
    expect(jan.map((r) => r.status)).toEqual(["upcoming", "upcoming"]);
  });

  it("storage size is readable", async () => {
    const s = await storageUsage(db);
    // PGlite may not expose pg_database_size; the meter simply hides then.
    if (s) expect(s.bytes).toBeGreaterThan(0);
  });
});
