import Link from "next/link";
import { requireUser } from "@/lib/session";
import { listCategories, listTransactions, type TxnFilters } from "@/lib/queries";
import { Button, EmptyState, Input, PageHeader, Select, buttonClass } from "@/components/ui";
import { TxnList } from "@/components/txn-list";

export const metadata = { title: "Transactions" };

type SP = Record<string, string | undefined>;

export default async function TransactionsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const { db, user } = await requireUser();
  const filters: TxnFilters = {
    q: sp.q?.slice(0, 80) || undefined,
    category: sp.category && /^[0-9a-f-]{36}$/.test(sp.category) ? sp.category : undefined,
    direction: sp.direction === "debit" || sp.direction === "credit" ? sp.direction : undefined,
    status: sp.status === "review" ? "review" : undefined,
    source: sp.source === "email" || sp.source === "manual" || sp.source === "statement" ? sp.source : undefined,
    from: sp.from && /^\d{4}-\d{2}-\d{2}$/.test(sp.from) ? sp.from : undefined,
    to: sp.to && /^\d{4}-\d{2}-\d{2}$/.test(sp.to) ? sp.to : undefined,
    limit: Number(sp.limit) || 50,
  };
  const [{ rows, hasMore, limit }, cats] = await Promise.all([listTransactions(db, user.id, filters), listCategories(db, user.id, true)]);
  const more = new URLSearchParams(Object.entries(sp).filter(([, v]) => v) as [string, string][]);
  more.set("limit", String(limit + 50));
  const anyFilter = Object.entries(filters).some(([k, v]) => k !== "limit" && v);

  return (
    <>
      <PageHeader title="Transactions" />
      <form className="mb-5 grid grid-cols-2 gap-2 sm:grid-cols-6" role="search">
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
