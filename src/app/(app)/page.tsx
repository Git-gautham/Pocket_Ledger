import Link from "next/link";
import { ArrowRight, Database, Landmark, Wallet } from "lucide-react";
import { requireUser } from "@/lib/session";
import { attentionItems } from "@/lib/attention";
import { listCategories, listTransactions, monthTotals } from "@/lib/queries";
import { cashBreakdown } from "@/lib/cash";
import { latestBankBalance } from "@/lib/bank";
import { budgetProgress, categorySpend, dailySpend, monthOf, recurringForMonth, storageUsage, FREE_STORAGE_BYTES } from "@/lib/insights";
import { formatDate, formatTimeIst, todayIst } from "@/lib/dates";
import { formatPaise } from "@/lib/money";
import { Badge, Card, CardTitle, EmptyState, PageHeader, buttonClass } from "@/components/ui";
import { TxnList } from "@/components/txn-list";
import { CashFlowBar, ColumnChart, MeterList, RankedBars } from "@/components/charts";
import { MonthNav } from "@/components/month-nav";

export const metadata = { title: "Home" };

const rupees = (minor: number) => formatPaise(minor).replace(/\.00$/, "");

function mb(bytes: number) {
  return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(2)} GB` : `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;
}

export default async function Home({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const sp = await searchParams;
  const { db, user } = await requireUser();
  const today = todayIst();
  const month = monthOf(sp.month && sp.month <= today.slice(0, 7) ? sp.month : null);
  const isCurrent = month.key === today.slice(0, 7);

  const [items, totals, spend, daily, cats, cash, storage, recurring, recent, bank] = await Promise.all([
    attentionItems(db, user),
    monthTotals(db, user.id, month.start, month.end),
    categorySpend(db, user.id, month.start, month.end),
    dailySpend(db, user.id, month.start, month.end),
    listCategories(db, user.id, true),
    cashBreakdown(db, user.id),
    storageUsage(db),
    recurringForMonth(db, user.id, month, today),
    listTransactions(db, user.id, { limit: 8, from: isCurrent ? undefined : month.start, to: isCurrent ? undefined : month.end }),
    latestBankBalance(db, user.id),
  ]);
  const budgetsRows = await budgetProgress(db, user.id, month, spend, totals.spending);
  const range = `from=${month.start}&to=${month.end}`;
  // For the current month, only plot up to today; future days stay off the chart.
  const plotted = isCurrent ? daily.filter((d) => d.date <= today) : daily;
  const pending = recurring.filter((r) => r.status !== "received");

  return (
    <>
      <PageHeader title={month.label}>
        <MonthNav monthKey={month.key} path="/" />
      </PageHeader>

      {!user.settings.onboarded && (
        <Card className="mb-4 border-accent bg-accent-soft">
          <p className="font-medium">Finish setup</p>
          <p className="mt-1 text-sm text-muted">
            Set your tracking start date (default {formatDate(user.trackingStartDate)}), starting cash and your account's last 3 digits, then connect forwarding.
          </p>
          <Link href="/settings" className={buttonClass("primary", "sm", "mt-3")}>
            Open Settings
          </Link>
        </Card>
      )}

      {/* Balances right now, whatever month is shown below. */}
      <div className="mb-3 grid grid-cols-2 gap-3">
        <Link href="/transactions" className="block">
          <Card className="h-full p-3 hover:bg-surface-2 sm:p-4">
            <p className="flex items-center gap-1.5 text-xs text-muted">
              <Landmark className="size-4" aria-hidden /> Bank balance
            </p>
            {bank ? (
              <>
                <p className={`tabular mt-1 text-xl font-semibold sm:text-2xl ${bank.balanceMinor < 0 ? "text-debit" : ""}`}>{formatPaise(bank.balanceMinor)}</p>
                <p className="mt-0.5 text-[11px] text-muted">
                  {bank.lastDigits ? `XXX${bank.lastDigits} · ` : ""}as of {formatDate(bank.at)}
                  {bank.timeEstimated ? "" : `, ${formatTimeIst(bank.at)}`}
                </p>
              </>
            ) : (
              <p className="mt-1 text-sm text-muted">Shows after the next bank alert</p>
            )}
          </Card>
        </Link>
        <Link href="/cash" className="block">
          <Card className="h-full p-3 hover:bg-surface-2 sm:p-4">
            <p className="flex items-center gap-1.5 text-xs text-muted">
              <Wallet className="size-4" aria-hidden /> Cash in hand
            </p>
            <p className={`tabular mt-1 text-xl font-semibold sm:text-2xl ${cash.balanceMinor < 0 ? "text-debit" : ""}`}>{formatPaise(cash.balanceMinor)}</p>
          </Card>
        </Link>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          ["Income", totals.income, "text-credit"],
          ["Spending", totals.spending, "text-debit"],
          ["SIP", totals.investing, "text-fg"],
          ["Net savings", totals.net, totals.net >= 0 ? "text-credit" : "text-debit"],
        ].map(([label, v, cls]) => (
          <Card key={label as string} className="p-3 sm:p-4">
            <p className="text-xs text-muted">{label as string}</p>
            <p className={`tabular mt-1 text-lg font-semibold sm:text-xl ${cls}`}>{formatPaise(v as number)}</p>
          </Card>
        ))}
      </div>

      <Card className="mt-4">
        <CardTitle>Where this month's income went</CardTitle>
        {totals.income === 0 && totals.spending === 0 && totals.investing === 0 ? (
          <p className="text-sm text-muted">No income or spending recorded for {month.label} yet.</p>
        ) : (
          <CashFlowBar incomeMinor={Math.max(0, totals.income)} spentMinor={Math.max(0, totals.spending)} investedMinor={Math.max(0, totals.investing)} />
        )}
      </Card>

      {isCurrent && (
        <Card className="mt-4">
          <CardTitle>Needs attention</CardTitle>
          {items.length === 0 ? (
            <p className="text-sm text-muted">All clear. Nothing needs you right now.</p>
          ) : (
            <ul className="divide-y divide-border">
              {items.map((i) => (
                <li key={i.key}>
                  <Link href={i.href} className="flex items-center gap-3 py-2.5 hover:opacity-80">
                    <Badge tone={i.tone === "neutral" ? "accent" : i.tone}>{["no-alerts", "gmail-code", "cash-count", "storage"].includes(i.key) ? "!" : i.count}</Badge>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium">{i.title}</p>
                      <p className="truncate text-xs text-muted">{i.detail}</p>
                    </div>
                    <ArrowRight className="size-4 text-muted" aria-hidden />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="font-semibold">Top categories</h2>
            <Link href={`/insights${isCurrent ? "" : `?month=${month.key}`}`} className="text-sm text-accent">
              All categories
            </Link>
          </div>
          <RankedBars
            total={totals.spending}
            empty="No spending yet this month."
            data={spend.slice(0, 6).map((c) => ({
              key: c.categoryId ?? "none",
              label: c.name,
              color: c.color,
              valueMinor: c.amountMinor,
              href: c.categoryId ? `/transactions?category=${c.categoryId}&${range}` : undefined,
            }))}
          />
        </Card>

        <Card>
          <h2 className="mb-3 font-semibold">Daily spending</h2>
          {plotted.every((d) => d.spendMinor === 0) ? (
            <p className="text-sm text-muted">No spending yet this month.</p>
          ) : (
            <ColumnChart
              title={`Daily spending, ${month.label}`}
              data={plotted.map((d) => ({
                key: d.date,
                label: String(Number(d.date.slice(8))),
                note: formatDate(d.date),
                valueMinor: d.spendMinor,
                href: `/transactions?from=${d.date}&to=${d.date}`,
              }))}
            />
          )}
        </Card>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="font-semibold">Budgets</h2>
            <Link href="/budgets" className="text-sm text-accent">
              {budgetsRows.length ? "Edit" : "Set budgets"}
            </Link>
          </div>
          {budgetsRows.length === 0 ? (
            <p className="text-sm text-muted">No budgets yet. Budgets show as bars here; there are no alerts.</p>
          ) : (
            <MeterList
              data={budgetsRows.map((b) => ({
                key: b.id,
                label: b.name,
                color: b.categoryId ? b.color : undefined,
                value: b.spentMinor,
                limit: b.budgetMinor,
                valueText: `${rupees(b.spentMinor)} of ${rupees(b.budgetMinor)}`,
                href: b.categoryId ? `/transactions?category=${b.categoryId}&${range}` : undefined,
              }))}
            />
          )}
        </Card>

        <div className="grid content-start gap-4">
          {storage && (
            <Card>
              <p className="mb-2 flex items-center gap-2 text-xs text-muted">
                <Database className="size-4" aria-hidden /> Storage on the free plan
              </p>
              <MeterList data={[{ key: "db", label: "Database", value: storage.bytes, limit: FREE_STORAGE_BYTES, valueText: `${mb(storage.bytes)} of 1 GB` }]} />
            </Card>
          )}
        </div>
      </div>

      {recurring.length > 0 && (
        <Card className="mt-4">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="font-semibold">Recurring</h2>
            <Link href={`/recurring${isCurrent ? "" : `?month=${month.key}`}`} className="text-sm text-accent">
              {recurring.length - pending.length} of {recurring.length} done
            </Link>
          </div>
          {pending.length === 0 ? (
            <p className="text-sm text-muted">Everything expected this month has come through.</p>
          ) : (
            <ul className="divide-y divide-border">
              {pending.slice(0, 4).map((r) => (
                <li key={r.id} className="flex items-center gap-3 py-2 text-sm">
                  <span className="min-w-0 flex-1 truncate">{r.name}</span>
                  <span className="tabular text-muted">{rupees(r.expectedAmountMinor)}</span>
                  <Badge tone={r.status === "upcoming" ? "neutral" : r.status === "late" ? "warn" : "danger"}>
                    {r.status === "upcoming" ? `Due ${r.dayOfMonth}` : r.status === "late" ? "Late" : "Missed"}
                  </Badge>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      <div className="mt-6 mb-2 flex items-center justify-between">
        <h2 className="font-semibold">{isCurrent ? "Recent" : `Latest in ${month.label}`}</h2>
        <Link href={isCurrent ? "/transactions" : `/transactions?${range}`} className="text-sm text-accent">
          See all
        </Link>
      </div>
      {recent.rows.length === 0 ? (
        <EmptyState title="No transactions yet">Bank alerts appear here within about a minute of arriving.</EmptyState>
      ) : (
        <TxnList rows={recent.rows} categories={cats} />
      )}
    </>
  );
}
