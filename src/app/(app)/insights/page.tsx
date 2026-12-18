import Link from "next/link";
import { requireUser } from "@/lib/session";
import { cn } from "@/lib/utils";
import { monthTotals } from "@/lib/queries";
import { categorySpend, monthOf, monthlyCategoryTrend } from "@/lib/insights";
import { todayIst } from "@/lib/dates";
import { formatPaise } from "@/lib/money";
import { Card, PageHeader } from "@/components/ui";
import { RankedBars, TableView, TrendRows } from "@/components/charts";
import { MonthNav } from "@/components/month-nav";

export const metadata = { title: "Insights" };

const rupees = (minor: number) => formatPaise(minor).replace(/\.00$/, "");

export default async function InsightsPage({ searchParams }: { searchParams: Promise<{ month?: string; basis?: string }> }) {
  const sp = await searchParams;
  const { db, user } = await requireUser();
  const today = todayIst();
  const month = monthOf(sp.month && sp.month <= today.slice(0, 7) ? sp.month : null);
  const basis = sp.basis === "gross" ? "gross" : "net";
  const [spend, totals, trend] = await Promise.all([
    categorySpend(db, user.id, month.start, month.end, basis),
    monthTotals(db, user.id, month.start, month.end, basis),
    monthlyCategoryTrend(db, user.id, month.key, 6, basis),
  ]);
  const q = (b: string) => {
    const u = new URLSearchParams();
    if (sp.month) u.set("month", month.key);
    if (b === "gross") u.set("basis", "gross");
    const s = u.toString();
    return `/insights${s ? `?${s}` : ""}`;
  };
  const range = `from=${month.start}&to=${month.end}`;
  const sixStart = trend.months[0].start;

  return (
    <>
      <PageHeader title="Insights">
        <div className="flex items-center gap-2">
          <div className="flex rounded-lg border border-border p-0.5 text-sm" role="group" aria-label="Amounts">
            {(["net", "gross"] as const).map((b) => (
              <Link
                key={b}
                href={q(b)}
                aria-current={basis === b ? "true" : undefined}
                title={b === "net" ? "After repayments, refunds and claims" : "What you paid, before anyone paid you back"}
                className={cn("rounded-md px-3 py-1 capitalize", basis === b ? "bg-surface-2 font-medium" : "text-muted")}
              >
                {b}
              </Link>
            ))}
          </div>
          <MonthNav monthKey={month.key} path={basis === "gross" ? "/insights?basis=gross" : "/insights"} />
        </div>
      </PageHeader>
      <p className="-mt-2 mb-4 text-xs text-muted">
        {basis === "net" ? "Net: friend repayments, refunds and spends someone else owes you are taken off." : "Gross: everything you paid, before anyone paid you back."}
      </p>

      <Card>
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="font-semibold">Spending by category, {month.label}</h2>
          <p className="tabular text-sm text-muted">
            Total <span className="font-medium text-fg">{rupees(totals.spending)}</span>
          </p>
        </div>
        <RankedBars
          total={totals.spending}
          empty={`No spending recorded for ${month.label}.`}
          data={spend.map((c) => ({
            key: c.categoryId ?? "none",
            label: c.name,
            color: c.color,
            valueMinor: c.amountMinor,
            href: c.categoryId ? `/transactions?category=${c.categoryId}&${range}` : undefined,
          }))}
        />
        <TableView
          caption={`Spending by category, ${month.label}`}
          head={["Category", "Spent", "Share"]}
          rows={spend.map((c) => [c.name, rupees(c.amountMinor), totals.spending > 0 ? `${Math.round((c.amountMinor / totals.spending) * 100)}%` : "–"])}
        />
      </Card>

      <Card className="mt-4">
        <h2 className="font-semibold">Last 6 months</h2>
        <p className="mb-3 text-xs text-muted">
          {trend.months[0].label} to {trend.months[5].label}. The green column is {month.short}; each row is scaled to its own busiest month.
        </p>
        <TrendRows
          partialLast={month.key === today.slice(0, 7)}
          months={trend.months}
          series={trend.series.slice(0, 12).map((s) => ({
            key: s.categoryId ?? "none",
            label: s.name,
            color: s.color,
            values: s.values,
            href: s.categoryId ? `/transactions?category=${s.categoryId}&from=${sixStart}&to=${month.end}` : undefined,
          }))}
        />
      </Card>
    </>
  );
}
