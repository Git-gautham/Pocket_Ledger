"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { AlertTriangle, CircleAlert } from "lucide-react";
import { formatPaise } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import { cn } from "@/lib/utils";

/*
 * Charts follow the dataviz method: one hue for magnitude (the app accent), thin marks with
 * 4px rounded data-ends square at the baseline, hairline recessive grid, text in text tokens,
 * hover/focus tooltips on every mark, tap-through links, and a table view.
 */

const rupees = (minor: number) => formatPaise(minor).replace(/\.00$/, "");

/** Compact axis label: ₹0, ₹500, ₹1.5K, ₹12K, ₹1.2L */
function compact(minor: number): string {
  const r = minor / 100;
  if (r >= 100000) return `₹${+(r / 100000).toFixed(1)}L`;
  if (r >= 1000) return `₹${+(r / 1000).toFixed(1)}K`;
  return `₹${Math.round(r)}`;
}

/** Round axis maximum and step in paise (1/2/5 × 10^k rupees). */
function niceScale(maxMinor: number, ticks = 3): { max: number; step: number } {
  if (maxMinor <= 0) return { max: 10000, step: 5000 };
  const raw = maxMinor / ticks;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw)!;
  return { max: Math.ceil(maxMinor / step) * step, step };
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.floor(e.contentRect.width)));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

