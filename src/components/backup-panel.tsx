"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { deleteEverything, getExport, markExported } from "@/app/(app)/settings/actions";
import { decryptText, encryptText } from "@/lib/backup-crypto";
import { clearOutbox } from "@/lib/outbox";
import { Button, Field, Input } from "@/components/ui";

function save(text: string, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Export (JSON + CSV, optional passphrase), open an encrypted backup, and delete everything. */
export function BackupPanel({ lastExport }: { lastExport: string | null }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [pass, setPass] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [openPass, setOpenPass] = useState("");
  const [confirm, setConfirm] = useState("");

  const download = (kind: "json" | "csv") =>
    start(async () => {
      setMsg(null);
      const r = await getExport(kind);
      if (!r.ok) return setMsg({ ok: false, text: r.error });
      if (pass) {
        save(await encryptText(r.text, pass, r.name), `${r.name}.locked`, "application/json");
      } else {
        save(r.text, r.name, kind === "json" ? "application/json" : "text/csv");
      }
      await markExported();
      setMsg({ ok: true, text: pass ? "Saved, locked with your passphrase. Keep the passphrase safe: it can't be recovered." : "Saved to your downloads." });
      router.refresh();
    });

  const unlock = (file: File | undefined) =>
    file &&
    start(async () => {
      setMsg(null);
      try {
        const { text, fileName } = await decryptText(await file.text(), openPass);
        save(text, fileName, fileName.endsWith(".csv") ? "text/csv" : "application/json");
        setMsg({ ok: true, text: `Unlocked ${fileName}.` });
      } catch (e) {
        setMsg({ ok: false, text: (e as Error).message });
      }
    });

  const wipe = () =>
    start(async () => {
      const r = await deleteEverything(confirm);
      if (!r.ok) return setMsg({ ok: false, text: r.error });
      await clearOutbox().catch(() => undefined);
      router.push("/");
      router.refresh();
    });

  return (
    <div className="space-y-4 text-sm">
      <p className="text-muted">
        {lastExport ? `Last backup: ${lastExport}.` : "No backup yet."} A browser can't save to your laptop on its own, so download one each month.
      </p>
      <div className="grid gap-3 sm:grid-cols-[1fr_auto_auto] sm:items-end">
        <Field label="Passphrase (optional)" hint="Locks the file on this device before it's saved. Leave empty for a plain file.">
          <Input type="password" autoComplete="new-password" value={pass} onChange={(e) => setPass(e.target.value)} />
        </Field>
        <Button disabled={pending} onClick={() => download("json")}>
          Download full backup
        </Button>
        <Button variant="secondary" disabled={pending} onClick={() => download("csv")}>
          Transactions as CSV
        </Button>
      </div>

      <details>
        <summary className="cursor-pointer text-muted">Open a locked backup</summary>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <Field label="Passphrase">
            <Input type="password" autoComplete="off" value={openPass} onChange={(e) => setOpenPass(e.target.value)} />
          </Field>
          <Field label="Locked file (.locked)" hint="Unlocked on this device; nothing is uploaded.">
            <Input type="file" accept=".locked,application/json" disabled={pending || !openPass} onChange={(e) => unlock(e.target.files?.[0])} />
          </Field>
        </div>
      </details>

      {msg && (
        <p role="status" className={msg.ok ? "text-credit" : "text-debit"}>
          {msg.text}
        </p>
      )}

      <details className="rounded-xl border border-border p-3">
        <summary className="cursor-pointer font-medium text-debit">Delete all data</summary>
        <div className="mt-3 space-y-3">
          <p className="text-muted">
            Removes every transaction, category, rule, claim, statement and setting from the app. This can't be undone, so download a backup first. You stay signed
            in and start again from setup.
          </p>
          <Field label="Type DELETE to confirm">
            <Input value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" />
          </Field>
          <Button variant="danger" disabled={pending || confirm.trim() !== "DELETE"} onClick={wipe}>
            Delete everything
          </Button>
        </div>
      </details>
    </div>
  );
}
