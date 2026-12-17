/**
 * PocketLedger mail relay for a dedicated, alerts-only Gmail account.
 *
 * Runs inside that Gmail account (script.google.com), every minute. It finds unread mail from
 * Canara Bank (and Gmail's forwarding-confirmation sender), POSTs each raw message to the
 * PocketLedger webhook with an HMAC signature, and marks it read once the app accepts it.
 * The app never gets Gmail credentials; only this script, running as the alerts account, reads mail.
 *
 * Script properties (Project Settings → Script properties):
 *   WEBHOOK_URL  https://<your-app>.vercel.app/api/ingest/email
 *   HMAC_SECRET  same value as INGEST_HMAC_SECRET in the app
 */

var SENDERS = ['canarabank@canarabank.com', 'forwarding-noreply@google.com'];
var ERROR_LABEL = 'pocketledger-error';
var BATCH = 25;

/** Run once by hand: installs the every-minute trigger and the error label. */
function setup() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'relay') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('relay').timeBased().everyMinutes(1).create();
  if (!GmailApp.getUserLabelByName(ERROR_LABEL)) GmailApp.createLabel(ERROR_LABEL);
  relay();
}

function relay() {
  var props = PropertiesService.getScriptProperties();
  var url = props.getProperty('WEBHOOK_URL');
  var secret = props.getProperty('HMAC_SECRET');
  if (!url || !secret) throw new Error('Set WEBHOOK_URL and HMAC_SECRET in Script properties');

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;
  try {
    var query = 'in:anywhere -in:trash is:unread -label:' + ERROR_LABEL + ' (' +
      SENDERS.map(function (s) { return 'from:' + s; }).join(' OR ') + ')';
    var threads = GmailApp.search(query, 0, BATCH);
    threads.forEach(function (thread) {
      thread.getMessages().forEach(function (msg) {
        if (!msg.isUnread()) return;
        var from = (msg.getFrom().match(/<([^>]+)>/) || [null, msg.getFrom()])[1].trim().toLowerCase();
        if (SENDERS.indexOf(from) === -1) return;
        var status = post_(url, secret, msg);
        if (status >= 200 && status < 300) {
          msg.markRead();
        } else if (status >= 400 && status < 500 && status !== 401 && status !== 429) {
          // Permanent rejection (bad payload, too large): park it so it isn't retried forever.
          msg.markRead();
          thread.addLabel(GmailApp.getUserLabelByName(ERROR_LABEL));
        }
        // 401 (secret mismatch/clock), 429 and 5xx stay unread and are retried next minute.
      });
    });
  } finally {
    lock.releaseLock();
  }
}

function post_(url, secret, msg) {
  var body = JSON.stringify({
    source: 'gmail-apps-script',
    raw: Utilities.base64Encode(msg.getRawContent(), Utilities.Charset.UTF_8),
    received_at: msg.getDate().toISOString(),
  });
  var ts = Math.floor(Date.now() / 1000);
  var sig = toHex_(Utilities.computeHmacSha256Signature(ts + '.' + body, secret, Utilities.Charset.UTF_8));
  var res = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    payload: body,
    headers: { 'x-pl-timestamp': String(ts), 'x-pl-signature': sig },
    muteHttpExceptions: true,
    followRedirects: false,
  });
  return res.getResponseCode();
}

function toHex_(bytes) {
  return bytes.map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
}