/** Path for a column with 4px rounded top corners and a square base. */
function columnPath(x: number, y: number, w: number, h: number) {
  const r = Math.min(4, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

/* ── Daily spending columns ───────────────────────────────────────────── */

export type ColumnDatum = { key: string; label: string; valueMinor: number; href?: string; note?: string };

export function ColumnChart({ data, title, average = true, tickEvery = 5 }: { data: ColumnDatum[]; title: string; average?: boolean; tickEvery?: number }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [active, setActive] = useState<number | null>(null);
  const router = useRouter();
  const H = 180, top = 12, bottom = 22, left = 44, right = 8;
  const plotW = Math.max(0, width - left - right);
  const plotH = H - top - bottom;
  const peak = Math.max(0, ...data.map((d) => d.valueMinor));
  const { max, step } = niceScale(peak);
  const band = data.length ? plotW / data.length : 0;
  const colW = Math.max(2, Math.min(24, band - 2));
  const y = (v: number) => top + plotH - (v / max) * plotH;
  const nonZero = data.filter((d) => d.valueMinor > 0);
  const avg = nonZero.length ? Math.round(data.reduce((s, d) => s + d.valueMinor, 0) / data.length / 100) * 100 : 0; // whole rupees
  const ticks = Array.from({ length: Math.floor(max / step) + 1 }, (_, i) => i * step);
  const act = active != null ? data[active] : null;

  return (
    <figure className="m-0">
      {average && avg > 0 && (
        <figcaption className="mb-1 flex items-center justify-end gap-2 text-xs text-muted">
          <svg width="20" height="4" aria-hidden>
            <line x1="0" x2="20" y1="2" y2="2" stroke="var(--muted)" strokeWidth={1.5} strokeDasharray="6 4" />
          </svg>
          Average <span className="tabular text-fg">{rupees(avg)}</span> a day
        </figcaption>
      )}
      <div ref={ref} className="relative w-full" style={{ height: H }}>
        {width > 0 && (
          <svg width={width} height={H} role="group" aria-label={`${title}. Peak ${rupees(peak)}.`} className="block overflow-visible">
            {ticks.map((t) => (
              <g key={t}>
                <line x1={left} x2={width - right} y1={y(t)} y2={y(t)} stroke={t === 0 ? "var(--axis)" : "var(--grid)"} strokeWidth={1} />
                <text x={left - 6} y={y(t)} dy="0.32em" textAnchor="end" className="tabular fill-muted text-[10px]">
                  {compact(t)}
                </text>
              </g>
            ))}
            {data.map((d, i) => {
              const x = left + i * band + (band - colW) / 2;
              const h = (d.valueMinor / max) * plotH;
              return (
                <g key={d.key} opacity={active == null || active === i ? 1 : 0.45}>
                  {h > 0 && <path d={columnPath(x, y(d.valueMinor), colW, h)} fill="var(--accent)" />}
                  {(i === 0 || (i + 1) % tickEvery === 0 || i === data.length - 1) && (
                    <text x={left + i * band + band / 2} y={H - 6} textAnchor="middle" className="tabular fill-muted text-[10px]">
                      {d.label}
                    </text>
                  )}
                </g>
              );
            })}
            {average && avg > 0 && (
              <g>
                <line x1={left} x2={width - right} y1={y(avg)} y2={y(avg)} stroke="var(--muted)" strokeWidth={1.5} strokeDasharray="6 4" />
              </g>
            )}
            {/* Hit targets: the whole band, larger than the mark. */}
            {data.map((d, i) => (
              <rect
                key={`hit-${d.key}`}
                x={left + i * band}
                y={top}
                width={band}
                height={plotH}
                fill="transparent"
                tabIndex={0}
                role="link"
                aria-label={`${d.note ?? d.label}: ${rupees(d.valueMinor)}`}
                onPointerEnter={() => setActive(i)}
                onPointerLeave={() => setActive(null)}
                onFocus={() => setActive(i)}
                onBlur={() => setActive(null)}
                onClick={() => d.href && router.push(d.href)}
                onKeyDown={(e) => e.key === "Enter" && d.href && router.push(d.href)}
                className={d.href ? "cursor-pointer outline-none" : "outline-none"}
              />
            ))}
          </svg>
        )}
        {act && active != null && (
          <div
            role="tooltip"
            className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs shadow-md"
            style={{ left: Math.min(Math.max(left + active * band + band / 2, 60), width - 60), top: Math.max(y(act.valueMinor) - 6, 40) }}
          >
            <p className="tabular text-sm font-semibold">{rupees(act.valueMinor)}</p>
            <p className="text-muted">{act.note ?? act.label}</p>
          </div>
        )}
      </div>
      <TableView caption={title} head={["Day", "Spent"]} rows={data.filter((d) => d.valueMinor > 0).map((d) => [d.note ?? d.label, rupees(d.valueMinor)])} />
    </figure>
  );
}

/* ── Ranked horizontal bars (category spend) ──────────────────────────── */

export type BarDatum = { key: string; label: string; valueMinor: number; color?: string | null; href?: string };

export function RankedBars({ data, total, empty }: { data: BarDatum[]; total?: number; empty?: string }) {
  if (data.length === 0) return <p className="text-sm text-muted">{empty ?? "Nothing yet."}</p>;
  const max = Math.max(...data.map((d) => d.valueMinor));
  return (
    <ul className="space-y-1">
      {data.map((d) => {
        const share = total ? Math.round((d.valueMinor / total) * 100) : null;
        const inner = (
          <>
            <span className="flex items-center gap-2 text-sm">
              <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: d.color ?? "var(--deemph)" }} />
              <span className="min-w-0 flex-1 truncate">{d.label}</span>
              {share != null && <span className="tabular text-xs text-muted">{share}%</span>}
              <span className="tabular w-20 shrink-0 text-right font-medium">{rupees(d.valueMinor)}</span>
            </span>
            <span className="relative block h-2">
              <span className="absolute inset-y-0 left-0 rounded-r-[4px] bg-accent" style={{ width: `${Math.max(1, (d.valueMinor / max) * 100)}%` }} />
            </span>
          </>
        );
        const cls = "flex flex-col gap-1.5 rounded-lg px-2 py-1.5";
        return (
          <li key={d.key}>
            {d.href ? (
              <Link href={d.href} className={cn(cls, "hover:bg-surface-2")} title={`${d.label}: ${rupees(d.valueMinor)}${share != null ? ` (${share}% of spending)` : ""}`}>
                {inner}
              </Link>
            ) : (
              <div className={cls}>{inner}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/* ── Cash-flow bar: income split into spent / invested / left ─────────── */

export function CashFlowBar({ incomeMinor, spentMinor, investedMinor }: { incomeMinor: number; spentMinor: number; investedMinor: number }) {
  const out = spentMinor + investedMinor;
  const whole = Math.max(incomeMinor, out, 1);
  const left = incomeMinor - out;
  const parts = [
    { key: "spent", name: "Spent", value: spentMinor, color: "var(--series-1)" },
    { key: "sip", name: "Invested (SIP)", value: investedMinor, color: "var(--series-2)" },
  ].filter((p) => p.value > 0);
  const [ref, width] = useWidth<HTMLDivElement>();
  const label = `Income ${rupees(incomeMinor)}. Spent ${rupees(spentMinor)}, invested ${rupees(investedMinor)}, ${left >= 0 ? `left over ${rupees(left)}` : `overspent by ${rupees(-left)}`}.`;

  return (
    <figure className="m-0">
      <div ref={ref} role="img" aria-label={label} className="flex h-7 w-full gap-0.5 overflow-hidden rounded-[4px]">
        {parts.map((p) => {
          const pct = (p.value / whole) * 100;
          const text = `${Math.round((p.value / Math.max(incomeMinor, 1)) * 100)}%`;
          const fits = width > 0 && (pct / 100) * width > text.length * 7 + 12 && incomeMinor > 0;
          return (
            <div key={p.key} title={`${p.name}: ${rupees(p.value)}`} className="flex h-full items-center rounded-[4px] px-1.5" style={{ width: `${pct}%`, background: p.color }}>
              {/* Dark ink passes 4.5:1 on both series colours in both themes; white does not. */}
              {fits && <span className="tabular text-xs font-semibold text-[#0b100e]">{text}</span>}
            </div>
          );
        })}
        {left > 0 && <div title={`Left over: ${rupees(left)}`} className="h-full flex-1 rounded-[4px] bg-surface-2" />}
      </div>
      <figcaption className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
        <span>
          <span aria-hidden className="mr-1 inline-block size-2.5 rounded-sm align-middle" style={{ background: "var(--series-1)" }} />
          Spent <span className="tabular text-fg">{rupees(spentMinor)}</span>
        </span>
        <span>
          <span aria-hidden className="mr-1 inline-block size-2.5 rounded-sm align-middle" style={{ background: "var(--series-2)" }} />
          SIP <span className="tabular text-fg">{rupees(investedMinor)}</span>
        </span>
        <span>
          <span aria-hidden className="mr-1 inline-block size-2.5 rounded-sm border border-border bg-surface-2 align-middle" />
          {left >= 0 ? "Left over" : "Overspent"} <span className="tabular text-fg">{rupees(Math.abs(left))}</span>
          {incomeMinor > 0 && <> of {rupees(incomeMinor)} income</>}
        </span>
      </figcaption>
    </figure>
  );
}

/* ── Meter list (budgets, storage) ────────────────────────────────────── */

export type MeterDatum = { key: string; label: string; color?: string | null; value: number; limit: number; valueText: string; href?: string };

/** Fill carries severity (accent → warning → danger), always with an icon and words, never colour alone. */
export function MeterList({ data }: { data: MeterDatum[] }) {
  return (
    <ul className="space-y-3">
      {data.map((d) => {
        const ratio = d.limit > 0 ? d.value / d.limit : 0;
        const state = ratio >= 1 ? "over" : ratio >= 0.8 ? "near" : "ok";
        const fill = state === "over" ? "var(--debit)" : state === "near" ? "var(--warn)" : "var(--accent)";
        const row = (
          <>
            <div className="mb-1 flex items-center gap-2 text-sm">
              {d.color !== undefined && <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: d.color ?? "var(--deemph)" }} />}
              <span className="min-w-0 flex-1 truncate">{d.label}</span>
              {state === "over" && (
                <span className="inline-flex items-center gap-1 text-xs font-medium text-debit">
                  <CircleAlert className="size-3.5" aria-hidden /> Over
                </span>
              )}
              {state === "near" && (
                <span className="inline-flex items-center gap-1 text-xs font-medium text-warn">
                  <AlertTriangle className="size-3.5" aria-hidden /> Near
                </span>
              )}
              <span className="tabular text-xs text-muted">{d.valueText}</span>
            </div>
            <div
              role="meter"
              aria-label={d.label}
              aria-valuemin={0}
              aria-valuemax={d.limit}
              aria-valuenow={Math.min(d.value, d.limit)}
              aria-valuetext={d.valueText}
              className="h-2 w-full overflow-hidden rounded-full"
              style={{ background: `color-mix(in oklab, ${fill} 18%, var(--surface))` }}
            >
              <div className="h-full rounded-full" style={{ width: `${Math.min(100, ratio * 100)}%`, background: fill }} />
            </div>
          </>
        );
        return <li key={d.key}>{d.href ? <Link href={d.href} className="block rounded-lg p-1 hover:bg-surface-2">{row}</Link> : <div className="p-1">{row}</div>}</li>;
      })}
    </ul>
  );
}

/* ── Six-month trend rows (small multiples, one hue) ─────────────────── */

/** Each row is scaled to its own busiest month: these show each category's shape, not sizes across rows. */
export function TrendRows({ months, series, partialLast = false }: { months: { key: string; short: string }[]; series: { key: string; label: string; color: string | null; values: number[]; href?: string }[]; partialLast?: boolean }) {
  if (series.length === 0) return <p className="text-sm text-muted">No spending in these months yet.</p>;
  const W = 120, H = 28, n = months.length, band = W / n, cw = Math.min(12, band - 3);
  return (
    <figure className="m-0">
      <ul className="divide-y divide-border">
        {series.map((s) => {
          const current = s.values[n - 1];
          const prev = s.values[n - 2] ?? 0;
          const max = Math.max(1, ...s.values);
          const content = (
            <>
              <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: s.color ?? "var(--deemph)" }} />
              <span className="min-w-0 flex-1 truncate text-sm">{s.label}</span>
              <svg width={W} height={H} role="img" aria-label={`${s.label}: ${months.map((m, i) => `${m.short} ${rupees(s.values[i])}`).join(", ")}`}>
                {s.values.map((v, i) => {
                  const h = (v / max) * (H - 2);
                  return h > 0 ? (
                    <path key={i} d={columnPath(i * band + (band - cw) / 2, H - h, cw, h)} fill={i === n - 1 ? "var(--accent)" : "var(--deemph)"}>
                      <title>{`${months[i].short}: ${rupees(v)}`}</title>
                    </path>
                  ) : null;
                })}
              </svg>
              <span className="w-28 shrink-0 text-right">
                <span className="tabular block text-sm font-medium">{rupees(current)}</span>
                {prev > 0 && (
                  <span className="tabular block text-[11px] text-muted">
                    {current >= prev ? "▲" : "▼"} {Math.abs(Math.round(((current - prev) / prev) * 100))}% vs {months[n - 2].short}
                    {partialLast && ", so far"}
                  </span>
                )}
              </span>
            </>
          );
          return (
            <li key={s.key}>
              {s.href ? (
                <Link href={s.href} className="flex items-center gap-3 rounded-lg px-1 py-2 hover:bg-surface-2">
                  {content}
                </Link>
              ) : (
                <div className="flex items-center gap-3 px-1 py-2">{content}</div>
              )}
            </li>
          );
        })}
      </ul>
      <TableView caption="Spending by category per month" head={["Category", ...months.map((m) => m.short)]} rows={series.map((s) => [s.label, ...s.values.map(rupees)])} />
    </figure>
  );
}

/* ── Calendar (FR-TXN-7): month grid, each day's spend, one-hue wash ─── */

export function CalendarGrid({ monthKey, days, selected, baseHref }: { monthKey: string; days: { date: string; spendMinor: number; count: number }[]; selected?: string | null; baseHref: string }) {
  const first = new Date(`${monthKey}-01T00:00:00Z`).getUTCDay(); // 0 = Sunday
  const lead = (first + 6) % 7; // Monday-first grid
  const max = Math.max(1, ...days.map((d) => d.spendMinor));
  const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  return (
    <div>
      <div className="mb-1 grid grid-cols-7 gap-1 text-center text-[11px] text-muted" aria-hidden>
        {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
          <span key={d}>{d}</span>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-1" role="grid" aria-label="Spending calendar">
        {Array.from({ length: lead }).map((_, i) => (
          <span key={`lead-${i}`} />
        ))}
        {days.map((d) => {
          // Sequential one-hue wash: more spend, stronger tint (capped so text stays readable).
          const pct = d.spendMinor > 0 ? 8 + Math.round((d.spendMinor / max) * 32) : 0;
          const isSel = selected === d.date;
          return (
            <Link
              key={d.date}
              href={`${baseHref}${baseHref.includes("?") ? "&" : "?"}day=${d.date}`}
              scroll={false}
              role="gridcell"
              aria-selected={isSel}
              aria-label={`${formatDate(d.date)}: ${d.spendMinor > 0 ? `${rupees(d.spendMinor)} spent` : "no spending"}${d.count ? `, ${d.count} entries` : ""}`}
              className={cn(
                "flex aspect-square flex-col justify-between rounded-lg border p-1 text-left sm:aspect-auto sm:h-16 sm:p-1.5",
                isSel ? "border-accent ring-2 ring-accent" : "border-border",
                d.date > today && "opacity-50",
              )}
              style={{ background: pct ? `color-mix(in oklab, var(--accent) ${pct}%, var(--surface))` : "var(--surface)" }}
            >
              <span className={cn("tabular text-[11px]", d.date === today ? "font-bold text-accent" : "text-muted")}>{Number(d.date.slice(8))}</span>
              {d.spendMinor > 0 && <span className="tabular truncate text-[10px] font-medium sm:text-xs">{compact(d.spendMinor)}</span>}
            </Link>
          );
        })}
      </div>
    </div>
  );
}

/* ── Table view (accessibility: every charted value reachable without hover) ── */

export function TableView({ caption, head, rows }: { caption: string; head: string[]; rows: string[][] }) {
  if (rows.length === 0) return null;
  return (
    <details className="mt-2 text-xs">
      <summary className="cursor-pointer text-muted">Show as table</summary>
      <table className="mt-2 w-full text-left">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="text-muted">
            {head.map((h, i) => (
              <th key={h} scope="col" className={cn("py-1 font-medium", i > 0 && "text-right")}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="tabular">
          {rows.map((r) => (
            <tr key={r.join("|")} className="border-t border-border">
              {r.map((c, i) => (
                <td key={i} className={cn("py-1", i > 0 && "text-right")}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}
