import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { and, eq, isNull } from "drizzle-orm";
import { createDb, type DB } from "@/db";
import { runMigrations } from "@/db/migrate";
import { ensureUserSeeded } from "@/db/seed";
import { accounts, categories, sourceEmails, transactions, users } from "@/db/schema";
import { cashBreakdown, recordCashEntries, type CashEntry } from "@/lib/cash";
import { ingestRawEmail } from "@/lib/ingest/service";
import { commitStatement, statementView } from "@/lib/statements/service";
import { fakeStatement, upi } from "./fixtures/canara";

process.env.APP_ENCRYPTION_KEY = randomBytes(32).toString("base64");
const fx = (name: string) => readFileSync(path.join(import.meta.dirname, "fixtures/emails", name), "utf8");

async function setup(lastDigits: string, start: string) {
  const db = await createDb("pglite:memory");
  await runMigrations(db, "pglite:memory");
  const userId = await ensureUserSeeded(db, "owner@example.com");
  await db.update(users).set({ trackingStartDate: start }).where(eq(users.id, userId));
  await db.update(accounts).set({ lastDigits }).where(and(eq(accounts.userId, userId), eq(accounts.type, "bank")));
  const [bank] = await db.select().from(accounts).where(and(eq(accounts.userId, userId), eq(accounts.type, "bank")));
  const [lunch] = await db.select().from(categories).where(and(eq(categories.userId, userId), eq(categories.name, "Lunch & Food")));
  return { db, userId, bankId: bank.id, lunchId: lunch.id };
}

const entry = (o: Partial<CashEntry>): CashEntry => ({
  clientId: randomUUID(),
  account: "bank",
  direction: "debit",
  amountMinor: 16500,
  categoryId: null,
  note: null,
  occurredAt: "2026-12-16T13:00:00+05:30",
  ...o,
});

describe("hand-entered bank transactions and alerts", () => {
  let db: DB;
  let userId: string;
  let bankId: string;
  let lunchId: string;

  beforeAll(async () => {
    ({ db, userId, bankId, lunchId } = await setup("516", "2026-11-01"));
  });

  const live = () => db.select().from(transactions).where(and(eq(transactions.userId, userId), isNull(transactions.deletedAt)));

  it("records a bank entry on the bank account, not the cash wallet", async () => {
    const before = await cashBreakdown(db, userId);
    const out = await recordCashEntries(db, userId, [entry({ categoryId: lunchId, note: "lunch with Ravi" })]);
    expect(out.created).toBe(1);
    const [t] = await live();
    expect(t).toMatchObject({ accountId: bankId, source: "manual", channel: null, categorySource: "manual", possibleDuplicate: false });
    expect((await cashBreakdown(db, userId)).balanceMinor).toBe(before.balanceMinor);
  });

  it("the alert that arrives later fills in that entry instead of adding a second one", async () => {
    const out = await ingestRawEmail(db, userId, fx("a1-upi-debit.eml"), new Date());
    expect(out).toMatchObject({ status: "parsed", matchedManual: true });
    const txns = await live();
    expect(txns).toHaveLength(1);
    expect(txns[0]).toMatchObject({
      source: "email",
      upiRef: "132351520100",
      counterpartyRaw: "V N SAHAD",
      balanceAfterMinor: 75330,
      categoryId: lunchId,
      categorySource: "manual",
      note: "lunch with Ravi",
    });
    const [se] = await db.select().from(sourceEmails).where(eq(sourceEmails.userId, userId));
    expect(se).toMatchObject({ parseStatus: "parsed", transactionId: txns[0].id });
    // A resend is still a duplicate.
    const resend = fx("a1-upi-debit.eml").replace("<a1-fixture@", "<a1-resend@");
    expect((await ingestRawEmail(db, userId, resend, new Date())).status).toBe("duplicate");
    expect(await live()).toHaveLength(1);
  });

  it("an alert for a different amount does not touch the hand entry", async () => {
    await recordCashEntries(db, userId, [entry({ amountMinor: 9900, occurredAt: "2026-12-17T09:00:00+05:30" })]);
    const credit = await ingestRawEmail(db, userId, fx("a2-upi-credit.eml"), new Date());
    expect(credit).toMatchObject({ status: "parsed" });
    expect((credit as { matchedManual?: boolean }).matchedManual).toBeUndefined();
    const txns = await live();
    expect(txns.filter((t) => t.source === "manual")).toHaveLength(1);
  });

  it("a hand entry typed after its alert already came is flagged as a possible duplicate", async () => {
    const credit = (await live()).find((t) => t.direction === "credit" && t.source === "email")!;
    const out = await recordCashEntries(
      db,
      userId,
      [entry({ direction: "credit", amountMinor: credit.amountMinor, occurredAt: credit.occurredAt.toISOString() })],
    );
    expect(out.created).toBe(1);
    const dup = (await live()).find((t) => t.source === "manual" && t.direction === "credit")!;
    expect(dup.possibleDuplicate).toBe(true);
  });

  it("entries without an account (queued before this change) still go to cash", async () => {
    const { account: _a, ...old } = entry({ amountMinor: 1234 });
    await recordCashEntries(db, userId, [old]);
    const t = (await live()).find((x) => x.amountMinor === 1234)!;
    expect(t.accountId).not.toBe(bankId);
    expect(t.channel).toBe("CASH");
  });
});

describe("hand-entered bank transactions and statements", () => {
  // Dates are in the past: the entry clock clamps anything far in the future to now.
  it("statement lines match the hand entries instead of showing them as missing", async () => {
    const { db, userId } = await setup("234", "2026-11-01");
    await recordCashEntries(db, userId, [
      entry({ direction: "credit", amountMinor: 50000, occurredAt: "2026-12-02T10:00:00+05:30" }),
      entry({ amountMinor: 2000, occurredAt: "2026-12-03T12:00:00+05:30" }),
      entry({ amountMinor: 15000, occurredAt: "2026-12-04T18:00:00+05:30" }),
    ]);
    const items = fakeStatement({
      period: ["01-Dec-2026", "15-Dec-2026"],
      opening: "1,000.00",
      closing: "1,330.00",
      entries: [
        { date: "02-12-2026", narration: upi("CR", "800000000001", "ASHA K", "02/12/2026 10:32:03"), credit: "500.00", balance: "1,500.00", ref: "800000000001" },
        { date: "03-12-2026", narration: upi("DR", "800000000002", "TEA STALL", "03/12/2026 12:09:20"), debit: "20.00", balance: "1,480.00", ref: "800000000002" },
        { date: "04-12-2026", narration: upi("DR", "800000000003", "BOOK SHOP", "04/12/2026 18:00:00"), debit: "150.00", balance: "1,330.00", ref: "800000000003" },
      ],
    });
    const id = await commitStatement(db, userId, "hash-manual", items);
    const v = (await statementView(db, userId, id))!;
    expect(v.matches).toHaveLength(3);
    expect(v.conflicts.map((c) => c.type)).toEqual([]);
    const txns = await db.select().from(transactions).where(and(eq(transactions.userId, userId), isNull(transactions.deletedAt)));
    expect(txns).toHaveLength(3);
  });
});
