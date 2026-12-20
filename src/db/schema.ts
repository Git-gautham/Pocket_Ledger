import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/* ── Enums ─────────────────────────────────────────────────────────────── */
export const accountType = pgEnum("account_type", ["bank", "cash"]);
export const categoryType = pgEnum("category_type", ["expense", "income", "investment", "transfer"]);
export const direction = pgEnum("direction", ["debit", "credit"]);
export const txnSource = pgEnum("txn_source", ["email", "statement", "manual"]);
export const txnStatus = pgEnum("txn_status", ["confirmed", "needs_review", "void"]);
export const categorySource = pgEnum("category_source", ["rule", "manual", "default", "imported"]);
export const reconState = pgEnum("reconciliation_state", ["none", "audited", "edited_after_audit"]);
export const parseStatus = pgEnum("parse_status", ["parsed", "failed", "ignored_before_start", "duplicate"]);
export const matchMode = pgEnum("match_mode", ["ALL", "ANY"]);
export const actor = pgEnum("actor", ["user", "rule", "email", "reconciliation", "system"]);

/* ── Shared columns ────────────────────────────────────────────────────── */
const base = {
  id: uuid("id").primaryKey().defaultRandom(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};
const owned = { ...base, userId: uuid("user_id").notNull() };
const money = (name: string) => bigint(name, { mode: "number" });

/* ── Settings shape (users.settings) ───────────────────────────────────── */
export type UserSettings = {
  autoLockMinutes: number;
  retentionMonths: number;
  noAlertDays: number;
  requireVerifiedSender: boolean;
  atmKeywords: string[];
  tolerances: { dateDays: number; nameSimilarity: number };
  sipAttention: boolean;
  startingCashMinor: number;
  onboarded: boolean;
  bankAnchored?: boolean;
  lastExportAt?: string;
};

export const defaultSettings: UserSettings = {
  autoLockMinutes: 5,
  retentionMonths: 12,
  noAlertDays: 3,
  requireVerifiedSender: false,
  atmKeywords: ["ATM", "ATW", "NWD", "CASH WDL"],
  tolerances: { dateDays: 1, nameSimilarity: 0.6 },
  sipAttention: false,
  startingCashMinor: 0,
  onboarded: false,
};

/* ── Tables ────────────────────────────────────────────────────────────── */
export const users = pgTable("users", {
  ...base,
  email: text("email").notNull().unique(),
  timezone: text("timezone").notNull().default("Asia/Kolkata"),
  trackingStartDate: date("tracking_start_date").notNull().default("2027-01-01"),
  settings: jsonb("settings").$type<UserSettings>().notNull().default(defaultSettings),
});

export const accounts = pgTable("accounts", {
  ...owned,
  type: accountType("type").notNull(),
  name: text("name").notNull(),
  lastDigits: text("last_digits"),
  openingBalanceMinor: money("opening_balance_minor").notNull().default(0),
  isActive: boolean("is_active").notNull().default(true),
});

export const categories = pgTable(
  "categories",
  {
    ...owned,
    name: text("name").notNull(),
    type: categoryType("type").notNull(),
    parentId: uuid("parent_id"),
    icon: text("icon"),
    color: text("color"),
    isSystem: boolean("is_system").notNull().default(false),
    isArchived: boolean("is_archived").notNull().default(false),
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (t) => [uniqueIndex("categories_user_name_uq").on(t.userId, t.name)],
);

export const counterparties = pgTable(
  "counterparties",
  {
    ...owned,
    displayName: text("display_name").notNull(),
    normalizedKey: text("normalized_key").notNull(),
    defaultCategoryId: uuid("default_category_id"),
  },
  (t) => [uniqueIndex("counterparties_user_key_uq").on(t.userId, t.normalizedKey)],
);

export const counterpartyIdentifiers = pgTable("counterparty_identifiers", {
  ...owned,
  counterpartyId: uuid("counterparty_id").notNull(),
  kind: text("kind", { enum: ["name", "vpa"] }).notNull(),
  value: text("value").notNull(),
});

export const transactions = pgTable(
  "transactions",
  {
    ...owned,
    accountId: uuid("account_id").notNull(),
    direction: direction("direction").notNull(),
    amountMinor: money("amount_minor").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    txnDate: date("txn_date").notNull(),
    timeEstimated: boolean("time_estimated").notNull().default(false),
    counterpartyId: uuid("counterparty_id"),
    counterpartyRaw: text("counterparty_raw"),
    upiRef: text("upi_ref"),
    channel: text("channel"),
    memo: text("memo"),
    note: text("note"),
    categoryId: uuid("category_id"),
    categorySource: categorySource("category_source").notNull().default("default"),
    appliedRuleId: uuid("applied_rule_id"),
    source: txnSource("source").notNull(),
    sourceEmailId: uuid("source_email_id"),
    clientId: uuid("client_id"),
    status: txnStatus("status").notNull().default("confirmed"),
    senderVerified: boolean("sender_verified"),
    possibleDuplicate: boolean("possible_duplicate").notNull().default(false),
    balanceAfterMinor: money("balance_after_minor"),
    transferGroupId: uuid("transfer_group_id"),
    linkedTransactionId: uuid("linked_transaction_id"),
    reconciliationState: reconState("reconciliation_state").notNull().default("none"),
    auditFingerprint: text("audit_fingerprint"),
    tags: text("tags").array().notNull().default(sql`'{}'::text[]`),
    userEditedFields: text("user_edited_fields").array().notNull().default(sql`'{}'::text[]`),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    check("transactions_amount_positive", sql`${t.amountMinor} > 0`),
    uniqueIndex("transactions_upi_ref_uq")
      .on(t.userId, t.upiRef, t.direction, t.amountMinor)
      .where(sql`${t.upiRef} is not null and ${t.deletedAt} is null`),
    uniqueIndex("transactions_client_id_uq").on(t.userId, t.clientId).where(sql`${t.clientId} is not null`),
    index("transactions_user_date_idx").on(t.userId, t.txnDate),
    index("transactions_user_category_idx").on(t.userId, t.categoryId),
  ],
);

export const transactionSplits = pgTable(
  "transaction_splits",
  {
    ...owned,
    transactionId: uuid("transaction_id").notNull(),
    categoryId: uuid("category_id").notNull(),
    amountMinor: money("amount_minor").notNull(),
    note: text("note"),
  },
  (t) => [check("splits_amount_positive", sql`${t.amountMinor} > 0`)],
);

export type RuleCondition = {
  field: "direction" | "amount" | "name" | "vpa" | "text" | "account" | "channel" | "day_of_month" | "weekday" | "time_of_day";
  op: "equals" | "contains" | "regex" | "between" | "gte" | "lte";
  value: string | number;
  value2?: number;
};
export type RuleActions = {
  categoryId?: string;
  addTags?: string[];
  reimbursablePersonId?: string;
  counterpartyDisplayName?: string;
  markTransfer?: boolean;
};

export const rules = pgTable("rules", {
  ...owned,
  name: text("name").notNull(),
  priority: integer("priority").notNull().default(0),
  enabled: boolean("enabled").notNull().default(true),
  matchMode: matchMode("match_mode").notNull().default("ALL"),
  conditions: jsonb("conditions").$type<RuleCondition[]>().notNull(),
  actions: jsonb("actions").$type<RuleActions>().notNull(),
  specificityScore: integer("specificity_score").notNull().default(0),
  hitCount: integer("hit_count").notNull().default(0),
  lastHitAt: timestamp("last_hit_at", { withTimezone: true }),
});

export const ruleApplyBatches = pgTable("rule_apply_batches", {
  ...owned,
  ruleId: uuid("rule_id").notNull(),
  affectedIds: uuid("affected_ids").array().notNull(),
  before: jsonb("before").notNull(),
  appliedAt: timestamp("applied_at", { withTimezone: true }).notNull().defaultNow(),
  undoneAt: timestamp("undone_at", { withTimezone: true }),
});

export const sourceEmails = pgTable(
  "source_emails",
  {
    ...owned,
    messageId: text("message_id").notNull(),
    subject: text("subject"),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    senderVerified: boolean("sender_verified").notNull().default(false),
    cleanedBodyEnc: text("cleaned_body_enc"),
    parseStatus: parseStatus("parse_status").notNull(),
    error: text("error"),
    templateId: uuid("template_id"),
    transactionId: uuid("transaction_id"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("source_emails_user_msgid_uq").on(t.userId, t.messageId)],
);

export const parserTemplates = pgTable("parser_templates", {
  ...owned,
  name: text("name").notNull(),
  subjectPattern: text("subject_pattern").notNull(),
  bodyPattern: text("body_pattern").notNull(),
  fieldMap: jsonb("field_map").$type<Record<string, string>>().notNull().default({}),
  channelHint: text("channel_hint"),
  isActive: boolean("is_active").notNull().default(true),
  version: integer("version").notNull().default(1),
});

export const statements = pgTable(
  "statements",
  {
    ...owned,
    accountId: uuid("account_id").notNull(),
    fileHash: text("file_hash").notNull(),
    periodStart: date("period_start"),
    periodEnd: date("period_end"),
    openingBalanceMinor: money("opening_balance_minor"),
    closingBalanceMinor: money("closing_balance_minor"),
    status: text("status").notNull().default("draft"),
    auditCompleteAt: timestamp("audit_complete_at", { withTimezone: true }),
    fileBlobRefEnc: text("file_blob_ref_enc"),
    profile: text("profile"),
    /** Rows the parser couldn't read: { page, text, reason, ignored }. They block "audit complete" until ignored. */
    unparsed: jsonb("unparsed").$type<{ page: number; text: string; reason: string; ignored?: boolean }[]>().notNull().default([]),
    warnings: jsonb("warnings").$type<string[]>().notNull().default([]),
    auditNote: text("audit_note"),
  },
  (t) => [uniqueIndex("statements_user_hash_uq").on(t.userId, t.fileHash)],
);

export const statementLines = pgTable("statement_lines", {
  ...owned,
  statementId: uuid("statement_id").notNull(),
  lineNo: integer("line_no").notNull(),
  date: date("date").notNull(),
  narration: text("narration"),
  ref: text("ref"),
  debitMinor: money("debit_minor"),
  creditMinor: money("credit_minor"),
  balanceMinor: money("balance_minor"),
  parsedName: text("parsed_name"),
  parsedVpa: text("parsed_vpa"),
  channel: text("channel"),
  time: text("time"),
  hint: text("hint"),
});

export const reconciliationMatches = pgTable("reconciliation_matches", {
  ...owned,
  statementId: uuid("statement_id"),
  statementLineId: uuid("statement_line_id").notNull(),
  transactionId: uuid("transaction_id").notNull(),
  pass: integer("pass").notNull(),
  confidence: real("confidence").notNull(),
  resolvedBy: text("resolved_by"),
});

export const reconciliationConflicts = pgTable("reconciliation_conflicts", {
  ...owned,
  statementId: uuid("statement_id").notNull(),
  type: text("type").notNull(),
  statementLineId: uuid("statement_line_id"),
  transactionIds: uuid("transaction_ids").array().notNull().default(sql`'{}'::uuid[]`),
  status: text("status").notNull().default("open"),
  resolution: text("resolution"),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  note: text("note"),
  lineIds: uuid("line_ids").array().notNull().default(sql`'{}'::uuid[]`),
  details: jsonb("details").$type<Record<string, unknown>>().notNull().default({}),
  /** What a resolution changed, so it can be undone (spec 6.4). */
  undo: jsonb("undo").$type<ResolutionUndo | null>(),
});

export type ResolutionUndo = {
  createdTxnIds: string[];
  createdMatchIds: string[];
  deletedMatchIds?: string[];
  restore: { id: string; before: Record<string, unknown> }[];
  createdRuleId?: string | null;
};

export const people = pgTable("people", {
  ...owned,
  name: text("name").notNull(),
  /** Payer names/UPI IDs (normalized) this person pays from, learned when you settle with their credit. */
  payerKeys: text("payer_keys").array().notNull().default(sql`'{}'::text[]`),
});

export const claims = pgTable("claims", {
  ...owned,
  personId: uuid("person_id").notNull(),
  status: text("status").notNull().default("open"),
});

export const claimItems = pgTable("claim_items", {
  ...owned,
  claimId: uuid("claim_id").notNull(),
  transactionId: uuid("transaction_id").notNull(),
  amountMinor: money("amount_minor").notNull(),
  settledMinor: money("settled_minor").notNull().default(0),
  writtenOffAt: timestamp("written_off_at", { withTimezone: true }),
});

export const claimSettlements = pgTable("claim_settlements", {
  ...owned,
  claimId: uuid("claim_id"),
  /** Null when this is the unallocated excess of a credit. */
  claimItemId: uuid("claim_item_id"),
  creditTransactionId: uuid("credit_transaction_id").notNull(),
  amountMinor: money("amount_minor").notNull(),
});

export const friendRepaymentLinks = pgTable("friend_repayment_links", {
  ...owned,
  expenseTransactionId: uuid("expense_transaction_id").notNull(),
  creditTransactionId: uuid("credit_transaction_id").notNull(),
  amountMinor: money("amount_minor").notNull(),
});

export const recurringItems = pgTable("recurring_items", {
  ...owned,
  name: text("name").notNull(),
  expectedAmountMinor: money("expected_amount_minor").notNull(),
  amountTolerance: money("amount_tolerance").notNull().default(0),
  dayOfMonth: integer("day_of_month").notNull(),
  dayTolerance: integer("day_tolerance").notNull().default(3),
  categoryId: uuid("category_id"),
  matcher: jsonb("matcher").$type<RuleCondition[]>().notNull().default([]),
});

export const budgets = pgTable("budgets", {
  ...owned,
  categoryId: uuid("category_id"),
  amountMinor: money("amount_minor").notNull(),
});

export const cashCounts = pgTable("cash_counts", {
  ...owned,
  countedAt: timestamp("counted_at", { withTimezone: true }).notNull(),
  countedMinor: money("counted_minor").notNull(),
  expectedMinor: money("expected_minor").notNull(),
  adjustmentTransactionId: uuid("adjustment_transaction_id"),
});

export const auditLog = pgTable(
  "audit_log",
  {
    ...owned,
    entity: text("entity").notNull(),
    entityId: uuid("entity_id").notNull(),
    action: text("action").notNull(),
    before: jsonb("before"),
    after: jsonb("after"),
    actor: actor("actor").notNull(),
  },
  (t) => [index("audit_log_entity_idx").on(t.entity, t.entityId)],
);

export const ingestionState = pgTable("ingestion_state", {
  ...owned,
  inboundAddressHash: text("inbound_address_hash"),
  hmacSecretRef: text("hmac_secret_ref"),
  lastReceivedAt: timestamp("last_received_at", { withTimezone: true }),
  /** Latest Gmail forwarding-confirmation code/link (shown once in Settings, never stored as an email). */
  gmailConfirmationCode: text("gmail_confirmation_code"),
  gmailConfirmationLink: text("gmail_confirmation_link"),
  gmailConfirmationAt: timestamp("gmail_confirmation_at", { withTimezone: true }),
});

export type Transaction = typeof transactions.$inferSelect;
export type Category = typeof categories.$inferSelect;
export type Rule = typeof rules.$inferSelect;
export type ParserTemplate = typeof parserTemplates.$inferSelect;
export type User = typeof users.$inferSelect;
