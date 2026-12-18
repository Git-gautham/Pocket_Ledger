/**
 * Builds positioned text items shaped like a Canara e-passbook PDF (layout taken from a real
 * statement; every name, number and reference here is made up).
 */
import type { PdfItem } from "@/lib/statements/parse";

export type FakeEntry = { date: string; narration: string; credit?: string; debit?: string; balance: string; ref?: string | null };

const W = 5; // rough glyph width
const item = (p: number, x: number, y: number, s: string): PdfItem => ({ p, x, y, w: s.length * W, s });
/** Right-align an amount so it ends at `right`. */
const amount = (p: number, right: number, y: number, s: string) => item(p, right - s.length * W, y, s);

export function fakeStatement(opts: { period?: [string, string]; opening: string; closing?: string | null; entries: FakeEntry[]; account?: string; perPage?: number }): PdfItem[] {
  const out: PdfItem[] = [];
  let page = 1;
  let y = 0;
  const header = () => {
    out.push(item(page, 44, y, "Date"), item(page, 167, y, "Particulars"), item(page, 321, y, "Deposits"), item(page, 413, y, "Withdrawals"), item(page, 517, y, "Balance"));
    y -= 24;
  };
  const newPage = () => {
    out.push(item(page, 532, 30, `page ${page}`));
    page += 1;
    y = 792;
    header();
  };
  const [ps, pe] = opts.period ?? ["01-Jan-2027", "31-Jan-2027"];
  out.push(item(page, 36, 682, `Statement for A/c XXXXXXXX${opts.account ?? "1234"} for the period ${ps} to ${pe}`));
  out.push(item(page, 15, 635, "Name"), item(page, 115, 635, "TEST CUSTOMER"));
  y = 503;
  header();
  out.push(item(page, 306, y, "Opening Balance"), amount(page, 572, y, opts.opening));
  y -= 16;
  for (const e of opts.entries) {
    const chunks = e.narration.match(/.{1,24}/g) ?? [""];
    const need = (chunks.length + 2) * 12 + 12;
    if (y - need < 60) newPage();
    const dateAt = Math.min(chunks.length - 1, 3);
    chunks.forEach((c, i) => {
      if (i === dateAt) {
        out.push(item(page, 27, y, e.date), item(page, 107, y, c));
        if (e.credit) out.push(amount(page, 391, y, e.credit));
        if (e.debit) out.push(amount(page, 485, y, e.debit));
        out.push(amount(page, 572, y, e.balance));
      } else out.push(item(page, 107, y, c));
      y -= 12;
    });
    y -= 12;
    if (e.ref !== null) out.push(item(page, 107, y, `Chq: ${e.ref ?? "0"}`));
    y -= 24;
  }
  if (opts.closing !== null) {
    if (y < 80) newPage();
    out.push(item(page, 311, y, "Closing Balance"), amount(page, 572, y, opts.closing ?? "0.00"));
  }
  out.push(item(page, 532, 30, `page ${page}`));
  return out;
}

export const upi = (dir: "DR" | "CR", ref: string, name: string, when: string) => `UPI/${dir}/${ref}/${name}/TEST/**ABCD@OKTEST/NO REMARK//UPIABCDEF0123456789/${when}`;
