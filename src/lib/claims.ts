import { and, asc, desc, eq, gte, inArray, isNull, lte, sql, type SQL } from "drizzle-orm";
import type { DB } from "@/db";
import {
  auditLog,
  categories,
  claimItems,
  claimSettlements,
  claims,
  friendRepaymentLinks,
  people,
  transactions,
  transactionSplits,
  type Transaction,
} from "@/db/schema";
import { SYSTEM } from "@/db/seed";
import { normalizeCounterparty } from "@/lib/ingest/text";
import { formatPaise } from "@/lib/money";
import { formatDate } from "@/lib/dates";

/*
 * Spec 5.7. Reimbursable expenses become claim items against a person; a credit from that person
 * settles them (oldest first or chosen), with any excess kept as an unallocated settlement row.
 * Friend repayments and refunds link a credit to an expense and reduce its net cost.
 * Settlement credits sit in transfer-type system categories, so they are never income.
 */

export class ClaimError extends Error {}

const rupees = (minor: number) => formatPaise(minor).replace(/\.00$/, "");

async function audit(db: DB, userId: string, entityId: string, action: string, after: unknown) {
  await db.insert(auditLog).values({ userId, entity: "transaction", entityId, action, before: null, after: after as object, actor: "user" });
}

async function systemCategory(db: DB, userId: string, name: string) {
  const [c] = await db.select({ id: categories.id }).from(categories).where(and(eq(categories.userId, userId), eq(categories.name, name)));
  return c?.id ?? null;
}

async function ownTxn(db: DB, userId: string, id: string): Promise<Transaction> {
  const [t] = await db.select().from(transactions).where(and(eq(transactions.id, id), eq(transactions.userId, userId), isNull(transactions.deletedAt)));
  if (!t) throw new ClaimError("Transaction not found");
  return t;
}

/* ── People and claims ────────────────────────────────────────────────── */

export async function listPeople(db: DB, userId: string) {
  const rows = await db.select().from(people).where(eq(people.userId, userId)).orderBy(asc(people.createdAt));
  if (rows.length) return rows;
  const [mom] = await db.insert(people).values({ userId, name: "Mom" }).returning();
  return [mom];
}

async function claimFor(db: DB, userId: string, personId: string) {
  const [person] = await db.select().from(people).where(and(eq(people.id, personId), eq(people.userId, userId)));
  if (!person) throw new ClaimError("Person not found");
  const [existing] = await db.select().from(claims).where(and(eq(claims.userId, userId), eq(claims.personId, personId)));
  if (existing) return existing;
  const [created] = await db.insert(claims).values({ userId, personId }).returning();
  return created;
}

/** Already claimed or linked away; what's left of an expense to claim or link. */
async function expenseRemaining(db: DB, userId: string, expenseId: string, ignoreItemIds: string[] = []) {
  const t = await ownTxn(db, userId, expenseId);
  const [l] = await db
    .select({ total: sql<string>`coalesce(sum(${friendRepaymentLinks.amountMinor}), 0)` })
    .from(friendRepaymentLinks)
    .where(and(eq(friendRepaymentLinks.userId, userId), eq(friendRepaymentLinks.expenseTransactionId, expenseId)));
  const items = await db.select().from(claimItems).where(and(eq(claimItems.userId, userId), eq(claimItems.transactionId, expenseId)));
  const claimed = items.filter((i) => !ignoreItemIds.includes(i.id)).reduce((s, i) => s + (i.writtenOffAt ? i.settledMinor : i.amountMinor), 0);
  return { txn: t, remaining: t.amountMinor - Number(l.total) - claimed };
}

/** Claim items on one expense, with whose they are. An expense can be shared by several people. */
async function itemsOn(db: DB, userId: string, txnId: string) {
  return db
    .select({ item: claimItems, personId: claims.personId, person: people.name })
    .from(claimItems)
    .innerJoin(claims, eq(claims.id, claimItems.claimId))
    .innerJoin(people, eq(people.id, claims.personId))
    .where(and(eq(claimItems.userId, userId), eq(claimItems.transactionId, txnId)))
    .orderBy(asc(claimItems.createdAt), asc(people.name));
}

/** FR-REI-1. Amount defaults to whatever of the expense isn't already linked or claimed. */
export async function markReimbursable(db: DB, userId: string, txnId: string, personId: string, amountMinor?: number) {
  const existing = (await itemsOn(db, userId, txnId)).find((r) => r.personId === personId)?.item;
  const { txn, remaining } = await expenseRemaining(db, userId, txnId, existing ? [existing.id] : []);
  if (txn.direction !== "debit") throw new ClaimError("Only money you spent can be claimed back");
  const amount = amountMinor ?? remaining;
  if (amount <= 0 || amount > remaining) throw new ClaimError(`You can claim up to ${rupees(remaining)} of this`);
  const claim = await claimFor(db, userId, personId);
  if (existing) {
    if (existing.settledMinor > amount) throw new ClaimError(`${rupees(existing.settledMinor)} of this is already paid back`);
    await db.update(claimItems).set({ amountMinor: amount, writtenOffAt: null, updatedAt: new Date() }).where(eq(claimItems.id, existing.id));
  } else {
    await db.insert(claimItems).values({ userId, claimId: claim.id, transactionId: txnId, amountMinor: amount });
  }
  await audit(db, userId, txnId, "marked_reimbursable", { personId, amountMinor: amount });
}

