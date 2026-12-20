"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { and, asc, eq, inArray, isNull, ne } from "drizzle-orm";
import { z } from "zod";
import {
  accounts,
  auditLog,
  budgets,
  categories,
  claimItems,
  claims,
  counterparties,
  people,
  recurringItems,
  parserTemplates,
  ruleApplyBatches,
  rules,
  sourceEmails,
  transactions,
  users,
  type RuleActions,
  type RuleCondition,
  type Transaction,
} from "@/db/schema";
import { auditStateAfterEdit } from "@/lib/statements/audit-state";
import { requireUser } from "@/lib/session";
import { decrypt } from "@/lib/crypto";
import { formatPaise, tryParsePaise } from "@/lib/money";
import { parseAlert } from "@/lib/ingest/parse";
import { normalizeBody } from "@/lib/ingest/text";
import { reparseFailed } from "@/lib/ingest/service";
import { ruleMatches, specificityScore, type RuleLike, type TxnFacts } from "@/lib/rules/engine";
import type { DB } from "@/db";
import { recordCashCount } from "@/lib/cash";
import {
  ClaimError,
  linkCredit,
  listPeople,
  markReimbursable,
  saveSplits,
  setShares,
  settleWithCredit,
  undoSettlement,
  unlinkCredit,
  unmarkReimbursable,
  writeOffItem,
} from "@/lib/claims";

const uuid = z.string().uuid();

function factsOf(t: Transaction): TxnFacts {
  return {
    direction: t.direction,
    amountMinor: t.amountMinor,
    counterpartyName: t.counterpartyRaw,
    counterpartyVpa: null,
    text: [t.counterpartyRaw, t.memo, t.note].filter(Boolean).join(" "),
    accountId: t.accountId,
    channel: t.channel,
    occurredAt: t.occurredAt,
    txnDate: t.txnDate,
  };
}

async function audit(db: DB, userId: string, entity: string, entityId: string, action: string, before: unknown, after: unknown) {
  await db.insert(auditLog).values({ userId, entity, entityId, action, before: before as object, after: after as object, actor: "user" });
}

function refresh() {
  revalidatePath("/", "layout");
}

/* ── Transactions ─────────────────────────────────────────────────────── */

export async function updateTransaction(formData: FormData) {
  const { db, user } = await requireUser();
  const id = uuid.parse(formData.get("id"));
  const [t] = await db.select().from(transactions).where(and(eq(transactions.id, id), eq(transactions.userId, user.id)));
  if (!t) throw new Error("Not found");

  // The payee's full name lives on the payee, so it shows on every transaction with them, past and future.
  const fullName = formData.get("payeeName");
  if (typeof fullName === "string" && t.counterpartyId) {
    const name = fullName.replace(/\s+/g, " ").trim().slice(0, 120);
    const [cp] = await db
      .select()
      .from(counterparties)
      .where(and(eq(counterparties.id, t.counterpartyId), eq(counterparties.userId, user.id)));
    const next = name || t.counterpartyRaw || cp?.displayName;
    if (cp && next && next !== cp.displayName) {
      await db.update(counterparties).set({ displayName: next, updatedAt: new Date() }).where(eq(counterparties.id, cp.id));
      await audit(db, user.id, "counterparty", cp.id, "renamed", { displayName: cp.displayName }, { displayName: next });
      refresh();
    }
  }

  const patch: Partial<Transaction> = {};
  const edited = new Set(t.userEditedFields);
  const categoryId = formData.get("categoryId");
  if (typeof categoryId === "string" && categoryId && categoryId !== t.categoryId) {
    uuid.parse(categoryId);
    patch.categoryId = categoryId;
    patch.categorySource = "manual";
    patch.appliedRuleId = null;
    edited.add("category");
  }
  const note = formData.get("note");
  if (typeof note === "string" && note !== (t.note ?? "")) {
    patch.note = note.slice(0, 500) || null;
    edited.add("note");
  }
  const tags = formData.get("tags");
  if (typeof tags === "string") {
    const list = [...new Set(tags.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean))].slice(0, 20);
    if (list.join(",") !== t.tags.join(",")) {
      patch.tags = list;
      edited.add("tags");
    }
  }
  // Amount and time are editable only on manual entries; bank amounts change through the statement audit.
  if (t.source === "manual" && !t.transferGroupId) {
    const amount = formData.get("amount");
    if (typeof amount === "string" && amount.trim()) {
      const v = tryParsePaise(amount);
      if (v === null) throw new Error("Amount must be like 120 or 120.50");
      if (v !== t.amountMinor) {
        patch.amountMinor = v;
        edited.add("amount");
      }
    }
    const when = formData.get("occurredAt");
    if (typeof when === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(when)) {
      const at = new Date(`${when}:00+05:30`);
      if (at.getTime() !== t.occurredAt.getTime() && !Number.isNaN(at.getTime())) {
        patch.occurredAt = at;
        patch.txnDate = when.slice(0, 10);
        patch.timeEstimated = false;
        edited.add("date");
      }
    }
  }
  if (Object.keys(patch).length === 0) return;
  const auditState = auditStateAfterEdit(t, patch);
  if (auditState) patch.reconciliationState = auditState;
  patch.userEditedFields = [...edited];
  patch.updatedAt = new Date();
  await db.update(transactions).set(patch).where(eq(transactions.id, id));
  await audit(db, user.id, "transaction", id, "edited", { categoryId: t.categoryId, note: t.note, tags: t.tags, amountMinor: t.amountMinor, occurredAt: t.occurredAt }, patch);
  refresh();
}

