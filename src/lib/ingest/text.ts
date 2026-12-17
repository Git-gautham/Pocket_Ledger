/** Turns an email body into the single normalized line the templates run against. */

export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

/** "[753.30.To](http://753.30.to/)" → "753.30.To"; "<http://x>" and bare URLs removed. */
export function stripLinkWrappers(s: string): string {
  return s
    .replace(/\[([^\]]*)\]\((?:https?:\/\/|mailto:)[^)]*\)/gi, "$1")
    .replace(/<(?:https?:\/\/|mailto:)[^>]*>/gi, " ")
    .replace(/\bhttps?:\/\/\S+/gi, " ");
}

export function collapseWhitespace(s: string): string {
  return s.replace(/[\u00a0\s]+/g, " ").trim();
}

export function normalizeBody(input: { text?: string | null; html?: string | null }): string {
  const raw = input.text && input.text.trim() ? input.text : input.html ? htmlToText(input.html) : "";
  return collapseWhitespace(stripLinkWrappers(raw));
}

/** Boilerplate sentences the bank appends; everything from these onward is dropped from the stored copy. */
const BOILERPLATE_STARTS = [
  /To report fraud/i,
  /If you are not expecting/i,
  /Please do not share/i,
  /This is a system generated/i,
  /Dear Customer, to block/i,
  /\bblock (?:your )?(?:account|card)/i,
  /\bDisclaimer\b/i,
];

/**
 * Cleaned copy for storage (spec 4.6): transaction paragraph only, no links,
 * no OTPs, no fraud-blocking boilerplate, full account numbers masked.
 */
export function cleanForStorage(normalized: string, matchedSpan?: string): string {
  let s = matchedSpan ?? normalized;
  let cut = s.length;
  for (const re of BOILERPLATE_STARTS) {
    const m = re.exec(s);
    if (m && m.index < cut) cut = m.index;
  }
  s = s.slice(0, cut);
  s = s.replace(/\b(OTP|one[- ]time password)\b[^.]*\d{4,8}[^.]*\.?/gi, "[OTP removed]");
  // Any 9–18 digit run right after an account word is a full account number → keep last 3.
  s = s.replace(/\b(a\/c|account|acct)(\s*(?:no\.?|number)?\s*:?\s*)(\d{6,15})(\d{3})\b/gi, "$1$2XXX$4");
  return collapseWhitespace(s);
}

/** Uppercase, strip punctuation, collapse spaces. Used as the counterparty key. */
export function normalizeCounterparty(name: string): string {
  return collapseWhitespace(name.toUpperCase().replace(/[^A-Z0-9@ ]+/g, " "));
}