/** Takes the expense off everyone's claims (or only one person's). Paid-back shares stay. */
export async function unmarkReimbursable(db: DB, userId: string, txnId: string, personId?: string) {
  const rows = (await itemsOn(db, userId, txnId)).filter((r) => !personId || r.personId === personId);
  if (rows.length === 0) return;
  if (rows.some((r) => r.item.settledMinor > 0)) throw new ClaimError("Part of this is already paid back; undo that settlement first, or write the rest off");
  await db.delete(claimItems).where(inArray(claimItems.id, rows.map((r) => r.item.id)));
  await audit(db, userId, txnId, "unmarked_reimbursable", personId ? { personId } : null);
}

/* ── Split with friends ───────────────────────────────────────────────── */

export type Share = { personId: string; amountMinor: number };

/**
 * Sets who shared an expense and what each of them owes you. Their shares go on their claims,
 * so only your share counts as spending (net) until a share is written off. Replaces the
 * expense's current shares; a share someone already paid back can't drop below what they paid.
 */
export async function setShares(db: DB, userId: string, txnId: string, shares: Share[]) {
  const clean = shares.filter((s) => s.amountMinor > 0);
  if (new Set(clean.map((s) => s.personId)).size !== clean.length) throw new ClaimError("Each person can appear only once");
  const ppl = await listPeople(db, userId);
  for (const s of clean) if (!ppl.some((p) => p.id === s.personId)) throw new ClaimError("Person not found");
  const current = await itemsOn(db, userId, txnId);
  const { txn, remaining } = await expenseRemaining(db, userId, txnId, current.map((r) => r.item.id));
  if (txn.direction !== "debit") throw new ClaimError("Only money you spent can be split");
  const total = clean.reduce((s, x) => s + x.amountMinor, 0);
  if (total > remaining) throw new ClaimError(`Friends' shares add up to ${rupees(total)}, but only ${rupees(remaining)} of this is left to share`);
  for (const r of current) {
    const next = clean.find((s) => s.personId === r.personId);
    if (r.item.settledMinor > (next?.amountMinor ?? 0)) throw new ClaimError(`${r.person} already paid back ${rupees(r.item.settledMinor)} of this`);
  }
  const claimIds = new Map<string, string>();
  for (const s of clean) claimIds.set(s.personId, (await claimFor(db, userId, s.personId)).id);
  await db.transaction(async (tx) => {
    for (const r of current) {
      const next = clean.find((s) => s.personId === r.personId);
      if (!next) await tx.delete(claimItems).where(eq(claimItems.id, r.item.id));
      else if (next.amountMinor !== r.item.amountMinor) await tx.update(claimItems).set({ amountMinor: next.amountMinor, writtenOffAt: null, updatedAt: new Date() }).where(eq(claimItems.id, r.item.id));
    }
    const fresh = clean.filter((s) => !current.some((r) => r.personId === s.personId));
    if (fresh.length) await tx.insert(claimItems).values(fresh.map((s) => ({ userId, claimId: claimIds.get(s.personId)!, transactionId: txnId, amountMinor: s.amountMinor })));
  });
  await audit(db, userId, txnId, clean.length ? "shared" : "unshared", { shares: clean });
}

/** FR-REI-7: the unpaid remainder becomes ordinary spending. */
export async function writeOffItem(db: DB, userId: string, itemId: string, undo = false) {
  const [item] = await db.select().from(claimItems).where(and(eq(claimItems.id, itemId), eq(claimItems.userId, userId)));
  if (!item) throw new ClaimError("Claim item not found");
  await db.update(claimItems).set({ writtenOffAt: undo ? null : new Date(), updatedAt: new Date() }).where(eq(claimItems.id, itemId));
  await audit(db, userId, item.transactionId, undo ? "claim_write_off_undone" : "claim_written_off", { outstandingMinor: item.amountMinor - item.settledMinor });
}

/* ── Claims page data ─────────────────────────────────────────────────── */

export type ClaimLine = {
  itemId: string;
  txnId: string;
  date: string;
  occurredAt: Date;
  title: string;
  amountMinor: number;
  settledMinor: number;
  outstandingMinor: number;
  writtenOff: boolean;
};

