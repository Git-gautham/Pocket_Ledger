import { and, asc, desc, eq, isNull } from "drizzle-orm";
import { ArrowDown, ArrowUp } from "lucide-react";
import { requireUser } from "@/lib/session";
import { ruleApplyBatches, rules } from "@/db/schema";
import { listCategories } from "@/lib/queries";
import { orderRules, shadowWarnings, type RuleLike } from "@/lib/rules/engine";
import { formatDate } from "@/lib/dates";
import { formatPaise } from "@/lib/money";
import { Badge, Button, Card, CardTitle, EmptyState, PageHeader } from "@/components/ui";
import { RuleEditor } from "@/components/rule-editor";
import { listPeople } from "@/lib/claims";
import { deleteRule, moveRule, toggleRule, undoBatch } from "../actions";
import type { RuleCondition } from "@/db/schema";

export const metadata = { title: "Rules" };

function describe(c: RuleCondition): string {
  const money = (v: unknown) => formatPaise(Number(v));
  const hhmm = (v: unknown) => `${String(Math.floor(Number(v) / 60)).padStart(2, "0")}:${String(Number(v) % 60).padStart(2, "0")}`;
  const fmt = c.field === "amount" ? money : c.field === "time_of_day" ? hhmm : (v: unknown) => String(v);
  const label: Record<string, string> = { name: "payee", vpa: "UPI ID", text: "text", day_of_month: "day", time_of_day: "time", amount: "amount", direction: "direction", channel: "channel", weekday: "weekday", account: "account" };
  const op: Record<string, string> = { equals: "is", contains: "contains", regex: "matches", between: "between", gte: "≥", lte: "≤" };
  return `${label[c.field]} ${op[c.op]} ${fmt(c.value)}${c.op === "between" ? ` and ${fmt(c.value2)}` : ""}`;
}

export default async function RulesPage() {
  const { db, user } = await requireUser();
  const [list, cats, ppl, batches] = await Promise.all([
    db.select().from(rules).where(eq(rules.userId, user.id)).orderBy(asc(rules.priority), asc(rules.createdAt)),
    listCategories(db, user.id),
    listPeople(db, user.id),
    db.select().from(ruleApplyBatches).where(and(eq(ruleApplyBatches.userId, user.id), isNull(ruleApplyBatches.undoneAt))).orderBy(desc(ruleApplyBatches.appliedAt)).limit(5),
  ]);
  const warnings = shadowWarnings(list as RuleLike[]);
  const evalOrder = new Map(orderRules(list.filter((r) => r.enabled) as RuleLike[]).map((r, i) => [r.id, i + 1]));
  const catName = new Map(cats.map((c) => [c.id, c.name]));
  const ruleName = new Map(list.map((r) => [r.id, r.name]));

  return (
    <>
      <PageHeader title="Rules" />
      <p className="mb-4 text-sm text-muted">
        The most specific matching rule sets the category. Ties go to the higher rule in this list. Rules never override a category you set by hand.
      </p>
      <div className="grid gap-5 lg:grid-cols-[1fr_1fr]">
        <div className="space-y-3">
          {list.length === 0 && <EmptyState title="No rules yet">Create one here, or use "Always categorize like this" on a transaction.</EmptyState>}
          {list.map((r, i) => (
            <Card key={r.id} className={r.enabled ? "" : "opacity-60"}>
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{r.name}</p>
                  <p className="text-sm text-muted">
                    {r.conditions.map(describe).join(r.matchMode === "ALL" ? " and " : " or ")} → {catName.get(r.actions.categoryId ?? "") ?? "tags only"}
                    {r.actions.addTags?.length ? ` + #${r.actions.addTags.join(" #")}` : ""}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    <Badge>Specificity {r.specificityScore}</Badge>
                    {evalOrder.get(r.id) && <Badge>Checked #{evalOrder.get(r.id)}</Badge>}
                    <Badge>
                      {r.hitCount} hit{r.hitCount === 1 ? "" : "s"}
                      {r.lastHitAt ? `, last ${formatDate(r.lastHitAt)}` : ""}
                    </Badge>
                    {warnings.get(r.id) && <Badge tone="warn">{warnings.get(r.id)}</Badge>}
                  </div>
                </div>
                <div className="flex flex-col gap-1">
                  <form action={moveRule.bind(null, r.id, -1)}>
                    <Button size="sm" variant="ghost" disabled={i === 0} aria-label="Move up">
                      <ArrowUp className="size-4" aria-hidden />
                    </Button>
                  </form>
                  <form action={moveRule.bind(null, r.id, 1)}>
                    <Button size="sm" variant="ghost" disabled={i === list.length - 1} aria-label="Move down">
                      <ArrowDown className="size-4" aria-hidden />
                    </Button>
                  </form>
                </div>
              </div>
              <div className="mt-3 flex gap-2">
                <form action={toggleRule.bind(null, r.id, !r.enabled)}>
                  <Button size="sm" variant="secondary">
                    {r.enabled ? "Disable" : "Enable"}
                  </Button>
                </form>
                <form action={deleteRule.bind(null, r.id)}>
                  <Button size="sm" variant="danger">
                    Delete
                  </Button>
                </form>
              </div>
            </Card>
          ))}
          {batches.length > 0 && (
            <Card>
              <CardTitle>Recent retroactive applies</CardTitle>
              <ul className="space-y-2 text-sm">
                {batches.map((b) => (
                  <li key={b.id} className="flex items-center gap-2">
                    <span className="flex-1">
                      {ruleName.get(b.ruleId) ?? "Deleted rule"}: {b.affectedIds.length} changed on {formatDate(b.appliedAt)}
                    </span>
                    <form action={undoBatch.bind(null, b.id)}>
                      <Button size="sm" variant="ghost">
                        Undo
                      </Button>
                    </form>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
        <RuleEditor categories={cats} people={ppl.map((p) => ({ id: p.id, name: p.name }))} />
      </div>
    </>
  );
}
