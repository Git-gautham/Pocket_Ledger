import { beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { createDb, type DB } from "@/db";
import { runMigrations } from "@/db/migrate";
import { ensureUserSeeded } from "@/db/seed";
import { accounts, reconciliationConflicts, rules, statementLines, transactions, users } from "@/db/schema";
import { parseNarration, parseStatementItems, type ParsedStatement } from "@/lib/statements/parse";
import { nameSimilarity, reconcile, type RLine, type RTxn } from "@/lib/statements/reconcile";
import { commitStatement, completeAudit, createAllMissing, previewStatement, resolveConflict, statementView, undoConflict } from "@/lib/statements/service";
import { auditStateAfterEdit } from "@/lib/statements/audit-state";
import { fakeStatement, upi } from "./fixtures/canara";

const ok = (r: ParsedStatement | { error: string }) => {
  if ("error" in r) throw new Error(r.error);
  return r;
};

describe("Canara e-passbook parser", () => {
  const items = fakeStatement({
    opening: "1,000.00",
    closing: "1,355.00",
    entries: [
      { date: "02-01-2027", narration: upi("CR", "700000000001", "ASHA K", "02/01/2027 10:32:03"), credit: "500.00", balance: "1,500.00", ref: "700000000001" },
      { date: "02-01-2027", narration: upi("DR", "700000000002", "TEA STALL", "02/01/2027 12:09:20"), debit: "20.00", balance: "1,480.00", ref: "700000000002" },
      { date: "05-01-2027", narration: "ATM CASH-00910001-TESTBRANCH", debit: "100.00", balance: "1,380.00" },
      { date: "06-01-2027", narration: "SMS CHRG FOR QTR", debit: "25.00", balance: "1,355.00" },
    ],
  });

  it("reads lines, period, balances and references", () => {
    const r = ok(parseStatementItems(items));
    expect(r.periodStart).toBe("2027-01-01");
    expect(r.periodEnd).toBe("2027-01-31");
    expect(r.accountLast).toBe("1234");
    expect(r.openingMinor).toBe(100000);
    expect(r.closingMinor).toBe(135500);
    expect(r.lines).toHaveLength(4);
    expect(r.unparsed).toEqual([]);
    expect(r.warnings).toEqual([]);
    const [a, b, atm, chg] = r.lines;
    expect(a).toMatchObject({ date: "2027-01-02", creditMinor: 50000, debitMinor: null, ref: "700000000001", parsedName: "ASHA K", channel: "UPI", time: "10:32:03" });
    expect(b).toMatchObject({ debitMinor: 2000, balanceMinor: 148000, parsedName: "TEA STALL" });
    expect(atm.hint).toBe("atm");
    expect(chg).toMatchObject({ hint: "charge", ref: null });
  });

  it("follows entries across a page break", () => {
    const entries = Array.from({ length: 30 }, (_, i) => ({
      date: "10-01-2027",
      narration: upi("DR", String(710000000000 + i), `SHOP ${i}`, "10/01/2027 09:00:00"),
      debit: "1.00",
      balance: `${(1000 - i - 1).toFixed(2)}`,
      ref: String(710000000000 + i),
    }));
    const big = fakeStatement({ opening: "1000.00", closing: "970.00", entries });
    expect(new Set(big.map((i) => i.p)).size).toBeGreaterThan(1);
    const r = ok(parseStatementItems(big));
    expect(r.lines).toHaveLength(30);
    expect(r.balanceBreakAt).toBeNull();
    expect(r.lines.map((l) => l.parsedName)).toContain("SHOP 29");
  });

  it("flags a running balance that doesn't add up (FR-STM-7)", () => {
    const bad = fakeStatement({
      opening: "100.00",
      closing: "60.00",
      entries: [
        { date: "03-01-2027", narration: upi("DR", "720000000001", "A", "03/01/2027 09:00:00"), debit: "10.00", balance: "90.00", ref: "720000000001" },
        { date: "03-01-2027", narration: upi("DR", "720000000002", "B", "03/01/2027 09:10:00"), debit: "10.00", balance: "60.00", ref: "720000000002" },
      ],
    });
    const r = ok(parseStatementItems(bad));
    expect(r.balanceBreakAt).toBe(2);
    expect(r.warnings.join(" ")).toMatch(/closing balance/);
  });

  it("rejects scanned and unrelated PDFs", () => {
    expect(parseStatementItems([])).toEqual({ error: expect.stringMatching(/Scanned/) });
    expect(parseStatementItems([{ p: 1, x: 0, y: 500, w: 300, s: "Some unrelated document with plenty of readable words in it" }])).toEqual({ error: expect.stringMatching(/Canara/) });
  });

  it("extracts payee, ref and kind from narrations", () => {
    expect(parseNarration("BBP/DR/123456789012/TEST BILLER/x")).toMatchObject({ channel: "BBP", ref: "123456789012", parsedName: "TEST BILLER" });
    expect(parseNarration("NEFT-SBIN0000001-RAVI KUMAR-SALARY")).toMatchObject({ channel: "NEFT" });
    expect(parseNarration("123-ABC-PMSBY-26-27").hint).toBe("mandate");
    expect(parseNarration("SB INT PAID").hint).toBe("interest");
  });
});

describe("reconciliation engine", () => {
  const tol = { dateDays: 1, nameSimilarity: 0.6 };
  let n = 0;
  const L = (p: Partial<RLine>): RLine => ({ id: `l${++n}`, lineNo: n, date: "2027-01-10", debitMinor: null, creditMinor: null, ref: null, parsedName: null, narration: null, channel: "UPI", ...p });
  const T = (p: Partial<RTxn>): RTxn => ({ id: `t${++n}`, direction: "debit", amountMinor: 1000, txnDate: "2027-01-10", occurredAt: new Date("2027-01-10T06:00:00Z"), upiRef: null, counterpartyRaw: null, transferGroupId: null, channel: "UPI", ...p });

  it("matches by reference and reports amount and date differences", () => {
    const l1 = L({ ref: "R1", debitMinor: 1000 });
    const l2 = L({ ref: "R2", debitMinor: 2000, date: "2027-01-15" });
    const t1 = T({ upiRef: "R1", amountMinor: 1000 });
    const t2 = T({ upiRef: "R2", amountMinor: 2100, txnDate: "2027-01-12" });
    const r = reconcile([l1, l2], [t1, t2], tol);
    expect(r.matches.map((m) => [m.lineId, m.txnId, m.pass])).toEqual([
      [l1.id, t1.id, 1],
      [l2.id, t2.id, 1],
    ]);
    expect(r.conflicts.map((c) => c.type).sort()).toEqual(["AMOUNT_MISMATCH", "DATE_MISMATCH"]);
  });

  it("matches by amount, date and name; low confidence without a name; never near-equal amounts", () => {
    const named = L({ debitMinor: 1500, parsedName: "CITY MART" });
    const pos = L({ debitMinor: 999, parsedName: null, narration: null, channel: "POS" });
    const near = L({ debitMinor: 5001, parsedName: "GROCER" });
    const tNamed = T({ amountMinor: 1500, counterpartyRaw: "CITYMART", txnDate: "2027-01-11" });
    const tPos = T({ amountMinor: 999 });
    const tNear = T({ amountMinor: 5000, counterpartyRaw: "GROCER" });
    const r = reconcile([named, pos, near], [tNamed, tPos, tNear], tol);
    expect(r.matches.find((m) => m.lineId === named.id)).toMatchObject({ txnId: tNamed.id, pass: 2 });
    expect(r.matches.find((m) => m.lineId === pos.id)).toMatchObject({ txnId: tPos.id, pass: 3, confidence: 0.5 });
    expect(r.conflicts.filter((c) => c.type === "MISSING_IN_APP").map((c) => c.lineIds[0])).toEqual([near.id]);
    expect(r.conflicts.filter((c) => c.type === "MISSING_IN_STATEMENT").map((c) => c.txnIds[0])).toEqual([tNear.id]);
  });

  it("asks when candidates tie, and spots direction mismatches", () => {
    const l = L({ debitMinor: 300, date: "2027-01-10" });
    const a = T({ amountMinor: 300, txnDate: "2027-01-09" });
    const b = T({ amountMinor: 300, txnDate: "2027-01-11" });
    const d = L({ ref: "R9", creditMinor: 400 });
    const td = T({ upiRef: "R9", amountMinor: 400, direction: "debit" });
    const r = reconcile([l, d], [a, b, td], tol);
    expect(r.conflicts.find((c) => c.type === "AMBIGUOUS_MATCH")).toMatchObject({ lineIds: [l.id], txnIds: [a.id, b.id] });
    expect(r.conflicts.find((c) => c.type === "DIRECTION_MISMATCH")).toMatchObject({ lineIds: [d.id], txnIds: [td.id] });
    expect(r.conflicts.some((c) => c.type === "MISSING_IN_STATEMENT")).toBe(false);
  });

  it("finds reversals, cash withdrawals and duplicate lines", () => {
    const dr = L({ ref: "R5", debitMinor: 700 });
    const cr = L({ ref: "R5", creditMinor: 700, date: "2027-01-11", narration: "UPI/CR/R5/REV" });
    const atm = L({ debitMinor: 50000, narration: "ATM CASH-1234", channel: "ATM", hint: "atm" });
    const dup1 = L({ debitMinor: 100, narration: "SAME", parsedName: "SAME" });
    const dup2 = L({ debitMinor: 100, narration: "SAME", parsedName: "SAME" });
    const tDup = T({ amountMinor: 100, counterpartyRaw: "SAME" });
    const r = reconcile([dr, cr, atm, dup1, dup2], [tDup], tol);
    const types = r.conflicts.map((c) => c.type);
    expect(types).toContain("REVERSAL_PAIR");
    expect(types).toContain("UNLOGGED_CASH_WITHDRAWAL");
    expect(r.conflicts.find((c) => c.type === "DUPLICATE_IN_STATEMENT")?.lineIds).toEqual([dup1.id, dup2.id]);
    expect(types).not.toContain("MISSING_IN_APP");
  });

  it("scores names", () => {
    expect(nameSimilarity("CITIMAR T", "CITIMART")).toBe(1);
    expect(nameSimilarity("Ravi Kumar", "RAVI KUMAR S")).toBe(1);
    expect(nameSimilarity("ABC", "XYZ")).toBe(0);
    expect(nameSimilarity(null, "X")).toBeNull();
  });
});

describe("audit state after edits (6.5)", () => {
  const t = { reconciliationState: "audited" as const, auditFingerprint: "1000|2027-01-10|debit", amountMinor: 1000, txnDate: "2027-01-10", direction: "debit" as const };
  it("only amount, date or direction changes count", () => {
    expect(auditStateAfterEdit(t, {})).toBeNull();
    expect(auditStateAfterEdit(t, { amountMinor: 1200 })).toBe("edited_after_audit");
    expect(auditStateAfterEdit(t, { amountMinor: 1000 })).toBeNull();
    expect(auditStateAfterEdit({ ...t, reconciliationState: "none" }, { amountMinor: 5 })).toBeNull();
  });
});

describe("statement audit on PGlite", () => {
  let db: DB;
  let userId: string;
  let bank: string;
  const add = async (p: Partial<typeof transactions.$inferInsert> & { amountMinor: number; txnDate: string; direction: "debit" | "credit" }) => {
    const [t] = await db
      .insert(transactions)
      .values({ userId, accountId: bank, occurredAt: new Date(`${p.txnDate}T10:00:00+05:30`), source: "email", ...p })
      .returning();
    return t;
  };

  beforeAll(async () => {
    db = await createDb("pglite:memory");
    await runMigrations(db, "pglite:memory");
    userId = await ensureUserSeeded(db, "owner@example.com");
    await db.update(users).set({ trackingStartDate: "2027-01-01" }).where(eq(users.id, userId));
    [{ id: bank }] = await db.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.userId, userId), eq(accounts.type, "bank")));
    await db.update(accounts).set({ lastDigits: "234" }).where(eq(accounts.id, bank));
  });

  const statement = () =>
    fakeStatement({
      opening: "1,000.00",
      closing: "1,329.00",
      entries: [
        { date: "02-01-2027", narration: upi("CR", "800000000001", "ASHA K", "02/01/2027 10:32:03"), credit: "500.00", balance: "1,500.00", ref: "800000000001" },
        { date: "03-01-2027", narration: upi("DR", "800000000002", "TEA STALL", "03/01/2027 12:09:20"), debit: "20.00", balance: "1,480.00", ref: "800000000002" },
        { date: "04-01-2027", narration: upi("DR", "800000000003", "BOOK SHOP", "04/01/2027 18:00:00"), debit: "150.00", balance: "1,330.00", ref: "800000000003" },
        { date: "20-12-2026", narration: upi("DR", "800000000009", "OLD", "20/12/2026 10:00:00"), debit: "1.00", balance: "1,329.00", ref: "800000000009" },
      ],
    });

  it("previews, commits once, matches and raises conflicts", async () => {
    const credit = await add({ direction: "credit", amountMinor: 50000, txnDate: "2027-01-02", upiRef: "800000000001", counterpartyRaw: "ASHA K" });
    const tea = await add({ direction: "debit", amountMinor: 2500, txnDate: "2027-01-03", upiRef: "800000000002", counterpartyRaw: "TEA STALL" });
    const ghost = await add({ direction: "debit", amountMinor: 9900, txnDate: "2027-01-05", counterpartyRaw: "NOWHERE" });

    const p = await previewStatement(db, userId, "hash-1", statement());
    expect(p).toMatchObject({ lineCount: 4, beforeStart: 1, creditsMinor: 50000, existingId: null, accountWarning: null });

    const id = await commitStatement(db, userId, "hash-1", statement());
    expect(await commitStatement(db, userId, "hash-1", statement())).toBe(id); // idempotent
    expect(await db.select().from(statementLines).where(eq(statementLines.statementId, id))).toHaveLength(3); // pre-start line skipped

    const v = (await statementView(db, userId, id))!;
    expect(v.matches).toHaveLength(2);
    const types = v.conflicts.map((c) => c.type).sort();
    expect(types).toEqual(["AMOUNT_MISMATCH", "MISSING_IN_APP", "MISSING_IN_STATEMENT"]);

    const [c1] = await db.select().from(transactions).where(eq(transactions.id, credit.id));
    expect(c1.reconciliationState).toBe("audited");
    const [t1] = await db.select().from(transactions).where(eq(transactions.id, tea.id));
    expect(t1.reconciliationState).toBe("none"); // in conflict, not audited yet
    expect(v.conflicts.find((c) => c.type === "MISSING_IN_STATEMENT")?.transactionIds).toEqual([ghost.id]);
  });

  it("resolves with undo, and completes the audit", async () => {
    const [s] = (await db.select().from(reconciliationConflicts)).map((c) => c.statementId);
    const conflicts = await db.select().from(reconciliationConflicts).where(eq(reconciliationConflicts.statementId, s));
    const amount = conflicts.find((c) => c.type === "AMOUNT_MISMATCH")!;
    const missing = conflicts.find((c) => c.type === "MISSING_IN_APP")!;
    const extra = conflicts.find((c) => c.type === "MISSING_IN_STATEMENT")!;

    await resolveConflict(db, userId, amount.id, { action: "use_statement" });
    const [tea] = await db.select().from(transactions).where(eq(transactions.id, amount.transactionIds[0]));
    expect(tea).toMatchObject({ amountMinor: 2000, reconciliationState: "audited", auditFingerprint: "2000|2027-01-03|debit" });
    await expect(resolveConflict(db, userId, amount.id, { action: "keep" })).rejects.toThrow(/Undo/);
    await undoConflict(db, userId, amount.id);
    const [back] = await db.select().from(transactions).where(eq(transactions.id, amount.transactionIds[0]));
    expect(back).toMatchObject({ amountMinor: 2500, reconciliationState: "none" });
    await resolveConflict(db, userId, amount.id, { action: "use_statement" });

    // Create the missing line with a category and a rule; undo removes both.
    const [book] = (await db.select().from(transactions)).filter((t) => t.counterpartyRaw === "BOOK SHOP");
    expect(book).toBeUndefined();
    const before = (await db.select().from(rules)).length;
    const { categories } = await import("@/db/schema");
    const [shop] = await db.select().from(categories).where(and(eq(categories.userId, userId), eq(categories.name, "Shopping")));
    await resolveConflict(db, userId, missing.id, { action: "create", categoryId: shop.id, makeRule: true });
    const [created] = (await db.select().from(transactions)).filter((t) => t.counterpartyRaw === "BOOK SHOP");
    expect(created).toMatchObject({ source: "statement", amountMinor: 15000, categoryId: shop.id, reconciliationState: "audited", upiRef: "800000000003" });
    expect(created.occurredAt.toISOString()).toBe("2027-01-04T12:30:00.000Z");
    expect((await db.select().from(rules)).length).toBe(before + 1);
    await undoConflict(db, userId, missing.id);
    expect((await db.select().from(transactions)).some((t) => t.counterpartyRaw === "BOOK SHOP")).toBe(false);
    expect((await db.select().from(rules)).length).toBe(before);

    // Bulk-create, then the audit needs a note while a conflict is open.
    expect(await createAllMissing(db, userId, s)).toBe(1);
    await expect(completeAudit(db, userId, s)).rejects.toThrow(/still open/);
    await resolveConflict(db, userId, extra.id, { action: "void" });
    await completeAudit(db, userId, s);
    let v = (await statementView(db, userId, s))!;
    expect(v.statement.status).toBe("complete");
    // Undoing a decision reopens the audit.
    await undoConflict(db, userId, extra.id);
    v = (await statementView(db, userId, s))!;
    expect(v.statement.status).toBe("reconciling");
    await completeAudit(db, userId, s, "Checking with the bank");
    v = (await statementView(db, userId, s))!;
    expect(v.conflicts.find((c) => c.id === extra.id)?.status).toBe("accepted");
  });

  it("skips lines already imported from an overlapping statement", async () => {
    const p = await previewStatement(db, userId, "hash-2", statement());
    expect(p.alreadyImported).toBe(3);
  });
});

describe("upload reminder", () => {
  it("asks from the 3rd until last month is covered", async () => {
    const { statementDue } = await import("@/lib/attention");
    expect(statementDue("2027-02-02", "2027-01-01", [])).toBeNull();
    expect(statementDue("2027-02-03", "2027-01-01", [])).toBe("January 2027");
    expect(statementDue("2027-02-03", "2027-01-01", ["2027-01-28"])).toBeNull();
    expect(statementDue("2027-01-05", "2027-01-01", [])).toBeNull(); // before tracking started
  });
});
