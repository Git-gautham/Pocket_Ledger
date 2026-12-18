ALTER TABLE "claim_settlements" ADD COLUMN "claim_id" uuid;--> statement-breakpoint
-- Settlement credits are neither income nor spending (spec 5.6, 5.7).
UPDATE "categories" SET "type" = 'transfer' WHERE "is_system" = true AND "name" IN ('Refund', 'Reimbursement Received', 'Friend Repayment');
