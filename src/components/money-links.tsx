"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { Plus, Trash2 } from "lucide-react";
import {
  linkToExpense,
  saveSplit,
  setReimbursable,
  settleClaim,
  undoClaimSettlement,
  unlinkFromExpense,
  writeOffClaim,
} from "@/app/(app)/actions";
import { formatPaise, tryParsePaise } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import { Button, Card, CardTitle, Field, Input, Select } from "@/components/ui";
import { cn } from "@/lib/utils";

const rupees = (minor: number) => formatPaise(minor).replace(/\.00$/, "");
const asInput = (minor: number) => String(minor / 100);
type Result = { ok: true; message?: string } | { ok: false; error: string };

function useRunner() {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const run = (fn: () => Promise<Result>) =>
    start(async () => {
      const r = await fn();
      setMsg(r.ok ? (r.message ? { ok: true, text: r.message } : null) : { ok: false, text: r.error });
    });
  const note = msg && (
    <p role="status" className={cn("text-sm", msg.ok ? "text-credit" : "text-debit")}>
      {msg.text}
    </p>
  );
  return { pending, run, note };
}

/* ── Debit: reimbursable + linked repayments ──────────────────────────── */

export type ExpenseInfo = {
  amountMinor: number;
  netMinor: number;
  claim: { itemId: string; person: string; amountMinor: number; settledMinor: number; writtenOff: boolean } | null;
  links: { linkId: string; creditId: string; date: string; title: string; kind: string; amountMinor: number }[];
};

