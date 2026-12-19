import "server-only";
import { cache } from "react";
import { and, count, eq, isNull, or, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { categories, ingestionState, reconciliationConflicts, rules, sourceEmails, statements, transactions, type User } from "@/db/schema";
import { SYSTEM } from "@/db/seed";
import { normalizeCounterparty } from "@/lib/ingest/text";
import { cashCountDue } from "@/lib/cash";
import { storageUsage } from "@/lib/insights";
import { linkableCondition } from "@/lib/claims";
import { backupDue } from "@/lib/backup";

export type AttentionItem = { key: string; title: string; detail: string; count: number; href: string; tone: "warn" | "danger" | "neutral" };

export type RuleSuggestion = { counterparty: string; categoryId: string; categoryName: string; times: number };

/** FR-RUL-9: the same payee categorized by hand twice with the same category, and no rule covers it yet. */
export async function ruleSuggestions(db: DB, userId: string): Promise<RuleSuggestion[]> {
  const [rows, existing] = await Promise.all([
    db
    .select({ raw: transactions.counterpartyRaw, categoryId: transactions.categoryId, name: categories.name, n: count() })
    .from(transactions)
    .innerJoin(categories, eq(categories.id, transactions.categoryId))
    .where(
      and(
        eq(transactions.userId, userId),
        eq(transactions.categorySource, "manual"),
        isNull(transactions.deletedAt),
        sql`${transactions.counterpartyRaw} is not null`,
      ),
    )
    .groupBy(transactions.counterpartyRaw, transactions.categoryId, categories.name)
    .having(sql`count(*) >= 2`),
    db.select({ conditions: rules.conditions }).from(rules).where(eq(rules.userId, userId)),
  ]);
  if (rows.length === 0) return [];
  const covered = new Set(
    existing.flatMap((r) => r.conditions.filter((c) => c.field === "name").map((c) => normalizeCounterparty(String(c.value)))),
  );
  return rows
    .filter((r) => r.raw && !covered.has(normalizeCounterparty(r.raw)))
    .map((r) => ({ counterparty: r.raw!, categoryId: r.categoryId!, categoryName: r.name, times: Number(r.n) }));
}

/**
 * Everything the Needs-attention list shows. The layout and the page both ask for it on one render,
 * so it is cached per request, and its independent queries run side by side: the database sits a
 * network hop away, and running them one after another made every page wait for about a dozen trips.
 */
export const attentionItems = cache(async (db: DB, user: User): Promise<AttentionItem[]> => {
  const userId = user.id;
  const items: AttentionItem[] = [];
  const today = new Date().toISOString().slice(0, 10);
  const wantBackup = backupDue(user.settings.lastExportAt);

  const [[failed], [u], [linkable], [rev], sugg, [ing], [conf], periodEnds, cc, backupRows, storage] = await Promise.all([
    db
      .select({ n: count() })
      .from(sourceEmails)
      .where(and(eq(sourceEmails.userId, userId), eq(sourceEmails.parseStatus, "failed"), isNull(sourceEmails.resolvedAt))),
    db
      .select({ n: count(), categoryId: categories.id })
      .from(transactions)
      .innerJoin(categories, eq(categories.id, transactions.categoryId))
      .where(
        and(
          eq(transactions.userId, userId),
          eq(categories.userId, userId),
          eq(categories.name, SYSTEM.UNCATEGORIZED),
          isNull(transactions.deletedAt),
          sql`${transactions.status} <> 'void'`,
        ),
      )
      .groupBy(categories.id),
    db
      .select({ n: count() })
      .from(transactions)
      .where(and(eq(transactions.userId, userId), isNull(transactions.deletedAt), linkableCondition())),
    db
      .select({ n: count() })
      .from(transactions)
      .where(
        and(
          eq(transactions.userId, userId),
          isNull(transactions.deletedAt),
          or(eq(transactions.possibleDuplicate, true), eq(transactions.status, "needs_review")),
        ),
      ),
    ruleSuggestions(db, userId),
    db.select().from(ingestionState).where(eq(ingestionState.userId, userId)),
    db
      .select({ n: count() })
      .from(reconciliationConflicts)
      .where(and(eq(reconciliationConflicts.userId, userId), eq(reconciliationConflicts.status, "open"))),
    db.select({ end: statements.periodEnd }).from(statements).where(eq(statements.userId, userId)),
    cashCountDue(db, userId),
    wantBackup
      ? db.select({ n: count() }).from(transactions).where(and(eq(transactions.userId, userId), isNull(transactions.deletedAt)))
      : Promise.resolve([{ n: 0 }]),
    storageUsage(db),
  ]);

  if (failed.n > 0)
    items.push({ key: "failed", title: "Emails we couldn't read", detail: "Check the wording, fix a template, then re-parse.", count: failed.n, href: "/attention#emails", tone: "danger" });

  if (u && u.n > 0)
    items.push({ key: "uncategorized", title: "Uncategorized", detail: "New payees land here until you pick a category.", count: u.n, href: `/transactions?category=${u.categoryId}`, tone: "warn" });

  if (linkable.n > 0)
    items.push({
      key: "linkable",
      title: "Possible refunds or repayments",
      detail: "Money in from someone you paid recently. Link it to that spend so it isn't counted as income.",
      count: linkable.n,
      href: "/transactions?status=linkable",
      tone: "neutral",
    });

  if (rev.n > 0)
    items.push({ key: "review", title: "Possible duplicates or unverified senders", detail: "Confirm these are real.", count: rev.n, href: "/transactions?status=review", tone: "warn" });

  if (sugg.length > 0)
    items.push({ key: "suggest", title: "Rule suggestions", detail: "You categorized these payees the same way twice.", count: sugg.length, href: "/attention#suggestions", tone: "neutral" });

  const noAlertDays = user.settings.noAlertDays ?? 3;
  const last = ing?.lastReceivedAt;
  if (today >= user.trackingStartDate) {
    if (!last) {
      items.push({ key: "no-alerts", title: "No bank alerts received yet", detail: "Finish forwarding setup in Settings → Ingestion.", count: 1, href: "/settings#ingestion", tone: "warn" });
    } else if (Date.now() - last.getTime() > noAlertDays * 86_400_000) {
      const days = Math.floor((Date.now() - last.getTime()) / 86_400_000);
      items.push({ key: "no-alerts", title: `No alerts for ${days} days`, detail: "Forwarding may have stopped. Check your Gmail filter.", count: days, href: "/settings#ingestion", tone: "warn" });
    }
  }
  // Statement audit (spec 5.8, 6).
  if (conf.n > 0)
    items.push({ key: "statement-conflicts", title: "Statement differences to decide", detail: "Lines that don't match between the bank statement and the app.", count: conf.n, href: "/statements", tone: "warn" });
  const due = statementDue(today, user.trackingStartDate, periodEnds.map((r) => r.end));
  if (due)
    items.push({ key: "statement-due", title: "Upload last month's statement", detail: `Check ${due} against the bank's PDF statement.`, count: 1, href: "/statements/upload", tone: "neutral" });

  if (cc.due) {
    items.push({
      key: "cash-count",
      title: "Count your cash",
      detail: cc.days == null ? "You haven't counted your cash yet. It takes 10 seconds." : `Last counted ${cc.days} days ago.`,
      count: 1,
      href: "/cash#count",
      tone: "neutral",
    });
  }

  if (wantBackup && Number(backupRows[0]?.n ?? 0) > 0) {
    items.push({
      key: "backup",
      title: "Backup due",
      detail: user.settings.lastExportAt ? "Your last backup is more than 30 days old. Download one to your laptop." : "You haven't downloaded a backup yet.",
      count: 1,
      href: "/settings#backup",
      tone: "neutral",
    });
  }

  if (storage && storage.ratio >= 0.8) {
    items.push({
      key: "storage",
      title: `Database ${Math.round(storage.ratio * 100)}% full`,
      detail: "The free plan stops saving new data at 1 GB. Export a backup and shorten email retention in Settings.",
      count: 1,
      href: "/settings#backup",
      tone: "danger",
    });
  }

  if (ing?.gmailConfirmationCode && ing.gmailConfirmationAt && Date.now() - ing.gmailConfirmationAt.getTime() < 7 * 86_400_000) {
    items.push({ key: "gmail-code", title: "Gmail forwarding code received", detail: `Code ${ing.gmailConfirmationCode}. Enter it in Gmail to finish setup.`, count: 1, href: "/settings#ingestion", tone: "neutral" });
  }
  return items;
});

export function attentionTotal(items: AttentionItem[]) {
  return items.filter((i) => i.key !== "gmail-code").reduce((s, i) => s + (i.key === "no-alerts" || i.key === "cash-count" || i.key === "storage" || i.key === "backup" ? 1 : i.count), 0);
}

/** From the 3rd of a month, ask for last month's statement until one covering its end is uploaded. */
export function statementDue(today: string, trackingStart: string, periodEnds: (string | null)[]): string | null {
  if (Number(today.slice(8, 10)) < 3) return null;
  const firstOfMonth = `${today.slice(0, 7)}-01`;
  const lastMonthEnd = new Date(Date.parse(`${firstOfMonth}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  if (lastMonthEnd < trackingStart) return null;
  // Canara periods don't follow calendar months; one ending in the last few days of the month counts.
  const covered = periodEnds.some((e) => e && e >= new Date(Date.parse(`${lastMonthEnd}T00:00:00Z`) - 4 * 86_400_000).toISOString().slice(0, 10));
  if (covered) return null;
  return new Date(`${lastMonthEnd}T00:00:00Z`).toLocaleString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
}
