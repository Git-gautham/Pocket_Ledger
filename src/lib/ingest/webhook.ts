import { hmacHex, safeEqualHex } from "@/lib/crypto";

export const SIGNATURE_HEADER = "x-pl-signature";
export const TIMESTAMP_HEADER = "x-pl-timestamp";
export const MAX_SKEW_SECONDS = 300;

/** Signature = hex HMAC-SHA256(secret, `${timestamp}.${rawBody}`). */
export function signBody(secret: string, timestamp: number, body: string): string {
  return hmacHex(secret, `${timestamp}.${body}`);
}

export function verifySignedBody(
  secret: string,
  headers: { signature: string | null; timestamp: string | null },
  body: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): { ok: true } | { ok: false; reason: string } {
  if (!headers.signature || !headers.timestamp) return { ok: false, reason: "missing_signature" };
  const ts = Number(headers.timestamp);
  if (!Number.isInteger(ts)) return { ok: false, reason: "bad_timestamp" };
  if (Math.abs(nowSeconds - ts) > MAX_SKEW_SECONDS) return { ok: false, reason: "stale_timestamp" };
  const expected = signBody(secret, ts, body);
  if (!/^[0-9a-f]+$/i.test(headers.signature) || !safeEqualHex(expected, headers.signature.toLowerCase())) {
    return { ok: false, reason: "bad_signature" };
  }
  return { ok: true };
}

/** Tiny per-instance token bucket. Enough to blunt floods on a single-user app. */
const buckets = new Map<string, { tokens: number; at: number }>();
export function rateLimit(key: string, perMinute = 60): boolean {
  const now = Date.now();
  const b = buckets.get(key) ?? { tokens: perMinute, at: now };
  b.tokens = Math.min(perMinute, b.tokens + ((now - b.at) / 60_000) * perMinute);
  b.at = now;
  if (b.tokens < 1) {
    buckets.set(key, b);
    return false;
  }
  b.tokens -= 1;
  buckets.set(key, b);
  return true;
}
