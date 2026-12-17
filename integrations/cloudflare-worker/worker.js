/**
 * Alternative EmailSource: Cloudflare Email Routing → this Worker → PocketLedger webhook.
 * Only usable with a domain whose DNS is managed by Cloudflare.
 * Secrets: WEBHOOK_URL, HMAC_SECRET (wrangler secret put …).
 */
export default {
  async email(message, env) {
    const raw = new Uint8Array(await new Response(message.raw).arrayBuffer());
    let bin = "";
    for (let i = 0; i < raw.length; i += 0x8000) bin += String.fromCharCode(...raw.subarray(i, i + 0x8000));
    const body = JSON.stringify({
      source: "cloudflare-worker",
      raw: btoa(bin),
      envelope: { from: message.from, to: message.to },
      received_at: new Date().toISOString(),
    });
    const ts = Math.floor(Date.now() / 1000);
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.HMAC_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${ts}.${body}`));
    const hex = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
    const res = await fetch(env.WEBHOOK_URL, {
      method: "POST",
      headers: { "content-type": "application/json", "x-pl-timestamp": String(ts), "x-pl-signature": hex },
      body,
    });
    // Ask the sender to retry on transient failures; the webhook is idempotent.
    if (res.status >= 500 || res.status === 429) message.setReject("Temporary failure, please retry");
  },
};
