import { and, eq } from "drizzle-orm";
import type { DB } from "./index";
import { accounts, categories, defaultSettings, ingestionState, parserTemplates, users, people } from "./schema";
import { SEED_TEMPLATES } from "@/lib/ingest/templates";

type SeedCat = { name: string; type: "expense" | "income" | "investment" | "transfer"; color: string; icon: string; system?: boolean };

export const SYSTEM = {
  UNCATEGORIZED: "Uncategorized",
  CASH_WITHDRAWAL: "Cash Withdrawal",
  OWN_TRANSFER: "Own-account Transfer",
  CASH_UNACCOUNTED: "Cash: Unaccounted",
  REFUND: "Refund",
  REIMBURSEMENT: "Reimbursement Received",
  FRIEND_REPAYMENT: "Friend Repayment",
  FAMILY_FRIENDS: "Family & Friends",
} as const;

/** Spec 5.2 seed set. Colours are soft and distinguishable in both themes. */
export const SEED_CATEGORIES: SeedCat[] = [
  { name: "Lunch & Food", type: "expense", color: "#f59e0b", icon: "utensils" },
  { name: "Food with Friends", type: "expense", color: "#f97316", icon: "pizza" },
  { name: "Travel", type: "expense", color: "#3b82f6", icon: "bus" },
  { name: "Petrol", type: "expense", color: "#ef4444", icon: "fuel" },
  { name: "Groceries & Home", type: "expense", color: "#84cc16", icon: "shopping-basket" },
  { name: "Subscriptions", type: "expense", color: "#8b5cf6", icon: "repeat" },
  { name: "Shopping", type: "expense", color: "#ec4899", icon: "shopping-bag" },
  { name: "Health", type: "expense", color: "#14b8a6", icon: "heart-pulse" },
  { name: "Education", type: "expense", color: "#6366f1", icon: "graduation-cap" },
  { name: "Bills & Recharge", type: "expense", color: "#0ea5e9", icon: "receipt" },
  { name: "Misc", type: "expense", color: "#94a3b8", icon: "shapes" },
  { name: "Stipend", type: "income", color: "#10b981", icon: "briefcase" },
  { name: "Cashback & Rewards", type: "income", color: "#22c55e", icon: "gift" },
  { name: SYSTEM.FAMILY_FRIENDS, type: "income", color: "#06b6d4", icon: "users" },
  { name: "Other Income", type: "income", color: "#a3e635", icon: "plus-circle" },
  { name: "SIP", type: "investment", color: "#0d9488", icon: "trending-up" },
  { name: SYSTEM.UNCATEGORIZED, type: "expense", color: "#a1a1aa", icon: "help-circle", system: true },
  { name: SYSTEM.CASH_WITHDRAWAL, type: "transfer", color: "#78716c", icon: "banknote", system: true },
  { name: SYSTEM.OWN_TRANSFER, type: "transfer", color: "#78716c", icon: "arrow-left-right", system: true },
  { name: SYSTEM.CASH_UNACCOUNTED, type: "expense", color: "#a8a29e", icon: "circle-help", system: true },
  { name: SYSTEM.REFUND, type: "transfer", color: "#4ade80", icon: "undo-2", system: true },
  { name: SYSTEM.REIMBURSEMENT, type: "transfer", color: "#2dd4bf", icon: "hand-coins", system: true },
  { name: SYSTEM.FRIEND_REPAYMENT, type: "transfer", color: "#67e8f9", icon: "handshake", system: true },
];

/** Idempotent: safe to run on every sign-in. Returns the user id. */
export async function ensureUserSeeded(db: DB, email: string): Promise<string> {
  const normalized = email.trim().toLowerCase();
  let [user] = await db.select().from(users).where(eq(users.email, normalized));
  if (!user) {
    [user] = await db
      .insert(users)
      .values({ email: normalized, settings: defaultSettings })
      .onConflictDoNothing()
      .returning();
    if (!user) [user] = await db.select().from(users).where(eq(users.email, normalized));
  }
  const userId = user.id;

  await db
    .insert(categories)
    .values(
      SEED_CATEGORIES.map((c, i) => ({
        userId,
        name: c.name,
        type: c.type,
        color: c.color,
        icon: c.icon,
        isSystem: Boolean(c.system),
        sortOrder: i,
      })),
    )
    .onConflictDoNothing();

  const existingAccounts = await db.select().from(accounts).where(eq(accounts.userId, userId));
  if (!existingAccounts.some((a) => a.type === "bank")) {
    await db.insert(accounts).values({ userId, type: "bank", name: "Canara Bank" });
  }
  if (!existingAccounts.some((a) => a.type === "cash")) {
    await db.insert(accounts).values({ userId, type: "cash", name: "Cash Wallet" });
  }

  for (const t of SEED_TEMPLATES) {
    const [exists] = await db
      .select({ id: parserTemplates.id })
      .from(parserTemplates)
      .where(and(eq(parserTemplates.userId, userId), eq(parserTemplates.name, t.name)));
    if (!exists) await db.insert(parserTemplates).values({ userId, ...t });
  }

  const [person] = await db.select({ id: people.id }).from(people).where(eq(people.userId, userId)).limit(1);
  if (!person) await db.insert(people).values({ userId, name: "Mom" });

  const [ing] = await db.select().from(ingestionState).where(eq(ingestionState.userId, userId));
  if (!ing) await db.insert(ingestionState).values({ userId });

  return userId;
}
