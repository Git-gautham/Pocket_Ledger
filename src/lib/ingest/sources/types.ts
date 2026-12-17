/**
 * EmailSource (spec 3.2): how bank alerts reach /api/ingest/email.
 * Every source delivers the same signed payload, so the webhook and parser never change
 * when the route does.
 */
export interface EmailSource {
  id: "gmail-apps-script" | "cloudflare-worker";
  label: string;
  /** Short description of how mail reaches the app. */
  description: string;
  /** Owner-facing setup checklist, shown in Settings → Ingestion. */
  setupSteps(ctx: { webhookUrl: string; inboundAddress: string | null }): string[];
}

/** Body POSTed by every relay. raw is the full RFC 822 message, base64. */
export type IngestPayload = {
  source: EmailSource["id"];
  raw: string;
  envelope?: { from?: string; to?: string };
  received_at: string;
};
