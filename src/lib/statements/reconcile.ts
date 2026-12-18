/**
 * Reconciliation engine (spec 6.2, 6.3). Pure: statement lines + ledger transactions in, matches
 * and conflicts out. Nothing here changes the ledger; the owner decides every conflict.
 */
import { normalizeCounterparty } from "@/lib/ingest/text";

export type ConflictType =
  | "MISSING_IN_APP"
  | "MISSING_IN_STATEMENT"
  | "AMOUNT_MISMATCH"
  | "DATE_MISMATCH"
  | "DUPLICATE_IN_APP"
  | "DUPLICATE_IN_STATEMENT"
  | "AMBIGUOUS_MATCH"
  | "REVERSAL_PAIR"
  | "UNLOGGED_CASH_WITHDRAWAL"
  | "DIRECTION_MISMATCH"
  | "BALANCE_MISMATCH";

export type RLine = {
  id: string;
  lineNo: number;
  date: string;
  debitMinor: number | null;
  creditMinor: number | null;
  ref: string | null;
  parsedName: string | null;
  narration: string | null;
  channel: string | null;
  hint?: string | null;
};

export type RTxn = {
  id: string;
  direction: "debit" | "credit";
  amountMinor: number;
  txnDate: string;
  occurredAt: Date;
  upiRef: string | null;
  counterpartyRaw: string | null;
  transferGroupId: string | null;
  channel: string | null;
};

export type Tolerances = { dateDays: number; nameSimilarity: number };

export type RMatch = { lineId: string; txnId: string; pass: 1 | 2 | 3; confidence: number };
export type RConflict = { type: ConflictType; lineIds: string[]; txnIds: string[]; details: Record<string, unknown> };

export const dirOf = (l: Pick<RLine, "debitMinor">): "debit" | "credit" => (l.debitMinor ? "debit" : "credit");
export const amtOf = (l: Pick<RLine, "debitMinor" | "creditMinor">): number => l.debitMinor ?? l.creditMinor ?? 0;

export function dayDiff(a: string, b: string): number {
  return Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000);
}

/** Name similarity in [0,1]: containment counts as 1, otherwise Dice over letter bigrams. */
export function nameSimilarity(a: string | null, b: string | null): number | null {
  const na = a ? normalizeCounterparty(a).replace(/[^A-Z0-9]/g, "") : "";
  const nb = b ? normalizeCounterparty(b).replace(/[^A-Z0-9]/g, "") : "";
  if (na.length < 3 || nb.length < 3) return null;
  if (na.includes(nb) || nb.includes(na)) return 1;
  const grams = (s: string) => {
    const m = new Map<string, number>();
    for (let i = 0; i < s.length - 1; i++) m.set(s.slice(i, i + 2), (m.get(s.slice(i, i + 2)) ?? 0) + 1);
    return m;
  };
  const ga = grams(na);
  const gb = grams(nb);
  let common = 0;
  for (const [g, n] of ga) common += Math.min(n, gb.get(g) ?? 0);
  return (2 * common) / (na.length - 1 + nb.length - 1);
}

const REVERSAL = /\b(REV|REVERSAL|REVERSED|RETURN|RET|RFND|REFUND|FAILED|FAIL)\b/i;
const ATM = /\b(ATM|ATW|NWD|CASH WDL)\b/i;