export type PersonClaims = {
  personId: string;
  name: string;
  claimId: string | null;
  open: ClaimLine[];
  closed: ClaimLine[];
  owedMinor: number;
  unallocatedMinor: number;
  /** Payer names/UPI IDs learned as theirs. */
  payers: string[];
};

export async function claimsOverview(db: DB, userId: string): Promise<PersonClaims[]> {
  const ps = await listPeople(db, userId);
  const cs = await db.select().from(claims).where(eq(claims.userId, userId));
  const rows = await db
    .select({ item: claimItems, txn: transactions, cat: categories.name })
    .from(claimItems)
    .innerJoin(transactions, eq(transactions.id, claimItems.transactionId))
    .leftJoin(categories, eq(categories.id, transactions.categoryId))
    .where(and(eq(claimItems.userId, userId), isNull(transactions.deletedAt)))
    .orderBy(asc(transactions.occurredAt));
  const excess = await db
    .select({ claimId: claimSettlements.claimId, total: sql<string>`sum(${claimSettlements.amountMinor})` })
    .from(claimSettlements)
    .innerJoin(transactions, eq(transactions.id, claimSettlements.creditTransactionId))
    .where(and(eq(claimSettlements.userId, userId), isNull(claimSettlements.claimItemId), isNull(transactions.deletedAt)))
    .groupBy(claimSettlements.claimId);
  return ps.map((p) => {
    const claim = cs.find((c) => c.personId === p.id) ?? null;
    const lines: ClaimLine[] = rows
      .filter((r) => claim && r.item.claimId === claim.id)
      .map((r) => ({
        itemId: r.item.id,
        txnId: r.txn.id,
        date: r.txn.txnDate,
        occurredAt: r.txn.occurredAt,
        title: r.txn.counterpartyRaw ?? r.txn.note ?? r.cat ?? "Expense",
        amountMinor: r.item.amountMinor,
        settledMinor: r.item.settledMinor,
        outstandingMinor: r.item.writtenOffAt ? 0 : r.item.amountMinor - r.item.settledMinor,
        writtenOff: Boolean(r.item.writtenOffAt),
      }));
    const open = lines.filter((l) => l.outstandingMinor > 0);
    return {
      personId: p.id,
      name: p.name,
      claimId: claim?.id ?? null,
      open,
      closed: lines.filter((l) => l.outstandingMinor === 0).reverse(),
      owedMinor: open.reduce((s, l) => s + l.outstandingMinor, 0),
      unallocatedMinor: Number(excess.find((e) => claim && e.claimId === claim.id)?.total ?? 0),
      payers: p.payerKeys,
    };
  });
}

/** FR-REI-4, as plain text for pasting into a chat. */
export function claimSummaryText(name: string, open: Pick<ClaimLine, "date" | "title" | "outstandingMinor" | "settledMinor">[]): string {
  const total = open.reduce((s, l) => s + l.outstandingMinor, 0);
  if (open.length === 0) return `${name} owes nothing right now.`;
  const lines = open.map((l) => `• ${formatDate(l.date)}  ${l.title}  ${rupees(l.outstandingMinor)}${l.settledMinor > 0 ? " (rest of it)" : ""}`);
  return [`${name} owes ${rupees(total)} for these items:`, ...lines, "", `Total: ${rupees(total)}`].join("\n");
}

/* ── Settlement (FR-REI-3) ────────────────────────────────────────────── */

/** Pure: spread `amount` over items oldest first. Returns allocations and what's left over. */
export function allocateOldestFirst(items: { id: string; outstandingMinor: number }[], amount: number) {
  const allocations: { itemId: string; amountMinor: number }[] = [];
  let left = amount;
  for (const it of items) {
    if (left <= 0) break;
    const take = Math.min(left, it.outstandingMinor);
    if (take > 0) {
      allocations.push({ itemId: it.id, amountMinor: take });
      left -= take;
    }
  }
  return { allocations, excessMinor: left };
}

export type CreditUse =
  | { kind: "none" }
  | { kind: "settlement"; personId: string | null; personName: string | null; allocations: { itemId: string; txnId: string; title: string; amountMinor: number }[]; excessMinor: number }
  | { kind: "links"; links: { linkId: string; expenseId: string; title: string; amountMinor: number }[]; usedMinor: number };

