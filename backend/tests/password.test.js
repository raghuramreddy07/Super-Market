import assert from 'node:assert/strict';
import { test } from 'node:test';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { prisma } from '../src/lib/prisma.js';
import { createTestUser, resetTestDatabase } from './testDb.js';

test('verified registration, password sessions, recovery and invitation boundaries', async t => {
  await resetTestDatabase();
  t.after(() => prisma.$disconnect());
  env.SUPABASE_URL = 'https://otp.test';
  env.SUPABASE_PUBLISHABLE_KEY = 'test';
  const codes = new Map();
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.origin, env.SUPABASE_URL);
    const { email, token } = JSON.parse(options.body);
    if (!token) {
      codes.set(email, '123456');
      return Response.json({});
    }
    if (codes.get(email) !== token) return Response.json({}, { status: 400 });
    codes.delete(email);
    return Response.json({ access_token: 'test', user: { email, email_confirmed_at: 'verified' } });
  });
  const app = createApp();
  const agent = request.agent(app);
  const post = (path, body) => agent.post('/api/auth/' + path).send(body);
  const email = 'tester@example.com';
  const username = 'StoreClerk';
  const password = 'a very long test passphrase';
  const data = { email, username, password };
  const token = '123456';
  await post('register', { ...data, role: 'MANAGER' }).expect(400);
  await post('register', { ...data, password: 'weak' }).expect(400);
  await post('register', data).expect(202);
  await post('register', { ...data, token: '987654' }).expect(401);
  assert.equal(await prisma.user.count(), 0);
  await post('register', { ...data, token }).expect(200);
  await post('register', { ...data, username: 'other' }).expect(409);
  await post('register', { ...data, email: 'other@example.com', username: 'storeclerk' }).expect(409);
  await post('login', { identifier: username, password: 'invalid' }).expect(401);
  for (const identifier of [username, email.toUpperCase()]) {
    await post('login', { identifier, password }).expect(200);
    for (let i = 0; i < 2; i++) {
      const me = await agent.get('/api/auth/me').expect(200);
      assert.equal(me.body.user.role, 'STAFF');
      assert.doesNotMatch(me.text, /password|sessionVersion/i);
    }
    await agent.get('/api/users').expect(403);
  }
  const replacement = 'my replacement passphrase';
  async function recover(address, status) {
    await post('email', { email: address }).expect(200);
    const body = { email: address, token, password: replacement };
    await post('reset-password', body).expect(status);
    await post('reset-password', body).expect(401);
  }
  await recover(email, 200);
  await agent.get('/api/auth/me').expect(401);
  await post('login', { identifier: email, password }).expect(401);
  await post('login', { identifier: email, password: replacement }).expect(200);
  const manager = await createTestUser();
  await recover(manager.email, 200);
  await post('login', { identifier: manager.email, password: replacement }).expect(200);
  const users = await agent.get('/api/users').expect(200);
  assert.doesNotMatch(users.text, /passwordHash/i);
  const pending = await createTestUser({ email: 'pending@example.com', inviteAcceptedAt: null });
  await recover(pending.email, 400);
  await prisma.user.update({ where: { email }, data: { isActive: false } });
  await post('login', { identifier: email, password: replacement }).expect(401);
});
