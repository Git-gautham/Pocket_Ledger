import { and, asc, eq, isNull } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import * as schema from "@/db/schema";
import type { DB } from "@/db";
import { formatTimeIst } from "@/lib/dates";

/**
 * Export and delete-all (spec 5.12). Every user-owned table carries `user_id`, so both walk the
 * schema instead of keeping a hand-written list that could fall behind new tables.
 */

type Owned = PgTable & { userId: typeof schema.transactions.userId };

/** Owned tables in delete order (children first is not needed: there are no foreign keys). */
export function ownedTables(): [string, Owned][] {
  return Object.entries(schema)
    .filter(([, v]) => v && typeof v === "object" && "userId" in (v as object) && (v as object) !== schema.users)
    .map(([k, v]) => [k, v as Owned]);
}

export const BACKUP_FORMAT = "pocketledger-backup";

export async function exportJson(db: DB, userId: string): Promise<string> {
  const [user] = await db.select().from(schema.users).where(eq(schema.users.id, userId));
  const tables: Record<string, unknown[]> = {};
  for (const [name, t] of ownedTables()) {
    let rows = (await db.select().from(t).where(eq(t.userId, userId))) as Record<string, unknown>[];
    // The cleaned email copies are encrypted with the server key; useless outside the app.
    if (t === (schema.sourceEmails as unknown)) rows = rows.map(({ cleanedBodyEnc: _drop, ...r }) => r);
    tables[name] = rows;
  }
  return JSON.stringify(
    {
      format: BACKUP_FORMAT,
      version: 1,
      exportedAt: new Date().toISOString(),
      user: { email: user.email, timezone: user.timezone, trackingStartDate: user.trackingStartDate, settings: user.settings },
      tables,
    },
    null,
    1,
  );
}

function csvCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  let s = String(v);
  // Stop spreadsheet apps from running a cell as a formula.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export async function exportTransactionsCsv(db: DB, userId: string): Promise<string> {
  const t = schema.transactions;
  const [accts, cats] = await Promise.all([
    db.select().from(schema.accounts).where(eq(schema.accounts.userId, userId)),
    db.select().from(schema.categories).where(eq(schema.categories.userId, userId)),
  ]);
  const acct = new Map(accts.map((a) => [a.id, a.name]));
  const cat = new Map(cats.map((c) => [c.id, c.name]));
  const rows = await db
    .select()
    .from(t)
    .where(and(eq(t.userId, userId), isNull(t.deletedAt)))
    .orderBy(asc(t.txnDate), asc(t.occurredAt));
  const header = ["date", "time", "account", "direction", "amount_inr", "payee", "category", "note", "status", "upi_ref", "source", "audit", "id"];
  const lines = [header.join(",")];
  for (const r of rows) {
    const amount = `${Math.floor(r.amountMinor / 100)}.${String(r.amountMinor % 100).padStart(2, "0")}`;
    lines.push(
      [
        r.txnDate,
        r.timeEstimated ? "" : formatTimeIst(r.occurredAt),
        acct.get(r.accountId) ?? "",
        r.direction,
        r.direction === "debit" ? `-${amount}` : amount,
        r.counterpartyRaw,
        r.categoryId ? (cat.get(r.categoryId) ?? "") : "",
        r.note,
        r.status,
        r.upiRef,
        r.source,
        r.reconciliationState,
        r.id,
      ]
        .map(csvCell)
        .join(","),
    );
  }
  return lines.join("\r\n") + "\r\n";
}

export async function recordExport(db: DB, userId: string, at = new Date()) {
  const [user] = await db.select().from(schema.users).where(eq(schema.users.id, userId));
  await db
    .update(schema.users)
    .set({ settings: { ...user.settings, lastExportAt: at.toISOString() }, updatedAt: new Date() })
    .where(eq(schema.users.id, userId));
}

/** Backup due when nothing was exported in 30 days, once there is something worth keeping. */
export function backupDue(lastExportAt: string | undefined, now = new Date()): boolean {
  if (!lastExportAt) return true;
  return now.getTime() - new Date(lastExportAt).getTime() > 30 * 24 * 60 * 60 * 1000;
}

/** Removes every row the owner has, then the owner. The next visit starts fresh (re-seeded). */
export async function deleteAllData(db: DB, userId: string) {
  await db.transaction(async (tx) => {
    for (const [, t] of ownedTables()) await tx.delete(t).where(eq(t.userId, userId));
    await tx.delete(schema.users).where(eq(schema.users.id, userId));
  });
}