export async function creditUse(db: DB, userId: string, creditId: string): Promise<CreditUse> {
  const sets = await db
    .select({ s: claimSettlements, txn: transactions, personId: claims.personId, personName: people.name })
    .from(claimSettlements)
    .leftJoin(claimItems, eq(claimItems.id, claimSettlements.claimItemId))
    .leftJoin(transactions, eq(transactions.id, claimItems.transactionId))
    .leftJoin(claims, eq(claims.id, claimSettlements.claimId))
    .leftJoin(people, eq(people.id, claims.personId))
    .where(and(eq(claimSettlements.userId, userId), eq(claimSettlements.creditTransactionId, creditId)));
  if (sets.length) {
    return {
      kind: "settlement",
      personId: sets[0].personId,
      personName: sets[0].personName,
      allocations: sets
        .filter((r) => r.s.claimItemId)
        .map((r) => ({ itemId: r.s.claimItemId!, txnId: r.txn?.id ?? "", title: r.txn?.counterpartyRaw ?? r.txn?.note ?? "Expense", amountMinor: r.s.amountMinor })),
      excessMinor: sets.filter((r) => !r.s.claimItemId).reduce((s, r) => s + r.s.amountMinor, 0),
    };
  }
  const links = await db
    .select({ l: friendRepaymentLinks, txn: transactions })
    .from(friendRepaymentLinks)
    .innerJoin(transactions, eq(transactions.id, friendRepaymentLinks.expenseTransactionId))
    .where(and(eq(friendRepaymentLinks.userId, userId), eq(friendRepaymentLinks.creditTransactionId, creditId)));
  if (links.length) {
    return {
      kind: "links",
      links: links.map((r) => ({ linkId: r.l.id, expenseId: r.txn.id, title: r.txn.counterpartyRaw ?? r.txn.note ?? "Expense", amountMinor: r.l.amountMinor })),
      usedMinor: links.reduce((s, r) => s + r.l.amountMinor, 0),
    };
  }
  return { kind: "none" };
}

/**
 * Settle a person's open items with a credit. Without `manual`, oldest first. Whatever isn't
 * allocated stays as an unallocated row for that person. Runs in one DB transaction.
 */
export async function settleWithCredit(
  db: DB,
  userId: string,
  creditId: string,
  personId: string,
  manual?: { itemId: string; amountMinor: number }[],
  opts: { auto?: boolean } = {},
) {
  const credit = await ownTxn(db, userId, creditId);
  if (credit.direction !== "credit") throw new ClaimError("Only money you received can settle a claim");
  if ((await creditUse(db, userId, creditId)).kind !== "none") throw new ClaimError("This credit is already used; undo that first");
  const claim = await claimFor(db, userId, personId);
  const overview = (await claimsOverview(db, userId)).find((p) => p.personId === personId)!;
  const outstanding = new Map(overview.open.map((l) => [l.itemId, l.outstandingMinor]));

  let allocations: { itemId: string; amountMinor: number }[];
  let excessMinor: number;
  if (manual) {
    allocations = manual.filter((a) => a.amountMinor > 0);
    for (const a of allocations) {
      const max = outstanding.get(a.itemId);
      if (max === undefined) throw new ClaimError("That item isn't open for this person");
      if (a.amountMinor > max) throw new ClaimError(`An item only has ${rupees(max)} outstanding`);
    }
    const used = allocations.reduce((s, a) => s + a.amountMinor, 0);
    if (used > credit.amountMinor) throw new ClaimError(`That's ${rupees(used)}, more than the ${rupees(credit.amountMinor)} received`);
    excessMinor = credit.amountMinor - used;
  } else {
    ({ allocations, excessMinor } = allocateOldestFirst(
      overview.open.map((l) => ({ id: l.itemId, outstandingMinor: l.outstandingMinor })),
      credit.amountMinor,
    ));
  }

  const reimbursed = await systemCategory(db, userId, SYSTEM.REIMBURSEMENT);
  await db.transaction(async (tx) => {
    for (const a of allocations) {
      await tx.insert(claimSettlements).values({ userId, claimId: claim.id, claimItemId: a.itemId, creditTransactionId: creditId, amountMinor: a.amountMinor });
      await tx
        .update(claimItems)
        .set({ settledMinor: sql`${claimItems.settledMinor} + ${a.amountMinor}`, updatedAt: new Date() })
        .where(eq(claimItems.id, a.itemId));
    }
    if (excessMinor > 0) await tx.insert(claimSettlements).values({ userId, claimId: claim.id, claimItemId: null, creditTransactionId: creditId, amountMinor: excessMinor });
    await tx
      .update(transactions)
      .set({ categoryId: reimbursed, categorySource: "manual", updatedAt: new Date() })
      .where(eq(transactions.id, creditId));
  });
  await rememberPayer(db, userId, personId, credit.counterpartyRaw);
  await audit(db, userId, creditId, "claim_settled", { personId, allocations, excessMinor, auto: opts.auto ?? false });
  return { allocations, excessMinor };
}

/* ── Recognizing a friend's payback ───────────────────────────────────── */
/*
 * No ID per friend is needed. A credit's payer (name or UPI ID from the alert) is matched to a
 * person by payer keys learned from earlier settlements, or else by name: "Arun" matches
 * "ARUN KUMAR S", and a bank-truncated "LAKSHMI NAI" matches "Lakshmi Nair".
 */

