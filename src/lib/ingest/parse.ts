import { parseDdMmYy, istDateOf, istMidnight } from "@/lib/dates";
import { parseRupeesToPaise } from "@/lib/money";
import { cleanForStorage } from "./text";

export type TemplateLike = {
  id?: string;
  name: string;
  subjectPattern: string;
  bodyPattern: string;
  channelHint: string | null;
  isActive?: boolean;
};

export type ParsedTransaction = {
  direction: "debit" | "credit";
  amountMinor: number;
  txnDate: string;
  occurredAt: Date;
  timeEstimated: boolean;
  channel: string;
  counterpartyRaw: string | null;
  upiRef: string | null;
  accountLast3: string;
  balanceAfterMinor: number | null;
  templateId: string | null;
  templateName: string;
  matchedSpan: string;
};

export type ParseResult =
  | { ok: true; txn: ParsedTransaction; cleaned: string }
  | { ok: false; error: string; cleaned: string };

function subjectMatches(t: TemplateLike, subject: string | null | undefined): boolean {
  if (!subject) return true; // test console may omit the subject
  const s = subject.toLowerCase();
  const p = t.subjectPattern.toLowerCase();
  if (s.includes(p)) return true;
  try {
    return new RegExp(t.subjectPattern, "i").test(subject);
  } catch {
    return false;
  }
}

/**
 * Pick a template by subject + body (spec 4.3) and extract a ParsedTransaction.
 * `body` must already be normalized (normalizeBody).
 */
export function parseAlert(
  body: string,
  subject: string | null | undefined,
  templates: TemplateLike[],
  sentAt: Date | null,
): ParseResult {
  const active = templates.filter((t) => t.isActive !== false);
  const ordered = [...active.filter((t) => subjectMatches(t, subject)), ...active.filter((t) => !subjectMatches(t, subject))];
  for (const t of ordered) {
    let re: RegExp;
    try {
      re = new RegExp(t.bodyPattern, "i");
    } catch {
      continue;
    }
    const m = re.exec(body);
    if (!m?.groups) continue;
    const g = m.groups;
    try {
      const direction = /^debit/i.test(g.dir) ? "debit" : /^credit/i.test(g.dir) ? "credit" : null;
      if (!direction) throw new Error("direction");
      const amountMinor = parseRupeesToPaise(g.amount);
      if (amountMinor <= 0) throw new Error("amount must be positive");
      const txnDate = parseDdMmYy(g.date);
      const channel = (g.channel ?? t.channelHint ?? "OTHER").trim().toUpperCase();
      const party = g.party?.trim() || null;
      const upiRef = g.ref ?? null;
      const accountLast3 = (g.acct ?? "").replace(/\D/g, "").slice(-3);
      if (accountLast3.length !== 3) throw new Error("account digits");
      const balanceAfterMinor = g.bal ? parseRupeesToPaise(g.bal) : null;

      let occurredAt: Date;
      let timeEstimated: boolean;
      if (sentAt && istDateOf(sentAt) === txnDate) {
        occurredAt = sentAt;
        timeEstimated = false;
      } else {
        occurredAt = istMidnight(txnDate);
        timeEstimated = true;
      }
      const txn: ParsedTransaction = {
        direction,
        amountMinor,
        txnDate,
        occurredAt,
        timeEstimated,
        channel,
        counterpartyRaw: party,
        upiRef,
        accountLast3,
        balanceAfterMinor,
        templateId: t.id ?? null,
        templateName: t.name,
        matchedSpan: m[0],
      };
      return { ok: true, txn, cleaned: cleanForStorage(body, m[0]) };
    } catch (e) {
      return {
        ok: false,
        error: `Template "${t.name}" matched but validation failed: ${(e as Error).message}`,
        cleaned: cleanForStorage(body),
      };
    }
  }
  return { ok: false, error: "No template matched", cleaned: cleanForStorage(body) };
}
