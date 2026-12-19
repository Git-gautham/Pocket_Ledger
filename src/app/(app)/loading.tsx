/**
 * Shown the moment a tab is tapped, while the server builds the page. The nav and shell stay put
 * (they live in the layout), so switching tabs feels instant even when the data takes a moment.
 */
export default function Loading() {
  return (
    <div role="status" aria-label="Loading" className="animate-pulse">
      <div className="mb-4 flex items-center justify-between gap-3">
        <div className="h-7 w-40 rounded-lg bg-surface-2" />
        <div className="h-8 w-28 rounded-lg bg-surface-2" />
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="h-[74px] rounded-[var(--radius-card)] border border-border bg-surface" />
        ))}
      </div>
      <div className="mt-4 h-48 rounded-[var(--radius-card)] border border-border bg-surface" />
      <div className="mt-4 h-64 rounded-[var(--radius-card)] border border-border bg-surface" />
      <span className="sr-only">Loading…</span>
    </div>
  );
}
