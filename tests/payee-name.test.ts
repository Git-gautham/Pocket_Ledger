import { randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createDb, type DB } from "@/db";
import { runMigrations } from "@/db/migrate";
import { ensureUserSeeded } from "@/db/seed";
import { accounts, counterparties, transactions } from "@/db/schema";
import { listTransactions } from "@/lib/queries";
import { txnTitle } from "@/lib/format";

process.env.APP_ENCRYPTION_KEY = randomBytes(32).toString("base64");

describe("payee full name", () => {
  let db: DB;
  let userId: string;

  beforeAll(async () => {
    db = await createDb("pglite:memory");
    await runMigrations(db, "pglite:memory");
    userId = await ensureUserSeeded(db, "owner@example.com");
    const [account] = await db.select().from(accounts).where(eq(accounts.userId, userId));
    const [cp] = await db
      .insert(counterparties)
      .values({ userId, displayName: "LAKSHMI NAI", normalizedKey: "lakshmi nai" })
      .returning();
    await db.insert(transactions).values({
      userId,
      accountId: account.id,
      direction: "debit",
      amountMinor: 5000,
      occurredAt: new Date(),
      txnDate: new Date().toISOString().slice(0, 10),
      counterpartyRaw: "LAKSHMI NAI",
      counterpartyId: cp.id,
      source: "email",
    } as typeof transactions.$inferInsert);
    await db.update(counterparties).set({ displayName: "Lakshmi Nair" }).where(eq(counterparties.id, cp.id));
  });

  it("shows the saved full name instead of the bank's cut-off name", async () => {
    const { rows } = await listTransactions(db, userId, {});
    expect(rows[0].counterpartyRaw).toBe("LAKSHMI NAI");
    expect(txnTitle(rows[0])).toBe("Lakshmi Nair");
  });

  it("finds the transaction by the full name", async () => {
    const { rows } = await listTransactions(db, userId, { q: "nair" });
    expect(rows).toHaveLength(1);
  });

  it("falls back to the alert's name when none is saved", () => {
    expect(txnTitle({ counterpartyRaw: "V N SAHAD", counterpartyName: null, channel: "UPI", memo: null, note: null })).toBe("V N SAHAD");
  });
});
