import type { EmailSource } from "./types";

/**
 * Primary route (owner decision 17 Dec 2026, free, no domain): a dedicated alerts-only Gmail
 * account. A Google Apps Script bound to that mailbox relays new bank alerts to the webhook.
 * The app itself never holds Gmail credentials or reads any inbox.
 */
export const gmailAppsScriptSource: EmailSource = {
  id: "gmail-apps-script",
  label: "Dedicated Gmail + Apps Script relay",
  description: "Your Gmail forwards Canara alerts to a separate alerts-only Gmail. A small script in that mailbox sends each alert to PocketLedger every minute.",
  setupSteps: ({ webhookUrl, inboundAddress }) => [
    `Create a new Gmail account used only for bank alerts${inboundAddress ? ` (${inboundAddress})` : ""}. Turn on 2-step verification.`,
    "Signed in as that account, open script.google.com → New project, and paste integrations/apps-script/Code.gs.",
    `In Project Settings → Script properties add WEBHOOK_URL = ${webhookUrl} and HMAC_SECRET = your INGEST_HMAC_SECRET.`,
    "Run setup() once and approve the permissions. It installs a trigger that runs every minute.",
    "In your personal Gmail: Settings → Forwarding → Add a forwarding address → the alerts Gmail. The confirmation code appears here in Settings within a minute.",
    "Create the filter from:canarabank@canarabank.com → Forward it to the alerts Gmail.",
  ],
};

/** Alternative route if a domain is ever added (DNS must be on Cloudflare). */
export const cloudflareWorkerSource: EmailSource = {
  id: "cloudflare-worker",
  label: "Cloudflare Email Routing + Worker",
  description: "Needs a domain whose DNS is managed by Cloudflare. Mail to a secret address is passed to a Worker that posts it to PocketLedger.",
  setupSteps: ({ webhookUrl }) => [
    "Add your domain to Cloudflare and move its nameservers there (Email Routing only works for Cloudflare-managed DNS).",
    "Deploy integrations/cloudflare-worker with WEBHOOK_URL and HMAC_SECRET secrets.",
    `Email Routing → Routes: send the secret address to the Worker. Webhook: ${webhookUrl}`,
  ],
};

export const EMAIL_SOURCES = [gmailAppsScriptSource, cloudflareWorkerSource];
export const ACTIVE_EMAIL_SOURCE = gmailAppsScriptSource;
