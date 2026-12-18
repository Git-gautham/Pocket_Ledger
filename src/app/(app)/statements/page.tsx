import Link from "next/link";
import { Upload } from "lucide-react";
import { requireUser } from "@/lib/session";
import { listStatements } from "@/lib/statements/service";
import { formatDate } from "@/lib/dates";
import { Badge, buttonClass, Card, EmptyState, PageHeader } from "@/components/ui";

export const metadata = { title: "Statements" };

export default async function StatementsPage() {
  const { db, user } = await requireUser();
  const rows = await listStatements(db, user.id);
  return (
    <>
      <PageHeader title="Statements">
        <Link href="/statements/upload" className={buttonClass("primary", "md")}>
          <Upload className="size-4" aria-hidden /> Upload
        </Link>
      </PageHeader>
      <p className="mb-4 text-sm text-muted">
        Upload the bank&apos;s PDF statement each month. It&apos;s checked line by line against your transactions, and you decide every difference. Nothing changes until you do.
      </p>
      {rows.length === 0 ? (
        <EmptyState title="No statements yet">Download last month&apos;s e-passbook PDF from Canara and upload it here.</EmptyState>
      ) : (
        <Card className="py-1">
          <ul className="divide-y divide-border">
            {rows.map((s) => (
              <li key={s.id}>
                <Link href={`/statements/${s.id}`} className="flex flex-wrap items-center gap-3 py-3 hover:opacity-80">
                  <span className="min-w-0 flex-1">
                    <span className="font-medium">{s.periodStart && s.periodEnd ? `${formatDate(s.periodStart)} – ${formatDate(s.periodEnd)}` : "Statement"}</span>
                    <span className="block text-xs text-muted">
                      {s.lines} lines · uploaded {formatDate(s.createdAt)}
                    </span>
                  </span>
                  {s.status === "complete" ? <Badge tone="accent">Audited ✓</Badge> : s.open > 0 ? <Badge tone="warn">{s.open} to decide</Badge> : <Badge>Ready to finish</Badge>}
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}