export function reconcile(
  lines: RLine[],
  txns: RTxn[],
  tol: Tolerances,
  opts: { periodStart: string; periodEnd: string; balanceBreakAt?: number | null } = { periodStart: "0000-01-01", periodEnd: "9999-12-31" },
): { matches: RMatch[]; conflicts: RConflict[] } {
  const matches: RMatch[] = [];
  const conflicts: RConflict[] = [];
  const usedLine = new Set<string>();
  const usedTxn = new Set<string>();
  const byLine = new Map<string, string>(); // lineId → txnId
  const sortedTxns = [...txns].sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());

  const match = (l: RLine, t: RTxn, pass: 1 | 2 | 3, confidence: number) => {
    matches.push({ lineId: l.id, txnId: t.id, pass, confidence });
    usedLine.add(l.id);
    usedTxn.add(t.id);
    byLine.set(l.id, t.id);
  };

  // Pass 1: same reference and direction.
  for (const l of lines) {
    if (!l.ref) continue;
    const same = sortedTxns.filter((t) => !usedTxn.has(t.id) && t.upiRef === l.ref && t.direction === dirOf(l));
    if (same.length === 0) continue;
    // Prefer the one with the right amount, then the closest date.
    same.sort((a, b) => Number(a.amountMinor !== amtOf(l)) - Number(b.amountMinor !== amtOf(l)) || Math.abs(dayDiff(a.txnDate, l.date)) - Math.abs(dayDiff(b.txnDate, l.date)));
    const t = same[0];
    match(l, t, 1, 1);
    if (t.amountMinor !== amtOf(l)) conflicts.push({ type: "AMOUNT_MISMATCH", lineIds: [l.id], txnIds: [t.id], details: { statementMinor: amtOf(l), ledgerMinor: t.amountMinor } });
    if (Math.abs(dayDiff(t.txnDate, l.date)) > tol.dateDays) conflicts.push({ type: "DATE_MISMATCH", lineIds: [l.id], txnIds: [t.id], details: { statementDate: l.date, ledgerDate: t.txnDate } });
    const extra = same.slice(1).filter((x) => x.amountMinor === amtOf(l));
    if (extra.length) {
      for (const x of extra) usedTxn.add(x.id);
      conflicts.push({ type: "DUPLICATE_IN_APP", lineIds: [l.id], txnIds: [t.id, ...extra.map((x) => x.id)], details: {} });
    }
  }
  // Same reference, opposite direction.
  for (const l of lines) {
    if (usedLine.has(l.id) || !l.ref) continue;
    const opp = sortedTxns.find((t) => !usedTxn.has(t.id) && t.upiRef === l.ref && t.direction !== dirOf(l));
    if (!opp) continue;
    usedLine.add(l.id);
    usedTxn.add(opp.id);
    conflicts.push({ type: "DIRECTION_MISMATCH", lineIds: [l.id], txnIds: [opp.id], details: { statementDirection: dirOf(l), ledgerDirection: opp.direction } });
  }

  // Passes 2 and 3: exact amount, same direction, date within tolerance, then names.
  const candidates = (l: RLine) =>
    sortedTxns.filter(
      (t) => !usedTxn.has(t.id) && t.direction === dirOf(l) && t.amountMinor === amtOf(l) && Math.abs(dayDiff(t.txnDate, l.date)) <= tol.dateDays && (!l.ref || !t.upiRef || l.ref === t.upiRef),
    );
  const named: { l: RLine; c: { t: RTxn; sim: number }[] }[] = [];
  const unnamed: { l: RLine; c: RTxn[] }[] = [];
  for (const l of lines) {
    if (usedLine.has(l.id)) continue;
    const cs = candidates(l);
    if (!cs.length) continue;
    const scored = cs.map((t) => ({ t, sim: nameSimilarity(l.parsedName, t.counterpartyRaw) }));
    const good = scored.filter((s): s is { t: RTxn; sim: number } => s.sim !== null && s.sim >= tol.nameSimilarity);
    if (good.length) named.push({ l, c: good.sort((a, b) => b.sim - a.sim) });
    else {
      const noName = scored.filter((s) => s.sim === null).map((s) => s.t);
      if (noName.length) unnamed.push({ l, c: noName });
    }
  }
  for (const { l, c } of named) {
    const live = c.filter((x) => !usedTxn.has(x.t.id));
    if (!live.length) continue;
    const top = live.filter((x) => x.sim >= live[0].sim - 0.05);
    const sameDay = top.filter((x) => x.t.txnDate === l.date);
    const pick = top.length === 1 ? top[0] : sameDay.length === 1 ? sameDay[0] : null;
    if (pick) match(l, pick.t, 2, Math.min(0.95, 0.6 + pick.sim * 0.35));
    else {
      usedLine.add(l.id);
      conflicts.push({ type: "AMBIGUOUS_MATCH", lineIds: [l.id], txnIds: top.map((x) => x.t.id), details: { pass: 2 } });
    }
  }
  for (const { l, c } of unnamed) {
    if (usedLine.has(l.id)) continue;
    const live = c.filter((t) => !usedTxn.has(t.id));
    if (!live.length) continue;
    const sameDay = live.filter((t) => t.txnDate === l.date);
    const pick = live.length === 1 ? live[0] : sameDay.length === 1 ? sameDay[0] : null;
    if (pick) match(l, pick, 3, 0.5);
    else {
      usedLine.add(l.id);
      conflicts.push({ type: "AMBIGUOUS_MATCH", lineIds: [l.id], txnIds: live.map((t) => t.id), details: { pass: 3 } });
    }
  }
  // Ambiguous candidates stay available to the owner but are not reported as missing.
  for (const c of conflicts) if (c.type === "AMBIGUOUS_MATCH") for (const id of c.txnIds) usedTxn.add(id);

  // Reversal pairs: a credit that undoes an earlier debit of the same amount.
  for (const cr of lines) {
    if (usedLine.has(cr.id) || dirOf(cr) !== "credit") continue;
    const dr = lines.find(
      (d) =>
        d.id !== cr.id &&
        dirOf(d) === "debit" &&
        amtOf(d) === amtOf(cr) &&
        dayDiff(cr.date, d.date) >= 0 &&
        dayDiff(cr.date, d.date) <= 7 &&
        ((d.ref && d.ref === cr.ref) || REVERSAL.test(cr.narration ?? "")) &&
        !conflicts.some((c) => c.type === "REVERSAL_PAIR" && c.lineIds.includes(d.id)),
    );
    if (!dr) continue;
    usedLine.add(cr.id);
    const drTxn = byLine.get(dr.id);
    if (!drTxn) usedLine.add(dr.id);
    conflicts.push({ type: "REVERSAL_PAIR", lineIds: [dr.id, cr.id], txnIds: drTxn ? [drTxn] : [], details: { amountMinor: amtOf(cr) } });
  }

  // Identical statement lines where only one found a ledger entry.
  const key = (l: RLine) => `${l.date}|${dirOf(l)}|${amtOf(l)}|${l.ref ?? ""}|${l.narration ?? ""}`;
  const groups = new Map<string, RLine[]>();
  for (const l of lines) groups.set(key(l), [...(groups.get(key(l)) ?? []), l]);
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    const left = g.filter((l) => !usedLine.has(l.id));
    if (!left.length) continue;
    for (const l of left) usedLine.add(l.id);
    conflicts.push({ type: "DUPLICATE_IN_STATEMENT", lineIds: [g.find((l) => !left.includes(l))?.id ?? g[0].id, ...left.map((l) => l.id)].filter((v, i, a) => a.indexOf(v) === i), txnIds: [], details: {} });
  }

  // Cash withdrawals: unmatched, or matched to a bank debit with no Cash Wallet side.
  for (const l of lines) {
    if (dirOf(l) !== "debit" || !(l.hint === "atm" || ATM.test(`${l.channel ?? ""} ${l.narration ?? ""}`))) continue;
    const tId = byLine.get(l.id);
    if (tId) {
      const t = txns.find((x) => x.id === tId)!;
      if (!t.transferGroupId) conflicts.push({ type: "UNLOGGED_CASH_WITHDRAWAL", lineIds: [l.id], txnIds: [t.id], details: { amountMinor: amtOf(l) } });
    } else if (!usedLine.has(l.id)) {
      usedLine.add(l.id);
      conflicts.push({ type: "UNLOGGED_CASH_WITHDRAWAL", lineIds: [l.id], txnIds: [], details: { amountMinor: amtOf(l) } });
    }
  }

  for (const l of lines) {
    if (usedLine.has(l.id)) continue;
    conflicts.push({ type: "MISSING_IN_APP", lineIds: [l.id], txnIds: [], details: { hint: l.hint ?? null } });
  }
  for (const t of sortedTxns) {
    if (usedTxn.has(t.id) || t.txnDate < opts.periodStart || t.txnDate > opts.periodEnd) continue;
    conflicts.push({ type: "MISSING_IN_STATEMENT", lineIds: [], txnIds: [t.id], details: {} });
  }
  if (opts.balanceBreakAt) {
    const l = lines.find((x) => x.lineNo === opts.balanceBreakAt);
    conflicts.push({ type: "BALANCE_MISMATCH", lineIds: l ? [l.id] : [], txnIds: [], details: { lineNo: opts.balanceBreakAt } });
  }
  return { matches, conflicts };
}

