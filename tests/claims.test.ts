import { beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { createDb, type DB } from "@/db";
import { runMigrations } from "@/db/migrate";
import { ensureUserSeeded } from "@/db/seed";
import { accounts, categories, people, transactions } from "@/db/schema";
import {
  allocateOldestFirst,
  claimSummaryText,
  claimsOverview,
  ClaimError,
  creditUse,
  autoSettleCredit,
  expenseNet,
  linkCredit,
  listPeople,
  markReimbursable,
  nameMatchesPayer,
  rowFlags,
  saveSplits,
  setShares,
  settleWithCredit,
  undoSettlement,
  unlinkCredit,
  unmarkReimbursable,
  writeOffItem,
} from "@/lib/claims";
import { categorySpend, monthOf, monthTotals } from "@/lib/insights";
import { listTransactions } from "@/lib/queries";
import { equalShares } from "@/lib/money";

describe("claims (pure)", () => {
  it("allocates oldest first and reports the excess", () => {
    const items = [
      { id: "a", outstandingMinor: 30000 },
      { id: "b", outstandingMinor: 50000 },
      { id: "c", outstandingMinor: 20000 },
    ];
    expect(allocateOldestFirst(items, 60000)).toEqual({ allocations: [{ itemId: "a", amountMinor: 30000 }, { itemId: "b", amountMinor: 30000 }], excessMinor: 0 });
    expect(allocateOldestFirst(items, 120000).excessMinor).toBe(20000);
  });

  it("matches payer names to people, allowing bank truncation", () => {
    expect(nameMatchesPayer("Arun", "ARUN KUMAR S")).toBe(true);
    expect(nameMatchesPayer("Lakshmi Nair", "LAKSHMI NAI")).toBe(true);
    expect(nameMatchesPayer("Arun", "ARUNA")).toBe(false);
    expect(nameMatchesPayer("Lakshmi Nair", "LAK")).toBe(false);
    expect(nameMatchesPayer("Al", "AL")).toBe(false);
  });

  it("writes a copyable summary", () => {
    const text = claimSummaryText("Mom", [
      { date: "2026-12-02", title: "SUPERMARKET", outstandingMinor: 45000, settledMinor: 0 },
      { date: "2026-12-05", title: "PHARMACY", outstandingMinor: 12050, settledMinor: 5000 },
    ]);
    expect(text.split("\n")[0]).toBe("Mom owes ₹570.50 for these items:");
    expect(text).toContain("SUPERMARKET  ₹450");
    expect(text).toContain("(rest of it)");
    expect(claimSummaryText("Mom", [])).toBe("Mom owes nothing right now.");
  });
});

describe("claims, repayments and splits on PGlite", () => {
  let db: DB;
  let userId: string;
  let bank: string;
  let mom: string;
  const cat: Record<string, { id: string; type: string }> = {};
  const m = monthOf("2026-12");

  const add = async (date: string, direction: "debit" | "credit", rupees: number, category: string, payee: string, hour = 12) => {
    const [t] = await db
      .insert(transactions)
      .values({
        userId,
        accountId: bank,
        direction,
        amountMinor: Math.round(rupees * 100),
        occurredAt: new Date(`${date}T${String(hour).padStart(2, "0")}:00:00+05:30`),
        txnDate: date,
        source: "email",
        categoryId: cat[category].id,
        categorySource: direction === "credit" && category === "Family & Friends" ? "default" : "rule",
        counterpartyRaw: payee,
      })
      .returning();
    return t.id;
  };

  beforeAll(async () => {
    db = await createDb("pglite:memory");
    await runMigrations(db, "pglite:memory");
    userId = await ensureUserSeeded(db, "owner@example.com");
    [{ id: bank }] = await db.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.userId, userId), eq(accounts.type, "bank")));
    for (const c of await db.select().from(categories).where(eq(categories.userId, userId))) cat[c.name] = { id: c.id, type: c.type };
    mom = (await listPeople(db, userId))[0].id;
  });

  it("seeds Mom and keeps settlement categories out of income", async () => {
    expect((await listPeople(db, userId)).map((p) => p.name)).toEqual(["Mom"]);
    expect(cat["Reimbursement Received"].type).toBe("transfer");
    expect(cat["Friend Repayment"].type).toBe("transfer");
    expect(cat["Refund"].type).toBe("transfer");
  });

  it("settles Mom's claims oldest first, partially, then with an excess", async () => {
    const groceries = await add("2026-12-01", "debit", 450, "Groceries & Home", "SUPERMARKET");
    const pharmacy = await add("2026-12-03", "debit", 300, "Health", "PHARMACY");
    await markReimbursable(db, userId, groceries, mom);
    await markReimbursable(db, userId, pharmacy, mom, 20000); // only ₹200 of it is Mom's
    let mine = (await claimsOverview(db, userId))[0];
    expect(mine.owedMinor).toBe(65000);

    // Spending no longer counts Mom's share (net); gross still does.
    const net = await categorySpend(db, userId, m.start, m.end);
    expect(net.find((c) => c.name === "Health")?.amountMinor).toBe(10000);
    expect(net.find((c) => c.name === "Groceries & Home")).toBeUndefined();
    const gross = await categorySpend(db, userId, m.start, m.end, "gross");
    expect(gross.find((c) => c.name === "Groceries & Home")?.amountMinor).toBe(45000);

    // Mom sends ₹500: the groceries (oldest) are paid, ₹50 goes to the pharmacy.
    const credit1 = await add("2026-12-06", "credit", 500, "Family & Friends", "MOM");
    const r = await settleWithCredit(db, userId, credit1, mom);
    expect(r).toEqual({ allocations: [expect.objectContaining({ amountMinor: 45000 }), expect.objectContaining({ amountMinor: 5000 })], excessMinor: 0 });
    mine = (await claimsOverview(db, userId))[0];
    expect(mine.owedMinor).toBe(15000);
    expect(mine.open.map((o) => o.title)).toEqual(["PHARMACY"]);

    // The credit is not income.
    const totals = await monthTotals(db, userId, m.start, m.end);
    expect(totals.income).toBe(0);

    // A second, bigger payment leaves ₹50 unallocated.
    const credit2 = await add("2026-12-08", "credit", 200, "Family & Friends", "MOM");
    const r2 = await settleWithCredit(db, userId, credit2, mom);
    expect(r2.excessMinor).toBe(5000);
    mine = (await claimsOverview(db, userId))[0];
    expect(mine.owedMinor).toBe(0);
    expect(mine.unallocatedMinor).toBe(5000);

    // A used credit can't settle twice; undo reopens the item.
    await expect(settleWithCredit(db, userId, credit2, mom)).rejects.toBeInstanceOf(ClaimError);
    await undoSettlement(db, userId, credit2);
    mine = (await claimsOverview(db, userId))[0];
    expect(mine.owedMinor).toBe(15000);
    expect(mine.unallocatedMinor).toBe(0);
    expect((await creditUse(db, userId, credit2)).kind).toBe("none");
    const [c2] = await db.select().from(transactions).where(eq(transactions.id, credit2));
    expect(c2.categoryId).toBe(cat["Family & Friends"].id);

    // Paid items can't be unmarked; open ones can.
    await expect(unmarkReimbursable(db, userId, groceries)).rejects.toBeInstanceOf(ClaimError);
  });

  it("manual settlement checks amounts against what's open", async () => {
    const shoes = await add("2026-12-09", "debit", 1000, "Shopping", "SHOE SHOP");
    await markReimbursable(db, userId, shoes, mom);
    const item = (await claimsOverview(db, userId))[0].open.find((o) => o.title === "SHOE SHOP")!;
    const credit = await add("2026-12-10", "credit", 800, "Family & Friends", "MOM");
    await expect(settleWithCredit(db, userId, credit, mom, [{ itemId: item.itemId, amountMinor: 200000 }])).rejects.toThrow(/outstanding/);
    const r = await settleWithCredit(db, userId, credit, mom, [{ itemId: item.itemId, amountMinor: 60000 }]);
    expect(r.excessMinor).toBe(20000);
    const after = (await claimsOverview(db, userId))[0].open.find((o) => o.title === "SHOE SHOP")!;
    expect(after.outstandingMinor).toBe(40000);
  });

  it("write-off turns the unpaid remainder back into spending", async () => {
    const before = (await categorySpend(db, userId, m.start, m.end)).find((c) => c.name === "Shopping")?.amountMinor ?? 0;
    const item = (await claimsOverview(db, userId))[0].open.find((o) => o.title === "SHOE SHOP")!;
    await writeOffItem(db, userId, item.itemId);
    const after = (await categorySpend(db, userId, m.start, m.end)).find((c) => c.name === "Shopping")?.amountMinor ?? 0;
    expect(after - before).toBe(40000);
    expect((await claimsOverview(db, userId))[0].open.some((o) => o.title === "SHOE SHOP")).toBe(false);
  });

  it("friend repayments reduce the dinner to its net cost (FR-REI-5)", async () => {
    const dinner = await add("2026-12-12", "debit", 1200, "Food with Friends", "BARBEQUE NATION", 21);
    const credits = await Promise.all([1, 2, 3].map((i) => add("2026-12-13", "credit", 300, "Family & Friends", `FRIEND ${i}`, 10 + i)));
    expect((await rowFlags(db, userId, credits)).linkable).toEqual([]); // different payees: no chip
    for (const c of credits) await linkCredit(db, userId, c, dinner, null, "repayment");
    const net = await expenseNet(db, userId, dinner);
    expect(net.netMinor).toBe(30000);
    expect(net.links).toHaveLength(3);
    const spend = await categorySpend(db, userId, m.start, m.end);
    expect(spend.find((c) => c.name === "Food with Friends")?.amountMinor).toBe(30000);
    const totals = await monthTotals(db, userId, m.start, m.end);
    expect(totals.income).toBe(20000); // only Mom's ₹200 whose settlement was undone earlier
    expect((await rowFlags(db, userId, [dinner])).covered[dinner]).toBe(90000);

    // Can't over-cover the expense.
    const extra = await add("2026-12-14", "credit", 500, "Family & Friends", "FRIEND 4");
    await expect(linkCredit(db, userId, extra, dinner, 50000, "repayment")).rejects.toThrow(/₹300/);

    // Unlinking puts the credit back to an ordinary credit.
    const use = await creditUse(db, userId, credits[0]);
    if (use.kind !== "links") throw new Error("expected links");
    await unlinkCredit(db, userId, use.links[0].linkId);
    expect((await expenseNet(db, userId, dinner)).netMinor).toBe(60000);
  });

  it("flags a credit from someone just paid, and links it as a refund (FR-REI-8, 5.6)", async () => {
    const order = await add("2026-12-15", "debit", 799, "Shopping", "AMAZON PAY");
    const refund = await add("2026-12-17", "credit", 799, "Family & Friends", "Amazon Pay");
    expect((await rowFlags(db, userId, [refund])).linkable).toEqual([refund]);
    const listed = await listTransactions(db, userId, { status: "linkable" });
    expect(listed.rows.map((r) => r.id)).toContain(refund);
    await linkCredit(db, userId, refund, order, null, "refund");
    expect((await rowFlags(db, userId, [refund])).linkable).toEqual([]);
    const [t] = await db.select().from(transactions).where(eq(transactions.id, refund));
    expect(t.categoryId).toBe(cat["Refund"].id);
    expect((await expenseNet(db, userId, order)).netMinor).toBe(0);
  });

  it("splits must add up, and spending follows the parts", async () => {
    const bill = await add("2026-12-16", "debit", 1000, "Groceries & Home", "BIG BAZAAR");
    await expect(saveSplits(db, userId, bill, [{ categoryId: cat["Groceries & Home"].id, amountMinor: 60000 }, { categoryId: cat["Health"].id, amountMinor: 30000 }])).rejects.toThrow(/add up/);
    const healthBefore = (await categorySpend(db, userId, m.start, m.end)).find((c) => c.name === "Health")?.amountMinor ?? 0;
    await saveSplits(db, userId, bill, [
      { categoryId: cat["Groceries & Home"].id, amountMinor: 70000 },
      { categoryId: cat["Health"].id, amountMinor: 30000 },
    ]);
    const healthAfter = (await categorySpend(db, userId, m.start, m.end)).find((c) => c.name === "Health")?.amountMinor ?? 0;
    expect(healthAfter - healthBefore).toBe(30000);
    expect((await rowFlags(db, userId, [bill])).split).toEqual([bill]);
    // Removing the split restores the single category.
    await saveSplits(db, userId, bill, []);
    expect((await categorySpend(db, userId, m.start, m.end)).find((c) => c.name === "Health")?.amountMinor ?? 0).toBe(healthBefore);
  });

  it("split with friends: only your share counts as spending", async () => {
    const nov = monthOf("2026-11");
    const spent = async () => (await categorySpend(db, userId, nov.start, nov.end)).find((c) => c.name === "Food with Friends")?.amountMinor ?? 0;
    const [arun] = await db.insert(people).values({ userId, name: "Arun" }).returning();
    const [ravi] = await db.insert(people).values({ userId, name: "Ravi" }).returning();
    const dinner = await add("2026-11-20", "debit", 1200, "Food with Friends", "TRUFFLES", 21);

    const { eachPaise, minePaise } = equalShares(120000, 2);
    expect([eachPaise, minePaise]).toEqual([40000, 40000]);
    await setShares(db, userId, dinner, [
      { personId: arun.id, amountMinor: eachPaise },
      { personId: ravi.id, amountMinor: eachPaise },
    ]);
    expect(await spent()).toBe(40000);
    expect((await categorySpend(db, userId, nov.start, nov.end, "gross")).find((c) => c.name === "Food with Friends")?.amountMinor).toBe(120000);
    const net = await expenseNet(db, userId, dinner);
    expect(net.netMinor).toBe(40000);
    expect(net.claims.map((c) => c.person)).toEqual(["Arun", "Ravi"]);
    expect((await rowFlags(db, userId, [dinner])).reimbursable[dinner]).toBe("Split · Arun, Ravi");

    // Friends' shares can't exceed the bill, and a person appears once.
    await expect(setShares(db, userId, dinner, [{ personId: arun.id, amountMinor: 130000 }])).rejects.toThrow(/left to share/);
    await expect(setShares(db, userId, dinner, [{ personId: arun.id, amountMinor: 100 }, { personId: arun.id, amountMinor: 100 }])).rejects.toThrow(/once/);

    // Arun pays back: spending stays at your share. Ravi never does: writing his share off makes it yours.
    const back = await add("2026-11-21", "credit", 400, "Family & Friends", "ARUN");
    await settleWithCredit(db, userId, back, arun.id);
    expect(await spent()).toBe(40000);
    expect((await rowFlags(db, userId, [dinner])).reimbursable[dinner]).toBe("Split · Arun, Ravi");
    await expect(setShares(db, userId, dinner, [{ personId: ravi.id, amountMinor: 40000 }])).rejects.toThrow(/Arun already paid back/);
    const ravisItem = (await expenseNet(db, userId, dinner)).claims.find((c) => c.person === "Ravi")!;
    await writeOffItem(db, userId, ravisItem.itemId);
    expect(await spent()).toBe(80000);
    await writeOffItem(db, userId, ravisItem.itemId, true);

    // Editing the split: Ravi's share changes, a new friend joins; removing an unpaid share works.
    await setShares(db, userId, dinner, [
      { personId: arun.id, amountMinor: 40000 },
      { personId: ravi.id, amountMinor: 30000 },
      { personId: mom, amountMinor: 10000 },
    ]);
    expect(await spent()).toBe(40000);
    await setShares(db, userId, dinner, [{ personId: arun.id, amountMinor: 40000 }]);
    expect(await spent()).toBe(80000);
    expect((await rowFlags(db, userId, [dinner])).reimbursable[dinner]).toBe("Arun paid");
    const arunClaims = (await claimsOverview(db, userId)).find((p) => p.name === "Arun")!;
    expect(arunClaims.owedMinor).toBe(0);
  });

  it("a friend's payback that matches their share is settled on its own", async () => {
    const [kiran] = await db.insert(people).values({ userId, name: "Kiran" }).returning();
    const [neha] = await db.insert(people).values({ userId, name: "Neha" }).returning();
    const movie = await add("2026-10-05", "debit", 900, "Food with Friends", "PVR CINEMAS", 19);
    await setShares(db, userId, movie, [
      { personId: kiran.id, amountMinor: 30000 },
      { personId: neha.id, amountMinor: 30000 },
    ]);

    // Wrong amount from Kiran: left alone. Exact share by name: settled as a reimbursement.
    const odd = await add("2026-10-06", "credit", 250, "Family & Friends", "KIRAN RAJ");
    expect(await autoSettleCredit(db, userId, odd)).toBeNull();
    const kiranBack = await add("2026-10-06", "credit", 300, "Family & Friends", "KIRAN RAJ", 14);
    expect((await autoSettleCredit(db, userId, kiranBack))?.personName).toBe("Kiran");
    const [k] = await db.select().from(transactions).where(eq(transactions.id, kiranBack));
    expect(k.categoryId).toBe(cat["Reimbursement Received"].id);
    expect((await expenseNet(db, userId, movie)).claims.find((c) => c.person === "Kiran")?.settledMinor).toBe(30000);

    // Neha pays from a UPI ID the app doesn't know: settle by hand once, then it's learned.
    const fromVpa = await add("2026-10-07", "credit", 100, "Family & Friends", "neha99@okaxis");
    expect(await autoSettleCredit(db, userId, fromVpa)).toBeNull();
    await settleWithCredit(db, userId, fromVpa, neha.id);
    expect((await claimsOverview(db, userId)).find((p) => p.name === "Neha")?.payers).toEqual(["NEHA99@OKAXIS"]);
    const rest = await add("2026-10-08", "credit", 200, "Family & Friends", "neha99@okaxis");
    expect((await autoSettleCredit(db, userId, rest))?.personName).toBe("Neha");
    expect((await claimsOverview(db, userId)).find((p) => p.name === "Neha")?.owedMinor).toBe(0);

    // Nothing left to settle: a later credit stays an ordinary credit.
    const gift = await add("2026-10-09", "credit", 200, "Family & Friends", "neha99@okaxis");
    expect(await autoSettleCredit(db, userId, gift)).toBeNull();
  });
});
