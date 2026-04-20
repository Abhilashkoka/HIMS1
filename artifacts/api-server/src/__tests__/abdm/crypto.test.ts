import { describe, it, expect } from "vitest";
import { encryptForHiu, decryptForSelfTest } from "../../services/abdm/crypto";
import { createECDH, randomBytes } from "crypto";

describe("ABDM ECDH+HKDF+AES-GCM crypto", () => {
  it("round-trips a payload between HIP encrypt and HIU decrypt", () => {
    // Simulate HIU keypair
    const hiu = createECDH("prime256v1");
    const hiuPub = hiu.generateKeys();
    const hiuNonce = randomBytes(32);
    const km = {
      dhPublicKey: { keyValue: hiuPub.toString("base64") },
      nonce: hiuNonce.toString("base64"),
    };

    const plaintext = JSON.stringify({
      resourceType: "Bundle",
      entry: [{ id: 1 }, { secret: "amit-was-here" }],
    });
    const enc = encryptForHiu(plaintext, km);

    expect(enc.ciphertextB64.length).toBeGreaterThan(0);
    expect(Buffer.from(enc.hipPublicKeyB64, "base64").length).toBe(65); // P-256 uncompressed
    expect(Buffer.from(enc.hipNonceB64, "base64").length).toBe(32);
    expect(enc.curve).toBe("prime256v1");

    const recovered = decryptForSelfTest(
      {
        ciphertextB64: enc.ciphertextB64,
        hipPublicKeyB64: enc.hipPublicKeyB64,
        hipNonceB64: enc.hipNonceB64,
      },
      hiu,
      hiuNonce.toString("base64"),
    );
    expect(recovered).toBe(plaintext);
  });

  it("AES-GCM authentication fails when ciphertext is tampered", () => {
    const hiu = createECDH("prime256v1");
    const hiuPub = hiu.generateKeys();
    const hiuNonce = randomBytes(32);
    const km = { dhPublicKey: { keyValue: hiuPub.toString("base64") }, nonce: hiuNonce.toString("base64") };

    const enc = encryptForHiu("hello world", km);
    // Flip one byte in the middle of ciphertext
    const blob = Buffer.from(enc.ciphertextB64, "base64");
    blob[5] ^= 0xff;
    const tamperedB64 = blob.toString("base64");

    expect(() =>
      decryptForSelfTest(
        { ciphertextB64: tamperedB64, hipPublicKeyB64: enc.hipPublicKeyB64, hipNonceB64: enc.hipNonceB64 },
        hiu,
        hiuNonce.toString("base64"),
      )
    ).toThrow();
  });

  it("rejects HIU keyMaterial with wrong nonce length", () => {
    const hiu = createECDH("prime256v1");
    const hiuPub = hiu.generateKeys();
    expect(() =>
      encryptForHiu("x", {
        dhPublicKey: { keyValue: hiuPub.toString("base64") },
        nonce: Buffer.alloc(8).toString("base64"),
      })
    ).toThrow(/nonce/);
  });
});
