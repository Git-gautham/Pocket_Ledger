"use client";

import { useState, useTransition } from "react";
import { saveTemplate, testParse } from "@/app/(app)/actions";
import type { ParserTemplate } from "@/db/schema";
import { formatPaise } from "@/lib/money";
import { Button, Field, Input, Select, Textarea } from "@/components/ui";

type Result = Awaited<ReturnType<typeof testParse>>;

export function TestConsole({ templates }: { templates: Pick<ParserTemplate, "id" | "name" | "subjectPattern" | "bodyPattern" | "isActive" | "version">[] }) {
  const [subject, setSubject] = useState("UPI/IMPS/MB Transaction Alert");
  const [body, setBody] = useState("");
  const [tplId, setTplId] = useState(templates[0]?.id ?? "");
  const tpl = templates.find((t) => t.id === tplId);
  const [pattern, setPattern] = useState(tpl?.bodyPattern ?? "");
  const [subjectPattern, setSubjectPattern] = useState(tpl?.subjectPattern ?? "");
  const [active, setActive] = useState(tpl?.isActive ?? true);
  const [result, setResult] = useState<Result | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const pick = (id: string) => {
    const t = templates.find((x) => x.id === id);
    setTplId(id);
    setPattern(t?.bodyPattern ?? "");
    setSubjectPattern(t?.subjectPattern ?? "");
    setActive(t?.isActive ?? true);
    setResult(null);
  };

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Template">
          <Select value={tplId} onChange={(e) => pick(e.target.value)}>
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} (v{t.version})
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Subject contains">
          <Input value={subjectPattern} onChange={(e) => setSubjectPattern(e.target.value)} />
        </Field>
      </div>
      <Field label="Body pattern (regex, case-insensitive)" hint="Named groups: amount, dir, date, acct, party, ref, bal, channel">
        <Textarea value={pattern} onChange={(e) => setPattern(e.target.value)} rows={4} spellCheck={false} />
      </Field>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Active
      </label>

      <hr className="border-border" />
      <Field label="Test email subject">
        <Input value={subject} onChange={(e) => setSubject(e.target.value)} />
      </Field>
      <Field label="Paste an alert email body">
        <Textarea value={body} onChange={(e) => setBody(e.target.value)} rows={5} placeholder="An amount of INR 165.00 has been DEBITED on 16/12/26 …" />
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" disabled={pending || !body} onClick={() => start(async () => setResult(await testParse({ subject, body, templateId: tplId, bodyPattern: pattern })))}>
          Test
        </Button>
        <Button
          disabled={pending || !tplId}
          onClick={() =>
            start(async () => {
              try {
                await saveTemplate({ id: tplId, subjectPattern, bodyPattern: pattern, isActive: active });
                setMsg("Template saved. Re-parse failed emails from Needs attention.");
              } catch (e) {
                setMsg((e as Error).message);
              }
            })
          }
        >
          Save template
        </Button>
        {msg && (
          <span role="status" className="self-center text-sm text-muted">
            {msg}
          </span>
        )}
      </div>

      {result && (
        <div className="rounded-xl bg-surface-2 p-3 text-sm" role="status">
          {result.ok ? (
            <>
              <p className="font-medium text-credit">Parsed with {result.fields.templateName}</p>
              <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
                {[
                  ["Direction", result.fields.direction],
                  ["Amount", formatPaise(result.fields.amountMinor)],
                  ["Date", result.fields.txnDate],
                  ["Channel", result.fields.channel],
                  ["Payee", result.fields.counterpartyRaw ?? "—"],
                  ["UPI ref", result.fields.upiRef ?? "—"],
                  ["Account", `XXX${result.fields.accountLast3}`],
                  ["Balance after", result.fields.balanceAfterMinor != null ? formatPaise(result.fields.balanceAfterMinor) : "—"],
                ].map(([k, v]) => (
                  <div key={k} className="contents">
                    <dt className="text-muted">{k}</dt>
                    <dd className="tabular">{v}</dd>
                  </div>
                ))}
              </dl>
              <p className="mt-3 text-xs text-muted">Stored copy: {result.cleaned}</p>
            </>
          ) : (
            <>
              <p className="font-medium text-debit">{result.error}</p>
              {result.normalized && <p className="mt-2 font-mono text-xs text-muted">Normalized text: {result.normalized}</p>}
            </>
          )}
        </div>
      )}
    </div>
  );
}
