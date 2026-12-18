import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import { requireUser } from "@/lib/session";
import { PageHeader } from "@/components/ui";
import { StatementUpload } from "@/components/statement-upload";

export const metadata = { title: "Upload statement" };

export default async function UploadPage() {
  await requireUser();
  return (
    <>
      <Link href="/statements" className="mb-2 inline-flex items-center gap-1 text-sm text-muted hover:text-fg">
        <ChevronLeft className="size-4" aria-hidden /> Statements
      </Link>
      <PageHeader title="Upload a statement" />
      <StatementUpload />
    </>
  );
}
