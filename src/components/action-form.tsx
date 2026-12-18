"use client";

import { useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui";
import { cn } from "@/lib/utils";

/** A form that posts to a server action and shows "Saved." or the error beside its button. */
export function ActionForm({
  action,
  submitLabel,
  success = "Saved.",
  resetOnSuccess = false,
  className,
  children,
}: {
  action: (fd: FormData) => Promise<unknown>;
  submitLabel: string;
  success?: string;
  resetOnSuccess?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const ref = useRef<HTMLFormElement>(null);
  return (
    <form
      ref={ref}
      className={className}
      action={(fd) =>
        start(async () => {
          try {
            const r = (await action(fd)) as { ok?: boolean; error?: string; message?: string } | undefined;
            if (r && r.ok === false) {
              setMsg({ ok: false, text: r.error ?? "Something went wrong" });
              return;
            }
            setMsg({ ok: true, text: r?.message ?? success });
            if (resetOnSuccess) ref.current?.reset();
          } catch (e) {
            setMsg({ ok: false, text: (e as Error).message });
          }
        })
      }
    >
      {children}
      <div className="flex items-center gap-3">
        <Button disabled={pending}>{pending ? "Saving…" : submitLabel}</Button>
        {msg && (
          <span role="status" className={cn("text-sm", msg.ok ? "text-credit" : "text-debit")}>
            {msg.text}
          </span>
        )}
      </div>
    </form>
  );
}
