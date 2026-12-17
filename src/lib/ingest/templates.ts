/** Reference Canara templates (spec 4.4). Seeded into parser_templates; editable in Settings. */
export type TemplateDef = {
  name: string;
  subjectPattern: string;
  bodyPattern: string;
  channelHint: string | null;
};

export const CANARA_T1: TemplateDef = {
  name: "Canara T1: UPI/IMPS/MB alert",
  subjectPattern: "UPI/IMPS/MB Transaction Alert",
  bodyPattern:
    "An amount of INR (?<amount>[\\d,]+\\.\\d{2}) has been (?<dir>DEBITED|CREDITED) on (?<date>\\d{2}/\\d{2}/\\d{2}) (?:from|to) your account (?<acct>XXX\\d{3}) (?:to|from) (?<party>.+?) with UPI Ref No\\.?:? ?(?<ref>\\d{12})\\.? Total Available Balance INR \\[?(?<bal>[\\d,]+\\.\\d{2})",
  channelHint: "UPI",
};

export const CANARA_T2: TemplateDef = {
  name: "Canara T2: Card/ATM/POS alert",
  subjectPattern: "ATM/IMPS/UPI Transaction Alert",
  bodyPattern:
    "A/C (?<acct>XXX\\d{3}) linked to card\\s*(?<dir>debited|credited) Rs INR (?<amount>[\\d,]+\\.\\d{2}) on (?<date>\\d{2}/\\d{2}/\\d{2}) (?<channel>[A-Za-z ]+?) txn\\.? ?Avl Bal is Rs INR \\[?(?<bal>[\\d,]+\\.\\d{2})",
  channelHint: null,
};

export const SEED_TEMPLATES = [CANARA_T1, CANARA_T2];
