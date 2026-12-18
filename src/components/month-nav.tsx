import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { monthOf, shiftMonth } from "@/lib/insights";
import { todayIst } from "@/lib/dates";
import { buttonClass } from "@/components/ui";

/** Previous / next month links. Never steps past the current month. */
export function MonthNav({ monthKey, path }: { monthKey: string; path: string }) {
  const current = todayIst().slice(0, 7);
  const prev = shiftMonth(monthKey, -1);
  const next = shiftMonth(monthKey, 1);
  const href = (k: string) => (k === current ? path : `${path}${path.includes("?") ? "&" : "?"}month=${k}`);
  return (
    <nav aria-label="Month" className="flex items-center gap-1">
      <Link href={href(prev)} className={buttonClass("ghost", "sm")} aria-label={`Previous month, ${monthOf(prev).label}`}>
        <ChevronLeft className="size-4" aria-hidden />
      </Link>
      {next <= current ? (
        <Link href={href(next)} className={buttonClass("ghost", "sm")} aria-label={`Next month, ${monthOf(next).label}`}>
          <ChevronRight className="size-4" aria-hidden />
        </Link>
      ) : (
        <span className={buttonClass("ghost", "sm", "pointer-events-none opacity-30")} aria-hidden>
          <ChevronRight className="size-4" />
        </span>
      )}
      {monthKey !== current && (
        <Link href={path} className="ml-1 text-sm text-accent">
          This month
        </Link>
      )}
    </nav>
  );
}
