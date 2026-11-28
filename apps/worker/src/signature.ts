/**
 * Verifies the X-GHL-Signature header: an Ed25519 signature, base64 encoded, over the raw request
 * body. Docs: https://marketplace.gohighlevel.com/docs/webhook/WebhookIntegrationGuide/
 * The public key is supplied as PEM through GHL_WEBHOOK_PUBLIC_KEY.
 */
function pemToDer(pem: string): Uint8Array {
  const b64 = pem.replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, "");
  const bin = atob(b64);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

export async function verifyGhlSignature(
  rawBody: string,
  signatureB64: string,
  publicKeyPem: string,
): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey("spki", pemToDer(publicKeyPem), { name: "Ed25519" }, false, [
      "verify",
    ]);
    return await crypto.subtle.verify(
      "Ed25519",
      key,
      b64ToBytes(signatureB64),
      new TextEncoder().encode(rawBody),
    );
  } catch {
    return false;
  }
}

/** Constant time string compare for the ingest key. */
export function safeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  const len = Math.max(x.length, y.length);
  for (let i = 0; i < len; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}