/** Quick categorize from the feed. */
export async function setCategory(id: string, categoryId: string) {
  const fd = new FormData();
  fd.set("id", id);
  fd.set("categoryId", categoryId);
  await updateTransaction(fd);
}

export async function confirmTransaction(id: string) {
  const { db, user } = await requireUser();
  uuid.parse(id);
  await db
    .update(transactions)
    .set({ status: "confirmed", possibleDuplicate: false, updatedAt: new Date() })
    .where(and(eq(transactions.id, id), eq(transactions.userId, user.id)));
  await audit(db, user.id, "transaction", id, "confirmed", null, { status: "confirmed" });
  refresh();
}

export async function deleteTransaction(id: string) {
  const { db, user } = await requireUser();
  uuid.parse(id);
  await db.update(transactions).set({ deletedAt: new Date() }).where(and(eq(transactions.id, id), eq(transactions.userId, user.id)));
  await audit(db, user.id, "transaction", id, "deleted", null, null);
  refresh();
}

export async function restoreTransaction(id: string) {
  const { db, user } = await requireUser();
  uuid.parse(id);
  await db.update(transactions).set({ deletedAt: null }).where(and(eq(transactions.id, id), eq(transactions.userId, user.id)));
  await audit(db, user.id, "transaction", id, "restored", null, null);
  refresh();
}

/* ── Rules ────────────────────────────────────────────────────────────── */

const conditionSchema = z.object({
  field: z.enum(["direction", "amount", "name", "vpa", "text", "account", "channel", "day_of_month", "weekday", "time_of_day"]),
  op: z.enum(["equals", "contains", "regex", "between", "gte", "lte"]),
  value: z.union([z.string().min(1).max(200), z.number()]),
  value2: z.number().optional(),
});

const ruleInput = z.object({
  name: z.string().trim().min(1).max(80),
  matchMode: z.enum(["ALL", "ANY"]),
  conditions: z.array(conditionSchema).min(1).max(10),
  actions: z.object({
    categoryId: uuid.optional(),
    addTags: z.array(z.string().max(30)).max(10).optional(),
    counterpartyDisplayName: z.string().max(80).optional(),
    markTransfer: z.boolean().optional(),
    reimbursablePersonId: uuid.optional(),
  }),
});
export type RuleInput = z.infer<typeof ruleInput>;

async function candidates(db: DB, userId: string) {
  return db
    .select()
    .from(transactions)
    .where(and(eq(transactions.userId, userId), isNull(transactions.deletedAt), ne(transactions.categorySource, "manual")));
}

/** FR-RUL-7: dry run. Counts transactions the rule would (re)categorize, excluding manual ones. */
export async function previewRule(input: RuleInput) {
  const { db, user } = await requireUser();
  const r = ruleInput.parse(input);
  const fake: RuleLike = { id: "preview", name: r.name, priority: 0, enabled: true, matchMode: r.matchMode, conditions: r.conditions, actions: r.actions, createdAt: new Date() };
  const hits = (await candidates(db, user.id)).filter((t) => ruleMatches(fake, factsOf(t)));
  return {
    count: hits.length,
    sample: hits.slice(0, 5).map((t) => ({ id: t.id, date: t.txnDate, party: t.counterpartyRaw, amountMinor: t.amountMinor, direction: t.direction })),
  };
}

