import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  FRONTEND_URL: z.string().default('http://localhost:5173'),
  CURRENCY_CODE: z.string().min(1).default('USD'),
  CURRENCY_SYMBOL: z.string().min(1).default('$'),
  GROQ_API_KEY: z.string().trim().default(''),
  SUPABASE_URL: z.string().trim().default(""),
  SUPABASE_PUBLISHABLE_KEY: z.string().trim().default(""),
  GOOGLE_CLIENT_ID: z.string().default(''),
  GOOGLE_CLIENT_SECRET: z.string().default(''),
  GOOGLE_REDIRECT_URI: z.string().default('http://localhost:4000/api/auth/google/callback'),
  INVITE_TTL_HOURS: z.coerce.number().int().positive().default(168),
  FORECAST_PYTHON: z.string().min(1).default("python3"),
  FORECAST_BUFFER_FACTOR: z.coerce.number().finite().nonnegative().default(1),
  EXPIRY_TIMEZONE: z.string().min(1).default('Asia/Kolkata'),
  EXPIRY_CRON_SCHEDULE: z.string().min(1).default('0 0 * * *'),
  EXPIRY_JOB_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = parsed.data;

export function getGoogleOAuthConfig() {
  return {
    clientId: process.env.GOOGLE_CLIENT_ID || env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET || env.GOOGLE_CLIENT_SECRET,
    redirectUri: process.env.GOOGLE_REDIRECT_URI || env.GOOGLE_REDIRECT_URI,
  };
}

export function isGoogleOAuthConfigured() {
  const cfg = getGoogleOAuthConfig();
  return Boolean(cfg.clientId && cfg.clientSecret && cfg.redirectUri);
}
