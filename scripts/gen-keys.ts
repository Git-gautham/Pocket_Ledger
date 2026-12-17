import { randomBytes } from "node:crypto";

console.log(`AUTH_SECRET=${randomBytes(32).toString("base64")}`);
console.log(`APP_ENCRYPTION_KEY=${randomBytes(32).toString("base64")}`);
console.log(`INGEST_HMAC_SECRET=${randomBytes(32).toString("hex")}`);
console.log(`CRON_SECRET=${randomBytes(24).toString("hex")}`);
