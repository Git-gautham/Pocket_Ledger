import { eq } from "drizzle-orm";
import { budgets } from "@/db/schema";
import { requireUser } from "@/lib/session";
import { listCategories, monthTotals } from "@/lib/queries";
import { categorySpend, monthOf } from "@/lib/insights";
import { formatPaise } from "@/lib/money";
import { Card, Input, PageHeader } from "@/components/ui";
import { ActionForm } from "@/components/action-form";
import { saveBudgets } from "../actions";

export const metadata = { title: "Budgets" };

const rupees = (minor: number) => formatPaise(minor).replace(/\.00$/, "");
const asInput = (minor?: number) => (minor ? String(minor / 100) : "");

export default async function BudgetsPage() {
  const { db, user } = await requireUser();
  const month = monthOf(null);
  const [cats, rows, spend, totals] = await Promise.all([
    listCategories(db, user.id),
    db.select().from(budgets).where(eq(budgets.userId, user.id)),
    categorySpend(db, user.id, month.start, month.end),
    monthTotals(db, user.id, month.start, month.end),
  ]);
  const byCat = new Map(rows.map((b) => [b.categoryId ?? "all", b.amountMinor]));
  const spent = new Map(spend.map((s) => [s.categoryId, s.amountMinor]));
  const expense = cats.filter((c) => c.type === "expense");

  return (
    <>
      <PageHeader title="Budgets" />
      <p className="mb-4 text-sm text-muted">
        Monthly amounts in rupees. Leave a box empty for no budget. Budgets only draw bars on Home; you won't get alerts.
      </p>
      <Card>
        <ActionForm action={saveBudgets} submitLabel="Save budgets" className="space-y-4">
          <div className="grid grid-cols-[1fr_8rem] items-center gap-x-3 gap-y-2 sm:grid-cols-[1fr_10rem_8rem]">
            <span className="text-xs font-medium text-muted">Category</span>
            <span className="text-xs font-medium text-muted">Budget (₹)</span>
            <span className="hidden text-right text-xs font-medium text-muted sm:block">Spent in {month.short}</span>

            <label htmlFor="budget_all" className="text-sm font-medium">
              All spending
            </label>
            <Input id="budget_all" name="budget_all" inputMode="decimal" defaultValue={asInput(byCat.get("all"))} placeholder="—" />
            <span className="tabular hidden text-right text-sm text-muted sm:block">{rupees(totals.spending)}</span>

            {expense.map((c) => (
              <div key={c.id} className="contents">
                <label htmlFor={`budget_${c.id}`} className="flex min-w-0 items-center gap-2 text-sm">
                  <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: c.color ?? "var(--deemph)" }} />
                  <span className="truncate">{c.name}</span>
                </label>
                <Input id={`budget_${c.id}`} name={`budget_${c.id}`} inputMode="decimal" defaultValue={asInput(byCat.get(c.id))} placeholder="—" />
                <span className="tabular hidden text-right text-sm text-muted sm:block">{rupees(spent.get(c.id) ?? 0)}</span>
              </div>
            ))}
          </div>
        </ActionForm>
      </Card>
    </>
  );
}
