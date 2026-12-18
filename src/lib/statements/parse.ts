/**
 * Statement parsing (spec 6.1). Pure: works on positioned text items extracted from the PDF in
 * the browser, so the PDF and its password never reach the server (FR-STM-2, FR-STM-8).
 *
 * A profile turns items into lines. The Canara e-passbook profile is built from a real sample:
 * a table with Date | Particulars | Deposits | Withdrawals | Balance, narration wrapped across
 * several rows above and below the date row, and each entry closed by a "Chq: <ref>" row.
 */
import { parseRupeesToPaise } from "@/lib/money";

/** One text run from the PDF: page, left x, baseline y (PDF units, y grows upwards), width. */
export type PdfItem = { p: number; x: number; y: number; w: number; s: string };

export type ParsedLine = {
  lineNo: number;
  date: string; // YYYY-MM-DD
  time: string | null; // HH:MM:SS from the narration, when present
  narration: string;
  ref: string | null;
  debitMinor: number | null;
  creditMinor: number | null;
  balanceMinor: number | null;
  parsedName: string | null;
  parsedVpa: string | null;
  channel: string | null;
  hint: "charge" | "interest" | "mandate" | "atm" | null;
};

export type Unparsed = { page: number; text: string; reason: string };

export type ParsedStatement = {
  profile: string;
  accountLast: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  openingMinor: number | null;
  closingMinor: number | null;
  lines: ParsedLine[];
  unparsed: Unparsed[];
  warnings: string[];
  /** Line number where the running balance first stops adding up, or null. */
  balanceBreakAt: number | null;
};

export interface StatementParser {
  id: string;
  name: string;
  detect(items: PdfItem[]): boolean;
  parse(items: PdfItem[]): ParsedStatement;
}

/* ── helpers ──────────────────────────────────────────────────────────── */

const MONTHS: Record<string, string> = { JAN: "01", FEB: "02", MAR: "03", APR: "04", MAY: "05", JUN: "06", JUL: "07", AUG: "08", SEP: "09", OCT: "10", NOV: "11", DEC: "12" };
const AMOUNT = /^-?[\d,]+\.\d{2}$/;
const DMY = /^(\d{2})-(\d{2})-(\d{4})$/;

function monDate(s: string): string | null {
  const m = /^(\d{2})-([A-Za-z]{3})-(\d{4})$/.exec(s);
  if (!m || !MONTHS[m[2].toUpperCase()]) return null;
  return `${m[3]}-${MONTHS[m[2].toUpperCase()]}-${m[1]}`;
}

function validDate(y: string, mo: string, d: string): string | null {
  const iso = `${y}-${mo}-${d}`;
  const t = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === iso ? iso : null;
}

type Row = { p: number; y: number; items: PdfItem[] };

/** Group items into visual rows (same page, baseline within 2pt), top to bottom, left to right. */
export function toRows(items: PdfItem[]): Row[] {
  const sorted = items.filter((i) => i.s.trim()).sort((a, b) => a.p - b.p || b.y - a.y || a.x - b.x);
  const rows: Row[] = [];
  for (const it of sorted) {
    const last = rows[rows.length - 1];
    if (last && last.p === it.p && Math.abs(last.y - it.y) <= 2) last.items.push(it);
    else rows.push({ p: it.p, y: it.y, items: [it] });
  }
  for (const r of rows) r.items.sort((a, b) => a.x - b.x);
  return rows;
}

const rowText = (r: Row) => r.items.map((i) => i.s.trim()).join(" ");

/* ── narration (FR-STM-4) ─────────────────────────────────────────────── */