/** After you settle with someone's credit, remember that payer as theirs (and nobody else's). */
async function rememberPayer(db: DB, userId: string, personId: string, payer: string | null) {
  const key = payer ? normalizeCounterparty(payer) : "";
  if (!key) return;
  await db
    .update(people)
    .set({ payerKeys: sql`array_remove(${people.payerKeys}, ${key})`, updatedAt: new Date() })
    .where(and(eq(people.userId, userId), sql`${key} = any(${people.payerKeys})`, sql`${people.id} <> ${personId}`));
  await db
    .update(people)
    .set({ payerKeys: sql`array_append(${people.payerKeys}, ${key})`, updatedAt: new Date() })
    .where(and(eq(people.id, personId), eq(people.userId, userId), sql`not (${key} = any(${people.payerKeys}))`));
}

/** Pure: does a normalized payer key look like this person's name? */
export function nameMatchesPayer(personName: string, payerKey: string) {
  const name = normalizeCounterparty(personName);
  if (name.length < 3 || !payerKey) return false;
  if (payerKey === name || payerKey.startsWith(`${name} `)) return true;
  // Canara cuts payer names short: a long enough cut-off prefix of the full name counts.
  return payerKey.length >= 6 && name.startsWith(payerKey);
}

/** The one person a payer belongs to: learned keys first, then a name match. Null when unsure. */
export async function personForPayer(db: DB, userId: string, payer: string | null) {
  const key = payer ? normalizeCounterparty(payer) : "";
  if (!key) return null;
  const ppl = await db.select().from(people).where(eq(people.userId, userId));
  const learned = ppl.filter((p) => p.payerKeys.includes(key));
  if (learned.length) return learned.length === 1 ? learned[0] : null;
  const named = ppl.filter((p) => nameMatchesPayer(p.name, key));
  return named.length === 1 ? named[0] : null;
}

/**
 * A credit from someone who owes you: if it's exactly what one of their open shares comes to
 * (oldest first), or everything they owe, settle it as a reimbursement on its own. Only plain
 * credits (default category, not yet used) qualify, so rule-sorted money like a stipend is left alone.
 */
export async function autoSettleCredit(db: DB, userId: string, creditId: string) {
  const credit = await ownTxn(db, userId, creditId);
  if (credit.direction !== "credit" || credit.categorySource !== "default" || credit.transferGroupId) return null;
  const person = await personForPayer(db, userId, credit.counterpartyRaw);
  if (!person) return null;
  const mine = (await claimsOverview(db, userId)).find((p) => p.personId === person.id);
  if (!mine || mine.open.length === 0) return null;
  const exact = mine.open.find((l) => l.outstandingMinor === credit.amountMinor);
  const allocations = exact
    ? [{ itemId: exact.itemId, amountMinor: exact.outstandingMinor }]
    : mine.owedMinor === credit.amountMinor
      ? mine.open.map((l) => ({ itemId: l.itemId, amountMinor: l.outstandingMinor }))
      : null;
  if (!allocations) return null;
  if ((await creditUse(db, userId, creditId)).kind !== "none") return null;
  await settleWithCredit(db, userId, creditId, person.id, allocations, { auto: true });
  return { personId: person.id, personName: person.name, allocations };
}

/** Undo a settlement: the items reopen and the credit goes back to an ordinary credit. */
export async function undoSettlement(db: DB, userId: string, creditId: string) {
  const rows = await db.select().from(claimSettlements).where(and(eq(claimSettlements.userId, userId), eq(claimSettlements.creditTransactionId, creditId)));
  if (!rows.length) return;
  const fallback = await systemCategory(db, userId, SYSTEM.FAMILY_FRIENDS);
  await db.transaction(async (tx) => {
    for (const r of rows) {
      if (r.claimItemId) {
        await tx
          .update(claimItems)
          .set({ settledMinor: sql`greatest(0, ${claimItems.settledMinor} - ${r.amountMinor})`, updatedAt: new Date() })
          .where(eq(claimItems.id, r.claimItemId));
      }
    }
    await tx.delete(claimSettlements).where(and(eq(claimSettlements.userId, userId), eq(claimSettlements.creditTransactionId, creditId)));
    await tx.update(transactions).set({ categoryId: fallback, categorySource: "default", updatedAt: new Date() }).where(eq(transactions.id, creditId));
  });
  await audit(db, userId, creditId, "claim_settlement_undone", null);
}

/* ── Friend repayments and refunds (FR-REI-5, FR-REI-8) ───────────────── */

