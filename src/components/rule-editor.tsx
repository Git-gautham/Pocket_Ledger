"use client";

import { useState, useTransition } from "react";
import { Plus, Trash2 } from "lucide-react";
import { previewRule, saveRule, type RuleInput } from "@/app/(app)/actions";
import type { Category } from "@/db/schema";
import { formatPaise, tryParsePaise } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import { Button, Card, CardTitle, Field, Input, Select } from "@/components/ui";

type Row = { field: string; op: string; value: string; value2: string };

const FIELDS: { value: string; label: string; ops: string[]; kind: "text" | "money" | "number" | "choice"; choices?: string[] }[] = [
  { value: "name", label: "Payee name", ops: ["contains", "equals", "regex"], kind: "text" },
  { value: "amount", label: "Amount (₹)", ops: ["equals", "between", "gte", "lte"], kind: "money" },
  { value: "direction", label: "Direction", ops: ["equals"], kind: "choice", choices: ["debit", "credit"] },
  { value: "channel", label: "Channel", ops: ["equals", "contains"], kind: "choice", choices: ["UPI", "POS", "ATM"] },
  { value: "vpa", label: "UPI ID", ops: ["equals", "contains", "regex"], kind: "text" },
  { value: "text", label: "Description text", ops: ["contains", "regex"], kind: "text" },
  { value: "day_of_month", label: "Day of month", ops: ["equals", "between"], kind: "number" },
  { value: "weekday", label: "Weekday (0 = Sun)", ops: ["equals", "between"], kind: "number" },
  { value: "time_of_day", label: "Time of day (HH:MM)", ops: ["between", "gte", "lte"], kind: "text" },
];
const OP_LABEL: Record<string, string> = { contains: "contains", equals: "is", regex: "matches regex", between: "between", gte: "at least", lte: "at most" };

const toMinutes = (s: string) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
};

function toInput(name: string, matchMode: "ALL" | "ANY", rows: Row[], categoryId: string, tags: string, personId = ""): RuleInput | string {
  const conditions: RuleInput["conditions"] = [];
  for (const r of rows) {
    const def = FIELDS.find((f) => f.value === r.field)!;
    let value: string | number = r.value.trim();
    let value2: number | undefined;
    if (!value) return `Fill in a value for "${def.label}"`;
    if (def.kind === "money") {
      const v = tryParsePaise(r.value);
      if (v == null) return "Amounts look like 120 or 120.50";
      value = v;
      if (r.op === "between") {
        const v2 = tryParsePaise(r.value2);
        if (v2 == null || v2 < v) return "Enter a valid upper amount";
        value2 = v2;
      }
    } else if (def.kind === "number" || r.field === "time_of_day") {
      const conv = r.field === "time_of_day" ? toMinutes : Number;
      value = conv(r.value);
      if (Number.isNaN(value)) return `Invalid ${def.label}`;
      if (r.op === "between") {
        value2 = conv(r.value2);
        if (Number.isNaN(value2)) return `Invalid upper ${def.label}`;
      }
    }
    conditions.push({ field: r.field as RuleInput["conditions"][number]["field"], op: r.op as RuleInput["conditions"][number]["op"], value, value2 });
  }
  if (!name.trim()) return "Give the rule a name";
  if (!categoryId) return "Pick a category";
  const addTags = tags.split(",").map((t) => t.trim().toLowerCase()).filter(Boolean);
  return { name, matchMode, conditions, actions: { categoryId, addTags: addTags.length ? addTags : undefined, reimbursablePersonId: personId || undefined } };
}