export function parseNarration(n: string): Pick<ParsedLine, "parsedName" | "parsedVpa" | "channel" | "hint" | "time"> & { ref: string | null } {
  const text = n.trim();
  const tm = /(\d{2})\/(\d{2})\/(\d{4}) ?(\d{2}):(\d{2}):(\d{2})\s*$/.exec(text);
  const time = tm ? `${tm[4]}:${tm[5]}:${tm[6]}` : null;
  const up = text.toUpperCase();

  // UPI/DR/<ref>/<name>/<bank>/<vpa>/<remark>//UPI<id>/<dd/mm/yyyy hh:mm:ss>
  const upi = /^UPI\/(DR|CR)\/(\d{6,})\/([^/]*)\/([^/]*)\/([^/]*)/.exec(text);
  if (upi) {
    const name = upi[3].trim() || null;
    const vpa = upi[5].includes("@") ? upi[5].trim() : null;
    return { parsedName: name, parsedVpa: vpa, channel: "UPI", hint: null, time, ref: upi[2] };
  }
  // Bharat BillPay and other slash-separated channels: BBP/DR/<ref>/<biller>/...
  const generic = /^([A-Z]{2,6})\/(DR|CR)\/([^/]*)\/([^/]*)/.exec(up);
  let channel: string | null = generic ? generic[1] : null;
  let name: string | null = generic ? text.split("/")[3]?.trim() || null : null;
  const ref = generic && /^\d{6,}$/.test(generic[3]) ? generic[3] : null;

  if (!channel) {
    const first = /^(NEFT|IMPS|RTGS|ATM|POS|ACH|NACH|ECS|SI|CASH|INT|CHQ|CLG)\b/.exec(up);
    channel = first ? first[1] : null;
    if (channel && ["NEFT", "IMPS", "RTGS"].includes(channel)) {
      const parts = text.split(/[/-]/).map((s) => s.trim()).filter(Boolean);
      name = parts.find((s, i) => i > 1 && /[A-Za-z]{3,}/.test(s) && !/^[A-Z]{4}0/.test(s)) ?? null;
    }
  }

  let hint: ParsedLine["hint"] = null;
  if (/\b(ATM|ATW|NWD|CASH WDL)\b/.test(up)) hint = "atm";
  else if (/\b(ACH|NACH|ECS|MANDATE|AUTOPAY|STANDING)\b|\bSI-|PMSBY|PMJJBY|\bAPY\b/.test(up)) hint = "mandate";
  else if (/\bINT(EREST)?\b.*\b(PD|CR|CREDIT|PAID)\b|\bSB ?INT\b|^INT\b/.test(up)) hint = "interest";
  else if (/CHRG|CHARGE|\bFEE\b|\bGST\b|SMS ALERT|AMC|MIN BAL|PENAL/.test(up)) hint = "charge";

  return { parsedName: name, parsedVpa: null, channel, hint, time, ref };
}

/* ── Canara e-passbook profile (FR-STM-3) ─────────────────────────────── */

type Cols = { date: number; particulars: number; deposits: number; withdrawals: number; balance: number };

function headerCols(r: Row): Cols | null {
  const find = (re: RegExp) => r.items.find((i) => re.test(i.s.trim()))?.x;
  const date = find(/^(Txn )?Date$/i);
  const particulars = find(/^(Particulars|Description|Narration)$/i);
  const deposits = find(/^(Deposits?|Credits?)$/i);
  const withdrawals = find(/^(Withdrawals?|Debits?)$/i);
  const balance = find(/^Balance$/i);
  if ([date, particulars, deposits, withdrawals, balance].some((v) => v === undefined)) return null;
  return { date: date!, particulars: particulars!, deposits: deposits!, withdrawals: withdrawals!, balance: balance! };
}