export async function saveRule(input: RuleInput & { id?: string; applyRetro?: boolean }) {
  const { db, user } = await requireUser();
  const r = ruleInput.parse(input);
  const score = specificityScore(r.conditions as RuleCondition[]);
  let id = input.id;
  if (id) {
    uuid.parse(id);
    await db
      .update(rules)
      .set({ name: r.name, matchMode: r.matchMode, conditions: r.conditions as RuleCondition[], actions: r.actions as RuleActions, specificityScore: score, updatedAt: new Date() })
      .where(and(eq(rules.id, id), eq(rules.userId, user.id)));
  } else {
    const existing = await db.select({ p: rules.priority }).from(rules).where(eq(rules.userId, user.id));
    const priority = existing.reduce((m, x) => Math.max(m, x.p), -1) + 1;
    [{ id }] = await db
      .insert(rules)
      .values({ userId: user.id, name: r.name, matchMode: r.matchMode, conditions: r.conditions as RuleCondition[], actions: r.actions as RuleActions, specificityScore: score, priority })
      .returning({ id: rules.id });
  }
  await audit(db, user.id, "rule", id!, input.id ? "updated" : "created", null, r);
  if (input.applyRetro) await applyRuleRetro(id!);
  refresh();
  return { id: id! };
}

/** Retroactive application as an undoable batch (FR-RUL-7). Never touches manual categories (FR-RUL-5). */
export async function applyRuleRetro(ruleId: string) {
  const { db, user } = await requireUser();
  uuid.parse(ruleId);
  const [rule] = await db.select().from(rules).where(and(eq(rules.id, ruleId), eq(rules.userId, user.id)));
  if (!rule?.actions.categoryId) return { affected: 0 };
  const hits = (await candidates(db, user.id)).filter((t) => ruleMatches(rule as RuleLike, factsOf(t)) && t.categoryId !== rule.actions.categoryId);
  if (hits.length === 0) return { affected: 0 };
  await db.transaction(async (tx) => {
    await tx.insert(ruleApplyBatches).values({
      userId: user.id,
      ruleId,
      affectedIds: hits.map((h) => h.id),
      before: hits.map((h) => ({ id: h.id, categoryId: h.categoryId, categorySource: h.categorySource, appliedRuleId: h.appliedRuleId })),
    });
    await tx
      .update(transactions)
      .set({ categoryId: rule.actions.categoryId!, categorySource: "rule", appliedRuleId: ruleId, updatedAt: new Date() })
      .where(inArray(transactions.id, hits.map((h) => h.id)));
  });
  refresh();
  return { affected: hits.length };
}

export async function undoBatch(batchId: string) {
  const { db, user } = await requireUser();
  uuid.parse(batchId);
  const [b] = await db.select().from(ruleApplyBatches).where(and(eq(ruleApplyBatches.id, batchId), eq(ruleApplyBatches.userId, user.id)));
  if (!b || b.undoneAt) return;
  const before = b.before as { id: string; categoryId: string | null; categorySource: Transaction["categorySource"]; appliedRuleId: string | null }[];
  await db.transaction(async (tx) => {
    for (const row of before) {
      // Only undo rows still carrying this rule's result; later manual edits win.
      await tx
        .update(transactions)
        .set({ categoryId: row.categoryId, categorySource: row.categorySource, appliedRuleId: row.appliedRuleId, updatedAt: new Date() })
        .where(and(eq(transactions.id, row.id), eq(transactions.appliedRuleId, b.ruleId), ne(transactions.categorySource, "manual")));
    }
    await tx.update(ruleApplyBatches).set({ undoneAt: new Date() }).where(eq(ruleApplyBatches.id, batchId));
  });
  refresh();
}

export async function toggleRule(id: string, enabled: boolean) {
  const { db, user } = await requireUser();
  await db.update(rules).set({ enabled, updatedAt: new Date() }).where(and(eq(rules.id, uuid.parse(id)), eq(rules.userId, user.id)));
  refresh();
}

export async function deleteRule(id: string) {
  const { db, user } = await requireUser();
  await db.delete(rules).where(and(eq(rules.id, uuid.parse(id)), eq(rules.userId, user.id)));
  await audit(db, user.id, "rule", id, "deleted", null, null);
  refresh();
}

