"use client";

import { useState, useTransition } from "react";
import { countCash } from "@/app/(app)/actions";
import { formatPaise } from "@/lib/money";
import { Button, Input } from "@/components/ui";

export function CashCountForm({ expectedMinor }: { expectedMinor: number }) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <form
      action={(fd) =>
        start(async () => {
          try {
            const { adjustment } = await countCash(fd);
            setMsg({
              ok: true,
              text: !adjustment
                ? "Matches exactly. Nothing to adjust."
                : adjustment.direction === "debit"
                  ? `You were ${formatPaise(adjustment.amountMinor)} short. Booked as Cash: Unaccounted.`
                  : `You had ${formatPaise(adjustment.amountMinor)} more than expected. Booked as a correction.`,
            });
          } catch (e) {
            setMsg({ ok: false, text: (e as Error).message });
          }
        })
      }
      className="space-y-2"
    >
      <label htmlFor="counted" className="block text-sm">
        How much cash do you have right now? The app expects {formatPaise(expectedMinor)}.
      </label>
      <div className="flex gap-2">
        <Input id="counted" name="counted" inputMode="decimal" placeholder="e.g. 450" required className="max-w-48" />
        <Button disabled={pending}>{pending ? "Saving…" : "Save count"}</Button>
      </div>
      {msg && (
        <p role="status" className={msg.ok ? "text-sm text-credit" : "text-sm text-debit"}>
          {msg.text}
        </p>
      )}
    </form>
  );
}
