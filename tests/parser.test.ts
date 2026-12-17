import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseAlert } from "@/lib/ingest/parse";
import { SEED_TEMPLATES } from "@/lib/ingest/templates";
import { normalizeBody } from "@/lib/ingest/text";
import { extractGmailConfirmation, parseMime } from "@/lib/ingest/mime";

const fx = (name: string) => readFileSync(path.join(import.meta.dirname, "fixtures/emails", name), "utf8");

async function parseFixture(name: string) {
  const e = await parseMime(fx(name));
  const body = normalizeBody(e);
  return { e, res: parseAlert(body, e.subject, SEED_TEMPLATES, e.sentAt) };
}

describe("Canara parser (Appendix A)", () => {
  it("A1: UPI debit", async () => {
    const { e, res } = await parseFixture("a1-upi-debit.eml");
    expect(e.senderVerified).toBe(true);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.txn).toMatchObject({
      direction: "debit",
      amountMinor: 16500,
      txnDate: "2026-12-16",
      channel: "UPI",
      counterpartyRaw: "V N SAHAD",
      upiRef: "132351520100",
      accountLast3: "516",
      balanceAfterMinor: 75330,
      timeEstimated: false,
    });
    expect(res.cleaned).not.toMatch(/report fraud|block|http/i);
  });

  it("A2: UPI credit with double space and glued balance", async () => {
    const { res } = await parseFixture("a2-upi-credit.eml");
    expect(res.ok && res.txn).toMatchObject({
      direction: "credit",
      amountMinor: 3310,
      txnDate: "2026-11-28",
      channel: "UPI",
      counterpartyRaw: "JISHA RAJ",
      upiRef: "633297276066",
      accountLast3: "516",
      balanceAfterMinor: 23842,
    });
  });

  it("A2: link-wrapper variant parses identically", async () => {
    const { res } = await parseFixture("a2-upi-credit-linkwrapped.eml");
    expect(res.ok && res.txn.balanceAfterMinor).toBe(23842);
    expect(res.ok && res.txn.upiRef).toBe("633297276066");
  });

  it("A3: POS debit (HTML only, no payee or ref)", async () => {
    const { e, res } = await parseFixture("a3-pos-debit.eml");
    expect(e.senderVerified).toBe(false);
    expect(res.ok && res.txn).toMatchObject({
      direction: "debit",
      amountMinor: 33600,
      txnDate: "2026-10-03",
      channel: "POS",
      counterpartyRaw: null,
      upiRef: null,
      accountLast3: "516",
      balanceAfterMinor: 71490,
    });
    expect(res.cleaned).not.toMatch(/block|SUSPECT/i);
  });

  it("uses midnight IST and flags estimated time when the Date header is another day", () => {
    const body = normalizeBody({ text: fx("a1-upi-debit.eml").split("\r\n\r\n").slice(1).join("\n") });
    const res = parseAlert(body, null, SEED_TEMPLATES, new Date("2026-12-18T10:00:00Z"));
    expect(res.ok && res.txn.timeEstimated).toBe(true);
    expect(res.ok && res.txn.occurredAt.toISOString()).toBe("2026-12-15T18:30:00.000Z");
  });

  it("unknown wording fails into the queue with cleaned text", () => {
    const res = parseAlert("Your OTP is 123456 for txn. Do not share.", "OTP", SEED_TEMPLATES, null);
    expect(res.ok).toBe(false);
    expect(res.cleaned).not.toContain("123456");
  });

  it("extracts the Gmail forwarding confirmation code and link", async () => {
    const e = await parseMime(fx("gmail-forwarding-confirmation.eml"));
    expect(extractGmailConfirmation(e)).toEqual({
      code: "123456789",
      link: "https://mail-settings.google.com/mail/vf-%5BANGjdJ_example%5D-abc",
    });
  });
});
