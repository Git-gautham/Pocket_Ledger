import "server-only";
import { and, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { accounts, transactions } from "@/db/schema";

export type BankBalance = { balanceMinor: number; at: Date; timeEstimated: boolean; accountName: string; lastDigits: string | null };

/**
 * The bank balance as the bank last reported it: the "Total Available Balance" from the newest
 * alert (or statement line) that carried one. Null until the first such alert arrives.
 */
export async function latestBankBalance(db: DB, userId: string): Promise<BankBalance | null> {
  const [row] = await db
    .select({
      balanceMinor: transactions.balanceAfterMinor,
      at: transactions.occurredAt,
      timeEstimated: transactions.timeEstimated,
      accountName: accounts.name,
      lastDigits: accounts.lastDigits,
    })
    .from(transactions)
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .where(
      and(
        eq(transactions.userId, userId),
        eq(accounts.type, "bank"),
        isNotNull(transactions.balanceAfterMinor),
        isNull(transactions.deletedAt),
        sql`${transactions.status} <> 'void'`,
      ),
    )
    .orderBy(desc(transactions.occurredAt), desc(transactions.createdAt))
    .limit(1);
  if (!row || row.balanceMinor == null) return null;
  return { ...row, balanceMinor: row.balanceMinor };
}
