/**
 * Phase 4b — ECDH + HKDF-SHA256 + AES-256-GCM encryption for the
 * HIU push, per ABDM HIE-CM HI delivery spec (v0.5).
 *
 * Wire shape we emit (FHIR Bundle JSON encrypted into ONE payload):
 *
 *   {
 *     "pageNumber": 1,
 *     "pageCount": 1,
 *     "transactionId": "<txn>",
 *     "entries": [{
 *        "content": "<base64(ciphertext || authTag)>",
 *        "media": "application/fhir+json",
 *        "checksum": "<sha256-base64 of plaintext>",
 *        "careContextReference": "consent:<consentId>"
 *     }],
 *     "keyMaterial": {
 *        "cryptoAlg": "ECDH",
 *        "curve": "Curve25519",                  ← we use prime256v1 (P-256) by default
 *        "dhPublicKey": {
 *           "expiry": "...",
 *           "parameters": "Curve25519/32byte random",
 *           "keyValue": "<base64 raw HIP public key>"
 *        },
 *        "nonce": "<base64 32-byte HIP nonce>"
 *     }
 *   }
 *
 * Keys are ephemeral — generated per delivery and never persisted.
 *
 * NOTE: ABDM sandbox accepts both Curve25519 and prime256v1; we use
 * P-256 because Node's `crypto.createECDH` supports it natively and
 * the wider TLS world has battle-tested it. The `curve` field in
 * keyMaterial advertises the curve so the HIU can pick the right
 * deserialiser.
 */

import {
  createECDH,
  randomBytes,
  createCipheriv,
  createHash,
  hkdfSync,
} from "crypto";

const CURVE = "prime256v1";
const KEY_BYTES = 32;
const IV_BYTES = 12;

export interface HiuKeyMaterial {
  dhPublicKey?: { keyValue?: string; parameters?: string; expiry?: string };
  nonce?: string;
}

export interface EncryptResult {
  ciphertextB64: string;
  hipPublicKeyB64: string;
  hipNonceB64: string;
  checksumB64: string;
  curve: string;
}

function b64decode(s: string | undefined | null): Buffer {
  if (!s) throw new Error("missing base64 input");
  return Buffer.from(s, "base64");
}

/**
 * Produce a valid ABDM HI delivery payload from a plaintext bundle
 * (we accept any UTF-8 string — caller passes JSON.stringify(bundle)).
 *
 *   1. Generate ephemeral ECDH keypair on P-256 (HIP side).
 *   2. Derive shared secret with HIU's public key.
 *   3. HKDF-SHA256(secret, salt = hipNonce XOR hiuNonce, info="ABDM HI")
 *      → 32-byte AES key + 12-byte IV.
 *   4. AES-256-GCM encrypt; emit ciphertext || authTag concatenated.
 *
 * Throws if HIU keyMaterial is malformed — caller must catch and
 * fail the delivery without leaking partial state.
 */
export function encryptForHiu(plaintext: string, hiuKey: HiuKeyMaterial): EncryptResult {
  const hiuPubRaw = b64decode(hiuKey.dhPublicKey?.keyValue);
  const hiuNonce = b64decode(hiuKey.nonce);
  if (hiuNonce.length !== KEY_BYTES) {
    throw new Error(`HIU nonce must be ${KEY_BYTES} bytes, got ${hiuNonce.length}`);
  }
  // Node's createECDH expects an uncompressed point (0x04 || x || y) for
  // P-256. ABDM transmits raw 65-byte uncompressed form.
  const hipEcdh = createECDH(CURVE);
  const hipPub = hipEcdh.generateKeys(); // returns uncompressed
  const hipNonce = randomBytes(KEY_BYTES);

  let shared: Buffer;
  try {
    shared = hipEcdh.computeSecret(hiuPubRaw);
  } catch (e) {
    throw new Error(`ECDH compute failed: ${(e as Error).message}`);
  }

  // Salt = XOR of nonces (32B each → 32B salt). HKDF then derives
  // 32B key + 12B IV in a single 44-byte expansion.
  const salt = Buffer.alloc(KEY_BYTES);
  for (let i = 0; i < KEY_BYTES; i++) salt[i] = hipNonce[i] ^ hiuNonce[i];
  const okm = Buffer.from(
    hkdfSync("sha256", shared, salt, Buffer.from("ABDM HI"), KEY_BYTES + IV_BYTES) as ArrayBuffer
  );
  const aesKey = okm.subarray(0, KEY_BYTES);
  const iv = okm.subarray(KEY_BYTES, KEY_BYTES + IV_BYTES);

  const cipher = createCipheriv("aes-256-gcm", aesKey, iv);
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();

  return {
    ciphertextB64: Buffer.concat([ct, tag]).toString("base64"),
    hipPublicKeyB64: hipPub.toString("base64"),
    hipNonceB64: hipNonce.toString("base64"),
    checksumB64: createHash("sha256").update(plaintext).digest("base64"),
    curve: "prime256v1",
  };
}

/**
 * Decrypt is provided for round-trip self-tests only — production HIP
 * never decrypts its own pushes. Useful in vitest specs.
 */
export function decryptForSelfTest(
  payload: { ciphertextB64: string; hipPublicKeyB64: string; hipNonceB64: string },
  hiuPrivEcdh: ReturnType<typeof createECDH>,
  hiuNonceB64: string,
): string {
  const hipPub = b64decode(payload.hipPublicKeyB64);
  const shared = hiuPrivEcdh.computeSecret(hipPub);
  const hipNonce = b64decode(payload.hipNonceB64);
  const hiuNonce = b64decode(hiuNonceB64);
  const salt = Buffer.alloc(KEY_BYTES);
  for (let i = 0; i < KEY_BYTES; i++) salt[i] = hipNonce[i] ^ hiuNonce[i];
  const okm = Buffer.from(
    hkdfSync("sha256", shared, salt, Buffer.from("ABDM HI"), KEY_BYTES + IV_BYTES) as ArrayBuffer
  );
  const aesKey = okm.subarray(0, KEY_BYTES);
  const iv = okm.subarray(KEY_BYTES, KEY_BYTES + IV_BYTES);
  const blob = b64decode(payload.ciphertextB64);
  const tag = blob.subarray(blob.length - 16);
  const ct = blob.subarray(0, blob.length - 16);
  const { createDecipheriv } = require("crypto");
  const dec = createDecipheriv("aes-256-gcm", aesKey, iv);
  dec.setAuthTag(tag);
  const pt = Buffer.concat([dec.update(ct), dec.final()]);
  return pt.toString("utf8");
}
