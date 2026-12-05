import { randomBytes } from 'node:crypto';
import * as argon2 from 'argon2';
import { IdentityError, passwordHashSchema, passwordSchema } from './identity.js';

export const ARGON2_OPTIONS = Object.freeze({
  type: argon2.argon2id, version: 0x13, memoryCost: 19_456,
  timeCost: 2, parallelism: 1, hashLength: 32,
});
let dummyHash;

export async function hashPassword(input) {
  const password = passwordSchema.parse(input);
  try {
    // The library generates a fresh cryptographically random 16-byte salt.
    return passwordHashSchema.parse(await argon2.hash(password, ARGON2_OPTIONS));
  } catch {
    throw new IdentityError('PASSWORD_HASH_UNAVAILABLE', 'Password processing is temporarily unavailable.');
  }
}

export async function verifyPassword(input, storedHash) {
  const password = passwordSchema.safeParse(input);
  if (!password.success) return false;
  const hash = passwordHashSchema.safeParse(storedHash);
  try {
    // Missing/corrupt/unsupported hashes still incur one bounded verification.
    // This does not replace endpoint rate limits or generic login responses.
    if (!hash.success) {
      dummyHash ??= argon2.hash(randomBytes(32), ARGON2_OPTIONS)
        .catch((error) => { dummyHash = undefined; throw error; });
    }
    const verified = await argon2.verify(hash.success ? hash.data : await dummyHash, password.data);
    return hash.success && verified;
  } catch {
    return false; // Malformed native inputs or provider failures never authenticate.
  }
}
