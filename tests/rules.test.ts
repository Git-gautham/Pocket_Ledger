import { describe, expect, it } from "vitest";
import { evaluateRules, shadowWarnings, specificityScore, type RuleLike, type TxnFacts } from "@/lib/rules/engine";

const facts = (o: Partial<TxnFacts> = {}): TxnFacts => ({
  direction: "debit",
  amountMinor: 10000,
  counterpartyName: "KOLLAM CANTEEN",
  counterpartyVpa: null,
  text: null,
  accountId: "acc",
  channel: "UPI",
  occurredAt: new Date("2027-01-05T07:00:00Z"),
  txnDate: "2027-01-05",
  ...o,
});

let n = 0;
const rule = (o: Partial<RuleLike>): RuleLike => ({
  id: `r${++n}`,
  name: `rule ${n}`,
  priority: n,
  enabled: true,
  matchMode: "ALL",
  conditions: [],
  actions: {},
  createdAt: new Date(2027, 0, n),
  ...o,
});

describe("rules engine (FR-RUL-4/10)", () => {
  it("name contains CANTEEN → Lunch & Food", () => {
    const r = rule({ conditions: [{ field: "name", op: "contains", value: "canteen" }], actions: { categoryId: "lunch" } });
    expect(evaluateRules([r], facts()).categoryId).toBe("lunch");
  });

  it("most specific wins over priority", () => {
    const broad = rule({ priority: 0, conditions: [{ field: "name", op: "contains", value: "CANTEEN" }], actions: { categoryId: "lunch", addTags: ["food"] } });
    const sip = rule({
      priority: 9,
      conditions: [
        { field: "amount", op: "equals", value: 10000 },
        { field: "name", op: "equals", value: "KOLLAM CANTEEN" },
      ],
      actions: { categoryId: "sip", addTags: ["invest"] },
    });
    const out = evaluateRules([broad, sip], facts());
    expect(out.categoryId).toBe("sip");
    expect(out.tags.sort()).toEqual(["food", "invest"]);
    expect(specificityScore(sip.conditions)).toBe(6);
  });

  it("ties fall back to priority, then creation date", () => {
    const a = rule({ priority: 2, conditions: [{ field: "channel", op: "equals", value: "UPI" }], actions: { categoryId: "a" } });
    const b = rule({ priority: 1, conditions: [{ field: "direction", op: "equals", value: "debit" }], actions: { categoryId: "b" } });
    expect(evaluateRules([a, b], facts()).categoryId).toBe("b");
  });

  it("credit from Mom → Reimbursement Received", () => {
    const r = rule({
      conditions: [
        { field: "direction", op: "equals", value: "credit" },
        { field: "name", op: "contains", value: "LATHA" },
      ],
      actions: { categoryId: "reimb" },
    });
    expect(evaluateRules([r], facts({ direction: "credit", counterpartyName: "LATHA K" })).categoryId).toBe("reimb");
    expect(evaluateRules([r], facts({ direction: "debit", counterpartyName: "LATHA K" })).categoryId).toBeNull();
  });

  it("POS between 30–120 → Lunch & Food", () => {
    const r = rule({
      conditions: [
        { field: "channel", op: "equals", value: "POS" },
        { field: "amount", op: "between", value: 3000, value2: 12000 },
      ],
      actions: { categoryId: "lunch" },
    });
    expect(evaluateRules([r], facts({ channel: "POS", counterpartyName: null, amountMinor: 8000 })).categoryId).toBe("lunch");
    expect(evaluateRules([r], facts({ channel: "POS", counterpartyName: null, amountMinor: 12001 })).categoryId).toBeNull();
  });

  it("flags shadowed and broken rules", () => {
    const c = [{ field: "name" as const, op: "contains" as const, value: "X" }];
    const a = rule({ conditions: c, actions: { categoryId: "a" } });
    const b = rule({ conditions: c, actions: { categoryId: "b" } });
    const bad = rule({ conditions: [{ field: "name", op: "regex", value: "(" }], actions: { categoryId: "c" } });
    const w = shadowWarnings([a, b, bad]);
    expect(w.has(b.id)).toBe(true);
    expect(w.has(a.id)).toBe(false);
    expect(w.has(bad.id)).toBe(true);
  });
});
