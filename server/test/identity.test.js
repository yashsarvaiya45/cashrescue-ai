import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { describe, expect, it, vi } from 'vitest';
import { emailSchema, normalizeEmail, passwordSchema, toUserDTO } from '../src/auth/identity.js';
import { hashPassword } from '../src/auth/passwords.js';
import { getUserModel } from '../src/auth/user-model.js';
import { createUserRepository } from '../src/auth/user-repository.js';

const syntheticPassword = 'Fictional R4B password only';
const timestamp = new Date('2026-11-29T00:00:00.000Z');
const identity = (passwordHash) => ({
  _id: randomUUID(), email: 'fictional.owner+demo@example.test', passwordHash,
  status: 'active', authVersion: 0, createdAt: timestamp, updatedAt: timestamp,
});

describe('identity input boundaries', () => {
  it('normalizes whitespace and case while retaining dots and plus aliases', () => {
    expect(normalizeEmail('  Fictional.Owner+Demo@GMAIL.COM ')).toBe('fictional.owner+demo@gmail.com');
    expect(normalizeEmail('fictional.owner@gmail.com')).not.toBe(normalizeEmail('fictionalowner@gmail.com'));
    expect(normalizeEmail('fictional.owner+demo@gmail.com')).not.toBe(normalizeEmail('fictional.owner@gmail.com'));
  });

  it.each([undefined, null, 7, {}, '', 'not-an-email', 'owner@', 'x'.repeat(321) + '@example.test'])('rejects invalid email %#', (value) => {
    expect(emailSchema.safeParse(value).success).toBe(false);
  });

  it.each([undefined, null, 7, {}, '', 'short', ' '.repeat(15), 'x'.repeat(129), '\ud800' + 'x'.repeat(20)])(
    'rejects invalid or unbounded password %#', (value) => {
      expect(passwordSchema.safeParse(value).success).toBe(false);
    },
  );

  it('counts Unicode code points, permits long passphrases, and preserves exact whitespace', () => {
    expect(passwordSchema.parse('🌱'.repeat(128))).toBe('🌱'.repeat(128));
    expect(passwordSchema.safeParse('🌱'.repeat(129)).success).toBe(false);
    const exact = '  Fictional password phrase  ';
    expect(passwordSchema.parse(exact)).toBe(exact);
    expect(passwordSchema.parse('x'.repeat(15))).toHaveLength(15);
  });
});

describe('disconnected Mongoose User model', () => {
  it('defines defaults, immutable UUID, hidden hash, unique email index, and no automatic DB creation', async () => {
    const model = getUserModel(mongoose.createConnection());
    const passwordHash = await hashPassword(syntheticPassword);
    const document = new model({ email: ' FICTIONAL.Owner+Demo@Example.Test ', passwordHash });
    await expect(document.validate()).resolves.toBeUndefined();
    expect(document._id).toMatch(/^[a-f0-9-]{36}$/);
    expect(document.email).toBe('fictional.owner+demo@example.test');
    expect(document.status).toBe('active');
    expect(document.authVersion).toBe(0);
    expect(model.schema.path('_id').options.immutable).toBe(true);
    expect(model.schema.path('passwordHash').options.select).toBe(false);
    expect(model.schema.options.autoCreate).toBe(false);
    expect(model.schema.options.autoIndex).toBe(false);
    expect(model.schema.options.timestamps).toBe(true);
    expect(model.schema.indexes()).toContainEqual([{ email: 1 }, { unique: true, name: 'unique_user_email' }]);
  });

  it('prevents UUID reassignment and excludes explicitly loaded hashes from serialization and DTOs', async () => {
    const model = getUserModel(mongoose.createConnection());
    const raw = identity(await hashPassword(syntheticPassword));
    const document = model.hydrate(raw);
    document._id = randomUUID();
    expect(document._id).toBe(raw._id);
    expect(document.passwordHash).toBe(raw.passwordHash);
    for (const value of [document.toObject(), document.toJSON(), toUserDTO(document), toUserDTO(raw)]) {
      expect(value).not.toHaveProperty('passwordHash');
      expect(value).not.toHaveProperty('authVersion');
      expect(value.id).toBe(raw._id);
      expect(JSON.stringify(value)).not.toContain(raw.passwordHash);
    }
  });

  it('actually sends hash exclusion for ordinary queries and permits explicit credential selection', async () => {
    const model = getUserModel(mongoose.createConnection());
    const raw = identity(await hashPassword(syntheticPassword));
    model.collection.findOne = vi.fn(async (_filter, options) => {
      const value = { ...raw };
      if (options.projection?.passwordHash === 0) delete value.passwordHash;
      return value;
    });
    expect(await model.findById(raw._id).lean()).not.toHaveProperty('passwordHash');
    expect(model.collection.findOne.mock.calls[0][1].projection.passwordHash).toBe(0);
    const credentials = await model.findOne({ email: raw.email }).select('+passwordHash').lean();
    expect(credentials.passwordHash).toBe(raw.passwordHash);
    expect(toUserDTO(credentials)).not.toHaveProperty('passwordHash');
  });

  it('rejects invalid UUID, email, hash, status, version, and unknown fields', async () => {
    const model = getUserModel(mongoose.createConnection());
    const raw = identity(await hashPassword(syntheticPassword));
    for (const patch of [
      { _id: 'not-a-uuid' }, { email: 'invalid' }, { passwordHash: syntheticPassword },
      { status: 'admin' }, { authVersion: -1 }, { authVersion: 0.5 }, { authVersion: Number.MAX_SAFE_INTEGER + 1 },
    ]) await expect(new model({ ...raw, ...patch }).validate()).rejects.toThrow();
    expect(() => new model({ ...raw, role: 'admin' })).toThrow();
  });
});

