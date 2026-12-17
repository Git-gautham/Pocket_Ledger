import Link from "next/link";
import type { Category, Transaction } from "@/db/schema";
import { formatDate, formatTimeIst } from "@/lib/dates";
import { formatPaise } from "@/lib/money";
import { Amount, Badge, CategoryDot } from "@/components/ui";
import { CategoryPicker } from "./category-picker";
import { txnTitle } from "@/lib/format";
import { SwipeProvider, SwipeRow } from "./swipe-row";

export function TxnList({ rows, categories }: { rows: Transaction[]; categories: Category[] }) {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const groups = new Map<string, Transaction[]>();
  for (const t of rows) groups.set(t.txnDate, [...(groups.get(t.txnDate) ?? []), t]);
  const active = categories.filter((c) => !c.isArchived);

  return (
    <SwipeProvider categories={active.map((c) => ({ id: c.id, name: c.name, type: c.type, color: c.color }))}>
    <div className="space-y-5">
      {[...groups.entries()].map(([date, list]) => {
        const net = list.reduce((s, t) => {
          const type = t.categoryId ? byId.get(t.categoryId)?.type : undefined;
          if (type === "transfer") return s;
          return s + (t.direction === "credit" ? t.amountMinor : -t.amountMinor);
        }, 0);
        return (
          <section key={date} aria-labelledby={`d-${date}`}>
            <div className="mb-2 flex items-baseline justify-between px-1">
              <h3 id={`d-${date}`} className="text-sm font-semibold text-muted">
                {formatDate(date)}
              </h3>
              <span className="tabular text-xs text-muted">Net {formatPaise(net)}</span>
            </div>
            <ul className="divide-y divide-border overflow-hidden rounded-[var(--radius-card)] border border-border bg-surface">
              {list.map((t) => {
                const cat = t.categoryId ? byId.get(t.categoryId) : undefined;
                const title = txnTitle(t, cat?.name);
                return (
                  <SwipeRow key={t.id} id={t.id} title={title} categoryId={t.categoryId}>
                    <CategoryDot color={cat?.color} />
                    <div className="min-w-0 flex-1">
                      <Link href={`/transactions/${t.id}`} className="block truncate font-medium hover:underline">
                        {title}
                      </Link>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted">
                        <span>{t.timeEstimated ? "time unknown" : formatTimeIst(t.occurredAt)}</span>
                        {t.channel && <span>· {t.channel}</span>}
                        {t.status === "needs_review" && <Badge tone="warn">Unverified</Badge>}
                        {t.possibleDuplicate && <Badge tone="warn">Possible duplicate</Badge>}
                        {cat?.name === "Uncategorized" && <Badge tone="warn">Uncategorized</Badge>}
                        {t.categorySource === "default" && cat?.name === "Family & Friends" && <Badge>Default</Badge>}
                        {t.tags.map((tag) => (
                          <Badge key={tag}>#{tag}</Badge>
                        ))}
                      </div>
                    </div>
                    <div className="flex flex-col items-end gap-1">
                      <Amount minor={t.amountMinor} direction={t.direction} />
                      <CategoryPicker id={t.id} value={t.categoryId} categories={active} className="hidden sm:block" />
                    </div>
                  </SwipeRow>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
    </SwipeProvider>
  );
}
