"use client";

import Link from "next/link";
import { useMemo, useState, useTransition } from "react";
import { ChevronLeft, ChevronRight, Undo2 } from "lucide-react";
import { bulkCreateMissing, ignoreUnparsed, markComplete, removeStatement, resolve, undo } from "@/app/(app)/statements/actions";
import { ACTIONS, CONFLICT_LABEL, type ConflictType } from "@/lib/statements/reconcile";
import { formatPaise } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import { Badge, Button, Card, CardTitle, Input, Select } from "@/components/ui";
import { cn } from "@/lib/utils";
import { useRouter } from "next/navigation";

export type BoardLine = { id: string; lineNo: number; date: string; narration: string | null; ref: string | null; parsedName: string | null; amountMinor: number; direction: "debit" | "credit"; hint: string | null };
export type BoardTxn = { id: string; date: string; title: string; amountMinor: number; direction: "debit" | "credit"; status: string; deleted: boolean; category: string | null };
export type BoardConflict = {
  id: string;
  type: ConflictType;
  status: string;
  resolution: string | null;
  note: string | null;
  lines: BoardLine[];
  txns: BoardTxn[];
  candidates: BoardTxn[];
  details: Record<string, unknown>;
};

const rupees = (m: number) => formatPaise(m);
const HINT: Record<string, string> = { charge: "Looks like a bank charge", interest: "Looks like interest", mandate: "Looks like an auto-debit or mandate", atm: "Cash withdrawal" };

type Res = { ok: true; message?: string } | { ok: false; error: string };

function useRun() {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const run = (fn: () => Promise<Res>) =>
    start(async () => {
      const r = await fn();
      setMsg(r.ok ? (r.message ? { ok: true, text: r.message } : null) : { ok: false, text: r.error });
    });
  return { pending, run, msg };
}

function Status({ msg }: { msg: { ok: boolean; text: string } | null }) {
  if (!msg) return null;
  return (
    <p role="status" className={cn("text-sm", msg.ok ? "text-credit" : "text-debit")}>
      {msg.text}
    </p>
  );
}

function LineView({ l, diff }: { l: BoardLine; diff?: { amount?: boolean; date?: boolean } }) {
  return (
    <div className="min-w-0 space-y-0.5">
      <p className="text-xs font-medium uppercase tracking-wide text-muted">Statement · line {l.lineNo}</p>
      <p className={cn("text-sm", diff?.date && "font-semibold text-warn")}>{formatDate(l.date)}</p>
      <p className="truncate text-sm" title={l.narration ?? ""}>
        {l.parsedName ?? l.narration ?? "—"}
      </p>
      <p className={cn("tabular text-sm", l.direction === "credit" ? "text-credit" : "", diff?.amount && "font-semibold text-warn")}>
        {l.direction === "credit" ? "+" : "−"}
        {rupees(l.amountMinor)}
      </p>
      {l.ref && <p className="text-xs text-muted">Ref {l.ref}</p>}
    </div>
  );
}

function TxnView({ t, diff, label = "In the app" }: { t: BoardTxn; diff?: { amount?: boolean; date?: boolean }; label?: string }) {
  return (
    <div className="min-w-0 space-y-0.5">
      <p className="text-xs font-medium uppercase tracking-wide text-muted">{label}</p>
      <p className={cn("text-sm", diff?.date && "font-semibold text-warn")}>{formatDate(t.date)}</p>
      <Link href={`/transactions/${t.id}`} className="block truncate text-sm hover:underline">
        {t.title}
      </Link>
      <p className={cn("tabular text-sm", t.direction === "credit" ? "text-credit" : "", diff?.amount && "font-semibold text-warn")}>
        {t.direction === "credit" ? "+" : "−"}
        {rupees(t.amountMinor)}
      </p>
      <p className="text-xs text-muted">
        {t.category ?? "Uncategorized"}
        {t.status === "void" && " · failed"}
        {t.deleted && " · deleted"}
      </p>
    </div>
  );
}

