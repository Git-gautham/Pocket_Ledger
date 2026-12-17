export const IST_TZ = "Asia/Kolkata";
const IST_OFFSET_MIN = 330;

/** "28/11/26" (DD/MM/YY) → "2026-11-28". Two-digit years are 20YY. */
export function parseDdMmYy(s: string): string {
  const m = /^(\d{2})\/(\d{2})\/(\d{2,4})$/.exec(s.trim());
  if (!m) throw new Error(`Invalid date: ${s}`);
  const [, dd, mm, yy] = m;
  const year = yy.length === 2 ? 2000 + Number(yy) : Number(yy);
  const d = Number(dd), mo = Number(mm);
  const probe = new Date(Date.UTC(year, mo - 1, d));
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== mo - 1 || probe.getUTCDate() !== d) {
    throw new Error(`Invalid calendar date: ${s}`);
  }
  return `${year}-${mm}-${dd}`;
}

/** The IST calendar date (YYYY-MM-DD) of an instant. */
export function istDateOf(instant: Date): string {
  const shifted = new Date(instant.getTime() + IST_OFFSET_MIN * 60_000);
  return shifted.toISOString().slice(0, 10);
}

/** Midnight IST of a YYYY-MM-DD date, as a UTC instant. */
export function istMidnight(date: string): Date {
  return new Date(Date.parse(`${date}T00:00:00+05:30`));
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-12-16" → "16 Dec 2026". */
export function formatDate(date: string | Date): string {
  const iso = typeof date === "string" ? date : istDateOf(date);
  const [y, m, d] = iso.split("-");
  return `${d} ${MONTHS[Number(m) - 1]} ${y}`;
}

/** Instant → "13:24" in IST. */
export function formatTimeIst(instant: Date): string {
  return new Intl.DateTimeFormat("en-IN", { timeZone: IST_TZ, hour: "2-digit", minute: "2-digit", hour12: false }).format(instant);
}

/** Today's IST date. */
export function todayIst(): string {
  return istDateOf(new Date());
}
