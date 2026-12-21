import crypto from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { getGoogleOAuthConfig, isGoogleOAuthConfigured } from '../config/env.js';
import { AppError } from './errors.js';

const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const GOOGLE_JWKS = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));

export function createPkceChallenge() {
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  const state = crypto.randomBytes(24).toString('hex');
  const nonce = crypto.randomBytes(24).toString('hex');
  return { codeVerifier, codeChallenge, state, nonce };
}

export function buildGoogleAuthUrl({ state, nonce, codeChallenge, email }) {
  if (!isGoogleOAuthConfigured()) {
    throw new AppError(
      503,
      'OAUTH_NOT_CONFIGURED',
      'Google OAuth is not configured on the server (set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET).'
    );
  }

  const cfg = getGoogleOAuthConfig();
  const params = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    nonce,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    ...(email ? { login_hint: email } : { prompt: 'select_account' }),
  });

  return `${GOOGLE_AUTH_ENDPOINT}?${params.toString()}`;
}

export async function exchangeAndVerifyGoogleCode({ code, codeVerifier, expectedNonce }) {
  if (!isGoogleOAuthConfigured()) {
    throw new AppError(503, 'OAUTH_NOT_CONFIGURED', 'Google OAuth is not configured');
  }

  const cfg = getGoogleOAuthConfig();
  const body = new URLSearchParams({
    code,
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    redirect_uri: cfg.redirectUri,
    grant_type: 'authorization_code',
    code_verifier: codeVerifier,
  });

  const tokenRes = await fetch(GOOGLE_TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  if (!tokenRes.ok) {
    throw new AppError(401, 'OAUTH_EXCHANGE_FAILED', 'Failed to exchange Google authorization code');
  }

  const tokenJson = await tokenRes.json();
  if (!tokenJson.id_token) {
    throw new AppError(401, 'OAUTH_EXCHANGE_FAILED', 'Google did not return an ID token');
  }

  const { payload } = await jwtVerify(tokenJson.id_token, GOOGLE_JWKS, {
    issuer: ['https://accounts.google.com', 'accounts.google.com'],
    audience: cfg.clientId,
  });

  if (!payload.nonce || payload.nonce !== expectedNonce) {
    throw new AppError(401, 'OAUTH_NONCE_MISMATCH', 'Invalid OAuth nonce');
  }

  if (!payload.sub || !payload.email) {
    throw new AppError(401, 'OAUTH_PROFILE_INCOMPLETE', 'Google account profile missing sub or email');
  }

  return {
    provider: 'google',
    subject: String(payload.sub),
    email: String(payload.email).toLowerCase(),
    emailVerified: payload.email_verified === true,
    name: payload.name ? String(payload.name) : null,
  };
}
