"use server";

import { z } from "zod";
import { requireUser } from "@/lib/session";
import { deleteAllData, exportJson, exportTransactionsCsv, recordExport } from "@/lib/backup";

/** The data to download. Encryption with a passphrase happens in the browser, so it never reaches the server. */
export async function getExport(kind: "json" | "csv"): Promise<{ ok: true; text: string; name: string } | { ok: false; error: string }> {
  const { db, user } = await requireUser();
  const k = z.enum(["json", "csv"]).parse(kind);
  const day = new Date().toISOString().slice(0, 10);
  const text = k === "json" ? await exportJson(db, user.id) : await exportTransactionsCsv(db, user.id);
  return { ok: true, text, name: k === "json" ? `pocketledger-backup-${day}.json` : `pocketledger-transactions-${day}.csv` };
}

/** Called after the browser has saved the file. */
export async function markExported() {
  const { db, user } = await requireUser();
  await recordExport(db, user.id);
  return { ok: true as const };
}

export async function deleteEverything(confirmation: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const { db, user } = await requireUser();
  if (confirmation.trim() !== "DELETE") return { ok: false, error: "Type DELETE in capitals to confirm." };
  await deleteAllData(db, user.id);
  return { ok: true };
}
