import { NextResponse, type NextRequest } from "next/server";
import { and, eq, isNotNull, lt } from "drizzle-orm";
import { getDb } from "@/db";
import { sourceEmails, users } from "@/db/schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Weekly purge of cleaned email copies past the retention setting (spec 4.6). Parsed transactions stay. */
export async function GET(req: NextRequest) {
  if (!process.env.CRON_SECRET || req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const db = await getDb();
  const all = await db.select().from(users);
  let purged = 0;
  for (const u of all) {
    const months = u.settings.retentionMonths ?? 12;
    const cutoff = new Date();
    cutoff.setUTCMonth(cutoff.getUTCMonth() - months);
    const res = await db
      .update(sourceEmails)
      .set({ cleanedBodyEnc: null, updatedAt: new Date() })
      .where(and(eq(sourceEmails.userId, u.id), lt(sourceEmails.receivedAt, cutoff), isNotNull(sourceEmails.cleanedBodyEnc)))
      .returning({ id: sourceEmails.id });
    purged += res.length;
  }
  return NextResponse.json({ purged });
}
