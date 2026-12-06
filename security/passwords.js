// Password hashing: Argon2id (via hash-wasm, pure WebAssembly — no native
// build step on Railway). Legacy SHA-256 hashes from the original app are
// still accepted once and upgraded to Argon2id on the next successful login.
import { argon2id, argon2Verify } from "hash-wasm";
import { createHash, randomBytes, timingSafeEqual } from "crypto";

// OWASP Password Storage Cheat Sheet minimum for Argon2id:
// m = 19 MiB, t = 2, p = 1. Tests may lower memory via ARGON2_MEMORY_KIB.
const PARAMS = {
  memorySize: Number(process.env.ARGON2_MEMORY_KIB) || 19456,
  iterations: 2,
  parallelism: 1,
  hashLength: 32,
};

export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 256;

export function validateNewPassword(pw, { email } = {}) {
  if (typeof pw !== "string" || pw.length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
  }
  if (pw.length > MAX_PASSWORD_LENGTH) return "Password is too long.";
  if (email && pw.trim().toLowerCase() === String(email).trim().toLowerCase()) {
    return "Password can't be your email address.";
  }
  if (/^(.)\1+$/.test(pw) || ["password", "password1", "12345678", "123456789", "qwertyui"].includes(pw.toLowerCase())) {
    return "Please choose a less common password.";
  }
  return null;
}

export async function hashPassword(pw) {
  return argon2id({ password: pw, salt: randomBytes(16), ...PARAMS, outputType: "encoded" });
}

// The hash format used before 2026-12-06. Retirement plan: see SECURITY.md.
function legacySha256(pw) {
  return createHash("sha256").update(pw + "wc-salt-2026").digest("hex");
}
export const isLegacyHash = (h) => typeof h === "string" && /^[a-f0-9]{64}$/.test(h);

// A dummy hash so unknown-user logins cost the same time as real ones.
let dummyHash = null;
async function getDummyHash() {
  if (!dummyHash) dummyHash = await hashPassword(randomBytes(12).toString("hex"));
  return dummyHash;
}

// Where the hash lives on a user record. New hashes go in `argon2Hash`;
// `passwordHash` only ever holds an old SHA-256 hash waiting to be upgraded,
// and is cleared once it is. Keeping them apart means that if the app is ever
// rolled back to the pre-2026-12-06 version, upgraded people are simply asked
// to create a password again instead of being locked out.
export const storedHash = (u) => (u && (u.argon2Hash || u.passwordHash)) || null;
export const hasPassword = (u) => !!storedHash(u);
export async function passwordFields(pw) {
  return { argon2Hash: await hashPassword(pw), passwordHash: null, passwordAlgo: "argon2id", passwordUpdatedAt: new Date().toISOString() };
}
export const clearedPasswordFields = () => ({ argon2Hash: null, passwordHash: null, passwordAlgo: null });

// Returns { ok, needsRehash }.
export async function verifyPassword(stored, pw) {
  if (typeof pw !== "string" || pw.length === 0 || pw.length > MAX_PASSWORD_LENGTH) {
    await argon2Verify({ password: "x", hash: await getDummyHash() }).catch(() => false);
    return { ok: false, needsRehash: false };
  }
  if (!stored) {
    await argon2Verify({ password: pw, hash: await getDummyHash() }).catch(() => false);
    return { ok: false, needsRehash: false };
  }
  if (isLegacyHash(stored)) {
    const a = Buffer.from(legacySha256(pw), "hex");
    const b = Buffer.from(stored, "hex");
    const ok = a.length === b.length && timingSafeEqual(a, b);
    return { ok, needsRehash: ok };
  }
  if (stored.startsWith("$argon2id$")) {
    const ok = await argon2Verify({ password: pw, hash: stored }).catch(() => false);
    const needsRehash = ok && !stored.includes(`m=${PARAMS.memorySize},t=${PARAMS.iterations},p=${PARAMS.parallelism}`);
    return { ok, needsRehash };
  }
  return { ok: false, needsRehash: false };
}
