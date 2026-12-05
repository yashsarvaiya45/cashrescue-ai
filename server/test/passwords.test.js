import { describe, expect, it } from 'vitest';
import { passwordHashSchema } from '../src/auth/identity.js';
import { ARGON2_OPTIONS, hashPassword, verifyPassword } from '../src/auth/passwords.js';

describe('real Argon2id password operations, without database access', () => {
  const password = 'Fictional password for R4B only';

  it('uses the bounded Argon2id policy with independent random salts', async () => {
    const first = await hashPassword(password);
    const second = await hashPassword(password);
    expect(ARGON2_OPTIONS).toMatchObject({ type: 2, version: 19, memoryCost: 19456, timeCost: 2, parallelism: 1, hashLength: 32 });
    expect(Object.isFrozen(ARGON2_OPTIONS)).toBe(true);
    expect(passwordHashSchema.safeParse(first).success).toBe(true);
    expect(first).not.toBe(second);
    expect(first).not.toContain(password);
    expect(await verifyPassword(password, first)).toBe(true);
    expect(await verifyPassword('Fictional but incorrect password', first)).toBe(false);
  });

  it('preserves exact whitespace, Unicode, and case', async () => {
    const exact = '  Fictional Café 🌱 passphrase  ';
    const hash = await hashPassword(exact);
    expect(await verifyPassword(exact, hash)).toBe(true);
    expect(await verifyPassword(exact.trim(), hash)).toBe(false);
    expect(await verifyPassword(exact.toLowerCase(), hash)).toBe(false);
    expect(await verifyPassword(exact.normalize('NFD'), hash)).toBe(false);
  });

  it('rejects invalid hash inputs safely and does not accept excessive PHC costs', async () => {
    const valid = await hashPassword(password);
    for (const hash of [undefined, null, '', 'not-a-hash', 'x'.repeat(1000),
      valid.replace('m=19456', 'm=2147483647'), valid.replace('t=2', 't=999999'), valid.replace('argon2id', 'argon2i')]) {
      expect(await verifyPassword(password, hash)).toBe(false);
    }
    expect(await verifyPassword('short', valid)).toBe(false);
    expect(await verifyPassword('x'.repeat(129), valid)).toBe(false);
  });

  it('rejects invalid passwords before hashing', async () => {
    await expect(hashPassword('short')).rejects.toMatchObject({ name: 'ZodError' });
    await expect(hashPassword('x'.repeat(100000))).rejects.toMatchObject({ name: 'ZodError' });
  });
});
