ALTER TABLE "reconciliation_conflicts" ADD COLUMN "line_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;--> statement-breakpoint
ALTER TABLE "reconciliation_conflicts" ADD COLUMN "details" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "reconciliation_conflicts" ADD COLUMN "undo" jsonb;--> statement-breakpoint
ALTER TABLE "reconciliation_matches" ADD COLUMN "statement_id" uuid;--> statement-breakpoint
ALTER TABLE "statement_lines" ADD COLUMN "time" text;--> statement-breakpoint
ALTER TABLE "statement_lines" ADD COLUMN "hint" text;--> statement-breakpoint
ALTER TABLE "statements" ADD COLUMN "profile" text;--> statement-breakpoint
ALTER TABLE "statements" ADD COLUMN "unparsed" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "statements" ADD COLUMN "warnings" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "statements" ADD COLUMN "audit_note" text;