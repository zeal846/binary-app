/**
 * Shared server-side AES-256-GCM crypto helpers.
 *
 * Used to encrypt every secret the backend must be able to recover later —
 * the terminal operator passphrase (see `operator.ts`) and every subscriber
 * pass code (see `subscriptions.ts`). Payloads are stored as
 * `<iv hex>.<cipher hex>` and can only be decrypted by the backend.
 */

const enc = new TextEncoder();
const dec = new TextDecoder();
const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
const fromHex = (hex: string) =>
  new Uint8Array(hex.match(/../g)?.map((b) => parseInt(b, 16)) ?? []);

/**
 * AES-256-GCM key derived (PBKDF2) from `OPERATOR_SECRET_KEY` when set in the
 * Convex env, otherwise from the embedded fallback. The fallback keeps the
 * demo self-contained; setting OPERATOR_SECRET_KEY rotates the encryption
 * material without touching stored secrets.
 */
function secretMaterial(): string {
  if (
    typeof process !== "undefined" &&
    typeof process.env?.OPERATOR_SECRET_KEY === "string" &&
    process.env.OPERATOR_SECRET_KEY.length > 0
  ) {
    return process.env.OPERATOR_SECRET_KEY;
  }
  return "binary-ai-terminal-operator-secret-v1";
}

async function getAesKey(): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    "raw",
    enc.encode(secretMaterial()),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: enc.encode("binary-ai-operator-salt"),
      iterations: 100_000,
      hash: "SHA-256",
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** Encrypt a secret into `<iv hex>.<cipher hex>` (AES-256-GCM, random IV). */
export async function encryptSecret(plain: string): Promise<string> {
  const key = await getAesKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    enc.encode(plain),
  );
  return `${toHex(iv)}.${toHex(new Uint8Array(cipher))}`;
}

/** Decrypt a payload produced by `encryptSecret`. Throws on tampering. */
export async function decryptSecret(payload: string): Promise<string> {
  const [ivHex, cipherHex] = payload.split(".");
  if (!ivHex || !cipherHex) throw new Error("Malformed encrypted payload.");
  const key = await getAesKey();
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromHex(ivHex) },
    key,
    fromHex(cipherHex),
  );
  return dec.decode(plain);
}