function ConflictCard({ c, categories }: { c: BoardConflict; categories: { id: string; name: string; type: string }[] }) {
  const { pending, run, msg } = useRun();
  const [note, setNote] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [makeRule, setMakeRule] = useState(false);
  const [pick, setPick] = useState(c.candidates[0]?.id ?? "");
  const actions = ACTIONS[c.type];
  const line = c.lines[0];
  const txn = c.txns[0];
  const diff = c.type === "AMOUNT_MISMATCH" ? { amount: true } : c.type === "DATE_MISMATCH" ? { date: true } : undefined;
  const needsNote = (a: string) => (c.type === "MISSING_IN_APP" && a === "ignore") || c.type === "BALANCE_MISMATCH";
  const go = (action: string, extra: { txnId?: string } = {}) =>
    run(() => resolve(c.id, { action, note: note || undefined, categoryId: categoryId || undefined, makeRule: makeRule && Boolean(categoryId), ...extra }));

  if (c.status !== "open") {
    const label = c.status === "accepted" ? "Accepted as is" : (actions.find((a) => a.id === c.resolution)?.label ?? c.resolution);
    return (
      <li className="flex flex-wrap items-center gap-2 py-2 text-sm">
        <span className="min-w-0 flex-1 truncate">
          <span className="text-muted">{CONFLICT_LABEL[c.type]}:</span> {line ? (line.parsedName ?? line.narration) : (txn?.title ?? "")} {line ? `· ${rupees(line.amountMinor)}` : txn ? `· ${rupees(txn.amountMinor)}` : ""}
        </span>
        <Badge tone="accent">{label}</Badge>
        {c.note && <span className="text-xs text-muted">“{c.note}”</span>}
        <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => undo(c.id))} aria-label="Undo this decision">
          <Undo2 className="size-4" aria-hidden /> Undo
        </Button>
        <Status msg={msg} />
      </li>
    );
  }

  return (
    <Card className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-medium">{CONFLICT_LABEL[c.type]}</h3>
        {line?.hint && HINT[line.hint] && <Badge tone="warn">{HINT[line.hint]}</Badge>}
      </div>
      {c.type === "BALANCE_MISMATCH" ? (
        <p className="text-sm">The bank&apos;s running balance stops adding up at line {String(c.details.lineNo)}. A line may be missing from the PDF, or one wasn&apos;t read correctly.</p>
      ) : c.type === "AMBIGUOUS_MATCH" || c.type === "MISSING_IN_APP" ? (
        line && <LineView l={line} />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-3">{c.lines.map((l) => <LineView key={l.id} l={l} diff={diff} />)}</div>
          <div className="space-y-3">
            {c.txns.map((t, i) => (
              <TxnView key={t.id} t={t} diff={diff} label={c.type === "DUPLICATE_IN_APP" ? (i === 0 ? "Kept in the app" : "Extra copy") : "In the app"} />
            ))}
            {c.txns.length === 0 && c.type !== "DUPLICATE_IN_STATEMENT" && c.type !== "REVERSAL_PAIR" && <p className="text-sm text-muted">Not in the app</p>}
          </div>
        </div>
      )}

      {c.type === "AMBIGUOUS_MATCH" ? (
        <ul className="space-y-2">
          {c.txns.map((t) => (
            <li key={t.id} className="flex items-center gap-3 rounded-lg border border-border p-2">
              <div className="flex-1">
                <TxnView t={t} label="Could be" />
              </div>
              <Button size="sm" disabled={pending} onClick={() => go("pick", { txnId: t.id })}>
                This one
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <>
          {c.type === "MISSING_IN_APP" && (
            <div className="flex flex-wrap items-end gap-2 text-sm">
              <Select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} aria-label="Category for the new entry" className="h-9 w-48">
                <option value="">Category: use my rules</option>
                {categories.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </Select>
              {categoryId && (
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" checked={makeRule} onChange={(e) => setMakeRule(e.target.checked)} /> Always categorize like this
                </label>
              )}
            </div>
          )}
          {c.type === "MISSING_IN_APP" && c.candidates.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-muted">Or link to</span>
              <Select value={pick} onChange={(e) => setPick(e.target.value)} aria-label="Existing entry to link" className="h-9 min-w-48 flex-1">
                {c.candidates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {formatDate(t.date)} · {t.title} · {rupees(t.amountMinor)}
                  </option>
                ))}
              </Select>
            </div>
          )}
          <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder={c.type === "BALANCE_MISMATCH" || c.type === "MISSING_IN_APP" ? "Note (needed to ignore or accept)" : "Note (optional)"} maxLength={300} className="h-9" aria-label="Note" />
          <div className="flex flex-wrap gap-2">
            {actions
              .filter((a) => !(a.id === "link" && c.candidates.length === 0))
              .map((a, i) => (
                <Button
                  key={a.id}
                  size="sm"
                  variant={i === 0 ? "primary" : "secondary"}
                  disabled={pending || (needsNote(a.id) && !note.trim())}
                  onClick={() => go(a.id, a.id === "link" ? { txnId: pick } : {})}
                  title={i === 0 ? "Recommended" : undefined}
                >
                  {a.label}
                  {i === 0 && <span className="sr-only"> (recommended)</span>}
                </Button>
              ))}
          </div>
        </>
      )}
      <Status msg={msg} />
    </Card>
  );
}

