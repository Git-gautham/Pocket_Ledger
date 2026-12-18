import { requireUser } from "@/lib/session";
import { cashBreakdown, cashCountDue, getCashAccount } from "@/lib/cash";
import { listCategories, listTransactions } from "@/lib/queries";
import { formatDate } from "@/lib/dates";
import { formatPaise } from "@/lib/money";
import { Card, CardTitle, EmptyState, PageHeader } from "@/components/ui";
import { CashCountForm } from "@/components/cash-count-form";
import { TxnList } from "@/components/txn-list";

export const metadata = { title: "Cash" };

export default async function CashPage() {
  const { db, user } = await requireUser();
  const account = await getCashAccount(db, user.id);
  const [b, due, recent, cats] = await Promise.all([
    cashBreakdown(db, user.id),
    cashCountDue(db, user.id),
    listTransactions(db, user.id, { account: account.id, limit: 30 }),
    listCategories(db, user.id, true),
  ]);
  const rows: [string, number, string][] = [
    ["Starting cash", b.startingMinor, ""],
    ["ATM withdrawals", b.withdrawalsMinor, "+"],
    ["Cash received", b.receivedMinor, "+"],
    ["Cash spent", b.spentMinor, "−"],
    ["Count adjustments", b.adjustmentsMinor, b.adjustmentsMinor >= 0 ? "−" : "+"],
  ];

  return (
    <>
      <PageHeader title="Cash" />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardTitle>Cash in hand</CardTitle>
          <p className={`tabular text-4xl font-semibold ${b.balanceMinor < 0 ? "text-debit" : ""}`}>{formatPaise(b.balanceMinor)}</p>
          {b.balanceMinor < 0 && (
            <p role="alert" className="mt-2 text-sm text-warn">
              Below ₹0 means some cash coming in wasn't logged, or a spend was entered twice. Count your cash to reset it.
            </p>
          )}
          <dl className="mt-4 space-y-1.5 text-sm">
            {rows.map(([label, v, sign]) => (
              <div key={label} className="flex justify-between">
                <dt className="text-muted">{label}</dt>
                <dd className="tabular">
                  {v === 0 ? "" : sign}
                  {formatPaise(Math.abs(v))}
                </dd>
              </div>
            ))}
          </dl>
          <p className="mt-3 text-xs text-muted">Starting cash is set in Settings. ATM withdrawals move money from the bank here and are not spending.</p>
        </Card>

        <Card id="count" className={due.due ? "border-accent" : ""}>
          <CardTitle>Count your cash</CardTitle>
          <p className="mb-3 text-sm text-muted">
            {due.lastAt ? `Last counted ${formatDate(due.lastAt)}.` : "Not counted yet."} Counting once a week covers small spends you didn't log: the gap is booked
            as Cash: Unaccounted.
          </p>
          <CashCountForm expectedMinor={b.balanceMinor} />
        </Card>
      </div>

      <h2 className="mb-2 mt-6 font-semibold">Recent cash activity</h2>
      {recent.rows.length === 0 ? (
        <EmptyState title="No cash entries yet">Use the + Cash button to log a spend in a few taps. It works offline too.</EmptyState>
      ) : (
        <TxnList rows={recent.rows} categories={cats} />
      )}
    </>
  );
}
