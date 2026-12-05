import { beforeEach, describe, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({ hash: vi.fn(), verify: vi.fn() }));
vi.mock('argon2', () => ({ argon2id: 2, hash: native.hash, verify: native.verify }));
import { hashPassword, verifyPassword } from '../src/auth/passwords.js';

const password = 'Synthetic failure-path password';
const boundedHash = '$argon2id$v=19$m=19456,t=2,p=1$' + 'A'.repeat(22) + '$' + 'B'.repeat(43);

beforeEach(() => {
  native.hash.mockReset().mockResolvedValue(boundedHash);
  native.verify.mockReset().mockResolvedValue(true);
});

describe('password failure boundaries with a controlled native adapter', () => {
  it('rejects invalid inputs before native work', async () => {
    await expect(hashPassword('short')).rejects.toMatchObject({ name: 'ZodError' });
    expect(await verifyPassword('short', boundedHash)).toBe(false);
    expect(native.hash).not.toHaveBeenCalled();
    expect(native.verify).not.toHaveBeenCalled();
  });

  it('does not expose native hashing errors or their sensitive values', async () => {
    native.hash.mockRejectedValueOnce(new Error('Synthetic private input: ' + password));
    await expect(hashPassword(password)).rejects.toMatchObject({
      code: 'PASSWORD_HASH_UNAVAILABLE', message: 'Password processing is temporarily unavailable.',
    });
  });

  it('does not persist an unexpected plaintext or unsupported hash result', async () => {
    native.hash.mockResolvedValueOnce(password);
    await expect(hashPassword(password)).rejects.toMatchObject({ code: 'PASSWORD_HASH_UNAVAILABLE' });
  });

  it('fails closed when native verification throws', async () => {
    native.verify.mockRejectedValueOnce(new Error('Synthetic native verification detail'));
    expect(await verifyPassword(password, boundedHash)).toBe(false);
  });

  it('never passes attacker-selected expensive PHC parameters to the native verifier', async () => {
    const malicious = boundedHash.replace('m=19456', 'm=2147483647');
    expect(await verifyPassword(password, malicious)).toBe(false);
    expect(native.verify).toHaveBeenCalledWith(boundedHash, password);
    expect(native.hash).toHaveBeenCalledWith(expect.any(Buffer), expect.objectContaining({
      memoryCost: 19456, timeCost: 2, parallelism: 1,
    }));
  });
});
