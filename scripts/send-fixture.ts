/**
 * Dev helper: POST a .eml file to the ingest webhook, signed like the real relays.
 * Usage: pnpm tsx scripts/send-fixture.ts tests/fixtures/emails/a1-upi-debit.eml [baseUrl]
 */
import "dotenv/config";
import { readFileSync } from "node:fs";
import { signBody } from "../src/lib/ingest/webhook";

const [file, base = process.env.APP_BASE_URL ?? "http://localhost:3000"] = process.argv.slice(2);
if (!file) throw new Error("Pass an .eml path");
const secret = process.env.INGEST_HMAC_SECRET;
if (!secret) throw new Error("INGEST_HMAC_SECRET is not set");
const body = JSON.stringify({ source: "gmail-apps-script", raw: readFileSync(file).toString("base64"), received_at: new Date().toISOString() });
const ts = Math.floor(Date.now() / 1000);
const res = await fetch(`${base.replace(/\/$/, "")}/api/ingest/email`, {
  method: "POST",
  headers: { "content-type": "application/json", "x-pl-timestamp": String(ts), "x-pl-signature": signBody(secret, ts, body) },
  body,
});
console.log(res.status, await res.text());
