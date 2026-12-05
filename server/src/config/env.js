import { z } from 'zod';
import mongoose from 'mongoose';

const loopbackHosts = new Set(['127.0.0.1', '::1', '[::1]', 'localhost']);

export function isLoopbackHost(host) {
  return loopbackHosts.has(host);
}

const publicOriginSchema = z.string().trim().refine((value) => {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && url.origin === value;
  } catch {
    return false;
  }
}, 'Use an exact origin such as https://example.com, without a trailing slash.');

const envSchema = z.object({
  HOST: z.string().trim().min(1).default('127.0.0.1'),
  PORT: z.string().regex(/^[0-9]+$/).default('3001')
    .transform(Number).pipe(z.number().int().min(1).max(65535)),
  PUBLIC_DEMO: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  ACCOUNT_MODE: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  ACCOUNT_ORIGIN: z.string().optional(),
  SESSION_SECRET: z.string().optional(),
  NODE_ENV: z.string().default('development'),
  NODE_TLS_REJECT_UNAUTHORIZED: z.string().optional(),
  PUBLIC_ORIGIN: publicOriginSchema.optional(),
  GEMINI_API_KEY: z.string().trim().optional(),
  GEMINI_MODEL: z.string().trim().regex(/^gemini-[a-z0-9.-]+$/).optional(),
  MONGODB_URI: z.string().trim().default('').refine(
    (uri) => uri === '' || /^mongodb(?:\+srv)?:\/\/\S+$/.test(uri),
    'Use a MongoDB connection URI or leave this field empty.',
  ),
}).superRefine((env, context) => {
  if (env.ACCOUNT_MODE && env.PUBLIC_DEMO) {
    context.addIssue({ code: 'custom', path: ['ACCOUNT_MODE'], message: 'Account mode and PUBLIC_DEMO cannot be enabled together.' });
  }
  if (env.ACCOUNT_MODE && !env.MONGODB_URI) {
    context.addIssue({ code: 'custom', path: ['MONGODB_URI'], message: 'Account mode requires an explicit database configuration.' });
  }
  if (env.ACCOUNT_MODE) {
    const origin = publicOriginSchema.safeParse(env.ACCOUNT_ORIGIN);
    if (!origin.success || origin.data !== env.ACCOUNT_ORIGIN || !isLoopbackHost(new URL(origin.data).hostname)) {
      context.addIssue({ code: 'custom', path: ['ACCOUNT_ORIGIN'], message: 'Set an exact loopback account origin, including its port.' });
    } else if (env.NODE_ENV === 'production' && new URL(origin.data).protocol !== 'https:') {
      context.addIssue({ code: 'custom', path: ['ACCOUNT_ORIGIN'], message: 'Production account cookies require HTTPS.' });
    }
    if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 43 || env.SESSION_SECRET.length > 256 || /\s/.test(env.SESSION_SECRET)) {
      context.addIssue({ code: 'custom', path: ['SESSION_SECRET'], message: 'Set a random server-only session secret of 43–256 characters.' });
    }
    try {
      const options = new mongoose.mongo.MongoClient(env.MONGODB_URI).options;
      if (options.dbName !== 'cashrescue_ai') throw new Error();
      const remote = options.srvHost || options.hosts.some(({ host }) => !isLoopbackHost(host));
      // The driver translates tlsAllowInvalid* into native TLS options.
      if ((remote && options.tls !== true) || options.rejectUnauthorized === false || options.checkServerIdentity !== undefined
        || env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
        context.addIssue({ code: 'custom', path: ['MONGODB_URI'], message: 'Remote account storage requires TLS with certificate and hostname verification.' });
      }
    } catch {
      context.addIssue({ code: 'custom', path: ['MONGODB_URI'], message: 'Account mode must explicitly select cashrescue_ai.' });
    }
  }
  if (!env.PUBLIC_DEMO && !['127.0.0.1', '::1'].includes(env.HOST)) {
    context.addIssue({ code: 'custom', path: ['HOST'], message: 'Use a loopback bind for editable mode or enable PUBLIC_DEMO.' });
  }
  if (!env.PUBLIC_DEMO && env.PUBLIC_ORIGIN) {
    context.addIssue({ code: 'custom', path: ['PUBLIC_ORIGIN'], message: 'Use PUBLIC_ORIGIN only with PUBLIC_DEMO.' });
  }
});

export function readEnv(env) {
  return envSchema.parse(env);
}

export function assertRuntimeModeAvailable(mode, accountRuntime) {
  if (mode === 'account' && (!accountRuntime?.ready || typeof accountRuntime.router !== 'function'
    || typeof accountRuntime.protect !== 'function' || typeof accountRuntime.createLedgerServiceForUser !== 'function')) {
    const error = new Error('Account mode requires a prepared local authentication runtime.');
    error.code = 'ACCOUNT_MODE_NOT_READY';
    throw error;
  }
}
