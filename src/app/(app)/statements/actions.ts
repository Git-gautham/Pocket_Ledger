"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/lib/session";
import {
  commitStatement,
  completeAudit,
  createAllMissing,
  deleteStatement,
  previewStatement,
  resolveConflict,
  setUnparsedIgnored,
  StatementError,
  undoConflict,
  type Preview,
} from "@/lib/statements/service";

type Result<T = undefined> = ({ ok: true; message?: string } & (T extends undefined ? object : { data: T })) | { ok: false; error: string };

const uuid = z.string().uuid();
const items = z
  .array(z.object({ p: z.number().int().min(1).max(500), x: z.number(), y: z.number(), w: z.number(), s: z.string().max(500) }))
  .max(60_000);
const hash = z.string().regex(/^[a-f0-9]{64}$/);

async function run<T>(fn: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
  try {
    const value = await fn();
    revalidatePath("/", "layout");
    return { ok: true, value };
  } catch (e) {
    if (e instanceof StatementError) return { ok: false, error: e.message };
    if (e instanceof z.ZodError) return { ok: false, error: "Some of that doesn't look right" };
    throw e;
  }
}

export async function previewUpload(fileHash: string, rawItems: unknown): Promise<Result<Preview>> {
  const { db, user } = await requireUser();
  const r = await run(() => previewStatement(db, user.id, hash.parse(fileHash), items.parse(rawItems)));
  return r.ok ? { ok: true, data: r.value } : r;
}

export async function commitUpload(fileHash: string, rawItems: unknown): Promise<Result<string>> {
  const { db, user } = await requireUser();
  const r = await run(() => commitStatement(db, user.id, hash.parse(fileHash), items.parse(rawItems)));
  return r.ok ? { ok: true, data: r.value } : r;
}

export async function resolve(conflictId: string, input: { action: string; txnId?: string; note?: string; categoryId?: string; makeRule?: boolean }): Promise<Result> {
  const { db, user } = await requireUser();
  const data = z
    .object({ action: z.string().max(30), txnId: uuid.optional(), note: z.string().max(300).optional(), categoryId: uuid.optional(), makeRule: z.boolean().optional() })
    .parse(input);
  const r = await run(() => resolveConflict(db, user.id, uuid.parse(conflictId), data));
  return r.ok ? { ok: true, message: "Done" } : r;
}

export async function undo(conflictId: string): Promise<Result> {
  const { db, user } = await requireUser();
  const r = await run(() => undoConflict(db, user.id, uuid.parse(conflictId)));
  return r.ok ? { ok: true, message: "Undone" } : r;
}

export async function bulkCreateMissing(statementId: string): Promise<Result> {
  const { db, user } = await requireUser();
  const r = await run(() => createAllMissing(db, user.id, uuid.parse(statementId)));
  return r.ok ? { ok: true, message: `Added ${r.value} entr${r.value === 1 ? "y" : "ies"}` } : r;
}

export async function ignoreUnparsed(statementId: string, index: number, ignored: boolean): Promise<Result> {
  const { db, user } = await requireUser();
  const r = await run(() => setUnparsedIgnored(db, user.id, uuid.parse(statementId), z.number().int().min(0).parse(index), ignored));
  return r.ok ? { ok: true } : r;
}

export async function markComplete(statementId: string, note?: string): Promise<Result> {
  const { db, user } = await requireUser();
  const r = await run(() => completeAudit(db, user.id, uuid.parse(statementId), note));
  return r.ok ? { ok: true, message: "Audit complete" } : r;
}

export async function removeStatement(statementId: string): Promise<Result> {
  const { db, user } = await requireUser();
  const r = await run(() => deleteStatement(db, user.id, uuid.parse(statementId)));
  return r.ok ? { ok: true, message: "Statement removed" } : r;
}