export function ExpensePanel({ txnId, people, info }: { txnId: string; people: { id: string; name: string }[]; info: ExpenseInfo }) {
  const { pending, run, note } = useRunner();
  const [personId, setPersonId] = useState(people[0]?.id ?? "");
  const claimable = info.netMinor + (info.claim ? (info.claim.writtenOff ? info.claim.settledMinor : info.claim.amountMinor) : 0);
  const [amount, setAmount] = useState(asInput(info.claim?.amountMinor ?? claimable));
  const c = info.claim;

  return (
    <Card id="reimburse">
      <CardTitle>Paid for someone else?</CardTitle>
      {c ? (
        <div className="space-y-2 text-sm">
          <p>
            <span className="font-medium">{c.person}</span>{" "}
            {c.writtenOff ? (
              <>
                paid back {rupees(c.settledMinor)}; the rest was written off.
              </>
            ) : c.settledMinor >= c.amountMinor ? (
              <>paid back all {rupees(c.amountMinor)}.</>
            ) : (
              <>
                owes <span className="tabular font-medium">{rupees(c.amountMinor - c.settledMinor)}</span> of this
                {c.settledMinor > 0 && <> ({rupees(c.settledMinor)} paid back so far)</>}.
              </>
            )}
          </p>
          {!c.writtenOff && c.settledMinor < c.amountMinor && (
            <div className="flex flex-wrap items-end gap-2">
              <Field label="Claim amount (₹)">
                <Input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" className="w-32" />
              </Field>
              <Button size="sm" variant="secondary" disabled={pending} onClick={() => run(() => setReimbursable(txnId, people.find((p) => p.name === c.person)?.id ?? personId, amount))}>
                Update
              </Button>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            {c.settledMinor === 0 && (
              <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => setReimbursable(txnId, null))}>
                Not reimbursable
              </Button>
            )}
            {c.settledMinor < c.amountMinor && (
              <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => writeOffClaim(c.itemId, c.writtenOff))}>
                {c.writtenOff ? "Undo write-off" : "Write off the rest"}
              </Button>
            )}
          </div>
        </div>
      ) : claimable <= 0 ? (
        <p className="text-sm text-muted">This is fully covered by the repayments below.</p>
      ) : (
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Reimbursable by">
            <Select value={personId} onChange={(e) => setPersonId(e.target.value)}>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Amount (₹)">
            <Input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" className="w-32" />
          </Field>
          <Button size="sm" disabled={pending} onClick={() => run(() => setReimbursable(txnId, personId, amount))}>
            Add to claims
          </Button>
        </div>
      )}

      {info.links.length > 0 && (
        <div className="mt-4 border-t border-border pt-3">
          <p className="mb-2 text-sm font-medium">Paid back by</p>
          <ul className="space-y-1.5 text-sm">
            {info.links.map((l) => (
              <li key={l.linkId} className="flex items-center gap-2">
                <Link href={`/transactions/${l.creditId}`} className="min-w-0 flex-1 truncate hover:underline">
                  {l.title} · {formatDate(l.date)} · {l.kind}
                </Link>
                <span className="tabular text-credit">{rupees(l.amountMinor)}</span>
                <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => unlinkFromExpense(l.linkId))}>
                  Unlink
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {(info.links.length > 0 || c) && (
        <p className="mt-3 text-sm">
          Your net cost: <span className="tabular font-semibold">{rupees(Math.max(0, info.netMinor))}</span>{" "}
          <span className="text-muted">of {rupees(info.amountMinor)}</span>
        </p>
      )}
      <div className="mt-2">{note}</div>
    </Card>
  );
}

/* ── Credit: settle a claim, or link to an expense ────────────────────── */

export type CreditInfo =
  | { kind: "none" }
  | { kind: "settlement"; personName: string | null; allocations: { itemId: string; txnId: string; title: string; amountMinor: number }[]; excessMinor: number }
  | { kind: "links"; links: { linkId: string; expenseId: string; title: string; amountMinor: number }[]; usedMinor: number };

export type OpenItems = { personId: string; name: string; owedMinor: number; open: { itemId: string; date: string; title: string; outstandingMinor: number }[] }[];
export type Candidate = { id: string; date: string; title: string; category: string | null; amountMinor: number; samePayee: boolean };

export function CreditPanel({
  creditId,
  amountMinor,
  use,
  owed,
  candidates,
  startOpen = true,
}: {
  creditId: string;
  amountMinor: number;
  use: CreditInfo;
  owed: OpenItems;
  candidates: Candidate[];
  startOpen?: boolean;
}) {
  const { pending, run, note } = useRunner();
  const [expanded, setExpanded] = useState(startOpen);
  const firstOwing = owed.find((p) => p.owedMinor > 0) ?? owed[0];
  const [tab, setTab] = useState<"settle" | "link">(firstOwing && firstOwing.owedMinor > 0 && !candidates.some((c) => c.samePayee) ? "settle" : "link");
  const [personId, setPersonId] = useState(firstOwing?.personId ?? "");
  const [mode, setMode] = useState<"auto" | "manual">("auto");
  const [expenseId, setExpenseId] = useState(candidates[0]?.id ?? "");
  const person = owed.find((p) => p.personId === personId);
  const linksLeft = use.kind === "links" ? amountMinor - use.usedMinor : amountMinor;

  if (use.kind === "settlement") {
    return (
      <Card id="settle">
        <CardTitle>Reimbursement{use.personName ? ` from ${use.personName}` : ""}</CardTitle>
        <ul className="space-y-1 text-sm">
          {use.allocations.map((a) => (
            <li key={a.itemId} className="flex gap-2">
              <Link href={`/transactions/${a.txnId}`} className="min-w-0 flex-1 truncate hover:underline">
                {a.title}
              </Link>
              <span className="tabular">{rupees(a.amountMinor)}</span>
            </li>
          ))}
          {use.excessMinor > 0 && (
            <li className="flex gap-2 text-muted">
              <span className="flex-1">Not allocated yet</span>
              <span className="tabular">{rupees(use.excessMinor)}</span>
            </li>
          )}
        </ul>
        <p className="mt-2 text-xs text-muted">Counted as Reimbursement Received, not income.</p>
        <div className="mt-3 flex items-center gap-3">
          <Button size="sm" variant="secondary" disabled={pending} onClick={() => run(() => undoClaimSettlement(creditId))}>
            Undo settlement
          </Button>
          {note}
        </div>
      </Card>
    );
  }

  if (!expanded && use.kind === "none") {
    return (
      <Card id="settle" className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted">Was this someone paying you back?</p>
        <Button size="sm" variant="secondary" onClick={() => setExpanded(true)}>
          Settle or link
        </Button>
      </Card>
    );
  }

  return (
    <Card id="settle">
      <CardTitle>What was this money for?</CardTitle>
      {use.kind === "links" && (
        <div className="mb-3 text-sm">
          <ul className="space-y-1">
            {use.links.map((l) => (
              <li key={l.linkId} className="flex items-center gap-2">
                <Link href={`/transactions/${l.expenseId}`} className="min-w-0 flex-1 truncate hover:underline">
                  Pays back {l.title}
                </Link>
                <span className="tabular">{rupees(l.amountMinor)}</span>
                <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => unlinkFromExpense(l.linkId))}>
                  Unlink
                </Button>
              </li>
            ))}
          </ul>
          {linksLeft > 0 && <p className="mt-1 text-xs text-muted">{rupees(linksLeft)} of this credit is not linked yet.</p>}
        </div>
      )}

      {use.kind === "none" && (
        <div className="mb-3 flex rounded-lg border border-border p-0.5 text-sm" role="tablist">
          {(
            [
              ["link", "Pays back an expense"],
              ["settle", "Settles a claim"],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              role="tab"
              aria-selected={tab === k}
              onClick={() => setTab(k)}
              className={cn("flex-1 rounded-md px-3 py-1.5", tab === k ? "bg-surface-2 font-medium" : "text-muted")}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {(tab === "link" || use.kind === "links") && linksLeft > 0 && (
        <form action={(fd) => run(() => linkToExpense(fd))} className="space-y-3">
          <input type="hidden" name="creditId" value={creditId} />
          <p className="text-xs text-muted">A friend paying you back, or a refund. It lowers that expense's cost and isn't counted as income.</p>
          {candidates.length === 0 ? (
            <p className="text-sm text-muted">No spends in the 60 days before this credit.</p>
          ) : (
            <Field label="Expense">
              <Select name="expenseId" value={expenseId} onChange={(e) => setExpenseId(e.target.value)}>
                {candidates.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.samePayee ? "★ " : ""}
                    {formatDate(c.date)} · {c.title} · {rupees(c.amountMinor)}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <div className="flex flex-wrap items-end gap-2">
            <Field label="Amount (₹)" hint="Empty = as much as fits">
              <Input name="amount" inputMode="decimal" className="w-32" placeholder={asInput(linksLeft)} />
            </Field>
            <Field label="It's a">
              <Select name="kind" defaultValue="repayment">
                <option value="repayment">Friend repayment</option>
                <option value="refund">Refund</option>
              </Select>
            </Field>
            <Button size="sm" disabled={pending || candidates.length === 0}>
              Link
            </Button>
          </div>
        </form>
      )}

      {tab === "settle" && use.kind === "none" && (
        <form action={(fd) => run(() => settleClaim(fd))} className="space-y-3">
          <input type="hidden" name="creditId" value={creditId} />
          <input type="hidden" name="mode" value={mode} />
          <div className="flex flex-wrap items-end gap-3">
            <Field label="From">
              <Select name="personId" value={personId} onChange={(e) => setPersonId(e.target.value)}>
                {owed.map((p) => (
                  <option key={p.personId} value={p.personId}>
                    {p.name} (owes {rupees(p.owedMinor)})
                  </option>
                ))}
              </Select>
            </Field>
            <fieldset className="flex gap-3 text-sm">
              <legend className="sr-only">How to allocate</legend>
              <label className="flex items-center gap-1.5">
                <input type="radio" checked={mode === "auto"} onChange={() => setMode("auto")} /> Oldest first
              </label>
              <label className="flex items-center gap-1.5">
                <input type="radio" checked={mode === "manual"} onChange={() => setMode("manual")} /> Choose items
              </label>
            </fieldset>
          </div>
          {person && person.open.length === 0 && <p className="text-sm text-muted">{person.name} has no open items; the whole amount will be kept as unallocated.</p>}
          {mode === "auto" && person && person.open.length > 0 && (
            <p className="text-sm text-muted">
              {rupees(amountMinor)} pays off the oldest items first.
              {amountMinor > person.owedMinor ? ` ${rupees(amountMinor - person.owedMinor)} will be left over as unallocated.` : amountMinor < person.owedMinor ? ` ${rupees(person.owedMinor - amountMinor)} stays open.` : ""}
            </p>
          )}
          {mode === "manual" && person && (
            <ul className="space-y-2">
              {person.open.map((i) => (
                <li key={i.itemId} className="flex items-center gap-2 text-sm">
                  <span className="min-w-0 flex-1 truncate">
                    {formatDate(i.date)} · {i.title} <span className="text-muted">({rupees(i.outstandingMinor)} open)</span>
                  </span>
                  <Input name={`alloc_${i.itemId}`} inputMode="decimal" className="h-8 w-28" placeholder="0" aria-label={`Amount for ${i.title}`} />
                </li>
              ))}
            </ul>
          )}
          <Button size="sm" disabled={pending || !person}>
            Settle
          </Button>
        </form>
      )}
      <div className="mt-2">{note}</div>
    </Card>
  );
}

/* ── Split (FR-TXN-3) ─────────────────────────────────────────────────── */

type Part = { categoryId: string; amount: string; note: string };

export function SplitEditor({
  txnId,
  amountMinor,
  categories,
  initial,
}: {
  txnId: string;
  amountMinor: number;
  categories: { id: string; name: string; type: string }[];
  initial: { categoryId: string; amountMinor: number; note: string | null }[];
}) {
  const { pending, run, note } = useRunner();
  const blank = (): Part => ({ categoryId: "", amount: "", note: "" });
  const [parts, setParts] = useState<Part[]>(initial.length ? initial.map((p) => ({ categoryId: p.categoryId, amount: asInput(p.amountMinor), note: p.note ?? "" })) : [blank(), blank()]);
  const [open, setOpen] = useState(initial.length > 0);
  const sum = parts.reduce((s, p) => s + (tryParsePaise(p.amount) ?? 0), 0);
  const left = amountMinor - sum;
  const set = (i: number, patch: Partial<Part>) => setParts((ps) => ps.map((p, j) => (j === i ? { ...p, ...patch } : p)));

  return (
    <Card id="split">
      <div className="flex items-center justify-between">
        <CardTitle className="mb-0">Split across categories</CardTitle>
        {!open && (
          <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
            Split
          </Button>
        )}
      </div>
      {open && (
        <div className="mt-3 space-y-2">
          {parts.map((p, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2">
              <Select value={p.categoryId} onChange={(e) => set(i, { categoryId: e.target.value })} aria-label={`Part ${i + 1} category`} className="h-9 min-w-36 flex-1">
                <option value="">Category…</option>
                {categories
                  .filter((c) => c.type === "expense" || c.type === "investment")
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
              </Select>
              <Input value={p.amount} onChange={(e) => set(i, { amount: e.target.value })} inputMode="decimal" placeholder="₹" aria-label={`Part ${i + 1} amount`} className="h-9 w-24" />
              <Input value={p.note} onChange={(e) => set(i, { note: e.target.value })} placeholder="Note" aria-label={`Part ${i + 1} note`} className="h-9 w-32 flex-1" />
              {parts.length > 2 && (
                <button type="button" onClick={() => setParts((ps) => ps.filter((_, j) => j !== i))} className="rounded-lg p-1.5 text-muted hover:text-debit" aria-label={`Remove part ${i + 1}`}>
                  <Trash2 className="size-4" aria-hidden />
                </button>
              )}
            </div>
          ))}
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <button type="button" className="inline-flex items-center gap-1 text-accent" onClick={() => setParts((ps) => [...ps, blank()])}>
              <Plus className="size-4" aria-hidden /> Add part
            </button>
            <span className={cn("tabular", left === 0 ? "text-credit" : "text-warn")}>
              {left === 0 ? "Adds up" : left > 0 ? `${rupees(left)} left to assign` : `${rupees(-left)} too much`}
            </span>
            {left > 0 && parts.some((p) => !p.amount.trim()) && (
              <button
                type="button"
                className="text-accent"
                onClick={() => {
                  const i = parts.findIndex((p) => !p.amount.trim());
                  set(i, { amount: asInput(left) });
                }}
              >
                Fill the rest
              </button>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={pending || left !== 0} onClick={() => run(() => saveSplit(txnId, parts))}>
              Save split
            </Button>
            {initial.length > 0 && (
              <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => saveSplit(txnId, []))}>
                Remove split
              </Button>
            )}
          </div>
        </div>
      )}
      <div className="mt-2">{note}</div>
    </Card>
  );
}
