/**
 * Passphrase encryption for downloaded backups, done with WebCrypto on the device.
 * PBKDF2-SHA-256 (310,000 rounds) derives an AES-256-GCM key; the file is a small JSON envelope.
 */
export const ENCRYPTED_FORMAT = "pocketledger-encrypted";
const ITERATIONS = 310_000;

const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function deriveKey(passphrase: string, salt: Uint8Array, iterations: number) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function encryptText(plain: string, passphrase: string, fileName: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(passphrase, salt, ITERATIONS);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(plain)));
  // Chunked base64 so large backups don't overflow the argument list.
  let data = "";
  for (let i = 0; i < ct.length; i += 0x8000) data += String.fromCharCode(...ct.subarray(i, i + 0x8000));
  return JSON.stringify({ format: ENCRYPTED_FORMAT, v: 1, kdf: "PBKDF2-SHA256", iterations: ITERATIONS, salt: b64(salt), iv: b64(iv), fileName, data: btoa(data) });
}

export async function decryptText(envelope: string, passphrase: string): Promise<{ text: string; fileName: string }> {
  let e: { format?: string; iterations: number; salt: string; iv: string; data: string; fileName?: string };
  try {
    e = JSON.parse(envelope);
  } catch {
    throw new Error("This isn't an encrypted PocketLedger backup.");
  }
  if (e.format !== ENCRYPTED_FORMAT) throw new Error("This isn't an encrypted PocketLedger backup.");
  const key = await deriveKey(passphrase, unb64(e.salt), e.iterations);
  try {
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(e.iv) as BufferSource }, key, unb64(e.data) as BufferSource);
    return { text: new TextDecoder().decode(pt), fileName: e.fileName ?? "pocketledger-backup.json" };
  } catch {
    throw new Error("Wrong passphrase, or the file is damaged.");
  }
}
