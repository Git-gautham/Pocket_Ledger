/**
 * Statement upload, reconciliation and conflict resolution (spec 6). The ledger only changes when
 * the owner resolves a conflict; each resolution records what it changed so it can be undone.
 */
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNull, ne, notInArray, sql } from "drizzle-orm";
import type { DB } from "@/db";
import {
  accounts,
  auditLog,
  categories,
  counterparties,
  reconciliationConflicts,
  reconciliationMatches,
  rules,
  statementLines,
  statements,
  transactions,
  users,
  type ResolutionUndo,
  type RuleCondition,
  type Transaction,
  type UserSettings,
} from "@/db/schema";
import { SYSTEM } from "@/db/seed";
import { normalizeCounterparty } from "@/lib/ingest/text";
import { evaluateRules, specificityScore, type RuleLike } from "@/lib/rules/engine";
import { parseStatementItems, type ParsedStatement, type PdfItem } from "./parse";
import { ACTIONS, amtOf, dayDiff, dirOf, reconcile, type ConflictType, type RLine } from "./reconcile";

export class StatementError extends Error {}

type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0];
type Line = typeof statementLines.$inferSelect;

export const fingerprint = (t: { amountMinor: number; txnDate: string; direction: string }) => `${t.amountMinor}|${t.txnDate}|${t.direction}`;

/** FR-STM-6 overlap key. */
const lineKey = (l: { date: string; debitMinor: number | null; creditMinor: number | null; ref: string | null; balanceMinor: number | null }) =>
  `${l.date}|${l.debitMinor ?? ""}|${l.creditMinor ?? ""}|${l.ref ?? ""}|${l.balanceMinor ?? ""}`;