export const canaraEpassbook: StatementParser = {
  id: "canara-epassbook",
  name: "Canara Bank e-passbook",
  detect(items) {
    return toRows(items).some((r) => headerCols(r) !== null);
  },
  parse(items) {
    const rows = toRows(items);
    const warnings: string[] = [];
    const unparsed: Unparsed[] = [];
    const all = rows.map(rowText).join("\n");

    const period = /period\s+(\d{2}-[A-Za-z]{3}-\d{4})\s+to\s+(\d{2}-[A-Za-z]{3}-\d{4})/i.exec(all);
    const acct = /A\/c\s+[X*]*(\d{3,6})\b/i.exec(all);

    let cols: Cols | null = null;
    let headerY = new Map<number, number>(); // page → header baseline
    for (const r of rows) {
      const c = headerCols(r);
      if (c) {
        cols ??= c;
        headerY.set(r.p, r.y);
      }
    }
    if (!cols) {
      return { profile: this.id, accountLast: acct?.[1] ?? null, periodStart: null, periodEnd: null, openingMinor: null, closingMinor: null, lines: [], unparsed: [], warnings: ["No transaction table found"], balanceBreakAt: null };
    }
    headerY = new Map(headerY);

    const amountKind = (it: PdfItem): "credit" | "debit" | "balance" => {
      const right = it.x + it.w;
      if (right < cols!.withdrawals) return "credit";
      if (right < cols!.balance) return "debit";
      return "balance";
    };
    const isAmountItem = (it: PdfItem) => AMOUNT.test(it.s.trim()) && it.x > cols!.deposits - 40;

    let opening: number | null = null;
    let closing: number | null = null;
    let ended = false;
    const lines: ParsedLine[] = [];

    type Block = { page: number; narr: string[]; date: string | null; credit: number | null; debit: number | null; balance: number | null; ref: string | null; dateRowText: string };
    let block: Block | null = null;
    const fresh = (page: number): Block => ({ page, narr: [], date: null, credit: null, debit: null, balance: null, ref: null, dateRowText: "" });

    const flush = () => {
      const b = block;
      block = null;
      if (!b) return;
      const narration = b.narr.join("").replace(/\s+/g, " ").trim();
      if (!b.date) {
        if (narration.trim()) unparsed.push({ page: b.page, text: narration.slice(0, 200), reason: "No date found for this entry" });
        return;
      }
      if ((b.credit === null) === (b.debit === null)) {
        unparsed.push({ page: b.page, text: `${b.date} ${narration}`.slice(0, 200), reason: "Couldn't tell the amount or whether it's money in or out" });
        return;
      }
      const n = parseNarration(narration);
      lines.push({
        lineNo: lines.length + 1,
        date: b.date,
        time: n.time,
        narration,
        ref: b.ref ?? n.ref,
        debitMinor: b.debit,
        creditMinor: b.credit,
        balanceMinor: b.balance,
        parsedName: n.parsedName,
        parsedVpa: n.parsedVpa,
        channel: n.channel,
        hint: n.hint,
      });
    };

    for (const r of rows) {
      if (ended) break;
      const hy = headerY.get(r.p);
      if (hy === undefined || r.y >= hy) continue; // above the table, or the header itself
      const text = rowText(r);
      if (/^page \d+$/i.test(text) || r.y < 40) continue; // footer

      if (/Opening Balance/i.test(text)) {
        const a = r.items.find((i) => AMOUNT.test(i.s.trim()));
        if (a) opening = parseRupeesToPaise(a.s);
        continue;
      }
      if (/Closing Balance/i.test(text)) {
        flush();
        const a = r.items.find((i) => AMOUNT.test(i.s.trim()));
        if (a) closing = parseRupeesToPaise(a.s);
        ended = true;
        continue;
      }

      const dateItem = r.items.find((i) => i.x < cols!.particulars && DMY.test(i.s.trim()));
      const chq = /^Chq:\s*(\S+)?/i.exec(text);

      if (dateItem) {
        if (block?.date) {
          warnings.push(`An entry on ${block.date} had no "Chq:" line; split at the next date`);
          flush();
        }
        block ??= fresh(r.p);
        const m = DMY.exec(dateItem.s.trim())!;
        block.date = validDate(m[3], m[2], m[1]);
        if (!block.date) unparsed.push({ page: r.p, text, reason: "Invalid date" });
        for (const it of r.items) {
          if (it === dateItem) continue;
          if (isAmountItem(it)) {
            const v = parseRupeesToPaise(it.s);
            const k = amountKind(it);
            if (k === "credit") block.credit = v;
            else if (k === "debit") block.debit = v;
            else block.balance = v;
          } else block.narr.push(it.s);
        }
        continue;
      }

      block ??= fresh(r.p);
      if (chq) {
        block.ref = chq[1] && !/^0+$/.test(chq[1]) ? chq[1] : null;
        flush();
        continue;
      }
      block.narr.push(r.items.filter((i) => !isAmountItem(i)).map((i) => i.s).join(""));
    }
    flush();
    if (!ended) warnings.push("No closing balance found. The statement may be cut short.");

    // FR-STM-7 integrity.
    let balanceBreakAt: number | null = null;
    let prev = opening;
    for (const l of lines) {
      if (prev !== null && l.balanceMinor !== null) {
        const expect = prev + (l.creditMinor ?? 0) - (l.debitMinor ?? 0);
        if (expect !== l.balanceMinor && balanceBreakAt === null) balanceBreakAt = l.lineNo;
      }
      if (l.balanceMinor !== null) prev = l.balanceMinor;
    }
    if (opening !== null && closing !== null) {
      const credits = lines.reduce((s, l) => s + (l.creditMinor ?? 0), 0);
      const debits = lines.reduce((s, l) => s + (l.debitMinor ?? 0), 0);
      if (opening + credits - debits !== closing) warnings.push("Opening balance + money in − money out doesn't equal the closing balance");
    }
    if (balanceBreakAt !== null) warnings.push(`The running balance stops adding up at line ${balanceBreakAt}`);

    return {
      profile: this.id,
      accountLast: acct?.[1] ?? null,
      periodStart: period ? monDate(period[1]) : (lines[0]?.date ?? null),
      periodEnd: period ? monDate(period[2]) : (lines[lines.length - 1]?.date ?? null),
      openingMinor: opening,
      closingMinor: closing,
      lines,
      unparsed,
      warnings,
      balanceBreakAt,
    };
  },
};

export const PARSERS: StatementParser[] = [canaraEpassbook];

export function parseStatementItems(items: PdfItem[]): ParsedStatement | { error: string } {
  const text = items.map((i) => i.s).join("").replace(/\s/g, "");
  if (text.length < 40) return { error: "This PDF has no readable text. Scanned (image) statements aren't supported; download the e-passbook PDF from Canara instead." };
  const parser = PARSERS.find((p) => p.detect(items));
  if (!parser) return { error: "This doesn't look like a Canara Bank statement. No Date / Particulars / Deposits / Withdrawals / Balance table was found." };
  return parser.parse(items);
}