export function AuditBoard({
  statementId,
  conflicts,
  categories,
  unparsed,
  complete,
  completeNote,
}: {
  statementId: string;
  conflicts: BoardConflict[];
  categories: { id: string; name: string; type: string }[];
  unparsed: { page: number; text: string; reason: string; ignored?: boolean }[];
  complete: boolean;
  completeNote: string | null;
}) {
  const router = useRouter();
  const open = conflicts.filter((c) => c.status === "open");
  const done = conflicts.filter((c) => c.status !== "open");
  const types = useMemo(() => [...new Set(open.map((c) => c.type))], [open]);
  const [filter, setFilter] = useState<ConflictType | "all">("all");
  const shown = filter === "all" ? open : open.filter((c) => c.type === filter);
  const [idx, setIdx] = useState(0);
  const at = Math.min(idx, Math.max(0, shown.length - 1));
  const missing = open.filter((c) => c.type === "MISSING_IN_APP");
  const [bulkOpen, setBulkOpen] = useState(false);
  const [finishNote, setFinishNote] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);
  const bulk = useRun();
  const finish = useRun();
  const unparsedRun = useRun();
  const blockedByRows = unparsed.some((u) => !u.ignored);

  return (
    <div className="space-y-5">
      {unparsed.length > 0 && (
        <Card>
          <CardTitle>Rows that couldn&apos;t be read</CardTitle>
          <p className="mb-2 text-sm text-muted">Add each one by hand if it&apos;s a real transaction, then ignore it here. These block &ldquo;Mark audit complete&rdquo;.</p>
          <ul className="divide-y divide-border">
            {unparsed.map((u, i) => (
              <li key={i} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                <span className={cn("min-w-0 flex-1", u.ignored && "text-muted line-through")}>
                  Page {u.page}: {u.reason}. <span className="text-muted">{u.text}</span>
                </span>
                <Button size="sm" variant="ghost" disabled={unparsedRun.pending} onClick={() => unparsedRun.run(() => ignoreUnparsed(statementId, i, !u.ignored))}>
                  {u.ignored ? "Un-ignore" : "Ignore"}
                </Button>
              </li>
            ))}
          </ul>
          <Status msg={unparsedRun.msg} />
        </Card>
      )}

      {open.length > 0 && (
        <section aria-labelledby="open-h" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="open-h" className="text-lg font-semibold">
              To decide <span className="tabular text-muted">({open.length})</span>
            </h2>
            {missing.length > 1 && (
              <Button size="sm" variant="secondary" onClick={() => setBulkOpen((v) => !v)}>
                Add all {missing.length} missing lines…
              </Button>
            )}
          </div>
          {bulkOpen && (
            <Card className="space-y-2">
              <p className="text-sm">These {missing.length} statement lines will be added to the ledger, categorized by your rules (otherwise Uncategorized). You can undo each one.</p>
              <ul className="max-h-48 space-y-0.5 overflow-auto text-sm">
                {missing.map((c) => (
                  <li key={c.id} className="flex gap-2">
                    <span className="flex-1 truncate">
                      {formatDate(c.lines[0].date)} · {c.lines[0].parsedName ?? c.lines[0].narration}
                    </span>
                    <span className="tabular">{rupees(c.lines[0].amountMinor)}</span>
                  </li>
                ))}
              </ul>
              <div className="flex gap-2">
                <Button size="sm" disabled={bulk.pending} onClick={() => bulk.run(() => bulkCreateMissing(statementId))}>
                  Add {missing.length} entries
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setBulkOpen(false)}>
                  Cancel
                </Button>
              </div>
              <Status msg={bulk.msg} />
            </Card>
          )}
          {types.length > 1 && (
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter by type">
              {(["all", ...types] as const).map((t) => (
                <button
                  key={t}
                  onClick={() => {
                    setFilter(t);
                    setIdx(0);
                  }}
                  aria-pressed={filter === t}
                  className={cn("rounded-full border border-border px-3 py-1 text-xs", filter === t ? "bg-surface-2 font-medium" : "text-muted")}
                >
                  {t === "all" ? "All" : CONFLICT_LABEL[t]} ({t === "all" ? open.length : open.filter((c) => c.type === t).length})
                </button>
              ))}
            </div>
          )}
          {/* Phone: one card at a time. */}
          <div className="sm:hidden">
            {shown[at] && <ConflictCard key={shown[at].id} c={shown[at]} categories={categories} />}
            <div className="mt-2 flex items-center justify-between text-sm">
              <Button size="sm" variant="ghost" disabled={at === 0} onClick={() => setIdx(at - 1)} aria-label="Previous">
                <ChevronLeft className="size-4" aria-hidden />
              </Button>
              <span className="tabular text-muted">
                {at + 1} of {shown.length}
              </span>
              <Button size="sm" variant="ghost" disabled={at >= shown.length - 1} onClick={() => setIdx(at + 1)} aria-label="Next">
                <ChevronRight className="size-4" aria-hidden />
              </Button>
            </div>
          </div>
          {/* Wider screens: everything, grouped by type. */}
          <div className="hidden space-y-3 sm:block">
            {shown.map((c) => (
              <ConflictCard key={c.id} c={c} categories={categories} />
            ))}
          </div>
        </section>
      )}

      <Card>
        <CardTitle>{complete ? "Audit complete" : "Finish"}</CardTitle>
        {complete ? (
          <p className="text-sm">
            This statement is marked as audited.{completeNote && <> Note: “{completeNote}”</>} Undoing any decision reopens it.
          </p>
        ) : (
          <div className="space-y-2">
            {open.length > 0 && <p className="text-sm text-muted">{open.length} still open. You can accept them as they are with a note.</p>}
            {open.length > 0 && <Input value={finishNote} onChange={(e) => setFinishNote(e.target.value)} placeholder="Why the open ones are OK" maxLength={300} className="h-9" aria-label="Note for open conflicts" />}
            <Button disabled={finish.pending || blockedByRows || (open.length > 0 && !finishNote.trim())} onClick={() => finish.run(() => markComplete(statementId, finishNote || undefined))}>
              Mark audit complete
            </Button>
            {blockedByRows && <p className="text-sm text-warn">Deal with the rows that couldn&apos;t be read first.</p>}
          </div>
        )}
        <Status msg={finish.msg} />
      </Card>

      {done.length > 0 && (
        <section aria-labelledby="done-h">
          <h2 id="done-h" className="mb-2 text-lg font-semibold">
            Decided <span className="tabular text-muted">({done.length})</span>
          </h2>
          <Card className="py-1">
            <ul className="divide-y divide-border">
              {done.map((c) => (
                <ConflictCard key={c.id} c={c} categories={categories} />
              ))}
            </ul>
          </Card>
        </section>
      )}

      <div className="flex flex-wrap items-center gap-2 text-sm">
        {confirmRemove ? (
          <>
            <span>Remove this statement and its matches? Entries it added stay in the ledger.</span>
            <Button
              size="sm"
              variant="danger"
              onClick={async () => {
                const r = await removeStatement(statementId);
                if (r.ok) router.push("/statements");
              }}
            >
              Remove
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirmRemove(false)}>
              Cancel
            </Button>
          </>
        ) : (
          <Button size="sm" variant="ghost" onClick={() => setConfirmRemove(true)}>
            Remove statement
          </Button>
        )}
      </div>
    </div>
  );
}