export async function linkCredit(db: DB, userId: string, creditId: string, expenseId: string, amountMinor: number | null, kind: "repayment" | "refund") {
  const credit = await ownTxn(db, userId, creditId);
  if (credit.direction !== "credit") throw new ClaimError("Only money you received can be linked to an expense");
  const use = await creditUse(db, userId, creditId);
  if (use.kind === "settlement") throw new ClaimError("This credit already settles a claim; undo that first");
  const creditLeft = credit.amountMinor - (use.kind === "links" ? use.usedMinor : 0);
  const { txn: expense, remaining } = await expenseRemaining(db, userId, expenseId);
  if (expense.direction !== "debit") throw new ClaimError("Link it to money you spent");
  if (expense.occurredAt > credit.occurredAt) throw new ClaimError("The expense has to come before the credit");
  const amount = amountMinor ?? Math.min(creditLeft, remaining);
  if (amount <= 0) throw new ClaimError(remaining <= 0 ? "That expense is already fully covered" : "Nothing left of this credit to link");
  if (amount > creditLeft) throw new ClaimError(`Only ${rupees(creditLeft)} of this credit is left to link`);
  if (amount > remaining) throw new ClaimError(`That expense only has ${rupees(remaining)} left to cover`);
  const category = await systemCategory(db, userId, kind === "refund" ? SYSTEM.REFUND : SYSTEM.FRIEND_REPAYMENT);
  await db.transaction(async (tx) => {
    await tx.insert(friendRepaymentLinks).values({ userId, expenseTransactionId: expenseId, creditTransactionId: creditId, amountMinor: amount });
    await tx.update(transactions).set({ categoryId: category, categorySource: "manual", updatedAt: new Date() }).where(eq(transactions.id, creditId));
  });
  await audit(db, userId, creditId, kind === "refund" ? "linked_refund" : "linked_repayment", { expenseId, amountMinor: amount });
  return amount;
}

export async function unlinkCredit(db: DB, userId: string, linkId: string) {
  const [link] = await db.select().from(friendRepaymentLinks).where(and(eq(friendRepaymentLinks.id, linkId), eq(friendRepaymentLinks.userId, userId)));
  if (!link) return;
  await db.delete(friendRepaymentLinks).where(eq(friendRepaymentLinks.id, linkId));
  const [still] = await db.select({ id: friendRepaymentLinks.id }).from(friendRepaymentLinks).where(eq(friendRepaymentLinks.creditTransactionId, link.creditTransactionId));
  if (!still) {
    const fallback = await systemCategory(db, userId, SYSTEM.FAMILY_FRIENDS);
    await db.update(transactions).set({ categoryId: fallback, categorySource: "default", updatedAt: new Date() }).where(eq(transactions.id, link.creditTransactionId));
  }
  await audit(db, userId, link.creditTransactionId, "unlinked", { expenseId: link.expenseTransactionId });
}

/** What an expense really cost: amount minus repayments/refunds and what someone else owes or paid. */
export async function expenseNet(db: DB, userId: string, expenseId: string) {
  const links = await db
    .select({ l: friendRepaymentLinks, credit: transactions, cat: categories.name })
    .from(friendRepaymentLinks)
    .innerJoin(transactions, eq(transactions.id, friendRepaymentLinks.creditTransactionId))
    .leftJoin(categories, eq(categories.id, transactions.categoryId))
    .where(and(eq(friendRepaymentLinks.userId, userId), eq(friendRepaymentLinks.expenseTransactionId, expenseId)))
    .orderBy(asc(transactions.occurredAt));
  const items = await itemsOn(db, userId, expenseId);
  const t = await ownTxn(db, userId, expenseId);
  const linked = links.reduce((s, r) => s + r.l.amountMinor, 0);
  const claimed = items.reduce((s, r) => s + (r.item.writtenOffAt ? r.item.settledMinor : r.item.amountMinor), 0);
  return {
    links: links.map((r) => ({ linkId: r.l.id, creditId: r.credit.id, date: r.credit.txnDate, title: r.credit.counterpartyRaw ?? "Credit", kind: r.cat === SYSTEM.REFUND ? "Refund" : "Repayment", amountMinor: r.l.amountMinor })),
    claims: items.map((r) => ({ itemId: r.item.id, personId: r.personId, person: r.person, amountMinor: r.item.amountMinor, settledMinor: r.item.settledMinor, writtenOff: Boolean(r.item.writtenOffAt) })),
    /** What you paid for yourself: the expense minus repayments, refunds and others' shares. */
    netMinor: t.amountMinor - linked - claimed,
    /** What's left that could still go on someone's claim (others' current shares included). */
    shareableMinor: t.amountMinor - linked,
  };
}

/* ── Link suggestions (5.6 "Possible refund or repayment? Link it") ───── */

const LINK_WINDOW_DAYS = 30;

