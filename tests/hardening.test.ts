import { beforeAll, describe, expect, it } from "vitest";
import { count, eq } from "drizzle-orm";
import { createDb, type DB } from "@/db";
import { runMigrations } from "@/db/migrate";
import { ensureUserSeeded } from "@/db/seed";
import { accounts, categories, transactions, users } from "@/db/schema";
import { backupDue, deleteAllData, exportJson, exportTransactionsCsv, ownedTables, recordExport, BACKUP_FORMAT } from "@/lib/backup";
import { decryptText, encryptText } from "@/lib/backup-crypto";
import { contentSecurityPolicy } from "@/lib/csp";
import { reconcile, type RLine, type RTxn } from "@/lib/statements/reconcile";

describe("backup and delete-all", () => {
  let db: DB;
  let userId: string;

  beforeAll(async () => {
    db = await createDb("pglite:memory");
    await runMigrations(db, "pglite:memory");
    userId = await ensureUserSeeded(db, "owner@example.com");
    const [bank] = await db.select().from(accounts).where(eq(accounts.userId, userId));
    const [cat] = await db.select().from(categories).where(eq(categories.userId, userId));
    const base = { userId, accountId: bank.id, direction: "debit" as const, source: "manual" as const, categoryId: cat.id };
    await db.insert(transactions).values([
      { ...base, amountMinor: 12050, txnDate: "2027-01-02", occurredAt: new Date("2027-01-02T06:30:00Z"), counterpartyRaw: 'TEA, "STALL"' },
      { ...base, amountMinor: 999, txnDate: "2027-01-03", occurredAt: new Date("2027-01-03T06:30:00Z"), counterpartyRaw: "=HYPERLINK(\"x\")", note: "line\nbreak" },
    ]);
    // Another owner's data must never leak into this export or be deleted with it.
    const other = await ensureUserSeeded(db, "someone@example.com");
    const [ob] = await db.select().from(accounts).where(eq(accounts.userId, other));
    await db.insert(transactions).values({ userId: other, accountId: ob.id, direction: "credit", source: "manual", amountMinor: 1, txnDate: "2027-01-01", occurredAt: new Date() });
  });

  it("exports every owned table as JSON, without the encrypted email copies", async () => {
    const data = JSON.parse(await exportJson(db, userId));
    expect(data.format).toBe(BACKUP_FORMAT);
    expect(data.user.email).toBe("owner@example.com");
    expect(Object.keys(data.tables).sort()).toEqual(ownedTables().map(([n]) => n).sort());
    expect(data.tables.transactions).toHaveLength(2);
    expect(data.tables.categories.length).toBeGreaterThan(5);
    expect(JSON.stringify(data)).not.toContain("cleanedBodyEnc");
    expect(JSON.stringify(data)).not.toContain("someone@example.com");
  });

  it("writes a spreadsheet-safe CSV", async () => {
    const csv = await exportTransactionsCsv(db, userId);
    const lines = csv.trim().split("\r\n");
    expect(lines[0]).toMatch(/^date,time,account,direction,amount_inr,payee,category/);
    expect(lines[1]).toContain('-120.50,"TEA, ""STALL"""');
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
    expect(csv).toContain('"line\nbreak"');
    expect(csv).not.toContain(",0.01,");
  });

  it("records the export and stops asking for a backup for 30 days", async () => {
    expect(backupDue(undefined)).toBe(true);
    const at = new Date("2027-01-10T00:00:00Z");
    await recordExport(db, userId, at);
    const [u] = await db.select().from(users).where(eq(users.id, userId));
    expect(u.settings.lastExportAt).toBe(at.toISOString());
    expect(backupDue(u.settings.lastExportAt, new Date("2027-02-08T00:00:00Z"))).toBe(false);
    expect(backupDue(u.settings.lastExportAt, new Date("2027-02-10T00:00:00Z"))).toBe(true);
  });

  it("deletes everything for one owner only, and the owner can start again", async () => {
    await deleteAllData(db, userId);
    for (const [, t] of ownedTables()) {
      const [{ n }] = await db.select({ n: count() }).from(t).where(eq(t.userId, userId));
      expect(Number(n)).toBe(0);
    }
    expect(await db.select().from(users).where(eq(users.id, userId))).toHaveLength(0);
    const [{ n }] = await db.select({ n: count() }).from(transactions);
    expect(Number(n)).toBe(1);
    const again = await ensureUserSeeded(db, "owner@example.com");
    expect(again).not.toBe(userId);
    expect((await db.select().from(accounts).where(eq(accounts.userId, again))).length).toBe(2);
  });
});

describe("backup passphrase", () => {
  it("round-trips and rejects a wrong passphrase", async () => {
    const locked = await encryptText("{\"a\":1} ₹ text", "correct horse", "b.json");
    expect(locked).not.toContain("text");
    expect(await decryptText(locked, "correct horse")).toEqual({ text: "{\"a\":1} ₹ text", fileName: "b.json" });
    await expect(decryptText(locked, "wrong")).rejects.toThrow(/Wrong passphrase/);
    await expect(decryptText("not json", "x")).rejects.toThrow(/isn't an encrypted/);
  });
});

describe("content security policy", () => {
  it("allows only nonce scripts in production", () => {
    const p = contentSecurityPolicy("abc", { dev: false, https: true });
    expect(p).toContain("script-src 'self' 'nonce-abc' 'strict-dynamic'");
    expect(p).not.toContain("unsafe-eval");
    expect(p).toContain("frame-ancestors 'none'");
    expect(p).toContain("object-src 'none'");
    expect(p).toContain("upgrade-insecure-requests");
    expect(contentSecurityPolicy("abc", { dev: true, https: false })).toContain("'unsafe-eval'");
  });
});

describe("reconciliation speed (spec 11)", () => {
  it("matches 2,000 statement lines well under 30 seconds", () => {
    const lines: RLine[] = [];
    const txns: RTxn[] = [];
    const day = (i: number) => `2027-01-${String((i % 28) + 1).padStart(2, "0")}`;
    for (let i = 0; i < 2000; i++) {
      const amount = 1000 + (i % 400) * 25;
      const ref = i % 3 === 0 ? null : String(700000000000 + i);
      lines.push({ id: `l${i}`, lineNo: i + 1, date: day(i), debitMinor: amount, creditMinor: null, ref, parsedName: `SHOP ${i % 150}`, narration: null, channel: "UPI" });
      if (i % 10 !== 0) {
        txns.push({ id: `t${i}`, direction: "debit", amountMinor: amount, txnDate: day(i), occurredAt: new Date(`${day(i)}T06:00:00Z`), upiRef: ref, counterpartyRaw: `SHOP ${i % 150}`, transferGroupId: null, channel: "UPI" });
      }
    }
    const t0 = performance.now();
    const r = reconcile(lines, txns, { dateDays: 1, nameSimilarity: 0.6 }, { periodStart: "2027-01-01", periodEnd: "2027-01-31", balanceBreakAt: null });
    const ms = performance.now() - t0;
    expect(r.matches.length).toBeGreaterThan(1500);
    expect(ms).toBeLessThan(5000);
  });
});
