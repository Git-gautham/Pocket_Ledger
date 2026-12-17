import "dotenv/config";
import { createDb } from "../src/db";
import { runMigrations } from "../src/db/migrate";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");
const db = await createDb(url);
await runMigrations(db, url);
console.log("Migrations applied.");
process.exit(0);
