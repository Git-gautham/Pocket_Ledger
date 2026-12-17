import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { auth, allowedEmails } from "@/auth";
import { getDb } from "@/db";
import { ensureUserSeeded } from "@/db/seed";
import { users } from "@/db/schema";

/** Current owner (seeding on first visit). Redirects to /login when signed out. */
export const requireUser = cache(async () => {
  const session = await auth();
  const email = session?.user?.email?.toLowerCase();
  if (!email || !allowedEmails().includes(email)) redirect("/login");
  const db = await getDb();
  let [user] = await db.select().from(users).where(eq(users.email, email));
  if (!user) {
    const id = await ensureUserSeeded(db, email);
    [user] = await db.select().from(users).where(eq(users.id, id));
  }
  return { db, user, session };
});
