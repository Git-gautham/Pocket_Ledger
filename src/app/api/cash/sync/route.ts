import { NextResponse, type NextRequest } from "next/server";
import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { auth, allowedEmails } from "@/auth";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { cashEntrySchema, recordCashEntries } from "@/lib/cash";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const body = z.object({ entries: z.array(cashEntrySchema).min(1).max(100) });

/** Offline queue flush for "+ Cash" (FR-CSH-9). Same-origin, session-authenticated, idempotent by client UUID. */
export async function POST(req: NextRequest) {
  const origin = req.headers.get("origin");
  if (origin && origin !== req.nextUrl.origin) return NextResponse.json({ error: "bad_origin" }, { status: 403 });

  const session = await auth();
  const email = session?.user?.email?.toLowerCase();
  if (!email || !allowedEmails().includes(email)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  let parsed: z.infer<typeof body>;
  try {
    parsed = body.parse(await req.json());
  } catch {
    return NextResponse.json({ error: "bad_payload" }, { status: 400 });
  }
  const db = await getDb();
  const [user] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
  if (!user) return NextResponse.json({ error: "unknown_user" }, { status: 409 });

  const out = await recordCashEntries(db, user.id, parsed.entries);
  if (out.created > 0) revalidatePath("/", "layout");
  return NextResponse.json(out);
}
