"use client";

/**
 * IndexedDB outbox for offline "+ Cash" entries (FR-CSH-9). Entries carry a client UUID and are
 * removed only after the server confirms it has stored them, so retries are always safe.
 */
import type { CashEntry } from "@/lib/cash";

const DB_NAME = "pocketledger";
const STORE = "cash-outbox";
export const OUTBOX_EVENT = "pl:outbox";

export type QueuedEntry = CashEntry & { queuedAt: number };

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: "clientId" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => {
      db.close();
      resolve(req ? req.result : undefined);
    };
    tx.onerror = () => reject(tx.error);
  });
}

function notify() {
  window.dispatchEvent(new Event(OUTBOX_EVENT));
}

export async function enqueue(entry: CashEntry) {
  await run("readwrite", (s) => s.put({ ...entry, queuedAt: Date.now() } satisfies QueuedEntry));
  notify();
}

export async function pending(): Promise<QueuedEntry[]> {
  return ((await run("readonly", (s) => s.getAll())) as QueuedEntry[] | undefined) ?? [];
}

async function remove(ids: string[]) {
  if (ids.length === 0) return;
  await run("readwrite", (s) => {
    for (const id of ids) s.delete(id);
  });
  notify();
}

let flushing: Promise<{ synced: number; left: number }> | null = null;

/** Send everything queued. Safe to call often; concurrent calls share one flight. */
export function flush(): Promise<{ synced: number; left: number }> {
  if (flushing) return flushing;
  flushing = (async () => {
    const items = await pending();
    if (items.length === 0 || !navigator.onLine) return { synced: 0, left: items.length };
    let synced = 0;
    for (let i = 0; i < items.length; i += 100) {
      const batch = items.slice(i, i + 100).map(({ queuedAt: _q, ...e }) => e);
      try {
        const res = await fetch("/api/cash/sync", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ entries: batch }),
          credentials: "same-origin",
          redirect: "manual",
        });
        if (!res.ok || !res.headers.get("content-type")?.includes("application/json")) break;
        const out = (await res.json()) as { stored: string[] };
        await remove(out.stored);
        synced += out.stored.length;
      } catch {
        break; // offline or server down: keep the queue
      }
    }
    return { synced, left: (await pending()).length };
  })().finally(() => {
    flushing = null;
  });
  return flushing;
}

/** Drop anything queued (used after "Delete all data" so old cash entries don't come back). */
export async function clearOutbox() {
  await run("readwrite", (s) => s.clear());
  notify();
}
