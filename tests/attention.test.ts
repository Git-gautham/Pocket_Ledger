import { randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createDb, type DB } from "@/db";
import { runMigrations } from "@/db/migrate";
import { ensureUserSeeded, SYSTEM } from "@/db/seed";
import { accounts, categories, transactions, users, type User } from "@/db/schema";
import { attentionItems } from "@/lib/attention";

process.env.APP_ENCRYPTION_KEY = randomBytes(32).toString("base64");

describe("attention list (queries run side by side)", () => {
  let db: DB;
  let user: User;

  beforeAll(async () => {
    db = await createDb("pglite:memory");
    await runMigrations(db, "pglite:memory");
    const id = await ensureUserSeeded(db, "owner@example.com");
    [user] = await db.select().from(users).where(eq(users.id, id));
  });

  it("counts uncategorized spends and links to that category", async () => {
    const [uncat] = await db
      .select()
      .from(categories)
      .where(eq(categories.name, SYSTEM.UNCATEGORIZED));
    const [account] = await db.select().from(accounts).where(eq(accounts.userId, user.id));
    for (let i = 0; i < 2; i++) {
      await db.insert(transactions).values({
        userId: user.id,
        accountId: account.id,
        direction: "debit",
        amountMinor: 1000 + i,
        occurredAt: new Date(),
        txnDate: new Date().toISOString().slice(0, 10),
        categoryId: uncat.id,
        source: "manual",
      } as typeof transactions.$inferInsert);
    }
    const items = await attentionItems(db, user);
    const u = items.find((i) => i.key === "uncategorized");
    expect(u?.count).toBe(2);
    expect(u?.href).toBe(`/transactions?category=${uncat.id}`);
    // A brand-new owner is not asked to count cash until a week has passed.
    expect(items.some((i) => i.key === "cash-count")).toBe(false);
    expect(items.some((i) => i.key === "backup")).toBe(true);
  });
});
