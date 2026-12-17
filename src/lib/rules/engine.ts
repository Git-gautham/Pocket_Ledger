import type { RuleActions, RuleCondition } from "@/db/schema";
import { normalizeCounterparty } from "@/lib/ingest/text";

/** The facts a rule can look at (spec FR-RUL-2). */
export type TxnFacts = {
  direction: "debit" | "credit";
  amountMinor: number;
  counterpartyName: string | null;
  counterpartyVpa: string | null;
  text: string | null;
  accountId: string;
  channel: string | null;
  occurredAt: Date;
  txnDate: string;
};

export type RuleLike = {
  id: string;
  name: string;
  priority: number;
  enabled: boolean;
  matchMode: "ALL" | "ANY";
  conditions: RuleCondition[];
  actions: RuleActions;
  createdAt: Date;
};

/** Specificity weights (FR-RUL-4): amount equals 3, name/vpa equals 3, between 2, everything else 1. */
export function conditionWeight(c: RuleCondition): number {
  if (c.op === "equals" && (c.field === "amount" || c.field === "name" || c.field === "vpa")) return 3;
  if (c.op === "between") return 2;
  return 1;
}

export function specificityScore(conditions: RuleCondition[]): number {
  return conditions.reduce((s, c) => s + conditionWeight(c), 0);
}

function istParts(d: Date) {
  const shifted = new Date(d.getTime() + 330 * 60_000);
  return {
    weekday: shifted.getUTCDay(), // 0 = Sunday
    minutes: shifted.getUTCHours() * 60 + shifted.getUTCMinutes(),
  };
}

function textOp(actual: string | null, c: RuleCondition): boolean {
  if (actual == null) return false;
  const v = String(c.value);
  switch (c.op) {
    case "equals":
      return normalizeCounterparty(actual) === normalizeCounterparty(v);
    case "contains":
      return normalizeCounterparty(actual).includes(normalizeCounterparty(v));
    case "regex":
      try {
        return new RegExp(v, "i").test(actual);
      } catch {
        return false;
      }
    default:
      return false;
  }
}

function numOp(actual: number, c: RuleCondition): boolean {
  const v = Number(c.value);
  switch (c.op) {
    case "equals":
      return actual === v;
    case "between":
      return actual >= v && actual <= Number(c.value2);
    case "gte":
      return actual >= v;
    case "lte":
      return actual <= v;
    default:
      return false;
  }
}

/** Amount values in conditions are stored in paise. Time of day is minutes since IST midnight. */
export function conditionMatches(c: RuleCondition, f: TxnFacts): boolean {
  switch (c.field) {
    case "direction":
      return f.direction === String(c.value).toLowerCase();
    case "amount":
      return numOp(f.amountMinor, c);
    case "name":
      return textOp(f.counterpartyName, c);
    case "vpa":
      return textOp(f.counterpartyVpa, c);
    case "text":
      return textOp(f.text, c);
    case "account":
      return f.accountId === String(c.value);
    case "channel":
      return c.op === "equals" ? (f.channel ?? "").toUpperCase() === String(c.value).toUpperCase() : textOp(f.channel, c);
    case "day_of_month":
      return numOp(Number(f.txnDate.slice(8, 10)), c);
    case "weekday":
      return numOp(istParts(f.occurredAt).weekday, c);
    case "time_of_day":
      return numOp(istParts(f.occurredAt).minutes, c);
    default:
      return false;
  }
}

export function ruleMatches(r: RuleLike, f: TxnFacts): boolean {
  if (!r.enabled || r.conditions.length === 0) return false;
  return r.matchMode === "ANY" ? r.conditions.some((c) => conditionMatches(c, f)) : r.conditions.every((c) => conditionMatches(c, f));
}

/** Deterministic ordering: specificity desc → priority asc (drag order) → created asc. */
export function orderRules<T extends RuleLike>(rs: T[]): T[] {
  return [...rs].sort(
    (a, b) =>
      specificityScore(b.conditions) - specificityScore(a.conditions) ||
      a.priority - b.priority ||
      a.createdAt.getTime() - b.createdAt.getTime(),
  );
}

export type RuleOutcome = {
  winner: RuleLike | null;
  matched: RuleLike[];
  categoryId: string | null;
  tags: string[];
  reimbursablePersonId: string | null;
  counterpartyDisplayName: string | null;
  markTransfer: boolean;
};

/** FR-RUL-4: the top rule sets the category (and its other actions); the rest only add tags. */
export function evaluateRules(rs: RuleLike[], f: TxnFacts): RuleOutcome {
  const matched = orderRules(rs.filter((r) => ruleMatches(r, f)));
  const winner = matched.find((r) => r.actions.categoryId || r.actions.markTransfer) ?? matched[0] ?? null;
  const tags = new Set<string>();
  for (const r of matched) for (const t of r.actions.addTags ?? []) tags.add(t);
  return {
    winner,
    matched,
    categoryId: winner?.actions.categoryId ?? null,
    tags: [...tags],
    reimbursablePersonId: winner?.actions.reimbursablePersonId ?? null,
    counterpartyDisplayName: winner?.actions.counterpartyDisplayName ?? null,
    markTransfer: Boolean(winner?.actions.markTransfer),
  };
}

/**
 * FR-RUL-8: a rule is shadowed when another enabled rule always wins over it. We flag the
 * cheap, certain cases: no conditions, an invalid regex, or an identical condition set that
 * outranks it.
 */
export function shadowWarnings(rs: RuleLike[]): Map<string, string> {
  const out = new Map<string, string>();
  const ordered = orderRules(rs.filter((r) => r.enabled));
  const seen = new Map<string, RuleLike>();
  for (const r of ordered) {
    if (r.conditions.length === 0) {
      out.set(r.id, "Has no conditions, so it never matches.");
      continue;
    }
    const bad = r.conditions.find((c) => {
      if (c.op !== "regex") return false;
      try {
        new RegExp(String(c.value));
        return false;
      } catch {
        return true;
      }
    });
    if (bad) {
      out.set(r.id, `Invalid regex "${bad.value}", so it never matches.`);
      continue;
    }
    const key = r.matchMode + JSON.stringify([...r.conditions].map((c) => JSON.stringify(c)).sort());
    const prev = seen.get(key);
    if (prev && r.actions.categoryId) out.set(r.id, `Same conditions as "${prev.name}", which always wins.`);
    else seen.set(key, r);
  }
  return out;
}
