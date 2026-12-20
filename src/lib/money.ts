/**
 * Money is always integer paise (bigint in DB, number in JS — safe up to ±9e15 paise).
 * Floats are never used for arithmetic. Parsing goes string → integer directly.
 */

/** Parse "1,23,456.78" / "165.00" / "165" into paise without floating point. */
export function parseRupeesToPaise(input: string): number {
  const s = input.replace(/[,\s₹]/g, "").replace(/^INR|^Rs\.?/i, "");
  const m = /^(-)?(\d+)(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) throw new Error(`Invalid amount: ${input}`);
  const rupees = Number(m[2]);
  const paise = Number((m[3] ?? "").padEnd(2, "0"));
  const total = rupees * 100 + paise;
  if (!Number.isSafeInteger(total)) throw new Error(`Amount out of range: ${input}`);
  return m[1] ? -total : total;
}

/** Indian digit grouping: 12345678 → "1,23,45,678". */
function groupIndian(intPart: string): string {
  if (intPart.length <= 3) return intPart;
  const last3 = intPart.slice(-3);
  const rest = intPart.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",");
  return `${rest},${last3}`;
}

/** 12345678 paise → "₹1,23,456.78". */
export function formatPaise(paise: number | bigint, opts: { sign?: boolean; symbol?: boolean } = {}): string {
  const n = typeof paise === "bigint" ? paise : BigInt(paise);
  const neg = n < BigInt(0);
  const abs = neg ? -n : n;
  const rupees = (abs / BigInt(100)).toString();
  const p = (abs % BigInt(100)).toString().padStart(2, "0");
  const body = `${opts.symbol === false ? "" : "₹"}${groupIndian(rupees)}.${p}`;
  if (neg) return `−${body}`;
  return opts.sign ? `+${body}` : body;
}

/** Input helper for forms: "120.5" → 12050. Returns null for invalid. */
export function tryParsePaise(input: string): number | null {
  try {
    const v = parseRupeesToPaise(input);
    return v > 0 ? v : null;
  } catch {
    return null;
  }
}

/** Splitting a bill between you and `friends` others: each friend's equal share, and yours (you keep any odd paise). */
export function equalShares(totalPaise: number, friends: number): { eachPaise: number; minePaise: number } {
  if (friends <= 0) return { eachPaise: 0, minePaise: totalPaise };
  const eachPaise = Math.floor(totalPaise / (friends + 1));
  return { eachPaise, minePaise: totalPaise - eachPaise * friends };
}
