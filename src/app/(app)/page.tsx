import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { requireUser } from "@/lib/session";
import { attentionItems } from "@/lib/attention";
import { listCategories, listTransactions, monthTotals } from "@/lib/queries";
import { todayIst, formatDate } from "@/lib/dates";
import { formatPaise } from "@/lib/money";
import { Badge, Card, CardTitle, EmptyState, PageHeader, buttonClass } from "@/components/ui";
import { TxnList } from "@/components/txn-list";

export const metadata = { title: "Home" };

function monthBounds(today: string) {
  const [y, m] = today.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const mm = String(m).padStart(2, "0");
  return { start: `${y}-${mm}-01`, end: `${y}-${mm}-${last}`, label: new Date(Date.UTC(y, m - 1, 1)).toLocaleString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }) };
}

export default async function Home() {
  const { db, user } = await requireUser();
  const month = monthBounds(todayIst());
  const [items, totals, recent, cats] = await Promise.all([
    attentionItems(db, user),
    monthTotals(db, user.id, month.start, month.end),
    listTransactions(db, user.id, { limit: 10 }),
    listCategories(db, user.id, true),
  ]);

  return (
    <>
      <PageHeader title={month.label} />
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

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          ["Income", totals.income, "text-credit"],
          ["Spending", totals.spending, "text-debit"],
          ["SIP", totals.investing, "text-accent"],
          ["Net savings", totals.net, totals.net >= 0 ? "text-credit" : "text-debit"],
        ].map(([label, v, cls]) => (
          <Card key={label as string} className="p-3 sm:p-4">
            <p className="text-xs text-muted">{label as string}</p>
            <p className={`tabular mt-1 text-lg font-semibold sm:text-xl ${cls}`}>{formatPaise(v as number)}</p>
          </Card>
        ))}
      </div>

      <Card className="mt-4">
        <CardTitle>Needs attention</CardTitle>
        {items.length === 0 ? (
          <p className="text-sm text-muted">All clear. Nothing needs you right now.</p>
        ) : (
          <ul className="divide-y divide-border">
            {items.map((i) => (
              <li key={i.key}>
                <Link href={i.href} className="flex items-center gap-3 py-2.5 hover:opacity-80">
                  <Badge tone={i.tone === "neutral" ? "accent" : i.tone}>{i.key === "no-alerts" || i.key === "gmail-code" || i.key === "cash-count" ? "!" : i.count}</Badge>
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

      <div className="mt-6 mb-2 flex items-center justify-between">
        <h2 className="font-semibold">Recent</h2>
        <Link href="/transactions" className="text-sm text-accent">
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
