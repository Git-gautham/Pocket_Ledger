import { readFileSync } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { and, eq, isNull } from "drizzle-orm";
import { createDb, type DB } from "@/db";
import { runMigrations } from "@/db/migrate";
import { ensureUserSeeded } from "@/db/seed";
import { accounts, categories, ingestionState, rules, sourceEmails, transactions, users } from "@/db/schema";
import { ingestRawEmail, reparseFailed } from "@/lib/ingest/service";
import { signBody, verifySignedBody } from "@/lib/ingest/webhook";
import { specificityScore } from "@/lib/rules/engine";

process.env.APP_ENCRYPTION_KEY = randomBytes(32).toString("base64");
const fx = (name: string) => readFileSync(path.join(import.meta.dirname, "fixtures/emails", name), "utf8");

let db: DB;
let userId: string;
const now = new Date("2026-12-17T10:00:00Z");

beforeAll(async () => {
  db = await createDb("pglite:memory");
  await runMigrations(db, "pglite:memory");
  userId = await ensureUserSeeded(db, "Owner@Example.com");
  await ensureUserSeeded(db, "owner@example.com"); // idempotent
  await db.update(users).set({ trackingStartDate: "2026-11-01" }).where(eq(users.id, userId));
});

const liveTxns = () =>
  db.select().from(transactions).where(and(eq(transactions.userId, userId), isNull(transactions.deletedAt)));

describe("ingestion end to end (pglite)", () => {
  it("seeds categories, accounts and templates once", async () => {
    const cats = await db.select().from(categories).where(eq(categories.userId, userId));
    expect(cats.length).toBe(23);
    const accs = await db.select().from(accounts).where(eq(accounts.userId, userId));
    expect(accs.map((a) => a.type).sort()).toEqual(["bank", "cash"]);
  });

  it("queues alerts until the account digits are configured, then re-parse fixes them", async () => {
    const out = await ingestRawEmail(db, userId, fx("a1-upi-debit.eml"), now);
    expect(out.status).toBe("failed");
    await db.update(accounts).set({ lastDigits: "516" }).where(and(eq(accounts.userId, userId), eq(accounts.type, "bank")));
    const re = await reparseFailed(db, userId);
    expect(re).toEqual({ retried: 1, parsed: 1 });
    const txns = await liveTxns();
    expect(txns).toHaveLength(1);
    expect(txns[0]).toMatchObject({ amountMinor: 16500, upiRef: "132351520100", status: "confirmed", categorySource: "default" });
  });

  it("is idempotent on redelivery (E1) and by UPI ref", async () => {
    expect((await ingestRawEmail(db, userId, fx("a1-upi-debit.eml"), now)).status).toBe("duplicate");
    const sameRefNewId = fx("a1-upi-debit.eml").replace("<a1-fixture@canarabank.com>", "<a1-resent@canarabank.com>");
    expect((await ingestRawEmail(db, userId, sameRefNewId, now)).status).toBe("duplicate");
    expect(await liveTxns()).toHaveLength(1);
  });

  it("credits default to Family & Friends; the link-wrapped resend is a duplicate", async () => {
    const out = await ingestRawEmail(db, userId, fx("a2-upi-credit.eml"), now);
    expect(out.status).toBe("parsed");
    expect((await ingestRawEmail(db, userId, fx("a2-upi-credit-linkwrapped.eml"), now)).status).toBe("duplicate");
    const credit = (await liveTxns()).find((t) => t.direction === "credit")!;
    const [cat] = await db.select().from(categories).where(eq(categories.id, credit.categoryId!));
    expect(cat.name).toBe("Family & Friends");
  });

  it("ignores alerts dated before the tracking start (E9)", async () => {
    expect((await ingestRawEmail(db, userId, fx("a3-pos-debit.eml"), now)).status).toBe("ignored_before_start");
  });

  it("applies rules and records hits", async () => {
    const [lunch] = await db.select().from(categories).where(and(eq(categories.userId, userId), eq(categories.name, "Lunch & Food")));
    const conditions = [{ field: "name" as const, op: "contains" as const, value: "SAHAD" }];
    await db.insert(rules).values({ userId, name: "Sahad", conditions, actions: { categoryId: lunch.id }, specificityScore: specificityScore(conditions) });
    const mail = fx("a1-upi-debit.eml").replace("<a1-fixture@", "<a1-second@").replace("132351520100", "132351520199");
    const out = await ingestRawEmail(db, userId, mail, now);
    expect(out.status).toBe("parsed");
    const t = (await liveTxns()).find((x) => x.upiRef === "132351520199")!;
    expect(t.categoryId).toBe(lunch.id);
    expect(t.categorySource).toBe("rule");
    const [r] = await db.select().from(rules).where(eq(rules.userId, userId));
    expect(r.hitCount).toBe(1);
  });

  it("drops spoofed senders without storing anything", async () => {
    const before = (await db.select().from(sourceEmails)).length;
    expect((await ingestRawEmail(db, userId, fx("spoofed-sender.eml"), now)).status).toBe("dropped");
    expect((await db.select().from(sourceEmails)).length).toBe(before);
  });

  it("captures the Gmail forwarding confirmation code", async () => {
    expect((await ingestRawEmail(db, userId, fx("gmail-forwarding-confirmation.eml"), now)).status).toBe("gmail_confirmation");
    const [s] = await db.select().from(ingestionState).where(eq(ingestionState.userId, userId));
    expect(s.gmailConfirmationCode).toBe("123456789");
  });

  it("ATM debits become a bank → cash transfer", async () => {
    await db.update(users).set({ trackingStartDate: "2026-01-01" }).where(eq(users.id, userId));
    const atm = fx("a3-pos-debit.eml").replace("POS txn", "ATM txn").replace("<a3-fixture@", "<atm@");
    expect((await ingestRawEmail(db, userId, atm, now)).status).toBe("parsed");
    const group = (await liveTxns()).filter((t) => t.channel === "ATM");
    expect(group).toHaveLength(2);
    expect(new Set(group.map((t) => t.transferGroupId)).size).toBe(1);
    expect(group.map((t) => t.direction).sort()).toEqual(["credit", "debit"]);
  });

  it("anchors the bank opening balance from the first alert", async () => {
    const [bank] = await db.select().from(accounts).where(and(eq(accounts.userId, userId), eq(accounts.type, "bank")));
    expect(bank.openingBalanceMinor).toBe(75330 + 16500);
  });
});

describe("webhook signature", () => {
  it("accepts valid and rejects stale or forged", () => {
    const body = JSON.stringify({ raw: "x" });
    const ts = 1_800_000_000;
    const sig = signBody("s3cret", ts, body);
    expect(verifySignedBody("s3cret", { signature: sig, timestamp: String(ts) }, body, ts + 10).ok).toBe(true);
    expect(verifySignedBody("s3cret", { signature: sig, timestamp: String(ts) }, body, ts + 400).ok).toBe(false);
    expect(verifySignedBody("other", { signature: sig, timestamp: String(ts) }, body, ts).ok).toBe(false);
    expect(verifySignedBody("s3cret", { signature: sig, timestamp: String(ts) }, body + " ", ts).ok).toBe(false);
  });
});
