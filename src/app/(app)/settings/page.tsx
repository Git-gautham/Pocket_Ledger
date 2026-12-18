import { and, eq } from "drizzle-orm";
import { requireUser } from "@/lib/session";
import { accounts, ingestionState, parserTemplates } from "@/db/schema";
import { ACTIVE_EMAIL_SOURCE, cloudflareWorkerSource } from "@/lib/ingest/sources";
import { formatDate, formatTimeIst } from "@/lib/dates";
import { formatPaise } from "@/lib/money";
import { Badge, Card, CardTitle, PageHeader } from "@/components/ui";
import { SettingsForm } from "@/components/settings-form";
import { TestConsole } from "@/components/test-console";
import { ThemeToggle } from "@/components/theme-toggle";
import { BackupPanel } from "@/components/backup-panel";

export const metadata = { title: "Settings" };

export default async function SettingsPage() {
  const { db, user } = await requireUser();
  const [[bank], [ing], templates] = await Promise.all([
    db.select().from(accounts).where(and(eq(accounts.userId, user.id), eq(accounts.type, "bank"))),
    db.select().from(ingestionState).where(eq(ingestionState.userId, user.id)),
    db.select().from(parserTemplates).where(eq(parserTemplates.userId, user.id)),
  ]);
  const base = (process.env.APP_BASE_URL ?? "").replace(/\/$/, "");
  const webhookUrl = `${base || "https://<your-app>.vercel.app"}/api/ingest/email`;
  const inbound = process.env.INBOUND_ADDRESS || null;
  const s = user.settings;

  return (
    <>
      <PageHeader title="Settings" />
      <div className="space-y-5">
        <Card>
          <CardTitle>Tracking</CardTitle>
          <SettingsForm
            trackingStartDate={user.trackingStartDate}
            startingCash={s.startingCashMinor ? formatPaise(s.startingCashMinor, { symbol: false }).replace(/,/g, "") : "0"}
            lastDigits={bank?.lastDigits ?? ""}
            autoLockMinutes={s.autoLockMinutes}
            noAlertDays={s.noAlertDays}
            retentionMonths={s.retentionMonths}
            requireVerifiedSender={s.requireVerifiedSender}
            dateDays={s.tolerances?.dateDays ?? 1}
            nameSimilarity={s.tolerances?.nameSimilarity ?? 0.6}
          />
        </Card>

        <Card id="ingestion">
          <CardTitle>Ingestion</CardTitle>
          <div className="mb-4 grid gap-3 text-sm sm:grid-cols-2">
            <div>
              <p className="text-muted">Route</p>
              <p className="font-medium">{ACTIVE_EMAIL_SOURCE.label}</p>
            </div>
            <div>
              <p className="text-muted">Forward alerts to</p>
              <p className="font-medium break-all">{inbound ?? "Set INBOUND_ADDRESS to your alerts-only Gmail"}</p>
            </div>
            <div>
              <p className="text-muted">Last alert received</p>
              <p className="font-medium">{ing?.lastReceivedAt ? `${formatDate(ing.lastReceivedAt)}, ${formatTimeIst(ing.lastReceivedAt)}` : "Never"}</p>
            </div>
            <div>
              <p className="text-muted">Webhook</p>
              <p className="font-mono text-xs break-all">{webhookUrl}</p>
            </div>
          </div>
          {ing?.gmailConfirmationCode && (
            <div className="mb-4 rounded-xl bg-accent-soft p-3 text-sm">
              <p className="font-medium">
                Gmail forwarding confirmation code: <span className="tabular text-lg">{ing.gmailConfirmationCode}</span>
              </p>
              <p className="text-muted">
                Received {ing.gmailConfirmationAt ? formatDate(ing.gmailConfirmationAt) : ""}. Enter it in your personal Gmail under Settings → Forwarding
                {ing.gmailConfirmationLink ? ", or open the confirmation link while signed in to the alerts Gmail." : "."}
              </p>
              {ing.gmailConfirmationLink && (
                <a className="mt-1 inline-block text-accent underline" href={ing.gmailConfirmationLink} target="_blank" rel="noreferrer noopener">
                  Confirmation link
                </a>
              )}
            </div>
          )}
          <p className="mb-2 text-sm">{ACTIVE_EMAIL_SOURCE.description}</p>
          <ol className="list-decimal space-y-1.5 pl-5 text-sm text-muted">
            {ACTIVE_EMAIL_SOURCE.setupSteps({ webhookUrl, inboundAddress: inbound }).map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          <details className="mt-4 text-sm">
            <summary className="cursor-pointer text-muted">Stop or reset forwarding</summary>
            <ol className="mt-2 list-decimal space-y-1 pl-5 text-muted">
              <li>To stop: in your personal Gmail, delete the filter that forwards Canara alerts, then remove the forwarding address.</li>
              <li>
                To cut off anything already sending to the webhook: set a new <code>INGEST_HMAC_SECRET</code> in Vercel (redeploy), and paste the same value as HMAC_SECRET in the
                Apps Script&apos;s Script properties. Requests signed with the old secret are refused from then on.
              </li>
            </ol>
          </details>
          <details className="mt-4 text-sm">
            <summary className="cursor-pointer text-muted">Alternative: {cloudflareWorkerSource.label}</summary>
            <p className="mt-2 text-muted">{cloudflareWorkerSource.description}</p>
          </details>
        </Card>

        <Card id="templates">
          <CardTitle>Alert templates and test console</CardTitle>
          <TestConsole templates={templates} />
        </Card>

        <Card className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="font-medium">Theme</p>
            <p className="text-sm text-muted">Follows your device unless you pick one.</p>
          </div>
          <ThemeToggle />
        </Card>

        <Card id="backup">
          <CardTitle>Backup and data</CardTitle>
          <BackupPanel lastExport={s.lastExportAt ? formatDate(new Date(s.lastExportAt)) : null} />
        </Card>

        <Card>
          <CardTitle>Security</CardTitle>
          <p className="text-sm text-muted">
            Signed in as {user.email}. The PIN is stored only on this device. Cleaned email copies are encrypted (AES-256-GCM). <Badge>No Gmail access</Badge>
          </p>
        </Card>
      </div>
    </>
  );
}
