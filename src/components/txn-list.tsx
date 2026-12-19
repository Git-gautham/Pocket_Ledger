import Link from "next/link";
import type { Category } from "@/db/schema";
import type { TxnRow } from "@/lib/queries";
import { formatDate, formatTimeIst } from "@/lib/dates";
import { formatPaise } from "@/lib/money";
import { Amount, Badge, CategoryDot } from "@/components/ui";
import { CategoryPicker } from "./category-picker";
import { txnTitle } from "@/lib/format";
import { SwipeProvider, SwipeRow } from "./swipe-row";
import { listPeople, rowFlags } from "@/lib/claims";
import { requireUser } from "@/lib/session";

export async function TxnList({ rows, categories }: { rows: TxnRow[]; categories: Category[] }) {
  const { db, user } = await requireUser();
  const [flags, ppl] = await Promise.all([rowFlags(db, user.id, rows.map((r) => r.id)), listPeople(db, user.id)]);
  const person = ppl[0]?.name ?? "Mom";
  const linkable = new Set(flags.linkable);
  const split = new Set(flags.split);
  const byId = new Map(categories.map((c) => [c.id, c]));
  const groups = new Map<string, TxnRow[]>();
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
                  <SwipeRow key={t.id} id={t.id} title={title} categoryId={t.categoryId} direction={t.direction} reimbursable={Boolean(flags.reimbursable[t.id])} person={person}>
                    <CategoryDot color={cat?.color} />
                    <div className="min-w-0 flex-1">
                      <Link href={`/transactions/${t.id}`} className="block break-words font-medium hover:underline">
                        {title}
                      </Link>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted">
                        <span>{t.timeEstimated ? "time unknown" : formatTimeIst(t.occurredAt)}</span>
                        {t.channel && <span>· {t.channel}</span>}
                        {t.reconciliationState === "audited" && <Badge tone="accent">Audited ✓</Badge>}
                        {t.reconciliationState === "edited_after_audit" && <Badge tone="warn">Edited after audit</Badge>}
                        {t.status === "void" && <Badge tone="danger">Failed</Badge>}
                        {t.status === "needs_review" && <Badge tone="warn">Unverified</Badge>}
                        {t.possibleDuplicate && <Badge tone="warn">Possible duplicate</Badge>}
                        {cat?.name === "Uncategorized" && <Badge tone="warn">Uncategorized</Badge>}
                        {t.categorySource === "default" && cat?.name === "Family & Friends" && <Badge>Default</Badge>}
                        {flags.reimbursable[t.id] && <Badge tone="accent">{flags.reimbursable[t.id]}</Badge>}
                        {split.has(t.id) && <Badge>Split</Badge>}
                        {flags.covered[t.id] ? <Badge>Net {formatPaise(t.amountMinor - flags.covered[t.id])}</Badge> : null}
                        {linkable.has(t.id) && (
                          <Link href={`/transactions/${t.id}#settle`} className="rounded-full border border-dashed border-border px-2 py-0.5 text-[11px] text-accent hover:bg-surface-2">
                            Possible refund or repayment? Link it
                          </Link>
                        )}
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
