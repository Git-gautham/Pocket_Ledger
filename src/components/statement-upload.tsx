"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { FileText, Lock, Upload } from "lucide-react";
import { commitUpload, previewUpload } from "@/app/(app)/statements/actions";
import type { Preview } from "@/lib/statements/service";
import type { PdfItem } from "@/lib/statements/parse";
import { formatPaise } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import { Button, Card, CardTitle, Field, Input } from "@/components/ui";

/**
 * FR-STM-1/2/5: the PDF is opened in the browser. Only text positions and a hash go to the
 * server; the file and its password stay on this device and are never stored.
 */
async function extract(data: ArrayBuffer, password?: string): Promise<PdfItem[]> {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();
  const doc = await pdfjs.getDocument({ data: new Uint8Array(data.slice(0)), password }).promise;
  const out: PdfItem[] = [];
  try {
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const tc = await page.getTextContent();
      for (const it of tc.items) {
        if (!("str" in it) || !it.str.trim()) continue;
        out.push({ p, x: it.transform[4], y: it.transform[5], w: it.width, s: it.str.slice(0, 500) });
      }
    }
  } finally {
    await doc.loadingTask.destroy();
  }
  return out;
}

async function sha256(data: ArrayBuffer) {
  const d = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const money = (m: number | null) => (m === null ? "—" : formatPaise(m));

export function StatementUpload() {
  const router = useRouter();
  const fileRef = useRef<ArrayBuffer | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [needPassword, setNeedPassword] = useState<"need" | "wrong" | null>(null);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ hash: string; items: PdfItem[]; p: Preview } | null>(null);
  const [pending, start] = useTransition();

  const read = async (pw?: string) => {
    const data = fileRef.current;
    if (!data) return;
    setError(null);
    setPreview(null);
    setBusy("Reading the PDF on this device…");
    try {
      const [hash, items] = await Promise.all([sha256(data), extract(data, pw)]);
      setNeedPassword(null);
      setPassword("");
      setBusy("Checking the lines…");
      const r = await previewUpload(hash, items);
      if (!r.ok) setError(r.error);
      else setPreview({ hash, items, p: r.data });
    } catch (e) {
      const err = e as { name?: string; code?: number };
      if (err?.name === "PasswordException") setNeedPassword(err.code === 2 ? "wrong" : "need");
      else if (err?.name === "InvalidPDFException") setError("That file isn't a valid PDF.");
      else setError("Couldn't read that PDF. Download the e-passbook PDF from Canara and try again.");
    } finally {
      setBusy(null);
    }
  };

  const confirm = () =>
    start(async () => {
      if (!preview) return;
      setBusy("Matching against your transactions…");
      const r = await commitUpload(preview.hash, preview.items);
      setBusy(null);
      if (!r.ok) return setError(r.error);
      fileRef.current = null;
      router.push(`/statements/${r.data}`);
    });

  const p = preview?.p;
  return (
    <div className="space-y-4">
      <Card>
        <CardTitle>Choose the statement PDF</CardTitle>
        <p className="mb-3 text-sm text-muted">
          Use the e-passbook or account statement PDF from Canara. It&apos;s read on this device; the file and its password are never uploaded or stored.
        </p>
        <label className="flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-border px-4 py-8 text-sm hover:bg-surface-2">
          <Upload className="size-5" aria-hidden />
          {name ? (
            <span className="inline-flex items-center gap-1.5">
              <FileText className="size-4" aria-hidden /> {name}
            </span>
          ) : (
            "Choose a PDF"
          )}
          <input
            type="file"
            accept="application/pdf,.pdf"
            className="sr-only"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              if (f.size > 20 * 1024 * 1024) return setError("That PDF is over 20 MB.");
              setName(f.name);
              fileRef.current = await f.arrayBuffer();
              void read();
            }}
          />
        </label>
        {needPassword && (
          <form
            className="mt-4 flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void read(password);
            }}
          >
            <Field label={needPassword === "wrong" ? "That password didn't work. Try again" : "This PDF is password protected"}>
              <Input type="password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} className="w-56" autoFocus />
            </Field>
            <Button size="sm" disabled={!password}>
              <Lock className="size-4" aria-hidden /> Open
            </Button>
          </form>
        )}
        {busy && (
          <p role="status" className="mt-3 text-sm text-muted">
            {busy}
          </p>
        )}
        {error && (
          <p role="alert" className="mt-3 text-sm text-debit">
            {error}
          </p>
        )}
      </Card>

      {p && (
        <Card>
          <CardTitle>Check before importing</CardTitle>
          {p.existingId ? (
            <div className="space-y-2 text-sm">
              <p>This exact file was uploaded before.</p>
              <Link href={`/statements/${p.existingId}`} className="text-accent hover:underline">
                Open that audit
              </Link>
            </div>
          ) : (
            <>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-3">
                <div>
                  <dt className="text-muted">Period</dt>
                  <dd>{p.periodStart && p.periodEnd ? `${formatDate(p.periodStart)} – ${formatDate(p.periodEnd)}` : "Not found"}</dd>
                </div>
                <div>
                  <dt className="text-muted">Lines</dt>
                  <dd className="tabular">{p.lineCount}</dd>
                </div>
                <div>
                  <dt className="text-muted">Opening → closing</dt>
                  <dd className="tabular">
                    {money(p.openingMinor)} → {money(p.closingMinor)}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted">Money in</dt>
                  <dd className="tabular text-credit">{formatPaise(p.creditsMinor)}</dd>
                </div>
                <div>
                  <dt className="text-muted">Money out</dt>
                  <dd className="tabular">{formatPaise(p.debitsMinor)}</dd>
                </div>
                <div>
                  <dt className="text-muted">Can&apos;t read</dt>
                  <dd className="tabular">{p.unparsed.length}</dd>
                </div>
              </dl>
              {(p.beforeStart > 0 || p.alreadyImported > 0) && (
                <p className="mt-3 text-sm text-muted">
                  {p.beforeStart > 0 && `${p.beforeStart} line${p.beforeStart === 1 ? " is" : "s are"} before your tracking start date and will be skipped. `}
                  {p.alreadyImported > 0 && `${p.alreadyImported} line${p.alreadyImported === 1 ? " was" : "s were"} already imported from another statement.`}
                </p>
              )}
              {[...p.warnings, ...(p.accountWarning ? [p.accountWarning] : [])].map((w) => (
                <p key={w} className="mt-2 rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">
                  {w}
                </p>
              ))}
              {p.unparsed.length > 0 && (
                <details className="mt-2 text-sm">
                  <summary className="cursor-pointer text-muted">Rows that couldn&apos;t be read</summary>
                  <ul className="mt-1 space-y-1">
                    {p.unparsed.map((u, i) => (
                      <li key={i}>
                        Page {u.page}: {u.reason}. <span className="text-muted">{u.text}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              <div className="mt-4 flex gap-2">
                <Button onClick={confirm} disabled={pending || Boolean(p.accountWarning)}>
                  Import and match
                </Button>
                <Button variant="ghost" onClick={() => setPreview(null)}>
                  Cancel
                </Button>
              </div>
            </>
          )}
        </Card>
      )}
    </div>
  );
}
