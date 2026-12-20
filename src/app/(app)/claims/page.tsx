import Link from "next/link";
import { and, desc, eq, gte, isNull, sql } from "drizzle-orm";
import { transactions } from "@/db/schema";
import { requireUser } from "@/lib/session";
import { claimSummaryText, claimsOverview } from "@/lib/claims";
import { formatDate } from "@/lib/dates";
import { formatPaise } from "@/lib/money";
import { Card, CardTitle, EmptyState, Input, PageHeader } from "@/components/ui";
import { ActionButton } from "@/components/action-button";
import { ActionForm } from "@/components/action-form";
import { ClaimSummary } from "@/components/claim-summary";
import { addPerson, removePerson, writeOffClaim } from "../actions";

export const metadata = { title: "Claims" };

const rupees = (minor: number) => formatPaise(minor).replace(/\.00$/, "");

export default async function ClaimsPage() {
  const { db, user } = await requireUser();
  const since = new Date(Date.now() - 60 * 86_400_000);
  const [overview, credits] = await Promise.all([
    claimsOverview(db, user.id),
    // Recent credits not yet used for anything: likely settlements waiting to be recorded.
    db
      .select()
      .from(transactions)
      .where(
        and(
          eq(transactions.userId, user.id),
          isNull(transactions.deletedAt),
          eq(transactions.direction, "credit"),
          eq(transactions.categorySource, "default"),
          gte(transactions.occurredAt, since),
          sql`${transactions.transferGroupId} is null`,
          sql`not exists (select 1 from claim_settlements c where c.credit_transaction_id = ${transactions.id})`,
          sql`not exists (select 1 from friend_repayment_links f where f.credit_transaction_id = ${transactions.id})`,
        ),
      )
      .orderBy(desc(transactions.occurredAt))
      .limit(5),
  ]);
  const anyOwed = overview.some((p) => p.owedMinor > 0);

  return (
    <>
      <PageHeader title="Claims" />
      <p className="mb-4 text-sm text-muted">
        Spends someone will pay you back for. Mark a spend as reimbursable or split it with friends from its page, or swipe it left on a phone. When the money arrives, open that credit and choose
        &ldquo;Settles a claim&rdquo;. A payment from someone that matches what they owe is settled on its own.
      </p>

      <div className="space-y-4">
        {overview.map((p) => (
          <Card key={p.personId}>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-lg font-semibold">{p.name}</h2>
              <p className="text-sm">
                {p.owedMinor > 0 ? (
                  <>
                    {p.name} owes you <span className="tabular text-xl font-semibold text-credit">{rupees(p.owedMinor)}</span>
                  </>
                ) : (
                  <span className="text-muted">Nothing owed</span>
                )}
              </p>
            </div>
            {p.payers.length > 0 && <p className="mt-1 text-xs text-muted">Recognized as paying from: {p.payers.join(" · ")}</p>}
            {p.unallocatedMinor > 0 && (
              <p className="mt-1 text-xs text-muted">
                {rupees(p.unallocatedMinor)} received from {p.name} was more than what was owed at the time. It&apos;s kept as unallocated, not income.
              </p>
            )}

            {p.open.length === 0 ? (
              <p className="mt-3 text-sm text-muted">No open items.</p>
            ) : (
              <ul className="mt-3 divide-y divide-border">
                {p.open.map((i) => (
                  <li key={i.itemId} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                    <Link href={`/transactions/${i.txnId}`} className="min-w-0 flex-1 truncate hover:underline">
                      <span className="text-muted">{formatDate(i.date)}</span> · {i.title}
                    </Link>
                    {i.settledMinor > 0 && <span className="text-xs text-muted">{rupees(i.settledMinor)} paid</span>}
                    <span className="tabular w-20 text-right font-medium">{rupees(i.outstandingMinor)}</span>
                    <ActionButton action={writeOffClaim.bind(null, i.itemId, false)} label="Write off" variant="ghost" />
                  </li>
                ))}
              </ul>
            )}
            {p.open.length > 0 && <ClaimSummary name={p.name} text={claimSummaryText(p.name, p.open)} />}

            {p.closed.length > 0 && (
              <details className="mt-3 text-sm">
                <summary className="cursor-pointer text-muted">Settled and written off ({p.closed.length})</summary>
                <ul className="mt-2 space-y-1">
                  {p.closed.slice(0, 30).map((i) => (
                    <li key={i.itemId} className="flex gap-2">
                      <Link href={`/transactions/${i.txnId}`} className="min-w-0 flex-1 truncate hover:underline">
                        {formatDate(i.date)} · {i.title}
                      </Link>
                      <span className="tabular text-muted">{i.writtenOff ? `written off, ${rupees(i.settledMinor)} paid` : `${rupees(i.amountMinor)} paid`}</span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {overview.length > 1 && p.open.length === 0 && p.closed.length === 0 && (
              <div className="mt-2">
                <ActionButton action={removePerson.bind(null, p.personId)} label={`Remove ${p.name}`} variant="ghost" />
              </div>
            )}
          </Card>
        ))}
      </div>

      {anyOwed && credits.length > 0 && (
        <Card className="mt-5">
          <CardTitle>Money received recently</CardTitle>
          <p className="mb-2 text-xs text-muted">If one of these is a reimbursement, open it to settle.</p>
          <ul className="divide-y divide-border">
            {credits.map((c) => (
              <li key={c.id}>
                <Link href={`/transactions/${c.id}#settle`} className="flex items-center gap-3 py-2 text-sm hover:opacity-80">
                  <span className="min-w-0 flex-1 truncate">
                    {c.counterpartyRaw ?? c.note ?? "Credit"} <span className="text-muted">· {formatDate(c.txnDate)}</span>
                  </span>
                  <span className="tabular text-credit">{rupees(c.amountMinor)}</span>
                  <span className="text-accent">Settle</span>
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card className="mt-5">
        <CardTitle>Add a person</CardTitle>
        <ActionForm action={addPerson} submitLabel="Add" success="Added." resetOnSuccess className="flex flex-wrap items-end gap-2">
          <Input name="name" placeholder="Name, e.g. Dad" maxLength={40} required className="w-48" aria-label="Name" />
        </ActionForm>
      </Card>
      {overview.every((p) => p.open.length === 0 && p.closed.length === 0) && (
        <div className="mt-5">
          <EmptyState title="No claims yet">Open any spend and choose &ldquo;Add to claims&rdquo;.</EmptyState>
        </div>
      )}
    </>
  );
}
