"use client";

import Link from "next/link";
import { createContext, useContext, useEffect, useRef, useState, useTransition } from "react";
import { FileText, HandCoins, Split, Tag, Trash2, X } from "lucide-react";
import { deleteTransaction, restoreTransaction, setCategory, toggleReimbursable } from "@/app/(app)/actions";
import { useToast } from "./toast";
import { cn } from "@/lib/utils";

type Cat = { id: string; name: string; type: string; color: string | null };
type Ctx = { categories: Cat[]; pick: (id: string, title: string, current: string | null) => void };

const SwipeContext = createContext<Ctx>({ categories: [], pick: () => {} });

/** Holds the category list once for every row, and the one category sheet. */
export function SwipeProvider({ categories, children }: { categories: Cat[]; children: React.ReactNode }) {
  const [target, setTarget] = useState<{ id: string; title: string; current: string | null } | null>(null);
  const [pending, start] = useTransition();
  const toast = useToast();
  const groups = ["expense", "income", "investment", "transfer"] as const;

  useEffect(() => {
    if (!target) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setTarget(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [target]);

  return (
    <SwipeContext.Provider value={{ categories, pick: (id, title, current) => setTarget({ id, title, current }) }}>
      {children}
      {target && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center" onClick={() => setTarget(null)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Category for ${target.title}`}
            className="max-h-[75dvh] w-full overflow-y-auto rounded-t-2xl bg-surface p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-xl sm:max-w-md sm:rounded-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between gap-3">
              <p className="min-w-0 truncate font-semibold">Category for {target.title}</p>
              <button onClick={() => setTarget(null)} aria-label="Close" className="rounded-lg p-1 text-muted hover:bg-surface-2">
                <X className="size-5" aria-hidden />
              </button>
            </div>
            {groups.map((g) => {
              const list = categories.filter((c) => c.type === g);
              if (list.length === 0) return null;
              return (
                <section key={g} className="mb-3">
                  <h3 className="mb-1.5 text-xs font-medium capitalize text-muted">{g}</h3>
                  <div className="flex flex-wrap gap-2">
                    {list.map((c) => (
                      <button
                        key={c.id}
                        disabled={pending}
                        aria-pressed={c.id === target.current}
                        onClick={() =>
                          start(async () => {
                            await setCategory(target.id, c.id);
                            setTarget(null);
                            toast(`Moved to ${c.name}`);
                          })
                        }
                        className={cn(
                          "inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm",
                          c.id === target.current ? "border-accent bg-accent-soft font-medium" : "border-border hover:bg-surface-2",
                        )}
                      >
                        <span aria-hidden className="size-2 rounded-full" style={{ background: c.color ?? "var(--deemph)" }} />
                        {c.name}
                      </button>
                    ))}
                  </div>
                </section>
              );
            })}
          </div>
        </div>
      )}
    </SwipeContext.Provider>
  );
}

const BTN_W = 72;
const TRIGGER = 72;

/**
 * A transaction row. On touch: swipe right to pick a category; swipe left for "Reimbursable (Mom)",
 * Split and Delete on spends, Details and Delete on money in (FR-TXN-6). With a mouse the same
 * actions appear on hover or keyboard focus. Delete offers Undo.
 */
export function SwipeRow({
  id,
  title,
  categoryId,
  direction = "debit",
  reimbursable = false,
  person = "Mom",
  children,
}: {
  id: string;
  title: string;
  categoryId: string | null;
  direction?: "debit" | "credit";
  reimbursable?: boolean;
  person?: string;
  children: React.ReactNode;
}) {
  const spend = direction === "debit";
  const ACTIONS_W = BTN_W * (spend ? 3 : 2);
  const { pick } = useContext(SwipeContext);
  const toast = useToast();
  const [dx, setDx] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [pending, start] = useTransition();
  const drag = useRef<{ x: number; y: number; base: number; axis: "x" | "y" | null } | null>(null);
  const swiped = useRef(false);

  const settle = (to: number) => {
    setDragging(false);
    setDx(to);
    setRevealed(to < 0);
  };

  const remove = () =>
    start(async () => {
      await deleteTransaction(id);
      settle(0);
      toast(`Deleted ${title}`, { label: "Undo", run: () => restoreTransaction(id) });
    });

  const reimburse = () =>
    start(async () => {
      const r = await toggleReimbursable(id);
      settle(0);
      toast(r.ok ? (r.message ?? "Saved") : r.error);
    });

  return (
    <li className={cn("group relative overflow-hidden", pending && "opacity-50")}>
      {/* Underlay, uncovered only by a swipe. */}
      <div className="absolute inset-0 flex" aria-hidden={dx === 0}>
        <div className="flex flex-1 items-center gap-2 bg-accent px-4 text-sm font-medium text-accent-fg">
          <Tag className="size-4" aria-hidden /> Category
        </div>
        {spend ? (
          <>
            <button
              onClick={reimburse}
              tabIndex={revealed ? 0 : -1}
              className="flex w-[72px] flex-col items-center justify-center gap-0.5 bg-accent-soft text-xs font-medium text-fg"
            >
              <HandCoins className="size-4" aria-hidden /> {reimbursable ? "Unclaim" : person}
            </button>
            <Link
              href={`/transactions/${id}#split`}
              tabIndex={revealed ? 0 : -1}
              className="flex w-[72px] flex-col items-center justify-center gap-0.5 bg-surface-2 text-xs"
            >
              <Split className="size-4" aria-hidden /> Split
            </Link>
          </>
        ) : (
          <Link
            href={`/transactions/${id}`}
            tabIndex={revealed ? 0 : -1}
            className="flex w-[72px] flex-col items-center justify-center gap-0.5 bg-surface-2 text-xs"
          >
            <FileText className="size-4" aria-hidden /> Details
          </Link>
        )}
        <button
          onClick={remove}
          tabIndex={revealed ? 0 : -1}
          className="flex w-[72px] flex-col items-center justify-center gap-0.5 bg-debit text-xs font-medium text-white"
        >
          <Trash2 className="size-4" aria-hidden /> Delete
        </button>
      </div>

      <div
        className="relative flex items-center gap-3 bg-surface px-3 py-3 sm:px-4"
        style={{ transform: dx ? `translateX(${dx}px)` : undefined, transition: dragging ? "none" : "transform 160ms ease-out", touchAction: "pan-y" }}
        onPointerDown={(e) => {
          if (e.pointerType !== "touch") return;
          drag.current = { x: e.clientX, y: e.clientY, base: revealed ? -ACTIONS_W : 0, axis: null };
          swiped.current = false;
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          const mx = e.clientX - d.x;
          const my = e.clientY - d.y;
          if (d.axis === null && (Math.abs(mx) > 8 || Math.abs(my) > 8)) d.axis = Math.abs(mx) > Math.abs(my) ? "x" : "y";
          if (d.axis !== "x") return;
          swiped.current = true;
          setDragging(true);
          setDx(Math.max(-ACTIONS_W - 16, Math.min(TRIGGER + 40, d.base + mx)));
        }}
        onPointerUp={() => {
          const d = drag.current;
          drag.current = null;
          if (!d || d.axis !== "x") return;
          if (dx >= TRIGGER) {
            settle(0);
            pick(id, title, categoryId);
          } else if (dx <= -ACTIONS_W / 2) settle(-ACTIONS_W);
          else settle(0);
        }}
        onPointerCancel={() => {
          const d = drag.current;
          drag.current = null;
          if (d) settle(d.base);
        }}
        onClickCapture={(e) => {
          // A swipe, or a tap on a row whose actions are showing, should not open the details page.
          if (swiped.current || revealed) {
            e.preventDefault();
            e.stopPropagation();
            swiped.current = false;
            if (revealed && !dragging) settle(0);
          }
        }}
      >
        {children}
        {spend && (
          <button
            onClick={reimburse}
            disabled={pending}
            aria-label={reimbursable ? `Remove ${title} from claims` : `Mark ${title} reimbursable by ${person}`}
            aria-pressed={reimbursable}
            title={reimbursable ? "Remove from claims" : `Reimbursable by ${person}`}
            className={cn(
              "hidden rounded-lg p-1.5 hover:bg-surface-2 focus-visible:opacity-100 group-hover:opacity-100 sm:inline-flex",
              reimbursable ? "text-fg opacity-100" : "text-muted opacity-0",
            )}
          >
            <HandCoins className="size-4" aria-hidden />
          </button>
        )}
        <button
          onClick={remove}
          disabled={pending}
          aria-label={`Delete ${title}`}
          title="Delete"
          className="hidden rounded-lg p-1.5 text-muted opacity-0 hover:bg-surface-2 hover:text-debit focus-visible:opacity-100 group-hover:opacity-100 sm:inline-flex"
        >
          <Trash2 className="size-4" aria-hidden />
        </button>
      </div>
    </li>
  );
}
