import Link from "next/link";
import { notFound } from "next/navigation";
import { and, desc, eq } from "drizzle-orm";
import { ChevronLeft } from "lucide-react";
import { requireUser } from "@/lib/session";
import { auditLog, accounts, counterparties, rules, sourceEmails, transactions } from "@/db/schema";
import { listCategories } from "@/lib/queries";
import { decrypt } from "@/lib/crypto";
import { istDateTimeLocal, txnTitle } from "@/lib/format";
import { formatPaise } from "@/lib/money";
import { formatDate, formatTimeIst } from "@/lib/dates";
import { Amount, Badge, Button, Card, CardTitle, Field, Input, Select } from "@/components/ui";
import { ExpensePanel, CreditPanel, SplitEditor } from "@/components/money-links";
import { claimsOverview, creditUse, expenseNet, linkCandidates, listPeople, listSplits } from "@/lib/claims";
import { confirmTransaction, deleteTransaction, restoreTransaction, ruleFromTransaction, updateTransaction } from "../../actions";

export const metadata = { title: "Transaction" };

export default async function TxnDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const { db, user } = await requireUser();
  const [t] = await db.select().from(transactions).where(and(eq(transactions.id, id), eq(transactions.userId, user.id)));
  if (!t) notFound();
  const [cats, [acct], trail, email, rule, payee] = await Promise.all([
    listCategories(db, user.id, true),
    db.select().from(accounts).where(eq(accounts.id, t.accountId)),
    db.select().from(auditLog).where(and(eq(auditLog.entity, "transaction"), eq(auditLog.entityId, t.id))).orderBy(desc(auditLog.createdAt)),
    t.sourceEmailId ? db.select().from(sourceEmails).where(eq(sourceEmails.id, t.sourceEmailId)).then((r) => r[0]) : Promise.resolve(undefined),
    t.appliedRuleId ? db.select().from(rules).where(eq(rules.id, t.appliedRuleId)).then((r) => r[0]) : Promise.resolve(undefined),
    t.counterpartyId
      ? db.select().from(counterparties).where(and(eq(counterparties.id, t.counterpartyId), eq(counterparties.userId, user.id))).then((r) => r[0])
      : Promise.resolve(undefined),
  ]);
  const cat = cats.find((c) => c.id === t.categoryId);
  let cleaned: string | null = null;
  try {
    cleaned = email?.cleanedBodyEnc ? decrypt(email.cleanedBodyEnc) : null;
  } catch {
    cleaned = "(stored copy could not be decrypted: check APP_ENCRYPTION_KEY)";
  }
  const title = txnTitle({ ...t, counterpartyName: payee?.displayName }, cat?.name);
  const editableMoney = t.source === "manual" && !t.transferGroupId && !t.deletedAt;
  const moneyKind = t.deletedAt || t.transferGroupId || cat?.type === "transfer" && t.direction === "debit" ? null : t.direction;
  const [ppl, net, splits, use, owed, candidates] = await Promise.all([
    listPeople(db, user.id),
    moneyKind === "debit" ? expenseNet(db, user.id, t.id) : Promise.resolve(null),
    moneyKind === "debit" ? listSplits(db, user.id, t.id) : Promise.resolve([]),
    moneyKind === "credit" ? creditUse(db, user.id, t.id) : Promise.resolve(null),
    moneyKind === "credit" ? claimsOverview(db, user.id) : Promise.resolve([]),
    moneyKind === "credit" ? linkCandidates(db, user.id, t) : Promise.resolve([]),
  ]);

  return (
    <>
      <Link href="/transactions" className="mb-3 inline-flex items-center gap-1 text-sm text-muted hover:text-fg">
        <ChevronLeft className="size-4" aria-hidden /> Transactions
      </Link>
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="break-words text-2xl font-semibold">{title}</h1>
          {t.counterpartyRaw && title !== t.counterpartyRaw && (
            <p className="text-xs text-muted">Bank alert says “{t.counterpartyRaw}”</p>
          )}
          <p className="text-sm text-muted">
            {formatDate(t.txnDate)} · {t.timeEstimated ? "time unknown" : formatTimeIst(t.occurredAt)} · {acct?.name}
            {acct?.lastDigits ? ` XXX${acct.lastDigits}` : ""}
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {t.deletedAt && <Badge tone="danger">Deleted</Badge>}
            {t.status === "needs_review" && <Badge tone="warn">Unverified sender</Badge>}
            {t.possibleDuplicate && <Badge tone="warn">Possible duplicate</Badge>}
            {t.transferGroupId && <Badge>Transfer</Badge>}
            {t.reconciliationState === "audited" && <Badge tone="accent">Audited ✓</Badge>}
            {t.reconciliationState === "edited_after_audit" && (
              <Badge tone="warn" title="The amount, date or direction changed after the statement audit">
                Edited after audit
              </Badge>
            )}
            {t.status === "void" && <Badge tone="danger">Failed</Badge>}
            <Badge>{t.source}</Badge>
          </div>
        </div>
        <Amount minor={t.amountMinor} direction={t.direction} className="text-3xl" />
      </div>

      {(t.status === "needs_review" || t.possibleDuplicate) && !t.deletedAt && (
        <Card className="mb-4 border-warn bg-warn-soft">
          <p className="text-sm">
            {t.possibleDuplicate
              ? "Another payment with the same amount and payee arrived within 2 minutes. Keep it if both are real."
              : "This alert's DKIM signature wasn't verified. Keep it if it matches your bank activity."}
          </p>
          <div className="mt-3 flex gap-2">
            <form action={confirmTransaction.bind(null, t.id)}>
              <Button size="sm">It's real, keep it</Button>
            </form>
            <form action={deleteTransaction.bind(null, t.id)}>
              <Button size="sm" variant="danger">
                Delete
              </Button>
            </form>
          </div>
        </Card>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardTitle>Details</CardTitle>
          <form key={`${t.categoryId}-${t.updatedAt.getTime()}`} action={updateTransaction} className="space-y-3">
            <input type="hidden" name="id" value={t.id} />
            {payee && (
              <Field
                label={t.direction === "debit" ? "Receiver's full name" : "Sender's full name"}
                hint="The bank's alert cuts long names short. Type the full name once and it shows on every transaction with them."
              >
                <Input name="payeeName" defaultValue={payee.displayName} maxLength={120} placeholder={t.counterpartyRaw ?? ""} />
              </Field>
            )}
            <Field label="Category" hint={t.categorySource === "rule" && rule ? `Set by rule "${rule.name}"` : t.categorySource === "default" ? "Default category. Pick one to teach PocketLedger." : undefined}>
              <Select name="categoryId" defaultValue={t.categoryId ?? ""}>
                {cats
                  .filter((c) => !c.isArchived || c.id === t.categoryId)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
              </Select>
            </Field>
            {editableMoney && (
              <div className="grid grid-cols-2 gap-3">
                <Field label="Amount (₹)">
                  <Input name="amount" inputMode="decimal" defaultValue={formatPaise(t.amountMinor, { symbol: false }).replace(/,/g, "")} required />
                </Field>
                <Field label="When">
                  <Input type="datetime-local" name="occurredAt" defaultValue={istDateTimeLocal(t.occurredAt)} required />
                </Field>
              </div>
            )}
            <Field label="Note">
              <Input name="note" defaultValue={t.note ?? ""} maxLength={500} />
            </Field>
            <Field label="Tags" hint="Comma separated">
              <Input name="tags" defaultValue={t.tags.join(", ")} />
            </Field>
            <Button type="submit">Save</Button>
          </form>
          <dl className="mt-5 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
            {t.upiRef && (
              <>
                <dt className="text-muted">UPI ref</dt>
                <dd className="tabular">{t.upiRef}</dd>
              </>
            )}
            <dt className="text-muted">Channel</dt>
            <dd>{t.channel ?? "—"}</dd>
            {t.balanceAfterMinor != null && (
              <>
                <dt className="text-muted">Balance after</dt>
                <dd>
                  <Amount minor={t.balanceAfterMinor} className="font-normal" />
                </dd>
              </>
            )}
          </dl>
        </Card>

        <div className="space-y-4">
          {net && (
            <ExpensePanel
              txnId={t.id}
              people={ppl.map((p) => ({ id: p.id, name: p.name }))}
              info={{ amountMinor: t.amountMinor, netMinor: net.netMinor, shareableMinor: net.shareableMinor, claims: net.claims, links: net.links }}
            />
          )}
          {moneyKind === "debit" && (
            <SplitEditor
              txnId={t.id}
              amountMinor={t.amountMinor}
              categories={cats.filter((c) => !c.isArchived).map((c) => ({ id: c.id, name: c.name, type: c.type }))}
              initial={splits.map((p) => ({ categoryId: p.categoryId, amountMinor: p.amountMinor, note: p.note }))}
            />
          )}
          {use && (
            <CreditPanel
              creditId={t.id}
              amountMinor={t.amountMinor}
              use={use}
              owed={owed.map((p) => ({ personId: p.personId, name: p.name, owedMinor: p.owedMinor, open: p.open.map((i) => ({ itemId: i.itemId, date: i.date, title: i.title, outstandingMinor: i.outstandingMinor })) }))}
              candidates={candidates}
              startOpen={t.categorySource === "default" || cat?.type === "transfer"}
            />
          )}
          {cat && !t.deletedAt && t.channel !== "CASH" && (
            <Card>
              <CardTitle>Always categorize like this</CardTitle>
              <form action={ruleFromTransaction} className="space-y-2 text-sm">
                <input type="hidden" name="id" value={t.id} />
                <p className="text-muted">
                  Create a rule: {t.counterpartyRaw ? `payee is "${t.counterpartyRaw}"` : `channel is ${t.channel}`} → {cat.name}.
                </p>
                {t.counterpartyRaw && (
                  <label className="flex items-center gap-2">
                    <input type="checkbox" name="withAmount" /> Only when the amount is exactly this
                  </label>
                )}
                <label className="flex items-center gap-2">
                  <input type="checkbox" name="retro" defaultChecked /> Apply to past transactions too (undoable)
                </label>
                <Button size="sm" variant="secondary">
                  Create rule
                </Button>
              </form>
            </Card>
          )}

          {cleaned && (
            <Card>
              <CardTitle>Source email (cleaned)</CardTitle>
              <p className="rounded-xl bg-surface-2 p-3 font-mono text-xs leading-relaxed">{cleaned}</p>
              {email && <p className="mt-2 text-xs text-muted">{email.senderVerified ? "DKIM verified for canarabank.com" : "Sender not DKIM-verified"}</p>}
            </Card>
          )}

          <Card>
            <CardTitle>Audit trail</CardTitle>
            <ol className="space-y-2 text-sm">
              {trail.map((a) => (
                <li key={a.id} className="flex gap-2">
                  <Badge>{a.actor}</Badge>
                  <span className="flex-1">{a.action}</span>
                  <span className="text-xs text-muted">{formatDate(a.createdAt)}</span>
                </li>
              ))}
            </ol>
          </Card>

          <form action={(t.deletedAt ? restoreTransaction : deleteTransaction).bind(null, t.id)}>
            <Button variant={t.deletedAt ? "secondary" : "danger"} size="sm">
              {t.deletedAt ? "Restore" : "Delete transaction"}
            </Button>
          </form>
        </div>
      </div>
    </>
  );
}