/** Drag order, done as move up / move down. Rewrites priorities densely. */
export async function moveRule(id: string, dir: -1 | 1) {
  const { db, user } = await requireUser();
  const list = await db.select().from(rules).where(eq(rules.userId, user.id)).orderBy(asc(rules.priority), asc(rules.createdAt));
  const i = list.findIndex((r) => r.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
  await db.transaction(async (tx) => {
    for (const [k, r] of list.entries()) await tx.update(rules).set({ priority: k }).where(eq(rules.id, r.id));
  });
  refresh();
}

/** FR-RUL-6 "Always categorize like this". */
export async function ruleFromTransaction(formData: FormData) {
  const { db, user } = await requireUser();
  const id = uuid.parse(formData.get("id"));
  const [t] = await db.select().from(transactions).where(and(eq(transactions.id, id), eq(transactions.userId, user.id)));
  if (!t?.categoryId) throw new Error("Pick a category first");
  const withAmount = formData.get("withAmount") === "on";
  const conditions: RuleCondition[] = [];
  if (t.counterpartyRaw) conditions.push({ field: "name", op: "equals", value: t.counterpartyRaw });
  else if (t.channel) conditions.push({ field: "channel", op: "equals", value: t.channel });
  conditions.push({ field: "direction", op: "equals", value: t.direction });
  if (withAmount || !t.counterpartyRaw) conditions.push({ field: "amount", op: "equals", value: t.amountMinor });
  const [cat] = await db.select().from(categories).where(eq(categories.id, t.categoryId));
  await saveRule({
    name: `${t.counterpartyRaw ?? t.channel ?? "Payment"} → ${cat?.name ?? "category"}`,
    matchMode: "ALL",
    conditions,
    actions: { categoryId: t.categoryId },
    applyRetro: formData.get("retro") === "on",
  });
  redirect("/rules");
}

export async function acceptSuggestion(counterparty: string, categoryId: string) {
  const { db, user } = await requireUser();
  const [cat] = await db.select().from(categories).where(and(eq(categories.id, uuid.parse(categoryId)), eq(categories.userId, user.id)));
  await saveRule({
    name: `${counterparty} → ${cat?.name ?? "category"}`,
    matchMode: "ALL",
    conditions: [{ field: "name", op: "equals", value: counterparty }],
    actions: { categoryId },
    applyRetro: true,
  });
  return { ok: true, message: "Rule created" };
}

/* ── Categories ───────────────────────────────────────────────────────── */

export async function createCategory(formData: FormData) {
  const { db, user } = await requireUser();
  const data = z
    .object({ name: z.string().trim().min(1).max(40), type: z.enum(["expense", "income", "investment", "transfer"]), color: z.string().regex(/^#[0-9a-f]{6}$/i) })
    .parse({ name: formData.get("name"), type: formData.get("type"), color: formData.get("color") || "#94a3b8" });
  await db.insert(categories).values({ userId: user.id, ...data, sortOrder: 100 }).onConflictDoNothing();
  refresh();
}

export async function updateCategory(formData: FormData) {
  const { db, user } = await requireUser();
  const id = uuid.parse(formData.get("id"));
  const name = z.string().trim().min(1).max(40).parse(formData.get("name"));
  const color = z.string().regex(/^#[0-9a-f]{6}$/i).parse(formData.get("color"));
  const [c] = await db.select().from(categories).where(and(eq(categories.id, id), eq(categories.userId, user.id)));
  if (!c) return;
  // System categories keep their names because features look them up.
  await db.update(categories).set({ name: c.isSystem ? c.name : name, color, updatedAt: new Date() }).where(eq(categories.id, id));
  refresh();
}

/** E20: never hard-delete a category; archive hides it from pickers. */
export async function setCategoryArchived(id: string, archived: boolean) {
  const { db, user } = await requireUser();
  const [c] = await db.select().from(categories).where(and(eq(categories.id, uuid.parse(id)), eq(categories.userId, user.id)));
  if (!c || c.isSystem) return;
  await db.update(categories).set({ isArchived: archived, updatedAt: new Date() }).where(eq(categories.id, id));
  refresh();
}

/* ── Settings & ingestion ─────────────────────────────────────────────── */

export async function saveSettings(formData: FormData) {
  const { db, user } = await requireUser();
  const data = z
    .object({
      trackingStartDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      startingCash: z.string(),
      lastDigits: z.string().regex(/^\d{3}$/, "Enter exactly 3 digits"),
      autoLockMinutes: z.coerce.number().int().min(1).max(120),
      noAlertDays: z.coerce.number().int().min(1).max(30),
      retentionMonths: z.coerce.number().int().min(1).max(60),
      requireVerifiedSender: z.boolean(),
      dateDays: z.coerce.number().int().min(0).max(7),
      nameSimilarity: z.coerce.number().min(0).max(1),
    })
    .parse({
      trackingStartDate: formData.get("trackingStartDate"),
      startingCash: formData.get("startingCash") ?? "0",
      lastDigits: formData.get("lastDigits"),
      autoLockMinutes: formData.get("autoLockMinutes"),
      noAlertDays: formData.get("noAlertDays"),
      retentionMonths: formData.get("retentionMonths"),
      requireVerifiedSender: formData.get("requireVerifiedSender") === "on",
      dateDays: formData.get("dateDays") ?? 1,
      nameSimilarity: formData.get("nameSimilarity") ?? 0.6,
    });
  const cash = data.startingCash.trim() === "" || data.startingCash.trim() === "0" ? 0 : tryParsePaise(data.startingCash);
  if (cash === null) throw new Error("Starting cash must be an amount like 500 or 500.50");

  const settings = {
    ...user.settings,
    autoLockMinutes: data.autoLockMinutes,
    noAlertDays: data.noAlertDays,
    retentionMonths: data.retentionMonths,
    requireVerifiedSender: data.requireVerifiedSender,
    startingCashMinor: cash,
    tolerances: { dateDays: data.dateDays, nameSimilarity: data.nameSimilarity },
    onboarded: true,
  };
  await db.transaction(async (tx) => {
    await tx.update(users).set({ trackingStartDate: data.trackingStartDate, settings, updatedAt: new Date() }).where(eq(users.id, user.id));
    await tx.update(accounts).set({ lastDigits: data.lastDigits, updatedAt: new Date() }).where(and(eq(accounts.userId, user.id), eq(accounts.type, "bank")));
    await tx.update(accounts).set({ openingBalanceMinor: cash, updatedAt: new Date() }).where(and(eq(accounts.userId, user.id), eq(accounts.type, "cash")));
  });
  await audit(db, user.id, "user", user.id, "settings_saved", null, { trackingStartDate: data.trackingStartDate });
  // Alerts held back by an old start date or missing account digits become transactions now.
  await reparseFailed(db, user.id);
  refresh();
}

export async function reparse() {
  const { db, user } = await requireUser();
  const out = await reparseFailed(db, user.id);
  refresh();
  return { ok: true, message: `${out.parsed} of ${out.retried} parsed` };
}

export async function dismissEmail(id: string) {
  const { db, user } = await requireUser();
  await db
    .update(sourceEmails)
    .set({ resolvedAt: new Date() })
    .where(and(eq(sourceEmails.id, uuid.parse(id)), eq(sourceEmails.userId, user.id)));
  refresh();
}

export async function readCleanedEmail(id: string): Promise<string | null> {
  const { db, user } = await requireUser();
  const [se] = await db.select().from(sourceEmails).where(and(eq(sourceEmails.id, uuid.parse(id)), eq(sourceEmails.userId, user.id)));
  return se?.cleanedBodyEnc ? decrypt(se.cleanedBodyEnc) : null;
}

/** Test console: paste an email, see the extracted fields. Nothing is stored. */
export async function testParse(input: { subject: string; body: string; templateId?: string; bodyPattern?: string }) {
  const { db, user } = await requireUser();
  let templates = await db.select().from(parserTemplates).where(eq(parserTemplates.userId, user.id));
  if (input.templateId && input.bodyPattern) {
    try {
      new RegExp(input.bodyPattern, "i");
    } catch (e) {
      return { ok: false as const, error: `Invalid regex: ${(e as Error).message}`, normalized: "" };
    }
    templates = templates.map((t) => (t.id === input.templateId ? { ...t, bodyPattern: input.bodyPattern! } : t));
  }
  const normalized = normalizeBody({ text: input.body });
  const res = parseAlert(normalized, input.subject || null, templates, null);
  if (!res.ok) return { ok: false as const, error: res.error, normalized };
  const { occurredAt, ...fields } = res.txn;
  return { ok: true as const, fields: { ...fields, occurredAt: occurredAt.toISOString() }, cleaned: res.cleaned, normalized };
}

export async function saveTemplate(input: { id: string; subjectPattern: string; bodyPattern: string; isActive: boolean }) {
  const { db, user } = await requireUser();
  new RegExp(input.bodyPattern, "i"); // throws on invalid
  const [t] = await db.select().from(parserTemplates).where(and(eq(parserTemplates.id, uuid.parse(input.id)), eq(parserTemplates.userId, user.id)));
  if (!t) return;
  await db
    .update(parserTemplates)
    .set({ subjectPattern: input.subjectPattern, bodyPattern: input.bodyPattern, isActive: input.isActive, version: t.version + 1, updatedAt: new Date() })
    .where(eq(parserTemplates.id, t.id));
  await audit(db, user.id, "parser_template", t.id, "updated", { bodyPattern: t.bodyPattern }, { bodyPattern: input.bodyPattern });
  refresh();
}

/* ── Cash ─────────────────────────────────────────────────────────────── */

/** Weekly cash count (FR-CSH-4.3): books the gap as Cash: Unaccounted. */
export async function countCash(formData: FormData) {
  const { db, user } = await requireUser();
  const raw = String(formData.get("counted") ?? "").trim();
  const counted = raw === "0" || raw === "0.00" ? 0 : tryParsePaise(raw);
  if (counted === null) throw new Error("Enter the cash you have, like 450 or 450.50");
  const out = await recordCashCount(db, user.id, counted);
  refresh();
  return { adjustment: out.adjustment };
}

/* ── Budgets (5.9) ────────────────────────────────────────────────────── */

/** Form fields: budget_<categoryId> and budget_all, in rupees. Blank or 0 removes the budget. */
export async function saveBudgets(formData: FormData) {
  const { db, user } = await requireUser();
  const cats = await db.select({ id: categories.id }).from(categories).where(eq(categories.userId, user.id));
  const valid = new Set(cats.map((c) => c.id));
  const wanted: { categoryId: string | null; amountMinor: number }[] = [];
  for (const [k, v] of formData.entries()) {
    if (!k.startsWith("budget_") || typeof v !== "string") continue;
    const key = k.slice("budget_".length);
    const categoryId = key === "all" ? null : key;
    if (categoryId && !valid.has(categoryId)) continue;
    const trimmed = v.trim();
    if (!trimmed || trimmed === "0") continue;
    const amt = tryParsePaise(trimmed);
    if (amt === null) throw new Error(`"${trimmed}" isn't an amount`);
    wanted.push({ categoryId, amountMinor: amt });
  }
  await db.transaction(async (tx) => {
    await tx.delete(budgets).where(eq(budgets.userId, user.id));
    if (wanted.length) await tx.insert(budgets).values(wanted.map((w) => ({ userId: user.id, ...w })));
  });
  await audit(db, user.id, "user", user.id, "budgets_saved", null, { count: wanted.length });
  refresh();
}

/* ── Recurring (5.8) ──────────────────────────────────────────────────── */

export async function saveRecurring(formData: FormData) {
  const { db, user } = await requireUser();
  const data = z
    .object({
      name: z.string().trim().min(1).max(60),
      amount: z.string(),
      tolerance: z.string(),
      dayOfMonth: z.coerce.number().int().min(1).max(31),
      dayTolerance: z.coerce.number().int().min(0).max(10),
      categoryId: z.string().uuid().or(z.literal("")),
      payee: z.string().trim().max(80),
    })
    .parse({
      name: formData.get("name"),
      amount: formData.get("amount") ?? "",
      tolerance: formData.get("tolerance") ?? "0",
      dayOfMonth: formData.get("dayOfMonth"),
      dayTolerance: formData.get("dayTolerance") ?? 3,
      categoryId: formData.get("categoryId") ?? "",
      payee: formData.get("payee") ?? "",
    });
  const expected = tryParsePaise(data.amount);
  if (expected === null) throw new Error("Expected amount must be like 100 or 100.50");
  const tol = data.tolerance.trim() === "" || data.tolerance.trim() === "0" ? 0 : tryParsePaise(data.tolerance);
  if (tol === null) throw new Error("Tolerance must be an amount");
  if (!data.payee && !data.categoryId) throw new Error("Give a payee name or a category so it can be matched");
  const matcher: RuleCondition[] = data.payee ? [{ field: "name", op: "contains", value: data.payee }] : [];
  await db.insert(recurringItems).values({
    userId: user.id,
    name: data.name,
    expectedAmountMinor: expected,
    amountTolerance: tol,
    dayOfMonth: data.dayOfMonth,
    dayTolerance: data.dayTolerance,
    categoryId: data.categoryId || null,
    matcher,
  });
  refresh();
}

export async function deleteRecurring(id: string) {
  const { db, user } = await requireUser();
  await db.delete(recurringItems).where(and(eq(recurringItems.id, uuid.parse(id)), eq(recurringItems.userId, user.id)));
  refresh();
}

/* ── Claims, repayments, refunds, splits (M4, spec 5.7) ───────────────── */

type Result = { ok: true; message?: string } | { ok: false; error: string };

/** Expected problems come back as a message (production hides thrown messages). */
async function attempt(fn: () => Promise<string | void>): Promise<Result> {
  try {
    const message = await fn();
    refresh();
    return { ok: true, message: message || undefined };
  } catch (e) {
    if (e instanceof ClaimError) return { ok: false, error: e.message };
    if (e instanceof z.ZodError) return { ok: false, error: "Some of that doesn't look right" };
    throw e;
  }
}

export async function setReimbursable(txnId: string, personId: string | null, amount?: string): Promise<Result> {
  const { db, user } = await requireUser();
  uuid.parse(txnId);
  return attempt(async () => {
    if (!personId) return void (await unmarkReimbursable(db, user.id, txnId));
    const ppl = await listPeople(db, user.id);
    const person = ppl.find((p) => p.id === personId) ?? ppl[0];
    let minor: number | undefined;
    if (amount && amount.trim()) {
      const v = tryParsePaise(amount);
      if (v === null) throw new ClaimError("Amount must be like 100 or 100.50");
      minor = v;
    }
    await markReimbursable(db, user.id, txnId, person.id, minor);
    return `Added to ${person.name}'s claims`;
  });
}

/**
 * Split a spend with friends: each row is an existing person or a new name, and what they owe.
 * Only your share then counts as spending; theirs waits on their claims until they pay you back.
 */
export async function saveShares(txnId: string, rows: { personId?: string; newName?: string; amount: string }[]): Promise<Result> {
  const { db, user } = await requireUser();
  uuid.parse(txnId);
  return attempt(async () => {
    const ppl = await listPeople(db, user.id);
    const shares = [];
    for (const r of rows.slice(0, 30)) {
      const minor = r.amount.trim() ? tryParsePaise(r.amount) : 0;
      if (minor === null) throw new ClaimError("Amounts must be like 100 or 100.50");
      if (minor === 0) continue;
      let personId = r.personId ? uuid.parse(r.personId) : null;
      if (!personId) {
        const name = (r.newName ?? "").trim().slice(0, 40);
        if (!name) throw new ClaimError("Enter a name for each friend");
        let p = ppl.find((x) => x.name.toLowerCase() === name.toLowerCase());
        if (!p) {
          [p] = await db.insert(people).values({ userId: user.id, name }).returning();
          ppl.push(p);
        }
        personId = p.id;
      }
      shares.push({ personId, amountMinor: minor });
    }
    await setShares(db, user.id, txnId, shares);
    return shares.length ? "Split saved: only your share counts as spending" : "Split removed";
  });
}

/** Swipe / hover shortcut: toggle "Reimbursable (first person, usually Mom)". */
export async function toggleReimbursable(txnId: string): Promise<Result> {
  const { db, user } = await requireUser();
  uuid.parse(txnId);
  const [item] = await db.select({ id: claimItems.id }).from(claimItems).where(and(eq(claimItems.userId, user.id), eq(claimItems.transactionId, txnId)));
  if (item) return attempt(async () => (await unmarkReimbursable(db, user.id, txnId), "Removed from claims"));
  const [first] = await listPeople(db, user.id);
  return setReimbursable(txnId, first.id);
}

export async function writeOffClaim(itemId: string, undo = false): Promise<Result> {
  const { db, user } = await requireUser();
  uuid.parse(itemId);
  return attempt(async () => (await writeOffItem(db, user.id, itemId, undo), undo ? "Back on the claim" : "Written off"));
}

export async function settleClaim(formData: FormData): Promise<Result> {
  const { db, user } = await requireUser();
  const creditId = uuid.parse(formData.get("creditId"));
  const personId = uuid.parse(formData.get("personId"));
  const mode = formData.get("mode") === "manual" ? "manual" : "auto";
  return attempt(async () => {
    let manual: { itemId: string; amountMinor: number }[] | undefined;
    if (mode === "manual") {
      manual = [];
      for (const [k, v] of formData.entries()) {
        if (!k.startsWith("alloc_") || typeof v !== "string" || !v.trim()) continue;
        const amt = tryParsePaise(v);
        if (amt === null) throw new ClaimError(`"${v}" isn't an amount`);
        manual.push({ itemId: uuid.parse(k.slice(6)), amountMinor: amt });
      }
      if (!manual.some((m) => m.amountMinor > 0)) throw new ClaimError("Enter an amount against at least one item");
    }
    const r = await settleWithCredit(db, user.id, creditId, personId, manual);
    const used = r.allocations.length;
    return `Settled ${used} item${used === 1 ? "" : "s"}${r.excessMinor > 0 ? `; ${formatPaise(r.excessMinor)} left unallocated` : ""}`;
  });
}

export async function undoClaimSettlement(creditId: string): Promise<Result> {
  const { db, user } = await requireUser();
  uuid.parse(creditId);
  return attempt(async () => (await undoSettlement(db, user.id, creditId), "Settlement undone"));
}

export async function linkToExpense(formData: FormData): Promise<Result> {
  const { db, user } = await requireUser();
  const creditId = uuid.parse(formData.get("creditId"));
  const expenseId = uuid.parse(formData.get("expenseId"));
  const kind = formData.get("kind") === "refund" ? "refund" : "repayment";
  const amountRaw = String(formData.get("amount") ?? "").trim();
  return attempt(async () => {
    let amount: number | null = null;
    if (amountRaw) {
      amount = tryParsePaise(amountRaw);
      if (amount === null) throw new ClaimError("Amount must be like 300 or 300.50");
    }
    const used = await linkCredit(db, user.id, creditId, expenseId, amount, kind);
    return `Linked ${formatPaise(used)} as a ${kind}`;
  });
}

export async function unlinkFromExpense(linkId: string): Promise<Result> {
  const { db, user } = await requireUser();
  uuid.parse(linkId);
  return attempt(async () => (await unlinkCredit(db, user.id, linkId), "Unlinked"));
}

export async function saveSplit(txnId: string, parts: { categoryId: string; amount: string; note?: string }[]): Promise<Result> {
  const { db, user } = await requireUser();
  uuid.parse(txnId);
  return attempt(async () => {
    const clean = parts.map((p) => {
      const amt = p.amount.trim() ? tryParsePaise(p.amount) : 0;
      if (amt === null) throw new ClaimError(`"${p.amount}" isn't an amount`);
      return { categoryId: p.categoryId, amountMinor: amt, note: p.note?.slice(0, 80) };
    });
    await saveSplits(db, user.id, txnId, clean);
    return clean.filter((c) => c.amountMinor > 0).length ? "Split saved" : "Split removed";
  });
}

export async function addPerson(formData: FormData): Promise<Result> {
  const { db, user } = await requireUser();
  const name = String(formData.get("name") ?? "").trim().slice(0, 40);
  return attempt(async () => {
    if (!name) throw new ClaimError("Enter a name");
    const ppl = await listPeople(db, user.id);
    if (ppl.some((p) => p.name.toLowerCase() === name.toLowerCase())) throw new ClaimError(`${name} is already on the list`);
    await db.insert(people).values({ userId: user.id, name });
    return `Added ${name}`;
  });
}

export async function removePerson(personId: string): Promise<Result> {
  const { db, user } = await requireUser();
  uuid.parse(personId);
  return attempt(async () => {
    const ppl = await listPeople(db, user.id);
    if (ppl.length <= 1) throw new ClaimError("Keep at least one person");
    const [c] = await db.select({ id: claims.id }).from(claims).where(and(eq(claims.userId, user.id), eq(claims.personId, personId)));
    if (c) {
      const [any] = await db.select({ id: claimItems.id }).from(claimItems).where(eq(claimItems.claimId, c.id)).limit(1);
      if (any) throw new ClaimError("This person has claim history; it can't be removed");
      await db.delete(claims).where(eq(claims.id, c.id));
    }
    await db.delete(people).where(and(eq(people.id, personId), eq(people.userId, user.id)));
    return "Removed";
  });
}
