import Link from "next/link";
import { requireUser } from "@/lib/session";
import { listCategories, listTransactions, type TxnFilters } from "@/lib/queries";
import { Button, Card, EmptyState, Input, PageHeader, Select, buttonClass } from "@/components/ui";
import { TxnList } from "@/components/txn-list";
import { CalendarGrid } from "@/components/charts";
import { MonthNav } from "@/components/month-nav";
import { dailyCounts, dailySpend, monthOf } from "@/lib/insights";
import { formatDate, todayIst } from "@/lib/dates";
import { cn } from "@/lib/utils";

export const metadata = { title: "Transactions" };

type SP = Record<string, string | undefined>;

export default async function TransactionsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const { db, user } = await requireUser();
  const calendar = sp.view === "calendar";
  const today = todayIst();
  const month = monthOf(sp.month && sp.month <= today.slice(0, 7) ? sp.month : null);
  const day = calendar && sp.day && sp.day.startsWith(month.key) && /^\d{4}-\d{2}-\d{2}$/.test(sp.day) ? sp.day : null;
  if (calendar) {
    // The calendar drives the date range: the selected day, else the whole month.
    sp.from = day ?? month.start;
    sp.to = day ?? month.end;
  }
  const filters: TxnFilters = {
    q: sp.q?.slice(0, 80) || undefined,
    category: sp.category && /^[0-9a-f-]{36}$/.test(sp.category) ? sp.category : undefined,
    direction: sp.direction === "debit" || sp.direction === "credit" ? sp.direction : undefined,
    status: sp.status === "review" ? "review" : sp.status === "linkable" ? "linkable" : undefined,
    audit: sp.audit === "audited" || sp.audit === "edited_after_audit" || sp.audit === "none" ? sp.audit : undefined,
    source: sp.source === "email" || sp.source === "manual" || sp.source === "statement" ? sp.source : undefined,
    from: sp.from && /^\d{4}-\d{2}-\d{2}$/.test(sp.from) ? sp.from : undefined,
    to: sp.to && /^\d{4}-\d{2}-\d{2}$/.test(sp.to) ? sp.to : undefined,
    limit: Number(sp.limit) || 50,
  };
  const [{ rows, hasMore, limit }, cats] = await Promise.all([listTransactions(db, user.id, filters), listCategories(db, user.id, true)]);
  const more = new URLSearchParams(Object.entries(sp).filter(([, v]) => v) as [string, string][]);
  more.set("limit", String(limit + 50));
  const anyFilter = Object.entries(filters).some(([k, v]) => k !== "limit" && v);
  const [spend, counts] = calendar
    ? await Promise.all([dailySpend(db, user.id, month.start, month.end), dailyCounts(db, user.id, month.start, month.end)])
    : [[], new Map<string, number>()];
  const calBase = `/transactions?view=calendar${month.key === today.slice(0, 7) ? "" : `&month=${month.key}`}`;

  return (
    <>
      <PageHeader title="Transactions">
        <div className="flex rounded-lg border border-border p-0.5 text-sm" role="group" aria-label="View">
          <Link href="/transactions" aria-current={!calendar ? "page" : undefined} className={cn("rounded-md px-3 py-1", !calendar ? "bg-surface-2 font-medium" : "text-muted")}>
            List
          </Link>
          <Link href="/transactions?view=calendar" aria-current={calendar ? "page" : undefined} className={cn("rounded-md px-3 py-1", calendar ? "bg-surface-2 font-medium" : "text-muted")}>
            Calendar
          </Link>
        </div>
      </PageHeader>
      {calendar && (
        <Card className="mb-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="font-semibold">{month.label}</h2>
            <MonthNav monthKey={month.key} path="/transactions?view=calendar" />
          </div>
          <CalendarGrid monthKey={month.key} selected={day} baseHref={calBase} days={spend.map((d) => ({ ...d, count: counts.get(d.date) ?? 0 }))} />
          <p className="mt-3 text-xs text-muted">
            Darker days had more spending. {day ? <>Showing {formatDate(day)}. <Link href={calBase} scroll={false} className="text-accent">Show the whole month</Link></> : "Tap a day to see its transactions."}
          </p>
        </Card>
      )}
      <form className={cn("mb-5 grid grid-cols-2 gap-2 sm:grid-cols-6", calendar && "hidden")} role="search">
        <Input name="q" placeholder="Search payee, note, ref, tag" defaultValue={filters.q} className="col-span-2" aria-label="Search" />
        <Select name="category" defaultValue={filters.category ?? ""} aria-label="Category">
          <option value="">All categories</option>
          {cats.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
              {c.isArchived ? " (archived)" : ""}
            </option>
          ))}
        </Select>
        <Select name="direction" defaultValue={filters.direction ?? ""} aria-label="Direction">
          <option value="">In and out</option>
          <option value="debit">Money out</option>
          <option value="credit">Money in</option>
        </Select>
        <Select name="status" defaultValue={filters.status ?? ""} aria-label="Status">
          <option value="">Any status</option>
          <option value="review">Needs review</option>
          <option value="linkable">Possible refund or repayment</option>
        </Select>
        <Select name="audit" defaultValue={filters.audit ?? ""} aria-label="Audit">
          <option value="">Audited or not</option>
          <option value="audited">Audited</option>
          <option value="edited_after_audit">Edited after audit</option>
          <option value="none">Not audited yet</option>
        </Select>
        <div className="flex gap-2">
          <Button type="submit" className="flex-1">
            Filter
          </Button>
          {anyFilter && (
            <Link href="/transactions" className={buttonClass("ghost")}>
              Clear
            </Link>
          )}
        </div>
        <Input type="date" name="from" defaultValue={filters.from} aria-label="From date" />
        <Input type="date" name="to" defaultValue={filters.to} aria-label="To date" />
      </form>
      {rows.length === 0 ? (
        <EmptyState title={anyFilter ? "No matches" : "No transactions yet"}>
          {anyFilter ? "Try a wider filter." : "Bank alerts appear here within about a minute of arriving."}
        </EmptyState>
      ) : (
        <>
          <TxnList rows={rows} categories={cats} />
          {hasMore && (
            <div className="mt-6 text-center">
              <Link href={`/transactions?${more}`} scroll={false} className={buttonClass("secondary")}>
                Load more
              </Link>
            </div>
          )}
        </>
      )}
    </>
  );
}
