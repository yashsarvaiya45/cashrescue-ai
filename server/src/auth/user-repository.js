import mongoose from 'mongoose';
import { accountStatusSchema, authVersionSchema, IdentityError, normalizeEmail, toUserDTO, userCreationSchema, userIdSchema } from './identity.js';
import { getUserModel } from './user-model.js';

// Internal persistence boundary; credential reads must never become HTTP DTOs.
// Account startup establishes unique-index readiness before registration.
export function createUserRepository({ connection = mongoose.connection, model } = {}) {
  const users = model ?? getUserModel(connection);

  async function query(operation) {
    if (connection.readyState !== 1) {
      throw new IdentityError('IDENTITY_UNAVAILABLE', 'The identity database is unavailable.');
    }
    try { return await operation(); }
    catch (error) {
      if (error.code === 11000 && (error.keyPattern?.email === 1 || Object.hasOwn(error.keyValue ?? {}, 'email'))) {
        // Internal distinction. Future registration must conceal account existence.
        throw new IdentityError('DUPLICATE_EMAIL', 'An account already uses this email.');
      }
      // Never propagate database errors containing submitted hashes or key values.
      throw new IdentityError('IDENTITY_STORE_ERROR', 'The identity operation could not be completed.');
    }
  }

  return Object.freeze({
    async create(input) {
      const fields = userCreationSchema.parse(input);
      const record = await query(() => users.create(fields));
      return toUserDTO(record);
    },
    async findById(input) {
      const id = userIdSchema.parse(input);
      const record = await query(() => users.findById(id).lean());
      return record ? toUserDTO(record) : null;
    },
    async findCredentialsByEmail(input) {
      const email = normalizeEmail(input);
      // Explicitly privileged internal query. Never return this result to HTTP.
      return query(() => users.findOne({ email }).select('+passwordHash').lean());
    },
    async findIdentityById(input) {
      const id = userIdSchema.parse(input);
      const record = await query(() => users.findById(id)
        .select('_id email status authVersion createdAt updatedAt').lean());
      if (!record) return null;
      return { ...toUserDTO(record), status: accountStatusSchema.parse(record.status),
        authVersion: authVersionSchema.parse(record.authVersion) };
    },
  });
}
