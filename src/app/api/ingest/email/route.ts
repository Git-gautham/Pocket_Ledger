import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { ensureUserSeeded } from "@/db/seed";
import { allowedEmails } from "@/auth";
import { ingestRawEmail } from "@/lib/ingest/service";
import { rateLimit, SIGNATURE_HEADER, TIMESTAMP_HEADER, verifySignedBody } from "@/lib/ingest/webhook";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BYTES = 512 * 1024;

const payload = z.object({
  source: z.enum(["gmail-apps-script", "cloudflare-worker"]),
  raw: z.string().min(1),
  envelope: z.object({ from: z.string().optional(), to: z.string().optional() }).optional(),
  received_at: z.string(),
});

/**
 * Signed intake for every EmailSource (spec 4.1–4.2). Logs never include bodies, amounts or payees.
 * Responses: 200 for anything handled (including drops and duplicates) so relays don't retry forever.
 */
export async function POST(req: NextRequest) {
  const secret = process.env.INGEST_HMAC_SECRET;
  if (!secret) return NextResponse.json({ error: "not_configured" }, { status: 503 });
  if (!rateLimit("ingest", 120)) return NextResponse.json({ error: "rate_limited" }, { status: 429 });

  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > MAX_BYTES) return NextResponse.json({ error: "too_large" }, { status: 413 });
  const body = await req.text();
  if (body.length > MAX_BYTES) return NextResponse.json({ error: "too_large" }, { status: 413 });

  const v = verifySignedBody(secret, { signature: req.headers.get(SIGNATURE_HEADER), timestamp: req.headers.get(TIMESTAMP_HEADER) }, body);
  if (!v.ok) return NextResponse.json({ error: v.reason }, { status: 401 });

  let parsed: z.infer<typeof payload>;
  try {
    parsed = payload.parse(JSON.parse(body));
  } catch {
    return NextResponse.json({ error: "bad_payload" }, { status: 400 });
  }

  const owner = allowedEmails()[0];
  if (!owner) return NextResponse.json({ error: "no_owner" }, { status: 503 });

  const buf = Buffer.from(parsed.raw, "base64");
  const raw = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
  const receivedAt = new Date(parsed.received_at);
  const db = await getDb();
  const userId = await ensureUserSeeded(db, owner);
  try {
    const out = await ingestRawEmail(db, userId, raw, Number.isNaN(receivedAt.getTime()) ? new Date() : receivedAt);
    console.info(`[ingest] source=${parsed.source} status=${out.status}`);
    return NextResponse.json({ status: out.status });
  } catch (e) {
    console.error(`[ingest] source=${parsed.source} error=${(e as Error).name}`);
    return NextResponse.json({ error: "ingest_failed" }, { status: 500 });
  }
}