export function RuleEditor({ categories, people = [] }: { categories: Pick<Category, "id" | "name" | "type">[]; people?: { id: string; name: string }[] }) {
  const [personId, setPersonId] = useState("");
  const [name, setName] = useState("");
  const [matchMode, setMatchMode] = useState<"ALL" | "ANY">("ALL");
  const [rows, setRows] = useState<Row[]>([{ field: "name", op: "contains", value: "", value2: "" }]);
  const [categoryId, setCategoryId] = useState("");
  const [tags, setTags] = useState("");
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof previewRule>> | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const update = (i: number, patch: Partial<Row>) => {
    setPreview(null);
    setRows((rs) => rs.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  };

  const run = (fn: (input: RuleInput) => Promise<void>) => {
    const input = toInput(name, matchMode, rows, categoryId, tags, personId);
    if (typeof input === "string") return setMsg(input);
    setMsg(null);
    setNote(null);
    start(async () => {
      try {
        await fn(input);
      } catch (e) {
        setMsg((e as Error).message);
      }
    });
  };

  return (
    <Card>
      <CardTitle>New rule</CardTitle>
      <div className="space-y-3">
        <Field label="Name">
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Canteen lunches" maxLength={80} />
        </Field>
        <div className="flex items-center gap-2 text-sm">
          When
          <Select value={matchMode} onChange={(e) => setMatchMode(e.target.value as "ALL" | "ANY")} className="h-8 w-24" aria-label="Match mode">
            <option value="ALL">all</option>
            <option value="ANY">any</option>
          </Select>
          of these match:
        </div>
        {rows.map((r, i) => {
          const def = FIELDS.find((f) => f.value === r.field)!;
          return (
            <div key={i} className="flex flex-wrap items-center gap-2">
              <Select
                value={r.field}
                onChange={(e) => {
                  const d = FIELDS.find((f) => f.value === e.target.value)!;
                  update(i, { field: d.value, op: d.ops[0], value: d.choices?.[0] ?? "", value2: "" });
                }}
                className="h-9 w-44"
                aria-label="Field"
              >
                {FIELDS.map((f) => (
                  <option key={f.value} value={f.value}>
                    {f.label}
                  </option>
                ))}
              </Select>
              <Select value={r.op} onChange={(e) => update(i, { op: e.target.value })} className="h-9 w-36" aria-label="Operator">
                {def.ops.map((o) => (
                  <option key={o} value={o}>
                    {OP_LABEL[o]}
                  </option>
                ))}
              </Select>
              {def.kind === "choice" ? (
                <Select value={r.value} onChange={(e) => update(i, { value: e.target.value })} className="h-9 w-32" aria-label="Value">
                  {def.choices!.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </Select>
              ) : (
                <Input value={r.value} onChange={(e) => update(i, { value: e.target.value })} className="h-9 w-40 flex-1" aria-label="Value" inputMode={def.kind === "text" ? "text" : "decimal"} />
              )}
              {r.op === "between" && (
                <>
                  <span className="text-sm text-muted">and</span>
                  <Input value={r.value2} onChange={(e) => update(i, { value2: e.target.value })} className="h-9 w-32" aria-label="Upper value" inputMode="decimal" />
                </>
              )}
              {rows.length > 1 && (
                <Button variant="ghost" size="sm" onClick={() => setRows((rs) => rs.filter((_, k) => k !== i))} aria-label="Remove condition">
                  <Trash2 className="size-4" aria-hidden />
                </Button>
              )}
            </div>
          );
        })}
        <Button variant="ghost" size="sm" onClick={() => setRows((rs) => [...rs, { field: "amount", op: "equals", value: "", value2: "" }])}>
          <Plus className="size-4" aria-hidden /> Add condition
        </Button>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Then set category">
            <Select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
              <option value="">Choose…</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="And add tags" hint="Optional, comma separated">
            <Input value={tags} onChange={(e) => setTags(e.target.value)} />
          </Field>
          {people.length > 0 && (
            <Field label="And mark reimbursable by" hint="Optional. Spends only; adds them to that person's claims.">
              <Select value={personId} onChange={(e) => setPersonId(e.target.value)}>
                <option value="">Nobody</option>
                {people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            </Field>
          )}
        </div>

        {msg && (
          <p role="alert" className="text-sm text-debit">
            {msg}
          </p>
        )}
        {note && (
          <p role="status" className="text-sm text-credit">
            {note}
          </p>
        )}
        {preview && (
          <div className="rounded-xl bg-surface-2 p-3 text-sm" role="status">
            <p className="font-medium">Dry run: {preview.count} past transaction{preview.count === 1 ? "" : "s"} would change.</p>
            <ul className="mt-1 space-y-0.5 text-muted">
              {preview.sample.map((s) => (
                <li key={s.id}>
                  {formatDate(s.date)} · {s.party ?? "No payee"} · {s.direction === "debit" ? "−" : "+"}
                  {formatPaise(s.amountMinor)}
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" disabled={pending} onClick={() => run(async (i) => setPreview(await previewRule(i)))}>
            Preview
          </Button>
          <Button
            disabled={pending}
            onClick={() =>
              run(async (i) => {
                await saveRule({ ...i, applyRetro: false });
                setName("");
                setRows([{ field: "name", op: "contains", value: "", value2: "" }]);
                setPreview(null);
                setNote("Saved. It applies to new alerts.");
              })
            }
          >
            Save rule
          </Button>
          {preview && preview.count > 0 && (
            <Button
              disabled={pending}
              onClick={() =>
                run(async (i) => {
                  await saveRule({ ...i, applyRetro: true });
                  setPreview(null);
                  setNote(`Saved and applied to ${preview.count}. You can undo it from the list.`);
                })
              }
            >
              Save and apply to {preview.count}
            </Button>
          )}
        </div>
      </div>
    </Card>
  );
}
