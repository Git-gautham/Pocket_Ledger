import "dotenv/config";
import { createDb } from "../src/db";
import { ensureUserSeeded } from "../src/db/seed";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");
const emails = (process.env.AUTH_ALLOWED_EMAILS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
if (emails.length === 0) throw new Error("AUTH_ALLOWED_EMAILS is empty");
const db = await createDb(url);
for (const e of emails) console.log(`Seeded ${e} → ${await ensureUserSeeded(db, e)}`);
process.exit(0);
