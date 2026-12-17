"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { CloudOff, RefreshCw } from "lucide-react";
import { flush, OUTBOX_EVENT, pending } from "@/lib/outbox";

/** Pending-sync badge (FR-CSH-9). Flushes on load, when the device comes online, and every 30 s while anything waits. */
export function SyncStatus() {
  const router = useRouter();
  const [count, setCount] = useState(0);
  const [online, setOnline] = useState(true);

  useEffect(() => {
    let cancelled = false;
    const refreshCount = () => pending().then((p) => !cancelled && setCount(p.length)).catch(() => {});
    const tryFlush = async () => {
      const out = await flush().catch(() => ({ synced: 0, left: 0 }));
      if (cancelled) return;
      setCount(out.left);
      if (out.synced > 0) router.refresh();
    };
    setOnline(navigator.onLine);
    void tryFlush();
    const onOnline = () => {
      setOnline(true);
      void tryFlush();
    };
    const onOffline = () => setOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    window.addEventListener(OUTBOX_EVENT, refreshCount);
    const timer = setInterval(() => {
      if (navigator.onLine) void tryFlush();
    }, 30_000);
    return () => {
      cancelled = true;
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener(OUTBOX_EVENT, refreshCount);
      clearInterval(timer);
    };
  }, [router]);

  if (count === 0 && online) return null;
  return (
    <div className="mb-3 flex justify-end">
      <p role="status" className="inline-flex items-center gap-1.5 rounded-full bg-warn-soft px-3 py-1 text-xs font-medium text-warn">
        {online ? <RefreshCw className="size-3.5" aria-hidden /> : <CloudOff className="size-3.5" aria-hidden />}
        {count > 0 ? `${count} cash ${count === 1 ? "entry" : "entries"} waiting to sync` : "Offline"}
        {count > 0 && !online && " (offline)"}
      </p>
    </div>
  );
}
