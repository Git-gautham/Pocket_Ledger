import Link from "next/link";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { ChevronLeft } from "lucide-react";
import { categories as categoriesTable, type Transaction } from "@/db/schema";
import { requireUser } from "@/lib/session";
import { linkCandidatesForLine, statementView } from "@/lib/statements/service";
import { amtOf, dirOf, type ConflictType } from "@/lib/statements/reconcile";
import { formatDate } from "@/lib/dates";
import { formatPaise } from "@/lib/money";
import { txnTitle } from "@/lib/format";
import { Badge, Card, PageHeader } from "@/components/ui";
import { AuditBoard, type BoardConflict, type BoardLine, type BoardTxn } from "@/components/audit-board";

export const metadata = { title: "Statement audit" };

export default async function StatementPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const { db, user } = await requireUser();
  const v = await statementView(db, user.id, id);
  if (!v) notFound();
  const cats = await db.select().from(categoriesTable).where(eq(categoriesTable.userId, user.id));
  const catName = new Map(cats.map((c) => [c.id, c.name]));

  const toLine = (l: (typeof v.lines)[number]): BoardLine => ({
    id: l.id,
    lineNo: l.lineNo,
    date: l.date,
    narration: l.narration,
    ref: l.ref,
    parsedName: l.parsedName,
    amountMinor: amtOf(l),
    direction: dirOf(l),
    hint: l.hint,
  });
  const toTxn = (t: Transaction): BoardTxn => ({
    id: t.id,
    date: t.txnDate,
    title: txnTitle(t),
    amountMinor: t.amountMinor,
    direction: t.direction,
    status: t.status,
    deleted: Boolean(t.deletedAt),
    category: t.categoryId ? (catName.get(t.categoryId) ?? null) : null,
  });
  const lineById = new Map(v.lines.map((l) => [l.id, l]));
  const txnById = new Map(v.ledger.map((t) => [t.id, t]));

  const conflicts: BoardConflict[] = await Promise.all(
    v.conflicts.map(async (c) => ({
      id: c.id,
      type: c.type as ConflictType,
      status: c.status,
      resolution: c.resolution,
      note: c.note,
      details: c.details,
      lines: c.lineIds.map((x) => lineById.get(x)).filter((x) => x !== undefined).map(toLine),
      txns: c.transactionIds.map((x) => txnById.get(x)).filter((x) => x !== undefined).map(toTxn),
      candidates: c.type === "MISSING_IN_APP" && c.status === "open" && c.lineIds[0] ? (await linkCandidatesForLine(db, user.id, c.lineIds[0])).slice(0, 8).map(toTxn) : [],
    })),
  );

  const s = v.statement;
  const matchedLines = new Set(v.matches.map((m) => m.statementLineId));
  const pct = v.lines.length ? Math.round((matchedLines.size / v.lines.length) * 100) : 0;
  const credits = v.lines.reduce((a, l) => a + (l.creditMinor ?? 0), 0);
  const debits = v.lines.reduce((a, l) => a + (l.debitMinor ?? 0), 0);
  const open = v.conflicts.filter((c) => c.status === "open");
  const byType = Object.entries(open.reduce<Record<string, number>>((m, c) => ({ ...m, [c.type]: (m[c.type] ?? 0) + 1 }), {}));
  const matchOf = new Map(v.matches.map((m) => [m.statementLineId, m]));
  const conflictLines = new Set(open.flatMap((c) => c.lineIds));
  const matchedTxns = new Set(v.matches.map((m) => m.transactionId));
  const unmatchedLedger = v.ledger.filter((t) => !matchedTxns.has(t.id) && !t.deletedAt && t.status !== "void" && (!s.periodStart || t.txnDate >= s.periodStart) && (!s.periodEnd || t.txnDate <= s.periodEnd));

  return (
    <>
      <Link href="/statements" className="mb-2 inline-flex items-center gap-1 text-sm text-muted hover:text-fg">
        <ChevronLeft className="size-4" aria-hidden /> Statements
      </Link>
      <PageHeader title={s.periodStart && s.periodEnd ? `${formatDate(s.periodStart)} – ${formatDate(s.periodEnd)}` : "Statement"}>
        {s.status === "complete" ? <Badge tone="accent">Audited ✓</Badge> : <Badge tone={open.length ? "warn" : "neutral"}>{open.length ? `${open.length} to decide` : "Ready to finish"}</Badge>}
      </PageHeader>

      <Card className="mb-5">
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm sm:grid-cols-4">
          <div>
            <dt className="text-muted">Matched</dt>
            <dd className="text-lg font-semibold tabular">{pct}%</dd>
            <dd className="text-xs text-muted">
              {matchedLines.size} of {v.lines.length} lines
            </dd>
          </div>
          <div>
            <dt className="text-muted">Money in</dt>
            <dd className="tabular text-credit">{formatPaise(credits)}</dd>
          </div>
          <div>
            <dt className="text-muted">Money out</dt>
            <dd className="tabular">{formatPaise(debits)}</dd>
          </div>
          <div>
            <dt className="text-muted">Balance</dt>
            <dd className="tabular">
              {s.openingBalanceMinor !== null ? formatPaise(s.openingBalanceMinor) : "—"} → {s.closingBalanceMinor !== null ? formatPaise(s.closingBalanceMinor) : "—"}
            </dd>
          </div>
        </dl>
        {byType.length > 0 && (
          <p className="mt-3 text-xs text-muted">
            Open: {byType.map(([t, n]) => `${n} ${t.toLowerCase().replace(/_/g, " ")}`).join(" · ")}
          </p>
        )}
        {s.warnings.map((w) => (
          <p key={w} className="mt-2 rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">
            {w}
          </p>
        ))}
      </Card>

      <AuditBoard
        statementId={s.id}
        conflicts={conflicts}
        categories={cats.filter((c) => !c.isArchived && c.type !== "transfer").map((c) => ({ id: c.id, name: c.name, type: c.type }))}
        unparsed={s.unparsed}
        complete={s.status === "complete"}
        completeNote={s.auditNote}
      />

      {/* Two panes: statement lines next to what they matched in the ledger. */}
      <details className="mt-6">
        <summary className="cursor-pointer text-sm font-medium">Statement ⇄ ledger, line by line</summary>
        <div className="mt-3 overflow-x-auto rounded-[var(--radius-card)] border border-border">
          <table className="w-full min-w-[640px] text-sm">
            <thead className="bg-surface-2 text-left text-xs text-muted">
              <tr>
                <th className="px-3 py-2 font-medium">Statement</th>
                <th className="px-3 py-2 text-right font-medium">Amount</th>
                <th className="px-3 py-2 font-medium">Ledger</th>
                <th className="px-3 py-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {v.lines.map((l) => {
                const m = matchOf.get(l.id);
                const t = m ? txnById.get(m.transactionId) : undefined;
                const diffAmt = t && t.amountMinor !== amtOf(l);
                const diffDate = t && t.txnDate !== l.date;
                return (
                  <tr key={l.id}>
                    <td className="max-w-64 px-3 py-2">
                      <span className="text-muted">{formatDate(l.date)}</span> <span className="truncate">{l.parsedName ?? l.narration}</span>
                    </td>
                    <td className={`px-3 py-2 text-right tabular ${l.creditMinor ? "text-credit" : ""}`}>
                      {l.creditMinor ? "+" : "−"}
                      {formatPaise(amtOf(l))}
                    </td>
                    <td className="max-w-64 px-3 py-2">
                      {t ? (
                        <Link href={`/transactions/${t.id}`} className="hover:underline">
                          <span className={diffDate ? "font-semibold text-warn" : "text-muted"}>{formatDate(t.txnDate)}</span> {txnTitle(t)}{" "}
                          {diffAmt && <span className="font-semibold text-warn">{formatPaise(t.amountMinor)}</span>}
                        </Link>
                      ) : (
                        <span className="text-muted">—</span>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      {conflictLines.has(l.id) ? <Badge tone="warn">To decide</Badge> : m ? <Badge tone="accent">{m.confidence < 0.6 ? "Matched (low confidence)" : "Matched"}</Badge> : <Badge>Decided</Badge>}
                    </td>
                  </tr>
                );
              })}
              {unmatchedLedger.map((t) => (
                <tr key={t.id}>
                  <td className="px-3 py-2 text-muted">—</td>
                  <td className="px-3 py-2 text-right tabular">{formatPaise(t.amountMinor)}</td>
                  <td className="px-3 py-2">
                    <Link href={`/transactions/${t.id}`} className="hover:underline">
                      <span className="text-muted">{formatDate(t.txnDate)}</span> {txnTitle(t)}
                    </Link>
                  </td>
                  <td className="px-3 py-2">
                    <Badge tone="warn">Only in the app</Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </>
  );
}
