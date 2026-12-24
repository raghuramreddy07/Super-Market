import { env } from '../config/env.js';
import { AppError } from './errors.js';

export async function emailOtp(email, token) {
  const unavailable = new AppError(503, 'EMAIL_UNAVAILABLE', 'Email verification is unavailable. Try Google.');
  const invalid = new AppError(401, 'INVALID_CODE', 'Invalid or expired code. Please try again.');
  if (!env.SUPABASE_URL.startsWith('https://') || !env.SUPABASE_PUBLISHABLE_KEY) throw unavailable;

  const url = new URL('/auth/v1/' + (token ? 'verify' : 'otp'), env.SUPABASE_URL);
  const response = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(12000),
    headers: { apikey: env.SUPABASE_PUBLISHABLE_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify(token ? { email, token, type: 'email' } : { email, create_user: true }),
  }).catch(() => { throw unavailable; });

  if (response.status === 429) throw new AppError(429, 'RATE_LIMIT', 'Wait before trying again.');
  if (!response.ok) throw token && response.status < 500 ? invalid : unavailable;
  if (!token) return;

  const result = await response.json();
  if (!result.access_token || !result.user?.email_confirmed_at ||
      result.user.email?.toLowerCase() !== email) throw invalid;
  // Supabase sessions are never returned to the client or used for authorization.
  return { email, emailVerified: true };
}
