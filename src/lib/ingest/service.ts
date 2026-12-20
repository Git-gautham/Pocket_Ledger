import { createHash, randomUUID } from "node:crypto";
import { and, asc, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import type { DB } from "@/db";
import {
  accounts,
  auditLog,
  categories,
  counterparties,
  ingestionState,
  parserTemplates,
  rules,
  sourceEmails,
  transactions,
  users,
  type UserSettings,
} from "@/db/schema";
import { SYSTEM } from "@/db/seed";
import { decrypt, encrypt } from "@/lib/crypto";
import { evaluateRules, type RuleLike } from "@/lib/rules/engine";
import { autoSettleCredit, markReimbursable } from "@/lib/claims";
import { BANK_SENDER, extractGmailConfirmation, parseMime } from "./mime";
import { parseAlert, type ParsedTransaction } from "./parse";
import { normalizeBody, normalizeCounterparty } from "./text";

export type IngestOutcome =
  | { status: "dropped"; reason: string }
  | { status: "gmail_confirmation" }
  | { status: "duplicate"; sourceEmailId: string }
  | { status: "failed"; sourceEmailId: string; error: string }
  | { status: "ignored_before_start"; sourceEmailId: string }
  | { status: "parsed"; sourceEmailId: string; transactionId: string; possibleDuplicate: boolean; matchedManual?: boolean };

/** Shared ingestion entry point for every EmailSource (spec 4.3). Idempotent by Message-ID. */
export async function ingestRawEmail(db: DB, userId: string, raw: string | ArrayBuffer, receivedAt: Date): Promise<IngestOutcome> {
  const email = await parseMime(raw);

  const confirmation = extractGmailConfirmation(email);
  if (confirmation) {
    await db
      .update(ingestionState)
      .set({
        gmailConfirmationCode: confirmation.code,
        gmailConfirmationLink: confirmation.link,
        gmailConfirmationAt: receivedAt,
        updatedAt: new Date(),
      })
      .where(eq(ingestionState.userId, userId));
    return { status: "gmail_confirmation" };
  }

  // Sender check: anything not from the bank is dropped without storing the body (spec 4.2).
  if (email.from !== BANK_SENDER) return { status: "dropped", reason: "sender_not_allowed" };

  const messageId =
    email.messageId ?? `<sha256:${createHash("sha256").update(typeof raw === "string" ? raw : Buffer.from(raw)).digest("hex")}>`;

  const [existing] = await db
    .select({ id: sourceEmails.id })
    .from(sourceEmails)
    .where(and(eq(sourceEmails.userId, userId), eq(sourceEmails.messageId, messageId)));
  if (existing) return { status: "duplicate", sourceEmailId: existing.id };

  await db.update(ingestionState).set({ lastReceivedAt: receivedAt, updatedAt: new Date() }).where(eq(ingestionState.userId, userId));

  const body = normalizeBody(email);
  const templates = await db.select().from(parserTemplates).where(eq(parserTemplates.userId, userId));
  const result = parseAlert(body, email.subject, templates, email.sentAt);

  const [inserted] = await db
    .insert(sourceEmails)
    .values({
      userId,
      messageId,
      subject: email.subject,
      receivedAt,
      sentAt: email.sentAt,
      senderVerified: email.senderVerified,
      cleanedBodyEnc: encrypt(result.cleaned),
      parseStatus: "failed",
      error: result.ok ? null : result.error,
      templateId: result.ok ? result.txn.templateId : null,
    })
    .onConflictDoNothing()
    .returning({ id: sourceEmails.id });
  if (!inserted) {
    // Lost a race with a concurrent redelivery of the same message.
    const [again] = await db
      .select({ id: sourceEmails.id })
      .from(sourceEmails)
      .where(and(eq(sourceEmails.userId, userId), eq(sourceEmails.messageId, messageId)));
    return { status: "duplicate", sourceEmailId: again.id };
  }

  if (!result.ok) return { status: "failed", sourceEmailId: inserted.id, error: result.error };
  return recordParsed(db, userId, inserted.id, result.txn, email.senderVerified);
}

/**
 * Turn a parsed alert into a ledger transaction. Used by first ingestion and by re-parse.
 * Applies tracking start date, account routing, dedup, rules and defaults.
 */
export async function recordParsed(
  db: DB,
  userId: string,
  sourceEmailId: string,
  p: ParsedTransaction,
  senderVerified: boolean,
): Promise<IngestOutcome> {
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  const settings = user.settings as UserSettings;
  const fail = async (error: string): Promise<IngestOutcome> => {
    await db.update(sourceEmails).set({ parseStatus: "failed", error, updatedAt: new Date() }).where(eq(sourceEmails.id, sourceEmailId));
    return { status: "failed", sourceEmailId, error };
  };

  if (p.txnDate < user.trackingStartDate) {
    await db
      .update(sourceEmails)
      .set({ parseStatus: "ignored_before_start", error: null, updatedAt: new Date() })
      .where(eq(sourceEmails.id, sourceEmailId));
    return { status: "ignored_before_start", sourceEmailId };
  }

  if (!senderVerified && settings.requireVerifiedSender) return fail("Sender not verified (DKIM) and verified senders are required");

  const userAccounts = await db.select().from(accounts).where(eq(accounts.userId, userId));
  const bank = userAccounts.find((a) => a.type === "bank" && a.isActive && a.lastDigits === p.accountLast3);
  if (!bank) {
    const configured = userAccounts.find((a) => a.type === "bank")?.lastDigits;
    return fail(
      configured
        ? `Alert is for account XXX${p.accountLast3}, but your bank account is set to XXX${configured}`
        : `Set your bank account's last 3 digits in Settings (this alert is for XXX${p.accountLast3}), then re-parse`,
    );
  }
  const cashWallet = userAccounts.find((a) => a.type === "cash");

  // Dedup 2: UPI ref + amount + direction.
  if (p.upiRef) {
    const [dup] = await db
      .select({ id: transactions.id })
      .from(transactions)
      .where(
        and(
          eq(transactions.userId, userId),
          eq(transactions.upiRef, p.upiRef),
          eq(transactions.direction, p.direction),
          eq(transactions.amountMinor, p.amountMinor),
          isNull(transactions.deletedAt),
        ),
      );
    if (dup) {
      await db
        .update(sourceEmails)
        .set({ parseStatus: "duplicate", transactionId: dup.id, error: null, updatedAt: new Date() })
        .where(eq(sourceEmails.id, sourceEmailId));
      return { status: "duplicate", sourceEmailId };
    }
  }

  const cpKey = p.counterpartyRaw ? normalizeCounterparty(p.counterpartyRaw) : null;

  // A bank entry the owner typed in by hand before this alert arrived: the alert fills it in
  // instead of adding the same payment twice.
  const manualTwin = await findManualTwin(db, userId, bank.id, p, settings.tolerances?.dateDays ?? 1);

  // Dedup 3 (fuzzy, E3): no reference, same amount, direction, counterparty within 2 minutes → flag only.
  let possibleDuplicate = false;
  if (!manualTwin && !p.upiRef && !p.timeEstimated) {
    const lo = new Date(p.occurredAt.getTime() - 120_000);
    const hi = new Date(p.occurredAt.getTime() + 120_000);
    const near = await db
      .select({ id: transactions.id, raw: transactions.counterpartyRaw })
      .from(transactions)
      .where(
        and(
          eq(transactions.userId, userId),
          eq(transactions.direction, p.direction),
          eq(transactions.amountMinor, p.amountMinor),
          eq(transactions.accountId, bank.id),
          gte(transactions.occurredAt, lo),
          lte(transactions.occurredAt, hi),
          isNull(transactions.deletedAt),
        ),
      );
    possibleDuplicate = near.some((n) => (n.raw ? normalizeCounterparty(n.raw) : null) === cpKey);
  }

  const cats = await db.select().from(categories).where(eq(categories.userId, userId));
  const catId = (name: string) => cats.find((c) => c.name === name)?.id ?? null;
  const ruleRows = (await db.select().from(rules).where(eq(rules.userId, userId))) as RuleLike[];

  const outcome = evaluateRules(ruleRows, {
    direction: p.direction,
    amountMinor: p.amountMinor,
    counterpartyName: p.counterpartyRaw,
    counterpartyVpa: null,
    text: p.matchedSpan,
    accountId: bank.id,
    channel: p.channel,
    occurredAt: p.occurredAt,
    txnDate: p.txnDate,
  });

  const isAtm =
    p.direction === "debit" &&
    settings.atmKeywords.some((k) => new RegExp(`\\b${k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(p.channel));

  let categoryId: string | null;
  let categorySource: "rule" | "default";
  if (outcome.categoryId) {
    categoryId = outcome.categoryId;
    categorySource = "rule";
  } else if (isAtm || outcome.markTransfer) {
    categoryId = catId(isAtm ? SYSTEM.CASH_WITHDRAWAL : SYSTEM.OWN_TRANSFER);
    categorySource = outcome.markTransfer ? "rule" : "default";
  } else {
    categoryId = catId(p.direction === "credit" ? SYSTEM.FAMILY_FRIENDS : SYSTEM.UNCATEGORIZED);
    categorySource = "default";
  }

  const status = senderVerified ? "confirmed" : "needs_review";

  if (manualTwin) {
    const txnId = await db.transaction(async (tx) => {
      let counterpartyId = manualTwin.counterpartyId;
      if (!counterpartyId && cpKey && p.counterpartyRaw) {
        const [cp] = await tx
          .insert(counterparties)
          .values({ userId, displayName: outcome.counterpartyDisplayName ?? p.counterpartyRaw, normalizedKey: cpKey })
          .onConflictDoUpdate({ target: [counterparties.userId, counterparties.normalizedKey], set: { updatedAt: new Date() } })
          .returning({ id: counterparties.id });
        counterpartyId = cp.id;
      }
      // The owner's own choices (category, note, tags) win; the alert adds what only the bank knows.
      const keepCategory = manualTwin.categorySource === "manual";
      const edited = new Set(manualTwin.userEditedFields);
      const keepTime = edited.has("date");
      const transferGroupId = isAtm && cashWallet && !manualTwin.transferGroupId ? randomUUID() : manualTwin.transferGroupId;
      await tx
        .update(transactions)
        .set({
          ...(keepTime ? {} : { occurredAt: p.occurredAt, txnDate: p.txnDate, timeEstimated: p.timeEstimated }),
          counterpartyId,
          counterpartyRaw: manualTwin.counterpartyRaw ?? p.counterpartyRaw,
          upiRef: p.upiRef,
          channel: p.channel,
          memo: manualTwin.memo ?? p.templateName,
          ...(keepCategory ? {} : { categoryId, categorySource, appliedRuleId: outcome.winner?.id ?? null }),
          source: "email",
          sourceEmailId,
          status: manualTwin.status === "needs_review" ? status : manualTwin.status,
          senderVerified,
          balanceAfterMinor: p.balanceAfterMinor,
          transferGroupId,
          tags: [...new Set([...manualTwin.tags, ...outcome.tags])],
          updatedAt: new Date(),
        })
        .where(eq(transactions.id, manualTwin.id));

      if (transferGroupId && transferGroupId !== manualTwin.transferGroupId && cashWallet) {
        await tx.insert(transactions).values({
          userId,
          accountId: cashWallet.id,
          direction: "credit",
          amountMinor: p.amountMinor,
          occurredAt: p.occurredAt,
          txnDate: p.txnDate,
          timeEstimated: p.timeEstimated,
          channel: "ATM",
          memo: "Cash from ATM withdrawal",
          categoryId: catId(SYSTEM.CASH_WITHDRAWAL),
          source: "email",
          status,
          transferGroupId,
          linkedTransactionId: manualTwin.id,
        });
      }

      await tx
        .update(sourceEmails)
        .set({ parseStatus: "parsed", error: null, transactionId: manualTwin.id, templateId: p.templateId, resolvedAt: new Date(), updatedAt: new Date() })
        .where(eq(sourceEmails.id, sourceEmailId));
      for (const r of outcome.matched) {
        await tx
          .update(rules)
          .set({ hitCount: sql`${rules.hitCount} + 1`, lastHitAt: new Date() })
          .where(eq(rules.id, r.id));
      }
      await tx.insert(auditLog).values({
        userId,
        entity: "transaction",
        entityId: manualTwin.id,
        action: "matched_alert",
        before: { source: "manual", occurredAt: manualTwin.occurredAt, categoryId: manualTwin.categoryId },
        after: { sourceEmailId, template: p.templateName, upiRef: p.upiRef, keptCategory: keepCategory },
        actor: "email",
      });
      await anchorBank(tx, userId, settings, bank.id, p);
      return manualTwin.id;
    });
    return { status: "parsed", sourceEmailId, transactionId: txnId, possibleDuplicate: false, matchedManual: true };
  }

  const txnId = await db.transaction(async (tx) => {
    let counterpartyId: string | null = null;
    if (cpKey && p.counterpartyRaw) {
      const [cp] = await tx
        .insert(counterparties)
        .values({ userId, displayName: outcome.counterpartyDisplayName ?? p.counterpartyRaw, normalizedKey: cpKey })
        .onConflictDoUpdate({ target: [counterparties.userId, counterparties.normalizedKey], set: { updatedAt: new Date() } })
        .returning({ id: counterparties.id });
      counterpartyId = cp.id;
    }

    const transferGroupId = isAtm && cashWallet ? randomUUID() : null;
    const [t] = await tx
      .insert(transactions)
      .values({
        userId,
        accountId: bank.id,
        direction: p.direction,
        amountMinor: p.amountMinor,
        occurredAt: p.occurredAt,
        txnDate: p.txnDate,
        timeEstimated: p.timeEstimated,
        counterpartyId,
        counterpartyRaw: p.counterpartyRaw,
        upiRef: p.upiRef,
        channel: p.channel,
        memo: p.templateName,
        categoryId,
        categorySource,
        appliedRuleId: outcome.winner?.id ?? null,
        source: "email",
        sourceEmailId,
        status,
        senderVerified,
        possibleDuplicate,
        balanceAfterMinor: p.balanceAfterMinor,
        transferGroupId,
        tags: outcome.tags,
      })
      .returning({ id: transactions.id });

    // ATM withdrawal → matching Cash Wallet credit, linked as a transfer (FR-CSH-2).
    if (transferGroupId && cashWallet) {
      await tx.insert(transactions).values({
        userId,
        accountId: cashWallet.id,
        direction: "credit",
        amountMinor: p.amountMinor,
        occurredAt: p.occurredAt,
        txnDate: p.txnDate,
        timeEstimated: p.timeEstimated,
        channel: "ATM",
        memo: "Cash from ATM withdrawal",
        categoryId: catId(SYSTEM.CASH_WITHDRAWAL),
        source: "email",
        status,
        transferGroupId,
        linkedTransactionId: t.id,
      });
    }

    await tx
      .update(sourceEmails)
      .set({ parseStatus: "parsed", error: null, transactionId: t.id, templateId: p.templateId, resolvedAt: new Date(), updatedAt: new Date() })
      .where(eq(sourceEmails.id, sourceEmailId));

    for (const r of outcome.matched) {
      await tx
        .update(rules)
        .set({ hitCount: sql`${rules.hitCount} + 1`, lastHitAt: new Date() })
        .where(eq(rules.id, r.id));
    }

    await tx.insert(auditLog).values({
      userId,
      entity: "transaction",
      entityId: t.id,
      action: "created",
      after: { sourceEmailId, template: p.templateName, rule: outcome.winner?.name ?? null, categorySource },
      actor: "email",
    });

    await anchorBank(tx, userId, settings, bank.id, p);
    return t.id;
  });

  // A rule can mark spends as reimbursable by someone (FR-RUL-3, FR-REI-1).
  if (outcome.reimbursablePersonId && p.direction === "debit" && !isAtm) {
    try {
      await markReimbursable(db, userId, txnId, outcome.reimbursablePersonId);
    } catch {
      // The person was removed since the rule was written; the transaction still stands.
    }
  }

  // A friend paying back exactly their share settles it on its own.
  if (p.direction === "credit" && !possibleDuplicate) {
    try {
      await autoSettleCredit(db, userId, txnId);
    } catch {
      // Leave it for the owner to settle by hand; the credit is already saved.
    }
  }

  return { status: "parsed", sourceEmailId, transactionId: txnId, possibleDuplicate };
}

type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0];

/** First alert after the start date anchors the bank balance (spec 4.6). */
async function anchorBank(tx: Tx, userId: string, settings: UserSettings, bankId: string, p: ParsedTransaction) {
  if (p.balanceAfterMinor == null || settings.bankAnchored) return;
  const opening = p.balanceAfterMinor + (p.direction === "debit" ? p.amountMinor : -p.amountMinor);
  await tx.update(accounts).set({ openingBalanceMinor: opening, updatedAt: new Date() }).where(eq(accounts.id, bankId));
  await tx
    .update(users)
    .set({ settings: { ...settings, bankAnchored: true }, updatedAt: new Date() })
    .where(eq(users.id, userId));
}

/**
 * A hand-entered bank transaction this alert is for: same account, direction and amount, dated
 * within the date tolerance, and not already filled in by another alert. The closest in time wins.
 */
async function findManualTwin(db: DB, userId: string, bankId: string, p: ParsedTransaction, dateDays: number) {
  const days = Math.max(1, dateDays);
  const shift = (n: number) => {
    const d = new Date(`${p.txnDate}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };
  const rows = await db
    .select()
    .from(transactions)
    .where(
      and(
        eq(transactions.userId, userId),
        eq(transactions.accountId, bankId),
        eq(transactions.source, "manual"),
        eq(transactions.direction, p.direction),
        eq(transactions.amountMinor, p.amountMinor),
        isNull(transactions.sourceEmailId),
        isNull(transactions.upiRef),
        isNull(transactions.deletedAt),
        sql`${transactions.status} <> 'void'`,
        gte(transactions.txnDate, shift(-days)),
        lte(transactions.txnDate, shift(days)),
      ),
    )
    .orderBy(asc(transactions.createdAt));
  if (rows.length === 0) return null;
  const at = p.occurredAt.getTime();
  return rows.reduce((best, r) => (Math.abs(r.occurredAt.getTime() - at) < Math.abs(best.occurredAt.getTime() - at) ? r : best));
}

/**
 * Re-parse stored copies that didn't become transactions: failed ones (after fixing a template or
 * setting, spec 4.6 / E7) and ones ignored before an earlier tracking start date that was moved back.
 * Idempotent: parsed emails are skipped and dedup still applies.
 */
export async function reparseFailed(db: DB, userId: string): Promise<{ retried: number; parsed: number }> {
  const failed = await db
    .select()
    .from(sourceEmails)
    .where(and(eq(sourceEmails.userId, userId), inArray(sourceEmails.parseStatus, ["failed", "ignored_before_start"]), isNull(sourceEmails.resolvedAt)));
  const templates = await db.select().from(parserTemplates).where(eq(parserTemplates.userId, userId));
  let parsed = 0;
  for (const se of failed) {
    if (!se.cleanedBodyEnc) continue;
    const body = decrypt(se.cleanedBodyEnc);
    const res = parseAlert(body, se.subject, templates, se.sentAt);
    if (!res.ok) {
      await db.update(sourceEmails).set({ error: res.error, updatedAt: new Date() }).where(eq(sourceEmails.id, se.id));
      continue;
    }
    const out = await recordParsed(db, userId, se.id, res.txn, se.senderVerified);
    if (out.status === "parsed") parsed++;
  }
  return { retried: failed.length, parsed };
}
