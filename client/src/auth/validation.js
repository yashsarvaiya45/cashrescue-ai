import { z } from 'zod';

const email = z.string().max(320).trim().toLowerCase().pipe(z.email().max(254));
// Mirror the server boundary without importing its Node-only hash modules.
const password = z.string().refine((value) => value.length <= 256 && value.isWellFormed()
  && [...value].length >= 15 && [...value].length <= 128 && /\S/u.test(value)
  && new TextEncoder().encode(value).length <= 512,
'Use 15–128 characters, including at least one non-space character.');
const credentials = z.object({ email, password });
export const sessionUserSchema = z.object({ id: z.uuid(), email: z.email().max(254), status: z.literal('active') });

export function validateCredentials(values, registration = false) {
  const result = credentials.safeParse(values);
  const fields = {};
  if (!result.success) {
    for (const issue of result.error.issues) fields[issue.path[0]] ??= issue.path[0] === 'email' ? 'Enter a valid email address.' : issue.message;
  }
  if (registration && values.confirmPassword !== values.password) fields.confirmPassword = 'Passwords do not match.';
  return { fields, values: Object.keys(fields).length ? null : result.data };
}