const shiftDate = (d: string, days: number) => new Date(Date.parse(`${d}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

async function context(db: DB | Tx, userId: string) {
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  const accts = await db.select().from(accounts).where(eq(accounts.userId, userId));
  const bank = accts.find((a) => a.type === "bank" && a.isActive) ?? accts.find((a) => a.type === "bank");
  const cash = accts.find((a) => a.type === "cash");
  if (!bank) throw new StatementError("Add your bank account in Settings first");
  return { user, settings: user.settings as UserSettings, bank, cash };
}

/* ── Upload ───────────────────────────────────────────────────────────── */

export type Preview = {
  profile: string;
  periodStart: string | null;
  periodEnd: string | null;
  openingMinor: number | null;
  closingMinor: number | null;
  lineCount: number;
  creditsMinor: number;
  debitsMinor: number;
  beforeStart: number;
  alreadyImported: number;
  unparsed: ParsedStatement["unparsed"];
  warnings: string[];
  accountWarning: string | null;
  existingId: string | null;
};

async function analyse(db: DB, userId: string, fileHash: string, items: PdfItem[]) {
  const parsed = parseStatementItems(items);
  if ("error" in parsed) throw new StatementError(parsed.error);
  const { user, bank } = await context(db, userId);
  const [existing] = await db
    .select({ id: statements.id })
    .from(statements)
    .where(and(eq(statements.userId, userId), eq(statements.fileHash, fileHash)));

  const known = new Set((await db.select().from(statementLines).where(eq(statementLines.userId, userId))).map(lineKey));
  const keep = parsed.lines.filter((l) => l.date >= user.trackingStartDate && !known.has(lineKey(l)));
  const beforeStart = parsed.lines.filter((l) => l.date < user.trackingStartDate).length;
  const accountWarning =
    parsed.accountLast && bank.lastDigits && !parsed.accountLast.endsWith(bank.lastDigits)
      ? `This statement is for an account ending ${parsed.accountLast.slice(-3)}, but your bank account is set to ${bank.lastDigits}`
      : null;
  return { parsed, keep, beforeStart, accountWarning, existingId: existing?.id ?? null, bank, user };
}

export async function previewStatement(db: DB, userId: string, fileHash: string, items: PdfItem[]): Promise<Preview> {
  const a = await analyse(db, userId, fileHash, items);
  const p = a.parsed;
  return {
    profile: p.profile,
    periodStart: p.periodStart,
    periodEnd: p.periodEnd,
    openingMinor: p.openingMinor,
    closingMinor: p.closingMinor,
    lineCount: p.lines.length,
    creditsMinor: p.lines.reduce((s, l) => s + (l.creditMinor ?? 0), 0),
    debitsMinor: p.lines.reduce((s, l) => s + (l.debitMinor ?? 0), 0),
    beforeStart: a.beforeStart,
    alreadyImported: p.lines.length - a.beforeStart - a.keep.length,
    unparsed: p.unparsed,
    warnings: p.warnings,
    accountWarning: a.accountWarning,
    existingId: a.existingId,
  };
}

/** Store the parsed lines (never the PDF) and run the reconciliation. Idempotent by file hash. */
export async function commitStatement(db: DB, userId: string, fileHash: string, items: PdfItem[]): Promise<string> {
  const a = await analyse(db, userId, fileHash, items);
  if (a.existingId) return a.existingId;
  if (a.accountWarning) throw new StatementError(a.accountWarning);
  const p = a.parsed;
  const id = await db.transaction(async (tx) => {
    const [s] = await tx
      .insert(statements)
      .values({
        userId,
        accountId: a.bank.id,
        fileHash,
        periodStart: p.periodStart,
        periodEnd: p.periodEnd,
        openingBalanceMinor: p.openingMinor,
        closingBalanceMinor: p.closingMinor,
        status: "reconciling",
        profile: p.profile,
        unparsed: p.unparsed,
        warnings: p.warnings,
      })
      .onConflictDoNothing()
      .returning({ id: statements.id });
    if (!s) return null;
    if (a.keep.length)
      await tx.insert(statementLines).values(
        a.keep.map((l) => ({
          userId,
          statementId: s.id,
          lineNo: l.lineNo,
          date: l.date,
          time: l.time,
          narration: l.narration,
          ref: l.ref,
          debitMinor: l.debitMinor,
          creditMinor: l.creditMinor,
          balanceMinor: l.balanceMinor,
          parsedName: l.parsedName,
          parsedVpa: l.parsedVpa,
          channel: l.channel,
          hint: l.hint,
        })),
      );
    await tx.insert(auditLog).values({ userId, entity: "statement", entityId: s.id, action: "uploaded", after: { lines: a.keep.length, period: [p.periodStart, p.periodEnd] }, actor: "user" });
    await runReconciliation(tx, userId, s.id, p.balanceBreakAt);
    return s.id;
  });
  if (id) return id;
  const [again] = await db.select({ id: statements.id }).from(statements).where(and(eq(statements.userId, userId), eq(statements.fileHash, fileHash)));
  return again.id;
}

async function markAudited(tx: Tx, txnId: string) {
  const [t] = await tx.select().from(transactions).where(eq(transactions.id, txnId));
  if (!t) return;
  await tx.update(transactions).set({ reconciliationState: "audited", auditFingerprint: fingerprint(t), updatedAt: new Date() }).where(eq(transactions.id, txnId));
}

/** Fill an empty payee from the narration; never touches amount, date or category (6.5). */
async function enrich(tx: Tx, userId: string, txnId: string, line: Line) {
  const [t] = await tx.select().from(transactions).where(eq(transactions.id, txnId));
  if (!t || t.counterpartyRaw || !line.parsedName) return;
  await tx.update(transactions).set({ counterpartyRaw: line.parsedName, updatedAt: new Date() }).where(eq(transactions.id, txnId));
  await tx.insert(auditLog).values({ userId, entity: "transaction", entityId: txnId, action: "enriched", before: { counterpartyRaw: null }, after: { counterpartyRaw: line.parsedName }, actor: "reconciliation" });
}

export async function runReconciliation(tx: Tx, userId: string, statementId: string, balanceBreakAt: number | null = null) {
  const { user, settings, bank } = await context(tx, userId);
  const [s] = await tx.select().from(statements).where(and(eq(statements.id, statementId), eq(statements.userId, userId)));
  const lines = await tx.select().from(statementLines).where(eq(statementLines.statementId, statementId)).orderBy(asc(statementLines.lineNo));
  const dates = lines.map((l) => l.date).sort();
  const from = s.periodStart ?? dates[0];
  const to = s.periodEnd ?? dates[dates.length - 1];
  if (!from || !to) return;
  const tol = settings.tolerances ?? { dateDays: 1, nameSimilarity: 0.6 };

  // Ledger entries already matched to another statement are out of scope (overlapping periods).
  const taken = tx
    .select({ id: reconciliationMatches.transactionId })
    .from(reconciliationMatches)
    .where(and(eq(reconciliationMatches.userId, userId), ne(reconciliationMatches.statementId, statementId)));
  const ledger = await tx
    .select()
    .from(transactions)
    .where(
      and(
        eq(transactions.userId, userId),
        eq(transactions.accountId, bank.id),
        isNull(transactions.deletedAt),
        ne(transactions.status, "void"),
        sql`${transactions.txnDate} between ${shiftDate(from, -tol.dateDays)} and ${shiftDate(to, tol.dateDays)}`,
        sql`${transactions.txnDate} >= ${user.trackingStartDate}`,
        notInArray(transactions.id, taken),
      ),
    );

  const { matches, conflicts } = reconcile(
    lines.map((l) => ({ ...l, hint: l.hint })),
    ledger.map((t) => ({ ...t, direction: t.direction })),
    tol,
    { periodStart: from, periodEnd: to, balanceBreakAt },
  );
  const inConflict = new Set(conflicts.flatMap((c) => c.txnIds));
  for (const m of matches) {
    await tx.insert(reconciliationMatches).values({ userId, statementId, statementLineId: m.lineId, transactionId: m.txnId, pass: m.pass, confidence: m.confidence, resolvedBy: "auto" });
    if (!inConflict.has(m.txnId)) await markAudited(tx, m.txnId);
    await enrich(tx, userId, m.txnId, lines.find((l) => l.id === m.lineId)!);
  }
  for (const c of conflicts)
    await tx.insert(reconciliationConflicts).values({ userId, statementId, type: c.type, statementLineId: c.lineIds[0] ?? null, lineIds: c.lineIds, transactionIds: c.txnIds, details: c.details });
}

/* ── Creating ledger entries from statement lines ─────────────────────── */

const SNAP_KEYS = ["amountMinor", "txnDate", "occurredAt", "direction", "status", "deletedAt", "reconciliationState", "auditFingerprint", "note", "categoryId", "categorySource", "transferGroupId", "tags"] as const;
function snapshot(t: Transaction): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of SNAP_KEYS) out[k] = t[k] instanceof Date ? (t[k] as Date).toISOString() : t[k];
  return out;
}
function unsnapshot(b: Record<string, unknown>): Partial<Transaction> {
  const out: Record<string, unknown> = { ...b };
  for (const k of ["occurredAt", "deletedAt"]) if (typeof out[k] === "string") out[k] = new Date(out[k] as string);
  return out as Partial<Transaction>;
}

function lineInstant(l: Line): { at: Date; estimated: boolean } {
  return l.time ? { at: new Date(`${l.date}T${l.time}+05:30`), estimated: false } : { at: new Date(`${l.date}T12:00:00+05:30`), estimated: true };
}

async function createFromLine(tx: Tx, userId: string, l: Line, opts: { categoryId?: string | null; asCashWithdrawal?: boolean } = {}): Promise<string[]> {
  const { bank, cash } = await context(tx, userId);
  const cats = await tx.select().from(categories).where(eq(categories.userId, userId));
  const catId = (name: string) => cats.find((c) => c.name === name)?.id ?? null;
  const direction = dirOf(l);
  const amountMinor = amtOf(l);
  const { at, estimated } = lineInstant(l);
  const ruleRows = (await tx.select().from(rules).where(eq(rules.userId, userId))) as RuleLike[];
  const outcome = evaluateRules(ruleRows, {
    direction,
    amountMinor,
    counterpartyName: l.parsedName,
    counterpartyVpa: l.parsedVpa,
    text: l.narration,
    accountId: bank.id,
    channel: l.channel,
    occurredAt: at,
    txnDate: l.date,
  });
  let categoryId = opts.categoryId ?? null;
  let categorySource: "manual" | "rule" | "default" = categoryId ? "manual" : "default";
  if (opts.asCashWithdrawal) {
    categoryId = catId(SYSTEM.CASH_WITHDRAWAL);
    categorySource = "default";
  } else if (!categoryId && outcome.categoryId) {
    categoryId = outcome.categoryId;
    categorySource = "rule";
  } else if (!categoryId && outcome.markTransfer) {
    categoryId = catId(SYSTEM.OWN_TRANSFER);
    categorySource = "rule";
  } else if (!categoryId) categoryId = catId(direction === "credit" ? SYSTEM.FAMILY_FRIENDS : SYSTEM.UNCATEGORIZED);

  let counterpartyId: string | null = null;
  const key = l.parsedName ? normalizeCounterparty(l.parsedName) : "";
  if (key) {
    const [cp] = await tx
      .insert(counterparties)
      .values({ userId, displayName: outcome.counterpartyDisplayName ?? l.parsedName!, normalizedKey: key })
      .onConflictDoUpdate({ target: [counterparties.userId, counterparties.normalizedKey], set: { updatedAt: new Date() } })
      .returning({ id: counterparties.id });
    counterpartyId = cp.id;
  }
  const transferGroupId = opts.asCashWithdrawal && cash ? randomUUID() : null;
  // A ref already used by another entry (unique index) is kept out rather than failing the insert.
  const [refTaken] = l.ref
    ? await tx
        .select({ id: transactions.id })
        .from(transactions)
        .where(and(eq(transactions.userId, userId), eq(transactions.upiRef, l.ref), eq(transactions.direction, direction), eq(transactions.amountMinor, amountMinor), isNull(transactions.deletedAt)))
    : [];
  const base = { amountMinor, txnDate: l.date, direction };
  const [t] = await tx
    .insert(transactions)
    .values({
      userId,
      accountId: bank.id,
      direction,
      amountMinor,
      occurredAt: at,
      txnDate: l.date,
      timeEstimated: estimated,
      counterpartyId,
      counterpartyRaw: l.parsedName,
      upiRef: refTaken ? null : l.ref,
      channel: l.channel,
      memo: l.narration?.slice(0, 200) ?? null,
      categoryId,
      categorySource,
      appliedRuleId: categorySource === "rule" ? (outcome.winner?.id ?? null) : null,
      source: "statement",
      status: "confirmed",
      transferGroupId,
      tags: outcome.tags,
      reconciliationState: "audited",
      auditFingerprint: fingerprint(base),
    })
    .returning({ id: transactions.id });
  const ids = [t.id];
  if (transferGroupId && cash) {
    const [c] = await tx
      .insert(transactions)
      .values({
        userId,
        accountId: cash.id,
        direction: "credit",
        amountMinor,
        occurredAt: at,
        txnDate: l.date,
        timeEstimated: estimated,
        channel: "ATM",
        memo: "Cash from ATM withdrawal",
        categoryId: catId(SYSTEM.CASH_WITHDRAWAL),
        source: "statement",
        transferGroupId,
        linkedTransactionId: t.id,
      })
      .returning({ id: transactions.id });
    ids.push(c.id);
  }
  await tx.insert(auditLog).values({ userId, entity: "transaction", entityId: t.id, action: "created", after: { from: "statement", line: l.lineNo, categorySource }, actor: "reconciliation" });
  return ids;
}

/* ── Resolving conflicts (spec 6.3) ───────────────────────────────────── */

export type ResolveInput = { action: string; txnId?: string; note?: string; categoryId?: string; makeRule?: boolean };

export async function resolveConflict(db: DB, userId: string, conflictId: string, input: ResolveInput): Promise<string> {
  return db.transaction(async (tx) => {
    const [c] = await tx.select().from(reconciliationConflicts).where(and(eq(reconciliationConflicts.id, conflictId), eq(reconciliationConflicts.userId, userId)));
    if (!c) throw new StatementError("Conflict not found");
    if (c.status !== "open") throw new StatementError("Already decided. Undo it first to choose again.");
    const type = c.type as ConflictType;
    if (!ACTIONS[type].some((a) => a.id === input.action)) throw new StatementError("That choice isn't available here");
    const note = input.note?.trim().slice(0, 300) || null;

    const lines = c.lineIds.length ? await tx.select().from(statementLines).where(inArray(statementLines.id, c.lineIds)) : [];
    const byId = new Map(lines.map((l) => [l.id, l]));
    const orderedLines = c.lineIds.map((id) => byId.get(id)!).filter(Boolean);
    const txns = c.transactionIds.length ? await tx.select().from(transactions).where(and(inArray(transactions.id, c.transactionIds), eq(transactions.userId, userId))) : [];
    const txnById = new Map(txns.map((t) => [t.id, t]));
    const undo: ResolutionUndo = { createdTxnIds: [], createdMatchIds: [], deletedMatchIds: [], restore: [], createdRuleId: null };

    const touch = async (id: string, patch: Partial<Transaction>) => {
      const [t] = await tx.select().from(transactions).where(eq(transactions.id, id));
      if (!t) throw new StatementError("Transaction not found");
      if (!undo.restore.some((r) => r.id === id)) undo.restore.push({ id, before: snapshot(t) });
      if (Object.keys(patch).length) await tx.update(transactions).set({ ...patch, updatedAt: new Date() }).where(eq(transactions.id, id));
    };
    const audited = async (id: string) => {
      await touch(id, {});
      await markAudited(tx, id);
    };
    const matchLine = async (l: Line, txnId: string) => {
      const [m] = await tx
        .insert(reconciliationMatches)
        .values({ userId, statementId: c.statementId, statementLineId: l.id, transactionId: txnId, pass: 0, confidence: 1, resolvedBy: "user" })
        .returning({ id: reconciliationMatches.id });
      undo.createdMatchIds.push(m.id);
    };
    const createFor = async (l: Line, opts?: Parameters<typeof createFromLine>[3]) => {
      const ids = await createFromLine(tx, userId, l, opts);
      undo.createdTxnIds.push(...ids);
      await matchLine(l, ids[0]);
      return ids[0];
    };
    const matchedTxnOf = async (l: Line) =>
      (await tx.select().from(reconciliationMatches).where(eq(reconciliationMatches.statementLineId, l.id)))[0]?.transactionId ?? null;
    const pickTxn = () => {
      if (!input.txnId) throw new StatementError("Pick a transaction");
      return input.txnId;
    };

    const line = orderedLines[0];
    const a = input.action;
    switch (type) {
      case "MISSING_IN_APP":
        if (a === "create") {
          const id = await createFor(line, { categoryId: input.categoryId ?? null });
          if (input.makeRule && input.categoryId) undo.createdRuleId = await createRuleFor(tx, userId, line, input.categoryId);
          void id;
        } else if (a === "link") {
          const id = pickTxn();
          const [t] = await tx.select().from(transactions).where(and(eq(transactions.id, id), eq(transactions.userId, userId)));
          if (!t || t.direction !== dirOf(line) || t.amountMinor !== amtOf(line)) throw new StatementError("Pick an entry with the same amount and direction");
          const [m] = await tx.select().from(reconciliationMatches).where(eq(reconciliationMatches.transactionId, id));
          if (m) throw new StatementError("That entry is already matched to another statement line");
          await matchLine(line, id);
          await audited(id);
          await enrich(tx, userId, id, line);
        } else if (a === "ignore" && !note) throw new StatementError("Add a short reason for ignoring it");
        break;

      case "MISSING_IN_STATEMENT": {
        const id = c.transactionIds[0];
        if (a === "void") await touch(id, { status: "void" });
        if (a === "delete") await touch(id, { deletedAt: new Date() });
        break;
      }

      case "AMOUNT_MISMATCH": {
        const id = c.transactionIds[0];
        const t = txnById.get(id)!;
        if (a === "use_statement") await touch(id, { amountMinor: amtOf(line), note: appendNote(t.note, `Amount corrected from the statement (was ${t.amountMinor / 100})`) });
        else await touch(id, { note: appendNote(t.note, note ?? `Statement shows ${amtOf(line) / 100}; kept ledger amount`) });
        await audited(id);
        break;
      }

      case "DATE_MISMATCH": {
        const id = c.transactionIds[0];
        const t = txnById.get(id)!;
        if (a === "use_statement") {
          const ist = new Date(t.occurredAt.getTime() + 5.5 * 3_600_000).toISOString().slice(11, 19);
          await touch(id, { txnDate: line.date, occurredAt: new Date(`${line.date}T${line.time ?? ist}+05:30`) });
          await audited(id);
        } else if (a === "keep") await audited(id);
        else {
          // Not the same payment: unmatch, and raise the two leftovers as their own conflicts.
          const ms = await tx.select().from(reconciliationMatches).where(and(eq(reconciliationMatches.statementLineId, line.id), eq(reconciliationMatches.transactionId, id)));
          for (const m of ms) {
            undo.deletedMatchIds!.push(m.id);
            await tx.delete(reconciliationMatches).where(eq(reconciliationMatches.id, m.id));
          }
          await touch(id, { reconciliationState: "none", auditFingerprint: null });
          const extra = await tx
            .insert(reconciliationConflicts)
            .values([
              { userId, statementId: c.statementId, type: "MISSING_IN_APP", statementLineId: line.id, lineIds: [line.id], transactionIds: [], details: { hint: line.hint } },
              { userId, statementId: c.statementId, type: "MISSING_IN_STATEMENT", statementLineId: null, lineIds: [], transactionIds: [id], details: {} },
            ])
            .returning({ id: reconciliationConflicts.id });
          (undo as ResolutionUndo & { createdConflictIds?: string[] }).createdConflictIds = extra.map((e) => e.id);
        }
        break;
      }

      case "DUPLICATE_IN_APP": {
        const [keepId, ...extras] = c.transactionIds;
        if (a === "merge") {
          const keep = txnById.get(keepId)!;
          const patch: Partial<Transaction> = {};
          for (const xId of extras) {
            const x = txnById.get(xId)!;
            if (keep.categorySource === "default" && x.categorySource !== "default" && !patch.categoryId) {
              patch.categoryId = x.categoryId;
              patch.categorySource = x.categorySource;
            }
            if (x.note) patch.note = appendNote(patch.note ?? keep.note, x.note);
            if (x.tags.length) patch.tags = [...new Set([...(patch.tags ?? keep.tags), ...x.tags])];
            await touch(xId, { deletedAt: new Date() });
          }
          await touch(keepId, patch);
        } else if (a === "delete_extra") for (const xId of extras) await touch(xId, { deletedAt: new Date() });
        await audited(keepId);
        break;
      }

      case "DUPLICATE_IN_STATEMENT": {
        for (const [i, l] of orderedLines.entries()) {
          if (await matchedTxnOf(l)) continue;
          if (a === "both_real" || i === 0) await createFor(l);
        }
        break;
      }

      case "AMBIGUOUS_MATCH": {
        const id = pickTxn();
        if (!c.transactionIds.includes(id)) throw new StatementError("Pick one of the listed entries");
        const [m] = await tx.select().from(reconciliationMatches).where(eq(reconciliationMatches.transactionId, id));
        if (m) throw new StatementError("That entry is already matched. Pick another.");
        await matchLine(line, id);
        await audited(id);
        await enrich(tx, userId, id, line);
        break;
      }

      case "REVERSAL_PAIR": {
        const [dr, cr] = orderedLines;
        if (a === "confirm") {
          const id = c.transactionIds[0];
          if (id) await touch(id, { status: "void", note: appendNote(txnById.get(id)!.note, `Reversed by the bank on ${cr.date}`) });
        } else if (a === "separate") {
          if (!(await matchedTxnOf(dr))) await createFor(dr);
          await createFor(cr);
        }
        break;
      }

      case "UNLOGGED_CASH_WITHDRAWAL": {
        const id = c.transactionIds[0];
        if (a === "transfer") {
          if (id) {
            const { cash } = await context(tx, userId);
            const t = txnById.get(id)!;
            const group = randomUUID();
            const cats = await tx.select().from(categories).where(eq(categories.userId, userId));
            const cw = cats.find((x) => x.name === SYSTEM.CASH_WITHDRAWAL)?.id ?? null;
            await touch(id, { transferGroupId: group, categoryId: cw, categorySource: "default" });
            if (cash) {
              const [ct] = await tx
                .insert(transactions)
                .values({ userId, accountId: cash.id, direction: "credit", amountMinor: t.amountMinor, occurredAt: t.occurredAt, txnDate: t.txnDate, channel: "ATM", memo: "Cash from ATM withdrawal", categoryId: cw, source: "statement", transferGroupId: group, linkedTransactionId: t.id })
                .returning({ id: transactions.id });
              undo.createdTxnIds.push(ct.id);
            }
            await audited(id);
          } else await createFor(line, { asCashWithdrawal: true });
        } else if (a === "expense") {
          if (id) await audited(id);
          else await createFor(line);
        }
        break;
      }

      case "DIRECTION_MISMATCH": {
        const id = c.transactionIds[0];
        const t = txnById.get(id)!;
        if (a === "fix") {
          const cats = await tx.select().from(categories).where(eq(categories.userId, userId));
          const dir = dirOf(line);
          const patch: Partial<Transaction> = { direction: dir };
          if (t.categorySource !== "manual") {
            patch.categoryId = cats.find((x) => x.name === (dir === "credit" ? SYSTEM.FAMILY_FRIENDS : SYSTEM.UNCATEGORIZED))?.id ?? null;
            patch.categorySource = "default";
          }
          await touch(id, patch);
          await matchLine(line, id);
          await audited(id);
        } else await touch(id, { note: appendNote(t.note, note ?? `The statement shows this as money ${dirOf(line) === "credit" ? "in" : "out"} (a reversal)`) });
        break;
      }

      case "BALANCE_MISMATCH":
        if (!note) throw new StatementError("Add a note saying why it's OK");
        break;
    }

    await tx
      .update(reconciliationConflicts)
      .set({ status: "resolved", resolution: a, note, resolvedAt: new Date(), undo, updatedAt: new Date() })
      .where(eq(reconciliationConflicts.id, c.id));
    await tx.insert(auditLog).values({ userId, entity: "reconciliation_conflict", entityId: c.id, action: `resolved:${a}`, after: { type, note }, actor: "user" });
    await reopenIfComplete(tx, c.statementId);
    return a;
  });
}

function appendNote(note: string | null | undefined, add: string) {
  return (note ? `${note}\n${add}` : add).slice(0, 500);
}

async function createRuleFor(tx: Tx, userId: string, l: Line, categoryId: string): Promise<string> {
  const conditions: RuleCondition[] = l.parsedName
    ? [{ field: "name", op: "equals", value: l.parsedName }]
    : [{ field: "text", op: "contains", value: (l.narration ?? "").split(/[-/]/).find((s) => /[A-Za-z]{3,}/.test(s))?.trim() ?? (l.narration ?? "").slice(0, 20) }];
  conditions.push({ field: "direction", op: "equals", value: dirOf(l) });
  const existing = await tx.select({ p: rules.priority }).from(rules).where(eq(rules.userId, userId));
  const [cat] = await tx.select().from(categories).where(eq(categories.id, categoryId));
  const [r] = await tx
    .insert(rules)
    .values({
      userId,
      name: `${l.parsedName ?? String(conditions[0].value)} → ${cat?.name ?? "category"}`,
      matchMode: "ALL",
      conditions,
      actions: { categoryId },
      specificityScore: specificityScore(conditions),
      priority: existing.reduce((m, x) => Math.max(m, x.p), -1) + 1,
    })
    .returning({ id: rules.id });
  return r.id;
}

async function reopenIfComplete(tx: Tx, statementId: string) {
  await tx.update(statements).set({ status: "reconciling", auditCompleteAt: null, updatedAt: new Date() }).where(and(eq(statements.id, statementId), eq(statements.status, "complete")));
}

/** Undo a decision: removes what it added, restores what it changed, and reopens the conflict. */
export async function undoConflict(db: DB, userId: string, conflictId: string) {
  await db.transaction(async (tx) => {
    const [c] = await tx.select().from(reconciliationConflicts).where(and(eq(reconciliationConflicts.id, conflictId), eq(reconciliationConflicts.userId, userId)));
    if (!c || c.status === "open") throw new StatementError("Nothing to undo");
    const u = (c.undo ?? { createdTxnIds: [], createdMatchIds: [], restore: [] }) as ResolutionUndo & { createdConflictIds?: string[] };
    if (u.createdConflictIds?.length) {
      const later = await tx.select().from(reconciliationConflicts).where(inArray(reconciliationConflicts.id, u.createdConflictIds));
      if (later.some((x) => x.status !== "open")) throw new StatementError("Undo the decisions on the conflicts this one created first");
      await tx.delete(reconciliationConflicts).where(inArray(reconciliationConflicts.id, u.createdConflictIds));
    }
    if (u.createdMatchIds.length) await tx.delete(reconciliationMatches).where(inArray(reconciliationMatches.id, u.createdMatchIds));
    if (u.createdTxnIds.length) {
      await tx.delete(reconciliationMatches).where(inArray(reconciliationMatches.transactionId, u.createdTxnIds));
      await tx.delete(transactions).where(and(inArray(transactions.id, u.createdTxnIds), eq(transactions.userId, userId)));
    }
    if (u.deletedMatchIds?.length) {
      // Recreate the original matches.
      const rows = await tx.select().from(statementLines).where(inArray(statementLines.id, c.lineIds));
      for (const l of rows)
        for (const t of c.transactionIds)
          await tx.insert(reconciliationMatches).values({ userId, statementId: c.statementId, statementLineId: l.id, transactionId: t, pass: 1, confidence: 1, resolvedBy: "auto" });
    }
    for (const r of [...u.restore].reverse()) await tx.update(transactions).set({ ...unsnapshot(r.before), updatedAt: new Date() }).where(eq(transactions.id, r.id));
    if (u.createdRuleId) await tx.delete(rules).where(and(eq(rules.id, u.createdRuleId), eq(rules.userId, userId)));
    await tx
      .update(reconciliationConflicts)
      .set({ status: "open", resolution: null, note: null, resolvedAt: null, undo: null, updatedAt: new Date() })
      .where(eq(reconciliationConflicts.id, c.id));
    await tx.insert(auditLog).values({ userId, entity: "reconciliation_conflict", entityId: c.id, action: "undone", before: { resolution: c.resolution }, actor: "user" });
    await reopenIfComplete(tx, c.statementId);
  });
}

/** Bulk action, previewed and confirmed in the UI: add every open "missing in app" line. */
export async function createAllMissing(db: DB, userId: string, statementId: string): Promise<number> {
  const open = await db
    .select({ id: reconciliationConflicts.id })
    .from(reconciliationConflicts)
    .where(and(eq(reconciliationConflicts.userId, userId), eq(reconciliationConflicts.statementId, statementId), eq(reconciliationConflicts.type, "MISSING_IN_APP"), eq(reconciliationConflicts.status, "open")));
  for (const c of open) await resolveConflict(db, userId, c.id, { action: "create" });
  return open.length;
}

export async function setUnparsedIgnored(db: DB, userId: string, statementId: string, index: number, ignored: boolean) {
  const [s] = await db.select().from(statements).where(and(eq(statements.id, statementId), eq(statements.userId, userId)));
  if (!s) throw new StatementError("Statement not found");
  const rows = [...s.unparsed];
  if (!rows[index]) throw new StatementError("Row not found");
  rows[index] = { ...rows[index], ignored };
  await db.update(statements).set({ unparsed: rows, updatedAt: new Date() }).where(eq(statements.id, s.id));
}

/** "Mark audit complete" (6.5). Open conflicts can be accepted together with a note. */
export async function completeAudit(db: DB, userId: string, statementId: string, note?: string) {
  await db.transaction(async (tx) => {
    const [s] = await tx.select().from(statements).where(and(eq(statements.id, statementId), eq(statements.userId, userId)));
    if (!s) throw new StatementError("Statement not found");
    if (s.unparsed.some((u) => !u.ignored)) throw new StatementError("Some rows couldn't be read. Add them by hand or ignore them first.");
    const open = await tx
      .select({ id: reconciliationConflicts.id })
      .from(reconciliationConflicts)
      .where(and(eq(reconciliationConflicts.statementId, statementId), eq(reconciliationConflicts.status, "open")));
    const text = note?.trim().slice(0, 300) || null;
    if (open.length && !text) throw new StatementError(`${open.length} conflict${open.length === 1 ? " is" : "s are"} still open. Decide them, or add a note to accept them as they are.`);
    if (open.length)
      await tx
        .update(reconciliationConflicts)
        .set({ status: "accepted", note: text, resolvedAt: new Date(), undo: { createdTxnIds: [], createdMatchIds: [], restore: [] }, updatedAt: new Date() })
        .where(inArray(reconciliationConflicts.id, open.map((o) => o.id)));
    await tx.update(statements).set({ status: "complete", auditCompleteAt: new Date(), auditNote: text, updatedAt: new Date() }).where(eq(statements.id, s.id));
    await tx.insert(auditLog).values({ userId, entity: "statement", entityId: s.id, action: "audit_complete", after: { acceptedOpen: open.length, note: text }, actor: "user" });
  });
}

/** Remove a statement and its matches (to re-upload). Entries it created stay in the ledger. */
export async function deleteStatement(db: DB, userId: string, statementId: string) {
  await db.transaction(async (tx) => {
    const [s] = await tx.select().from(statements).where(and(eq(statements.id, statementId), eq(statements.userId, userId)));
    if (!s) throw new StatementError("Statement not found");
    const ms = await tx.select().from(reconciliationMatches).where(eq(reconciliationMatches.statementId, s.id));
    if (ms.length)
      await tx
        .update(transactions)
        .set({ reconciliationState: "none", auditFingerprint: null })
        .where(inArray(transactions.id, ms.map((m) => m.transactionId)));
    await tx.delete(reconciliationMatches).where(eq(reconciliationMatches.statementId, s.id));
    await tx.delete(reconciliationConflicts).where(eq(reconciliationConflicts.statementId, s.id));
    await tx.delete(statementLines).where(eq(statementLines.statementId, s.id));
    await tx.delete(statements).where(eq(statements.id, s.id));
    await tx.insert(auditLog).values({ userId, entity: "statement", entityId: s.id, action: "deleted", actor: "user" });
  });
}

/* ── Reading ──────────────────────────────────────────────────────────── */

export async function listStatements(db: DB, userId: string) {
  const rows = await db.select().from(statements).where(eq(statements.userId, userId)).orderBy(sql`${statements.periodEnd} desc nulls last`, sql`${statements.createdAt} desc`);
  const counts = await db
    .select({ statementId: reconciliationConflicts.statementId, open: sql<number>`count(*) filter (where ${reconciliationConflicts.status} = 'open')::int` })
    .from(reconciliationConflicts)
    .where(eq(reconciliationConflicts.userId, userId))
    .groupBy(reconciliationConflicts.statementId);
  const lineCounts = await db
    .select({ statementId: statementLines.statementId, n: sql<number>`count(*)::int` })
    .from(statementLines)
    .where(eq(statementLines.userId, userId))
    .groupBy(statementLines.statementId);
  return rows.map((s) => ({ ...s, open: counts.find((c) => c.statementId === s.id)?.open ?? 0, lines: lineCounts.find((c) => c.statementId === s.id)?.n ?? 0 }));
}

export async function statementView(db: DB, userId: string, statementId: string) {
  const [s] = await db.select().from(statements).where(and(eq(statements.id, statementId), eq(statements.userId, userId)));
  if (!s) return null;
  const lines = await db.select().from(statementLines).where(eq(statementLines.statementId, s.id)).orderBy(asc(statementLines.lineNo));
  const ms = await db.select().from(reconciliationMatches).where(eq(reconciliationMatches.statementId, s.id));
  const cs = await db.select().from(reconciliationConflicts).where(eq(reconciliationConflicts.statementId, s.id)).orderBy(asc(reconciliationConflicts.createdAt));
  const { settings } = await context(db, userId);
  const tol = settings.tolerances?.dateDays ?? 1;
  const from = s.periodStart ?? lines[0]?.date;
  const to = s.periodEnd ?? lines[lines.length - 1]?.date;
  const ids = new Set([...ms.map((m) => m.transactionId), ...cs.flatMap((c) => c.transactionIds)]);
  const ledger =
    from && to
      ? await db
          .select()
          .from(transactions)
          .where(
            and(
              eq(transactions.userId, userId),
              eq(transactions.accountId, s.accountId),
              sql`(${transactions.txnDate} between ${shiftDate(from, -tol)} and ${shiftDate(to, tol)} ${ids.size ? sql`or ${inArray(transactions.id, [...ids])}` : sql``})`,
            ),
          )
          .orderBy(asc(transactions.occurredAt))
      : [];
  return { statement: s, lines, matches: ms, conflicts: cs, ledger };
}

/** Same-direction, same-amount entries near a line, for "Link to an existing entry". */
export async function linkCandidatesForLine(db: DB, userId: string, lineId: string) {
  const [l] = await db.select().from(statementLines).where(and(eq(statementLines.id, lineId), eq(statementLines.userId, userId)));
  if (!l) return [];
  const taken = db.select({ id: reconciliationMatches.transactionId }).from(reconciliationMatches).where(eq(reconciliationMatches.userId, userId));
  const rows = await db
    .select()
    .from(transactions)
    .where(
      and(
        eq(transactions.userId, userId),
        isNull(transactions.deletedAt),
        eq(transactions.direction, dirOf(l)),
        eq(transactions.amountMinor, amtOf(l)),
        sql`${transactions.txnDate} between ${shiftDate(l.date, -10)} and ${shiftDate(l.date, 10)}`,
        notInArray(transactions.id, taken),
      ),
    );
  return rows.sort((a, b) => Math.abs(dayDiff(a.txnDate, l.date)) - Math.abs(dayDiff(b.txnDate, l.date)));
}

export type { RLine };
