import type { Transaction } from "@/db/schema";

/** Display title for a transaction: payee, else a description of where it came from. */
export function txnTitle(t: Pick<Transaction, "counterpartyRaw" | "channel" | "memo" | "note">, categoryName?: string | null): string {
  if (t.counterpartyRaw) return t.counterpartyRaw;
  if (t.channel === "POS") return "Card payment (POS)";
  if (t.channel === "CASH") return t.note || t.memo || `Cash${categoryName ? ` · ${categoryName}` : ""}`;
  return t.memo ?? t.channel ?? "Transaction";
}

/** "2026-12-17T09:00:00Z" → "2026-12-17T14:30" (IST, for datetime-local inputs). */
export function istDateTimeLocal(d: Date): string {
  return new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 16);
}
