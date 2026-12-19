import { randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { createDb, type DB } from "@/db";
import { runMigrations } from "@/db/migrate";
import { ensureUserSeeded } from "@/db/seed";
import { accounts, transactions } from "@/db/schema";
import { latestBankBalance } from "@/lib/bank";

process.env.APP_ENCRYPTION_KEY = randomBytes(32).toString("base64");

describe("bank balance on Home", () => {
  let db: DB;
  let userId: string;
  let bankId: string;
  const add = (at: string, bal: number | null, extra: Partial<typeof transactions.$inferInsert> = {}) =>
    db.insert(transactions).values({
      userId,
      accountId: bankId,
      direction: "debit",
      amountMinor: 100,
      occurredAt: new Date(at),
      txnDate: at.slice(0, 10),
      balanceAfterMinor: bal,
      source: "email",
      ...extra,
    } as typeof transactions.$inferInsert);

  beforeAll(async () => {
    db = await createDb("pglite:memory");
    await runMigrations(db, "pglite:memory");
    userId = await ensureUserSeeded(db, "owner@example.com");
    const [bank] = await db.select().from(accounts).where(and(eq(accounts.userId, userId), eq(accounts.type, "bank")));
    bankId = bank.id;
  });

  it("is empty before any alert carries a balance", async () => {
    expect(await latestBankBalance(db, userId)).toBeNull();
  });

  it("uses the newest alert's balance, skipping deleted, failed and balance-less ones", async () => {
    await add("2026-12-18T05:00:00Z", 1_000_00);
    await add("2026-12-19T05:00:00Z", 900_00);
    await add("2026-12-19T06:00:00Z", null);
    await add("2026-12-19T07:00:00Z", 1_00, { deletedAt: new Date() });
    await add("2026-12-19T08:00:00Z", 2_00, { status: "void" });
    const b = await latestBankBalance(db, userId);
    expect(b?.balanceMinor).toBe(900_00);
  });
});
