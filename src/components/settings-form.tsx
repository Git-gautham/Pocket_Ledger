"use client";

import { useState, useTransition } from "react";
import { saveSettings } from "@/app/(app)/actions";
import { Button, Field, Input } from "@/components/ui";

export function SettingsForm(props: {
  trackingStartDate: string;
  startingCash: string;
  lastDigits: string;
  autoLockMinutes: number;
  noAlertDays: number;
  retentionMonths: number;
  requireVerifiedSender: boolean;
  dateDays: number;
  nameSimilarity: number;
}) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <form
      action={(fd) =>
        start(async () => {
          try {
            await saveSettings(fd);
            setMsg({ ok: true, text: "Saved." });
          } catch (e) {
            const text = (e as Error).message;
            setMsg({ ok: false, text: text.includes("3 digits") ? "Account digits must be exactly 3 numbers." : text });
          }
        })
      }
      className="grid gap-4 sm:grid-cols-2"
    >
      <Field label="Tracking start date" hint="Alerts dated before this are ignored. No backfill.">
        <Input type="date" name="trackingStartDate" defaultValue={props.trackingStartDate} required />
      </Field>
      <Field label="Starting cash in hand (₹)" hint="₹0 is fine.">
        <Input name="startingCash" defaultValue={props.startingCash} inputMode="decimal" />
      </Field>
      <Field label="Bank account last 3 digits" hint="As shown in alerts, e.g. XXX516 → 516.">
        <Input name="lastDigits" defaultValue={props.lastDigits} inputMode="numeric" pattern="\d{3}" maxLength={3} required />
      </Field>
      <Field label="Auto-lock after (minutes)">
        <Input type="number" name="autoLockMinutes" min={1} max={120} defaultValue={props.autoLockMinutes} />
      </Field>
      <Field label="Warn if no alerts for (days)">
        <Input type="number" name="noAlertDays" min={1} max={30} defaultValue={props.noAlertDays} />
      </Field>
      <Field label="Keep cleaned email copies for (months)">
        <Input type="number" name="retentionMonths" min={1} max={60} defaultValue={props.retentionMonths} />
      </Field>
      <Field label="Statement audit: dates may differ by (days)">
        <Input type="number" name="dateDays" min={0} max={7} defaultValue={props.dateDays} />
      </Field>
      <Field label="Statement audit: payee names must be this similar (0 to 1)">
        <Input type="number" name="nameSimilarity" min={0} max={1} step={0.05} defaultValue={props.nameSimilarity} />
      </Field>
      <label className="flex items-center gap-2 text-sm sm:col-span-2">
        <input type="checkbox" name="requireVerifiedSender" defaultChecked={props.requireVerifiedSender} />
        Reject alerts without a valid canarabank.com DKIM signature (off: they're kept and flagged for review)
      </label>
      <div className="flex items-center gap-3 sm:col-span-2">
        <Button disabled={pending}>{pending ? "Saving…" : "Save settings"}</Button>
        {msg && (
          <span role="status" className={msg.ok ? "text-sm text-credit" : "text-sm text-debit"}>
            {msg.text}
          </span>
        )}
      </div>
    </form>
  );
}
