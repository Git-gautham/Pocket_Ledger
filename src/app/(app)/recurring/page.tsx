import Link from "next/link";
import { CheckCircle2, CircleAlert, Clock, Trash2, XCircle } from "lucide-react";
import { requireUser } from "@/lib/session";
import { listCategories } from "@/lib/queries";
import { monthOf, recurringForMonth, recurringSuggestions, type RecurringStatus } from "@/lib/insights";
import { formatDate, todayIst } from "@/lib/dates";
import { formatPaise } from "@/lib/money";
import { Card, CardTitle, EmptyState, Field, Input, PageHeader, Select } from "@/components/ui";
import { ActionForm } from "@/components/action-form";
import { ActionButton } from "@/components/action-button";
import { MonthNav } from "@/components/month-nav";
import { deleteRecurring, saveRecurring } from "../actions";

export const metadata = { title: "Recurring" };

const rupees = (minor: number) => formatPaise(minor).replace(/\.00$/, "");

const STATUS: Record<RecurringStatus, { label: string; cls: string; Icon: typeof Clock }> = {
  received: { label: "Done", cls: "text-credit", Icon: CheckCircle2 },
  upcoming: { label: "Upcoming", cls: "text-muted", Icon: Clock },
  late: { label: "Late", cls: "text-warn", Icon: CircleAlert },
  missing: { label: "Missed", cls: "text-debit", Icon: XCircle },
};

export default async function RecurringPage({ searchParams }: { searchParams: Promise<{ month?: string; name?: string; amount?: string; day?: string; payee?: string; category?: string }> }) {
  const sp = await searchParams;
  const { db, user } = await requireUser();
  const today = todayIst();
  const month = monthOf(sp.month && sp.month <= today.slice(0, 7) ? sp.month : null);
  const [items, suggestions, cats] = await Promise.all([
    recurringForMonth(db, user.id, month, today),
    recurringSuggestions(db, user.id, monthOf(null)),
    listCategories(db, user.id),
  ]);
  const catName = new Map(cats.map((c) => [c.id, c.name]));

  return (
    <>
      <PageHeader title="Recurring">
        <MonthNav monthKey={month.key} path="/recurring" />
      </PageHeader>
      <p className="mb-4 text-sm text-muted">Rent, SIP, subscriptions, salary: what you expect each month, and whether it came through in {month.label}.</p>

      {items.length === 0 ? (
        <EmptyState title="Nothing recurring yet">Add one below, or pick a suggestion once there are three months of history.</EmptyState>
      ) : (
        <ul className="divide-y divide-border rounded-[var(--radius-card)] border border-border bg-surface">
          {items.map((r) => {
            const s = STATUS[r.status];
            return (
              <li key={r.id} className="flex flex-wrap items-center gap-3 px-3 py-3">
                <s.Icon className={`size-5 shrink-0 ${s.cls}`} aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{r.name}</p>
                  <p className="text-xs text-muted">
                    {rupees(r.expectedAmountMinor)}
                    {r.amountTolerance > 0 && ` ± ${rupees(r.amountTolerance)}`} around day {r.dayOfMonth}
                    {r.categoryId && catName.get(r.categoryId) ? ` · ${catName.get(r.categoryId)}` : ""}
                    {r.matcher.length > 0 && ` · payee contains "${r.matcher[0].value}"`}
                  </p>
                </div>
                <span className={`text-sm font-medium ${s.cls}`}>
                  {r.status === "received" && r.matchedTxnId ? (
                    <Link href={`/transactions/${r.matchedTxnId}`} className="underline-offset-2 hover:underline">
                      {s.label} · {formatDate(r.matchedDate!)}
                    </Link>
                  ) : (
                    s.label
                  )}
                </span>
                <ActionButton action={deleteRecurring.bind(null, r.id)} label="Remove" variant="ghost" />
              </li>
            );
          })}
        </ul>
      )}

      {suggestions.length > 0 && (
        <Card className="mt-5">
          <CardTitle>Looks recurring</CardTitle>
          <p className="mb-2 text-xs text-muted">Seen in each of the last 3 months at about the same amount.</p>
          <ul className="divide-y divide-border">
            {suggestions.slice(0, 6).map((s) => {
              const q = new URLSearchParams({ name: s.counterparty, amount: String(s.amountMinor / 100), day: String(s.dayOfMonth), payee: s.counterparty, ...(s.categoryId ? { category: s.categoryId } : {}) });
              return (
                <li key={`${s.direction}-${s.counterparty}`} className="flex items-center gap-3 py-2 text-sm">
                  <span className="min-w-0 flex-1 truncate">
                    {s.counterparty} <span className="text-muted">· {s.direction === "credit" ? "in" : "out"} · day {s.dayOfMonth}</span>
                  </span>
                  <span className="tabular">{rupees(s.amountMinor)}</span>
                  <Link href={`/recurring?${q}#add`} scroll={false} className="text-accent">
                    Track
                  </Link>
                </li>
              );
            })}
          </ul>
        </Card>
      )}

      <Card className="mt-5" id="add">
        <CardTitle>Add a recurring item</CardTitle>
        <ActionForm key={sp.name ?? "blank"} action={saveRecurring} submitLabel="Add" success="Added." resetOnSuccess className="grid gap-4 sm:grid-cols-2">
          <Field label="Name">
            <Input name="name" required maxLength={60} defaultValue={sp.name} placeholder="Rent" />
          </Field>
          <Field label="Payee name contains" hint="Matched against the payee in alerts. Leave empty to match by category.">
            <Input name="payee" maxLength={80} defaultValue={sp.payee} placeholder="e.g. landlord's name" />
          </Field>
          <Field label="Expected amount (₹)">
            <Input name="amount" required inputMode="decimal" defaultValue={sp.amount} />
          </Field>
          <Field label="Amount can differ by (₹)">
            <Input name="tolerance" inputMode="decimal" defaultValue="0" />
          </Field>
          <Field label="Day of month">
            <Input name="dayOfMonth" type="number" min={1} max={31} required defaultValue={sp.day ?? "1"} />
          </Field>
          <Field label="Days early or late allowed">
            <Input name="dayTolerance" type="number" min={0} max={10} defaultValue="3" />
          </Field>
          <Field label="Category">
            <Select name="categoryId" defaultValue={sp.category ?? ""}>
              <option value="">None</option>
              {cats.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </Field>
        </ActionForm>
      </Card>
    </>
  );
}
