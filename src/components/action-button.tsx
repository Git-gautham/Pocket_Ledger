"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui";

/** Runs a server action and shows its short result. */
export function ActionButton({
  action,
  label,
  variant = "secondary",
  render,
}: {
  action: () => Promise<unknown>;
  label: string;
  variant?: "primary" | "secondary" | "ghost" | "danger";
  render?: (result: unknown) => string;
}) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <span className="inline-flex items-center gap-2">
      <Button
        size="sm"
        variant={variant}
        disabled={pending}
        onClick={() =>
          start(async () => {
            try {
              const r = await action();
              if (r && typeof r === "object" && "ok" in r) {
                const res = r as { ok: boolean; error?: string; message?: string };
                setMsg(res.ok ? (render ? render(r) : (res.message ?? null)) : (res.error ?? "Something went wrong"));
              } else setMsg(render ? render(r) : null);
            } catch (e) {
              setMsg((e as Error).message);
            }
          })
        }
      >
        {pending ? "Working…" : label}
      </Button>
      {msg && (
        <span role="status" className="text-xs text-muted">
          {msg}
        </span>
      )}
    </span>
  );
}