/** Debits that a credit could repay or refund: same payee within 30 days first, then other recent spends. */
export async function linkCandidates(db: DB, userId: string, credit: Transaction) {
  const since = new Date(credit.occurredAt.getTime() - 60 * 86_400_000);
  const rows = await db
    .select({ t: transactions, cat: categories.name, type: categories.type })
    .from(transactions)
    .leftJoin(categories, eq(categories.id, transactions.categoryId))
    .where(
      and(
        eq(transactions.userId, userId),
        isNull(transactions.deletedAt),
        eq(transactions.direction, "debit"),
        gte(transactions.occurredAt, since),
        lte(transactions.occurredAt, credit.occurredAt),
        sql`${transactions.transferGroupId} is null`,
      ),
    )
    .orderBy(desc(transactions.occurredAt))
    .limit(150);
  const key = credit.counterpartyRaw ? normalizeCounterparty(credit.counterpartyRaw) : null;
  const windowStart = credit.occurredAt.getTime() - LINK_WINDOW_DAYS * 86_400_000;
  const same = (r: (typeof rows)[number]) =>
    key != null && r.t.counterpartyRaw != null && normalizeCounterparty(r.t.counterpartyRaw) === key && r.t.occurredAt.getTime() >= windowStart;
  return rows
    .filter((r) => r.type !== "transfer" && r.type !== "investment")
    .map((r) => ({ id: r.t.id, date: r.t.txnDate, title: r.t.counterpartyRaw ?? r.t.note ?? r.cat ?? "Expense", category: r.cat, amountMinor: r.t.amountMinor, samePayee: same(r) }))
    .sort((a, b) => Number(b.samePayee) - Number(a.samePayee))
    .slice(0, 40);
}

/**
 * SQL condition: a default-categorized credit, not yet used, whose payee had a debit in the
 * 30 days before it. Shared by the attention count, the list filter and row chips.
 */
/** SQL twin of normalizeCounterparty(). */
function payeeKey(col: SQL) {
  return sql`trim(regexp_replace(regexp_replace(upper(${col}), '[^A-Z0-9@ ]+', ' ', 'g'), '[[:space:]]+', ' ', 'g'))`;
}

export function linkableCondition() {
  return sql`(
    ${transactions.direction} = 'credit'
    and ${transactions.categorySource} = 'default'
    and ${transactions.counterpartyRaw} is not null
    and not exists (select 1 from friend_repayment_links f where f.credit_transaction_id = ${transactions.id})
    and not exists (select 1 from claim_settlements c where c.credit_transaction_id = ${transactions.id})
    and exists (
      select 1 from transactions d
      where d.user_id = ${transactions.userId}
        and d.direction = 'debit'
        and d.deleted_at is null
        and d.transfer_group_id is null
        and ${payeeKey(sql`d.counterparty_raw`)} = ${payeeKey(sql`${transactions.counterpartyRaw}`)}
        and d.occurred_at <= ${transactions.occurredAt}
        and d.occurred_at >= ${transactions.occurredAt} - interval '${sql.raw(String(LINK_WINDOW_DAYS))} days'
    )
  )`;
}

/* ── Per-row flags for transaction lists ──────────────────────────────── */

export type RowFlags = { linkable: string[]; reimbursable: Record<string, string>; split: string[]; covered: Record<string, number> };

export async function rowFlags(db: DB, userId: string, ids: string[]): Promise<RowFlags> {
  if (ids.length === 0) return { linkable: [], reimbursable: {}, split: [], covered: {} };
  const [linkable, items, splits, links] = await Promise.all([
    db.select({ id: transactions.id }).from(transactions).where(and(eq(transactions.userId, userId), inArray(transactions.id, ids), linkableCondition())),
    db
      .select({ txnId: claimItems.transactionId, name: people.name, writtenOff: claimItems.writtenOffAt, amount: claimItems.amountMinor, settled: claimItems.settledMinor })
      .from(claimItems)
      .innerJoin(claims, eq(claims.id, claimItems.claimId))
      .innerJoin(people, eq(people.id, claims.personId))
      .where(and(eq(claimItems.userId, userId), inArray(claimItems.transactionId, ids))),
    db.selectDistinct({ id: transactionSplits.transactionId }).from(transactionSplits).where(and(eq(transactionSplits.userId, userId), inArray(transactionSplits.transactionId, ids))),
    db
      .select({ id: friendRepaymentLinks.expenseTransactionId, total: sql<string>`sum(${friendRepaymentLinks.amountMinor})` })
      .from(friendRepaymentLinks)
      .where(and(eq(friendRepaymentLinks.userId, userId), inArray(friendRepaymentLinks.expenseTransactionId, ids)))
      .groupBy(friendRepaymentLinks.expenseTransactionId),
  ]);
  return {
    linkable: linkable.map((r) => r.id),
    reimbursable: claimLabels(items.filter((i) => !i.writtenOff || i.settled > 0)),
    split: splits.map((s) => s.id),
    covered: Object.fromEntries(links.map((l) => [l.id, Number(l.total)])),
  };
}

