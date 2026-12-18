/** Spec 6.5: only amount, date or direction edits change an audited entry's badge. */
export function auditStateAfterEdit(
  t: { reconciliationState: "none" | "audited" | "edited_after_audit"; auditFingerprint: string | null; amountMinor: number; txnDate: string; direction: "debit" | "credit" },
  patch: Partial<{ amountMinor: number; txnDate: string; direction: "debit" | "credit" }>,
): "audited" | "edited_after_audit" | null {
  if (t.reconciliationState === "none" || !t.auditFingerprint) return null;
  const next = { amountMinor: patch.amountMinor ?? t.amountMinor, txnDate: patch.txnDate ?? t.txnDate, direction: patch.direction ?? t.direction };
  const fp = `${next.amountMinor}|${next.txnDate}|${next.direction}`;
  const state = fp === t.auditFingerprint ? "audited" : "edited_after_audit";
  return state === t.reconciliationState ? null : state;
}