/** What each conflict type offers, in order; the first is the recommended action. */
export const ACTIONS: Record<ConflictType, { id: string; label: string }[]> = {
  MISSING_IN_APP: [
    { id: "create", label: "Add to ledger" },
    { id: "link", label: "Link to an existing entry" },
    { id: "ignore", label: "Ignore" },
  ],
  MISSING_IN_STATEMENT: [
    { id: "keep", label: "Keep (check next statement)" },
    { id: "void", label: "Mark failed" },
    { id: "delete", label: "Delete as duplicate" },
  ],
  AMOUNT_MISMATCH: [
    { id: "use_statement", label: "Use statement amount" },
    { id: "keep", label: "Keep ledger amount" },
  ],
  DATE_MISMATCH: [
    { id: "use_statement", label: "Use statement date" },
    { id: "keep", label: "Keep" },
    { id: "rematch", label: "Not the same payment" },
  ],
  DUPLICATE_IN_APP: [
    { id: "merge", label: "Merge into one" },
    { id: "keep_both", label: "Keep both" },
    { id: "delete_extra", label: "Delete the extra" },
  ],
  DUPLICATE_IN_STATEMENT: [
    { id: "both_real", label: "Both are real payments" },
    { id: "bank_duplicate", label: "Bank duplicate" },
  ],
  AMBIGUOUS_MATCH: [{ id: "pick", label: "This one" }],
  REVERSAL_PAIR: [
    { id: "confirm", label: "Confirm reversal (net zero)" },
    { id: "separate", label: "Treat as separate" },
    { id: "dismiss", label: "Dismiss" },
  ],
  UNLOGGED_CASH_WITHDRAWAL: [
    { id: "transfer", label: "Move to cash wallet" },
    { id: "expense", label: "Treat as spending" },
    { id: "ignore", label: "Ignore" },
  ],
  DIRECTION_MISMATCH: [
    { id: "fix", label: "Fix direction" },
    { id: "reversal", label: "Treat as reversal" },
  ],
  BALANCE_MISMATCH: [{ id: "accept", label: "Accept with a note" }],
};

export const CONFLICT_LABEL: Record<ConflictType, string> = {
  MISSING_IN_APP: "In the statement, not in the app",
  MISSING_IN_STATEMENT: "In the app, not in the statement",
  AMOUNT_MISMATCH: "Amounts differ",
  DATE_MISMATCH: "Dates differ",
  DUPLICATE_IN_APP: "Logged twice in the app",
  DUPLICATE_IN_STATEMENT: "Same line twice in the statement",
  AMBIGUOUS_MATCH: "More than one possible match",
  REVERSAL_PAIR: "Payment and its reversal",
  UNLOGGED_CASH_WITHDRAWAL: "Cash withdrawal not in the cash wallet",
  DIRECTION_MISMATCH: "Money in vs money out",
  BALANCE_MISMATCH: "Running balance doesn't add up",
};