/** Row chip: "Mom", "Mom paid", or "Split · Arun, Ravi" when several people share it. */
function claimLabels(items: { txnId: string; name: string; amount: number; settled: number }[]) {
  const by = new Map<string, typeof items>();
  for (const i of items) by.set(i.txnId, [...(by.get(i.txnId) ?? []), i]);
  return Object.fromEntries(
    [...by].map(([id, is]) => {
      const paid = is.every((i) => i.settled >= i.amount);
      if (is.length === 1) return [id, paid ? `${is[0].name} paid` : is[0].name];
      return [id, `Split · ${is.map((i) => i.name).sort().join(", ")}${paid ? " · paid" : ""}`];
    }),
  );
}

/* ── Analytics adjustments (net basis) ────────────────────────────────── */

/**
 * Amounts to take off spending, by the expense's category and date: friend repayments and refunds
 * linked to it, and what someone else owes or paid for it (unless written off, which leaves only
 * the paid part off). Only expense-type (or uncategorized) debits count.
 */
export async function spendAdjustments(db: DB, userId: string, from: string, to: string) {
  const base = and(eq(transactions.userId, userId), isNull(transactions.deletedAt), sql`${transactions.status} <> 'void'`, gte(transactions.txnDate, from), lte(transactions.txnDate, to), sql`(${categories.type} = 'expense' or ${categories.type} is null)`);
  const [links, items] = await Promise.all([
    db
      .select({ categoryId: transactions.categoryId, date: transactions.txnDate, amount: sql<string>`sum(${friendRepaymentLinks.amountMinor})` })
      .from(friendRepaymentLinks)
      .innerJoin(transactions, eq(transactions.id, friendRepaymentLinks.expenseTransactionId))
      .leftJoin(categories, eq(categories.id, transactions.categoryId))
      .where(and(eq(friendRepaymentLinks.userId, userId), base, sql`exists (select 1 from transactions c where c.id = ${friendRepaymentLinks.creditTransactionId} and c.deleted_at is null)`))
      .groupBy(transactions.categoryId, transactions.txnDate),
    db
      .select({
        categoryId: transactions.categoryId,
        date: transactions.txnDate,
        amount: sql<string>`sum(case when ${claimItems.writtenOffAt} is null then ${claimItems.amountMinor} else ${claimItems.settledMinor} end)`,
      })
      .from(claimItems)
      .innerJoin(transactions, eq(transactions.id, claimItems.transactionId))
      .leftJoin(categories, eq(categories.id, transactions.categoryId))
      .where(and(eq(claimItems.userId, userId), base))
      .groupBy(transactions.categoryId, transactions.txnDate),
  ]);
  return [...links, ...items].map((r) => ({ categoryId: r.categoryId, date: r.date, amountMinor: Number(r.amount) })).filter((r) => r.amountMinor > 0);
}

/* ── Splits (FR-TXN-3) ────────────────────────────────────────────────── */

export async function saveSplits(db: DB, userId: string, txnId: string, parts: { categoryId: string; amountMinor: number; note?: string | null }[]) {
  const t = await ownTxn(db, userId, txnId);
  const cats = await db.select({ id: categories.id }).from(categories).where(eq(categories.userId, userId));
  const valid = new Set(cats.map((c) => c.id));
  const clean = parts.filter((p) => p.amountMinor > 0);
  await db.transaction(async (tx) => {
    await tx.delete(transactionSplits).where(and(eq(transactionSplits.userId, userId), eq(transactionSplits.transactionId, txnId)));
    if (clean.length === 0) return;
    if (clean.length < 2) throw new ClaimError("A split needs at least two parts");
    for (const p of clean) if (!valid.has(p.categoryId)) throw new ClaimError("Pick a category for every part");
    const sum = clean.reduce((s, p) => s + p.amountMinor, 0);
    if (sum !== t.amountMinor) throw new ClaimError(`Parts add up to ${rupees(sum)}, but the transaction is ${rupees(t.amountMinor)}`);
    await tx.insert(transactionSplits).values(clean.map((p) => ({ userId, transactionId: txnId, categoryId: p.categoryId, amountMinor: p.amountMinor, note: p.note || null })));
    // The largest part names the transaction in lists and carries any repayment or claim.
    const main = clean.reduce((a, b) => (b.amountMinor > a.amountMinor ? b : a));
    await tx.update(transactions).set({ categoryId: main.categoryId, categorySource: "manual", updatedAt: new Date() }).where(eq(transactions.id, txnId));
  });
  await audit(db, userId, txnId, clean.length ? "split" : "unsplit", { parts: clean });
}

export async function listSplits(db: DB, userId: string, txnId: string) {
  return db.select().from(transactionSplits).where(and(eq(transactionSplits.userId, userId), eq(transactionSplits.transactionId, txnId))).orderBy(desc(transactionSplits.amountMinor));
}
