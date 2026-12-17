import PostalMime from "postal-mime";

export const BANK_SENDER = "canarabank@canarabank.com";
export const BANK_DOMAIN = "canarabank.com";
export const GMAIL_FORWARDING_SENDER = "forwarding-noreply@google.com";

export type ParsedEmail = {
  from: string | null;
  subject: string | null;
  messageId: string | null;
  sentAt: Date | null;
  text: string | null;
  html: string | null;
  senderVerified: boolean;
};

/**
 * DKIM check (spec 4.2). Trust only the first Authentication-Results header written by
 * the receiving Google server (headers below it could have been added by anyone).
 */
export function dkimPassesFor(authResults: string[], domain: string): boolean {
  const top = authResults.find((h) => /^\s*mx\.google\.com\b/i.test(h)) ?? authResults[0];
  if (!top) return false;
  const d = domain.replace(/\./g, "\\.");
  const dkim = new RegExp(`dkim=pass[^;]*header\\.(?:i=[^;\\s]*@|d=)${d}\\b`, "i");
  return dkim.test(top);
}

export async function parseMime(raw: string | ArrayBuffer): Promise<ParsedEmail> {
  const email = await PostalMime.parse(raw);
  const authResults = email.headers
    .filter((h) => h.key.toLowerCase() === "authentication-results")
    .map((h) => h.value);
  const from = email.from && "address" in email.from ? email.from.address?.toLowerCase() ?? null : null;
  const sentAt = email.date ? new Date(email.date) : null;
  return {
    from,
    subject: email.subject ?? null,
    messageId: email.messageId?.trim() ?? null,
    sentAt: sentAt && !Number.isNaN(sentAt.getTime()) ? sentAt : null,
    text: email.text ?? null,
    html: email.html ?? null,
    senderVerified: from === BANK_SENDER && dkimPassesFor(authResults, BANK_DOMAIN),
  };
}

/** Gmail forwarding confirmation: pull the code and link (spec 4.1 step 5). */
export function extractGmailConfirmation(e: ParsedEmail): { code: string | null; link: string | null } | null {
  if (e.from !== GMAIL_FORWARDING_SENDER) return null;
  const body = e.text ?? "";
  const code = /Confirmation code:\s*(\d{6,12})/i.exec(body)?.[1] ?? /\(#(\d{6,12})\)/.exec(e.subject ?? "")?.[1] ?? null;
  const link = /(https:\/\/(?:mail-settings|mail)\.google\.com\/mail\/[^\s<>"]+)/i.exec(body)?.[1] ?? null;
  return { code, link };
}
