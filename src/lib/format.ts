import type { Transaction } from "@/db/schema";

/**
 * Display title for a transaction: the payee's full name (set by you or a rule), else the name as the
 * bank's alert gave it (Canara cuts long names short), else a description of where it came from.
 */
export function txnTitle(
  t: Pick<Transaction, "counterpartyRaw" | "channel" | "memo" | "note"> & { counterpartyName?: string | null },
  categoryName?: string | null,
): string {
  if (t.counterpartyName?.trim()) return t.counterpartyName.trim();
  if (t.counterpartyRaw) return t.counterpartyRaw;
  if (t.channel === "POS") return "Card payment (POS)";
  if (t.channel === "CASH") return t.note || t.memo || `Cash${categoryName ? ` · ${categoryName}` : ""}`;
  return t.memo ?? t.channel ?? "Transaction";
}

/** "2026-12-17T09:00:00Z" → "2026-12-17T14:30" (IST, for datetime-local inputs). */
export function istDateTimeLocal(d: Date): string {
  return new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 16);
}