describe('internal user repository with controlled models only', () => {
  it('reloads status and authVersion without selecting a password hash for session checks', async () => {
    const raw = { ...identity('unselected-synthetic-hash'), authVersion: 3 };
    const select = vi.fn(() => ({ lean: async () => raw }));
    const model = { findById: vi.fn(() => ({ select })) };
    const repository = createUserRepository({ connection: { readyState: 1 }, model });
    const loaded = await repository.findIdentityById(raw._id);
    expect(loaded).toMatchObject({ id: raw._id, status: 'active', authVersion: 3 });
    expect(loaded).not.toHaveProperty('passwordHash');
    expect(select.mock.calls[0][0]).not.toContain('passwordHash');
    raw.authVersion = -1;
    await expect(repository.findIdentityById(raw._id)).rejects.toThrow();
  });

  it('handles normalized duplicate email errors and returns only safe profile DTOs', async () => {
    const passwordHash = await hashPassword(syntheticPassword);
    const records = new Map();
    const model = {
      create: vi.fn(async (fields) => {
        if (records.has(fields.email)) throw Object.assign(new Error('Synthetic key details'), {
          code: 11000, keyPattern: { email: 1 }, keyValue: { email: fields.email },
        });
        const record = { ...identity(passwordHash), ...fields };
        records.set(record.email, record);
        return record;
      }),
      findById: vi.fn((id) => ({ lean: async () => [...records.values()].find((record) => record._id === id) ?? null })),
      findOne: vi.fn(({ email }) => ({ select: (projection) => {
        expect(projection).toBe('+passwordHash');
        return { lean: async () => records.get(email) ?? null };
      } })),
    };
    const repository = createUserRepository({ connection: { readyState: 1 }, model });
    const created = await repository.create({ email: ' Fictional.Owner+Demo@Example.Test ', passwordHash });
    expect(created.email).toBe('fictional.owner+demo@example.test');
    expect(created).not.toHaveProperty('passwordHash');
    expect(await repository.findById(created.id)).toEqual(created);
    expect(await repository.findById(randomUUID())).toBeNull();
    const credentials = await repository.findCredentialsByEmail(' FICTIONAL.OWNER+DEMO@EXAMPLE.TEST ');
    expect(credentials.passwordHash).toBe(passwordHash);
    await expect(repository.create({ email: created.email.toUpperCase(), passwordHash }))
      .rejects.toMatchObject({ code: 'DUPLICATE_EMAIL' });
    expect(records.size).toBe(1);
  });

  it('rejects plaintext passwords and caller-controlled identity/security fields before persistence', async () => {
    const passwordHash = await hashPassword(syntheticPassword);
    const model = { create: vi.fn() };
    const repository = createUserRepository({ connection: { readyState: 1 }, model });
    for (const patch of [{ _id: randomUUID() }, { status: 'active' }, { authVersion: 0 }, { password: syntheticPassword }]) {
      await expect(repository.create({ email: 'fictional@example.test', passwordHash, ...patch }))
        .rejects.toMatchObject({ name: 'ZodError' });
    }
    await expect(repository.create({ email: 'fictional@example.test', passwordHash: syntheticPassword }))
      .rejects.toMatchObject({ name: 'ZodError' });
    expect(model.create).not.toHaveBeenCalled();
  });

  it('fails closed when disconnected and sanitizes unexpected database/key errors', async () => {
    const model = { findById: vi.fn(() => ({ lean: async () => { throw Object.assign(new Error('Synthetic secret-like detail'), { code: 11000, keyPattern: { _id: 1 } }); } })) };
    await expect(createUserRepository({ connection: { readyState: 0 }, model }).findById(randomUUID()))
      .rejects.toMatchObject({ code: 'IDENTITY_UNAVAILABLE' });
    expect(model.findById).not.toHaveBeenCalled();
    await expect(createUserRepository({ connection: { readyState: 1 }, model }).findById(randomUUID()))
      .rejects.toMatchObject({ code: 'IDENTITY_STORE_ERROR', message: 'The identity operation could not be completed.' });
  });
});
