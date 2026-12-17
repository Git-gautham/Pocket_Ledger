import Link from "next/link";
import { and, desc, eq, isNull } from "drizzle-orm";
import { requireUser } from "@/lib/session";
import { attentionItems, ruleSuggestions } from "@/lib/attention";
import { sourceEmails } from "@/db/schema";
import { decrypt } from "@/lib/crypto";
import { formatDate } from "@/lib/dates";
import { Badge, Button, Card, CardTitle, EmptyState, PageHeader } from "@/components/ui";
import { ActionButton } from "@/components/action-button";
import { acceptSuggestion, dismissEmail, reparse } from "../actions";

export const metadata = { title: "Needs attention" };

export default async function AttentionPage() {
  const { db, user } = await requireUser();
  const [items, suggestions, failed] = await Promise.all([
    attentionItems(db, user),
    ruleSuggestions(db, user.id),
    db
      .select()
      .from(sourceEmails)
      .where(and(eq(sourceEmails.userId, user.id), eq(sourceEmails.parseStatus, "failed"), isNull(sourceEmails.resolvedAt)))
      .orderBy(desc(sourceEmails.receivedAt))
      .limit(50),
  ]);

  return (
    <>
      <PageHeader title="Needs attention" />
      {items.length === 0 && <EmptyState title="All clear">Nothing needs you right now.</EmptyState>}
      <div className="space-y-4">
        {items
          .filter((i) => i.key !== "failed" && i.key !== "suggest")
          .map((i) => (
            <Card key={i.key} className="flex items-center gap-3">
              <Badge tone={i.tone === "neutral" ? "accent" : i.tone}>{i.key === "no-alerts" || i.key === "gmail-code" || i.key === "cash-count" ? "!" : i.count}</Badge>
              <div className="flex-1">
                <p className="font-medium">{i.title}</p>
                <p className="text-sm text-muted">{i.detail}</p>
              </div>
              <Link href={i.href} className="text-sm text-accent">
                Open
              </Link>
            </Card>
          ))}

        {suggestions.length > 0 && (
          <Card id="suggestions">
            <CardTitle>Rule suggestions</CardTitle>
            <ul className="divide-y divide-border">
              {suggestions.map((s) => (
                <li key={s.counterparty + s.categoryId} className="flex flex-wrap items-center gap-3 py-2.5">
                  <p className="flex-1 text-sm">
                    You put <strong>{s.counterparty}</strong> in <strong>{s.categoryName}</strong> {s.times} times. Always do that?
                  </p>
                  <ActionButton action={acceptSuggestion.bind(null, s.counterparty, s.categoryId)} label="Create rule" variant="primary" render={() => "Rule created"} />
                </li>
              ))}
            </ul>
          </Card>
        )}

        {failed.length > 0 && (
          <Card id="emails">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="mb-0">Emails we couldn't read ({failed.length})</CardTitle>
              <ActionButton
                action={reparse}
                label="Re-parse all"
                render={(r) => {
                  const o = r as { retried: number; parsed: number };
                  return `${o.parsed} of ${o.retried} parsed`;
                }}
              />
            </div>
            <p className="mb-3 text-sm text-muted">
              Fix the cause (account digits, or a template in{" "}
              <Link className="text-accent underline" href="/settings#templates">
                Settings → Templates
              </Link>
              ), then re-parse. Dismiss alerts that aren't transactions.
            </p>
            <ul className="space-y-3">
              {failed.map((e) => {
                let text = "";
                try {
                  text = e.cleanedBodyEnc ? decrypt(e.cleanedBodyEnc) : "";
                } catch {
                  text = "(cannot decrypt)";
                }
                return (
                  <li key={e.id} className="rounded-xl border border-border p-3">
                    <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted">
                      <span>{formatDate(e.receivedAt)}</span>
                      <span>· {e.subject ?? "(no subject)"}</span>
                    </div>
                    <p className="text-sm text-debit">{e.error}</p>
                    <p className="mt-2 rounded-lg bg-surface-2 p-2 font-mono text-xs">{text}</p>
                    <form action={dismissEmail.bind(null, e.id)} className="mt-2">
                      <Button size="sm" variant="ghost">
                        Dismiss
                      </Button>
                    </form>
                  </li>
                );
              })}
            </ul>
          </Card>
        )}
      </div>
    </>
  );
}
