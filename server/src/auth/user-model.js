import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { accountStatusSchema, authVersionSchema, emailSchema, passwordHashSchema, userIdSchema } from './identity.js';

function redact(_document, value) {
  delete value.passwordHash;
  delete value.authVersion;
  delete value.__v;
  value.id = value._id;
  delete value._id;
  return value;
}

const userSchema = new mongoose.Schema({
  _id: { type: String, default: randomUUID, required: true, immutable: true,
    validate: (value) => userIdSchema.safeParse(value).success },
  email: { type: String, required: true,
    set: (value) => typeof value === 'string' ? value.trim().toLowerCase() : value,
    validate: (value) => emailSchema.safeParse(value).success },
  passwordHash: { type: String, required: true, select: false,
    validate: (value) => passwordHashSchema.safeParse(value).success },
  status: { type: String, enum: accountStatusSchema.options, default: 'active', required: true },
  authVersion: { type: Number, default: 0, required: true,
    validate: (value) => authVersionSchema.safeParse(value).success },
}, {
  timestamps: true, versionKey: false, strict: 'throw', bufferCommands: false,
  autoIndex: false, autoCreate: false,
  toJSON: { transform: redact }, toObject: { transform: redact },
});

// Declaration only. Provisioning the real index is a later, approved DB step.
userSchema.index({ email: 1 }, { unique: true, name: 'unique_user_email' });

export function getUserModel(connection = mongoose.connection) {
  return connection.models.CashRescueUser
    ?? connection.model('CashRescueUser', userSchema, 'users');
}
