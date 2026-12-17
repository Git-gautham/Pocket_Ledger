"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { CalendarClock, Delete, StickyNote, X } from "lucide-react";
import { enqueue, flush, pending } from "@/lib/outbox";
import { formatPaise, tryParsePaise } from "@/lib/money";
import { cn } from "@/lib/utils";

export type QuickCategory = { id: string; name: string; type: "expense" | "income" | "investment" | "transfer"; color: string | null; isSystem: boolean };

const HIDDEN_ON_CASH = new Set(["Uncategorized", "Cash Withdrawal", "Own-account Transfer", "Cash: Unaccounted"]);
const CHIP_COUNT = 8;

function localDateTimeValue(d: Date) {
  const off = d.getTimezoneOffset();
  return new Date(d.getTime() - off * 60_000).toISOString().slice(0, 16);
}

/**
 * "+ Cash" quick entry (FR-CSH-3). Amount on a big keypad, then one tap on a category chip and one on
 * Save. Entries go to the IndexedDB outbox first, so this works the same offline.
 */
export function QuickCash({
  open,
  onClose,
  categories,
  order,
  balanceMinor,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  categories: QuickCategory[];
  order: string[];
  balanceMinor: number;
  onSaved: (msg: string) => void;
}) {
  const router = useRouter();
  const [amount, setAmount] = useState("");
  const [direction, setDirection] = useState<"debit" | "credit">("debit");
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [showNote, setShowNote] = useState(false);
  const [when, setWhen] = useState<string | null>(null);
  const [pendingSpent, setPendingSpent] = useState(0);
  const [saving, setSaving] = useState(false);

  const reset = useCallback(() => {
    setAmount("");
    setCategoryId(null);
    setNote("");
    setShowNote(false);
    setWhen(null);
  }, []);

  useEffect(() => {
    if (!open) return;
    pending()
      .then((list) => setPendingSpent(list.reduce((s, e) => s + (e.direction === "debit" ? e.amountMinor : -e.amountMinor), 0)))
      .catch(() => setPendingSpent(0));
  }, [open]);

  const chips = useMemo(() => {
    const wanted = categories.filter((c) => !c.isSystem || !HIDDEN_ON_CASH.has(c.name)).filter((c) => (direction === "debit" ? c.type === "expense" : c.type === "income"));
    const rank = new Map(order.map((id, i) => [id, i]));
    return [...wanted].sort((a, b) => (rank.get(a.id) ?? 999) - (rank.get(b.id) ?? 999));
  }, [categories, order, direction]);

  const amountMinor = tryParsePaise(amount || "0");
  const available = balanceMinor - pendingSpent;
  const goesNegative = direction === "debit" && amountMinor != null && amountMinor > available;

  const press = useCallback(
    (k: string) => {
      setAmount((a) => {
        if (k === "back") return a.slice(0, -1);
        if (k === ".") return a.includes(".") ? a : (a || "0") + ".";
        const next = a === "0" ? k : a + k;
        const [int, dec] = next.split(".");
        if (int.length > 7 || (dec && dec.length > 2)) return a;
        return next;
      });
    },
    [],
  );

  async function save() {
    if (!amountMinor || saving) return;
    setSaving(true);
    try {
      const at = when ? new Date(when) : new Date();
      await enqueue({
        clientId: crypto.randomUUID(),
        direction,
        amountMinor,
        categoryId,
        note: note.trim() || null,
        occurredAt: at.toISOString(),
      });
      const label = `${direction === "debit" ? "Spent" : "Received"} ${formatPaise(amountMinor)}`;
      reset();
      onClose();
      const out = await flush();
      if (out.synced > 0) {
        onSaved(`${label} saved`);
        router.refresh();
      } else {
        onSaved(`${label} saved on this device. It will sync when you're online.`);
      }
    } finally {
      setSaving(false);
    }
  }

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")) return;
      if (/^\d$/.test(e.key)) press(e.key);
      else if (e.key === "." || e.key === ",") press(".");
      else if (e.key === "Backspace") press("back");
      else if (e.key === "Escape") onClose();
      else if (e.key === "Enter") void save();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (!open) return null;
  const shown = chips.slice(0, CHIP_COUNT);
  const rest = chips.slice(CHIP_COUNT);
  const selectedInRest = rest.some((c) => c.id === categoryId);

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Add cash entry"
        className="max-h-[100dvh] w-full max-w-md overflow-y-auto rounded-t-3xl border border-border bg-surface p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-xl sm:rounded-3xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between">
          <div role="radiogroup" aria-label="Direction" className="inline-flex rounded-xl bg-surface-2 p-1 text-sm">
            {(
              [
                ["debit", "Spent"],
                ["credit", "Received"],
              ] as const
            ).map(([d, label]) => (
              <button
                key={d}
                role="radio"
                aria-checked={direction === d}
                onClick={() => {
                  setDirection(d);
                  setCategoryId(null);
                }}
                className={cn("rounded-lg px-4 py-1.5", direction === d ? "bg-surface font-medium shadow-sm" : "text-muted")}
              >
                {label}
              </button>
            ))}
          </div>
          <button onClick={onClose} aria-label="Close" className="rounded-full p-2 text-muted hover:bg-surface-2">
            <X className="size-5" aria-hidden />
          </button>
        </div>

        <p className="text-center text-xs text-muted">Cash in hand {formatPaise(available)}</p>
        <p
          className={cn("tabular my-1 text-center text-5xl font-semibold tracking-tight", direction === "debit" ? "text-debit" : "text-credit")}
          aria-live="polite"
          aria-label={`Amount ${amount || "0"} rupees`}
        >
          ₹{amount || "0"}
        </p>
        {goesNegative && (
          <p role="alert" className="mb-1 text-center text-xs text-warn">
            This takes your cash below ₹0. Save anyway, or count your cash if the balance is off.
          </p>
        )}

        <div className="my-3 flex flex-wrap justify-center gap-2" role="radiogroup" aria-label="Category">
          {shown.map((c) => (
            <button
              key={c.id}
              role="radio"
              aria-checked={categoryId === c.id}
              onClick={() => setCategoryId(categoryId === c.id ? null : c.id)}
              className={cn(
                "flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm",
                categoryId === c.id ? "border-accent bg-accent-soft font-medium text-accent" : "border-border bg-surface-2",
              )}
            >
              <span aria-hidden className="size-2 rounded-full" style={{ background: c.color ?? "#a1a1aa" }} />
              {c.name}
            </button>
          ))}
          {rest.length > 0 && (
            <select
              aria-label="More categories"
              value={selectedInRest ? categoryId! : ""}
              onChange={(e) => setCategoryId(e.target.value || null)}
              className={cn("rounded-full border px-3 py-1.5 text-sm", selectedInRest ? "border-accent bg-accent-soft text-accent" : "border-border bg-surface-2")}
            >
              <option value="">More…</option>
              {rest.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="mb-3 flex flex-wrap items-center justify-center gap-2 text-sm">
          <button onClick={() => setShowNote((s) => !s)} className="inline-flex items-center gap-1 rounded-full px-3 py-1 text-muted hover:bg-surface-2">
            <StickyNote className="size-4" aria-hidden /> {note ? "Note added" : "Note"}
          </button>
          <button
            onClick={() => setWhen((w) => (w ? null : localDateTimeValue(new Date())))}
            className="inline-flex items-center gap-1 rounded-full px-3 py-1 text-muted hover:bg-surface-2"
          >
            <CalendarClock className="size-4" aria-hidden /> {when ? "Custom time" : "Now"}
          </button>
        </div>
        {showNote && <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder="What was it for?" aria-label="Note" className="mb-3 h-10 w-full rounded-xl border border-border bg-surface px-3 text-sm" />}
        {when && (
          <input
            type="datetime-local"
            value={when}
            max={localDateTimeValue(new Date())}
            onChange={(e) => setWhen(e.target.value || null)}
            aria-label="When"
            className="mb-3 h-10 w-full rounded-xl border border-border bg-surface px-3 text-sm"
          />
        )}

        <div className="grid grid-cols-3 gap-2">
          {["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0"].map((k) => (
            <button key={k} onClick={() => press(k)} className="tabular h-14 rounded-2xl bg-surface-2 text-2xl font-medium active:bg-border">
              {k}
            </button>
          ))}
          <button onClick={() => press("back")} aria-label="Delete digit" className="flex h-14 items-center justify-center rounded-2xl bg-surface-2 active:bg-border">
            <Delete className="size-6" aria-hidden />
          </button>
        </div>
        <button
          onClick={save}
          disabled={!amountMinor || saving}
          className="mt-3 h-14 w-full rounded-2xl bg-accent text-lg font-semibold text-accent-fg disabled:opacity-40"
        >
          {amountMinor ? `Save ${formatPaise(amountMinor)}${categoryId ? "" : direction === "debit" ? " as Uncategorized" : " as Family & Friends"}` : "Enter an amount"}
        </button>
      </div>
    </div>
  );
}
