import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';
import { UserRole } from '@prisma/client';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { authHeaderFor, createTestUser, resetTestDatabase } from './testDb.js';

function createStubOAuthApp(identityRef) {
  return createApp({
    oauthVerifier: async () => identityRef.current,
  });
}

async function runGoogleOAuthFlow(app, identityRef, identity) {
  identityRef.current = identity;
  const startRes = await request(app).get('/api/auth/google');
  assert.equal(startRes.status, 302);
  const authUrl = new URL(startRes.headers.location);
  const state = authUrl.searchParams.get('state');
  const txCookie = startRes.headers['set-cookie'];

  return request(app)
    .get('/api/auth/google/callback')
    .query({ code: 'test-code', state })
    .set('Cookie', txCookie);
}

describe('Stage 3: Google OAuth, 2-Role RBAC & Staff Invitations', () => {
  beforeEach(async () => {
    await resetTestDatabase();
    process.env.GOOGLE_CLIENT_ID = 'test-client-id';
    process.env.GOOGLE_CLIENT_SECRET = 'test-client-secret';
    process.env.GOOGLE_REDIRECT_URI = 'http://localhost:4000/api/auth/google/callback';
  });

  after(async () => {
    await prisma.$disconnect();
  });

  it('binds the action and email to OAuth and grants new accounts only staff access', async () => {
    const identity = { provider: 'google', subject: 'new-sub', email: 'new@example.com', emailVerified: true, name: 'New Staff' };
    const app = createStubOAuthApp({ current: identity });
    const start = (body) => request(app).post('/api/auth/google').send(body);
    async function finish(intent, email = identity.email) {
      const response = await start({ email, intent }).expect(200);
      const url = new URL(response.body.url);
      assert.equal(url.searchParams.get('login_hint'), email.toLowerCase());
      assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
      return request(app).get('/api/auth/google/callback')
        .set('Cookie', response.headers['set-cookie'])
        .query({ code: 'test', state: url.searchParams.get('state'), intent: 'signup', role: 'MANAGER' })
        .expect(302);
    }

    await start({ email: identity.email, intent: 'signup', role: 'MANAGER' }).expect(400);
    await start({ email: 'invalid', intent: 'signup' }).expect(400);

    assert.match((await finish('signup', 'other@example.com')).headers.location, /EMAIL_MISMATCH/);
    identity.emailVerified = false;
    assert.match((await finish('signup')).headers.location, /EMAIL_NOT_VERIFIED/);
    assert.equal(await prisma.user.count(), 0);

    identity.emailVerified = true;
    const responses = await Promise.all([finish('signin', 'NEW@example.com'), finish('signup')]);
    for (const response of [...responses, await finish('signin')]) {
      const cookies = response.headers['set-cookie'];
      const me = await request(app).get('/api/auth/me').set('Cookie', cookies).expect(200);
      assert.equal(me.body.user.role, 'STAFF');
      assert.equal(me.body.user.fullName, 'New Staff');
      await request(app).post('/api/ai/chat').set('Cookie', cookies).send({ message: 'Hi' }).expect(403);
      await request(app).patch('/api/users/' + me.body.user.id + '/role')
        .set('Cookie', cookies).send({ role: 'MANAGER' }).expect(403);
    }
    assert.equal(await prisma.user.count(), 1);
    identity.subject = 'different-sub';
    assert.match((await finish('signup')).headers.location, /OAUTH_SUBJECT_MISMATCH/);
    await prisma.user.update({ where: { email: identity.email }, data: { isActive: false } });
    assert.match((await finish('signup')).headers.location, /ACCOUNT_INACTIVE/);

    const owner = await createTestUser();
    identity.email = owner.email;
    identity.subject = owner.oauthSubject;
    const login = await finish('signup');
    const me = await request(app).get('/api/auth/me').set('Cookie', login.headers['set-cookie']).expect(200);
    assert.equal(me.body.user.id, owner.id);
    assert.equal(me.body.user.role, 'MANAGER');
  });

  it('verifies OTP before creating staff, preserves bindings and requires fresh manager acceptance', async (t) => {
    const { env } = await import('../src/config/env.js');
    const previous = { ...env };
    t.after(() => Object.assign(env, previous));
    env.SUPABASE_URL = 'https://example.invalid';
    env.SUPABASE_PUBLISHABLE_KEY = 'test';
    t.mock.method(globalThis, 'fetch', async (url, options) => {
      const { email, token } = JSON.parse(options.body);
      if (url.pathname === '/auth/v1/otp') return Response.json({});
      assert.equal(url.pathname, '/auth/v1/verify');
      if (token !== '123456') return new Response(null, { status: 403 });
      return Response.json({ access_token: 'private', user: { email, email_confirmed_at: 'confirmed' } });
    });
    const email = 'New@example.com';
    const ref = {};
    const app = createStubOAuthApp(ref);
    const verify = (token = '123456') => request(app).post('/api/auth/email/verify').send({ email, token });
    await request(app).post('/api/auth/email').send({ email, role: 'MANAGER' }).expect(400);
    await request(app).post('/api/auth/email').send({ email }).expect(200);
    await verify('654321').expect(401);
    assert.equal(await prisma.user.count(), 0);
    const me = (response) => request(app).get('/api/auth/me').set('Cookie', response.headers['set-cookie']);
    const first = await verify().expect(200);
    const staff = (await me(first).expect(200)).body.user;
    assert.equal(staff.role, 'STAFF');
    const google = { email, provider: 'google', subject: 'bound', emailVerified: true };
    assert.equal((await me(await runGoogleOAuthFlow(app, ref, google))).body.user.id, staff.id);
    assert.equal((await me(await verify())).body.user.id, staff.id);
    const manager = await createTestUser();
    await request(app).patch('/api/users/' + staff.id + '/role')
      .set('Authorization', authHeaderFor(manager)).send({ role: 'MANAGER' }).expect(200);
    await me(first).expect(401);
    for (let i = 0; i < 2; i++) assert.equal((await me(await verify())).body.user.role, 'MANAGER');
    await me(first).expect(401);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: staff.id } })).oauthSubject, 'bound');
  });

  it('renews only the expired, unclaimed original manager from the CLI', async () => {
    const bootstrap = (...args) => spawnSync(process.execPath, ['prisma/bootstrapManager.js', ...args],
      { encoding: 'utf8' });
    const email = 'owner@example.com';
    const first = bootstrap(email);
    assert.equal(first.status, 0, first.stderr);
    assert.equal(bootstrap('other@example.com').status, 1);
    assert.equal(bootstrap('--renew', email).status, 1);
    const expired = new Date(0);
    const original = await prisma.user.update({
      where: { email }, data: { inviteExpiresAt: expired },
    });
    assert.equal(bootstrap('--renew', 'other@example.com').status, 1);
    const renewed = bootstrap('--renew', email);
    assert.equal(renewed.status, 0, renewed.stderr);
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    assert.equal(user.id, original.id);
    assert.equal(user.role, 'MANAGER');
    assert.ok(user.inviteExpiresAt > new Date());
    await prisma.user.update({
      where: { email }, data: { inviteExpiresAt: expired, inviteAcceptedAt: new Date() },
    });
    assert.equal(bootstrap('--renew', email).status, 1);
  });

  it('registers strangers and rejects unverified, expired, subject-mismatched, and deactivated Google accounts', async () => {
    const identityRef = { current: null };
    const app = createStubOAuthApp(identityRef);

    const manager = await createTestUser({
      fullName: 'Primary Manager',
      email: 'owner@store.com',
      role: UserRole.MANAGER,
      oauthProvider: null,
      oauthSubject: null,
      inviteAcceptedAt: null,
    });

    // 1. Uninvited Google account registers via the legacy sign-in URL
    const uninvitedRes = await runGoogleOAuthFlow(app, identityRef, {
      provider: 'google',
      subject: 'google-stranger',
      email: 'stranger@gmail.com',
      emailVerified: true,
    });
    assert.equal(uninvitedRes.status, 302);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { email: "stranger@gmail.com" } })).role, "STAFF");
    assert.equal(await prisma.user.count(), 2);

    // 2. Unverified Google email is rejected
    const unverifiedRes = await runGoogleOAuthFlow(app, identityRef, {
      provider: 'google',
      subject: 'google-owner-sub',
      email: 'owner@store.com',
      emailVerified: false,
    });
    assert.match(unverifiedRes.headers.location, /authError=EMAIL_NOT_VERIFIED/);

    // 3. First valid verified manager login binds oauthSubject & inviteAcceptedAt
    const managerLogin = await runGoogleOAuthFlow(app, identityRef, {
      provider: 'google',
      subject: 'google-owner-sub',
      email: 'OWNER@store.com',
      emailVerified: true,
    });
    assert.equal(managerLogin.status, 302);
    assert.equal(managerLogin.headers.location, 'http://localhost:5173');
    const managerCookies = managerLogin.headers['set-cookie'];

    const meRes = await request(app).get('/api/auth/me').set('Cookie', managerCookies);
    assert.equal(meRes.status, 200);
    assert.equal(meRes.body.user.role, 'MANAGER');

    // 4. Returning login with different Google subject on same email is rejected
    const hijackRes = await runGoogleOAuthFlow(app, identityRef, {
      provider: 'google',
      subject: 'different-google-sub',
      email: 'owner@store.com',
      emailVerified: true,
    });
    assert.match(hijackRes.headers.location, /authError=OAUTH_SUBJECT_MISMATCH/);

    // 5. Expired manager invite is rejected until manager renews it
    const expiredStaff = await prisma.user.create({
      data: {
        fullName: 'Expired Staff',
        email: 'staff@store.com',
        role: UserRole.MANAGER,
        invitedById: manager.id,
        invitedAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000),
        inviteExpiresAt: new Date(Date.now() - 60 * 1000),
      },
    });

    const expiredRes = await runGoogleOAuthFlow(app, identityRef, {
      provider: 'google',
      subject: 'google-staff-sub',
      email: 'staff@store.com',
      emailVerified: true,
    });
    assert.match(expiredRes.headers.location, /authError=INVITE_EXPIRED/);

    // Manager renews invite -> staff can now sign in
    const renewRes = await request(app)
      .post(`/api/users/${expiredStaff.id}/renew-invite`)
      .set('Cookie', managerCookies);
    assert.equal(renewRes.status, 200);
    assert.equal(renewRes.body.user.inviteStatus, 'PENDING');

    const staffLogin = await runGoogleOAuthFlow(app, identityRef, {
      provider: 'google',
      subject: 'google-staff-sub',
      email: 'staff@store.com',
      emailVerified: true,
    });
    assert.equal(staffLogin.headers.location, 'http://localhost:5173');
    const staffCookies = staffLogin.headers['set-cookie'];

    // 6. Deactivated staff is immediately blocked even with existing cookie
    await request(app)
      .patch(`/api/users/${expiredStaff.id}/status`)
      .set('Cookie', managerCookies)
      .send({ isActive: false });
    const blockedMe = await request(app).get('/api/auth/me').set('Cookie', staffCookies);
    assert.equal(blockedMe.status, 401);
  });

  it('enforces 2-role RBAC: manager assigns roles, self-service changes blocked, costPrice hidden from STAFF', async () => {
    const app = createApp();
    const manager = await createTestUser({ email: 'manager@test.local', role: UserRole.MANAGER });
    const staff = await createTestUser({
      fullName: 'Staff One',
      email: 'staff@test.local',
      role: UserRole.STAFF,
    });

    const managerAuth = authHeaderFor(manager);
    const staffAuth = authHeaderFor(staff);

    // Staff cannot list or invite users
    const staffListUsers = await request(app).get('/api/users').set('Authorization', staffAuth);
    assert.equal(staffListUsers.status, 403);

    const setRole = (auth, id, role) => request(app).patch(`/api/users/${id}/role`)
      .set('Authorization', auth).send({ role });
    await setRole(staffAuth, staff.id, 'MANAGER').expect(403);
    await setRole(managerAuth, manager.id, 'STAFF').expect(400);
    await setRole(managerAuth, staff.id, 'ADMIN').expect(400);
    await setRole(managerAuth, staff.id, 'MANAGER').expect(200);
    await request(app).get('/api/users').set('Authorization', staffAuth).expect(401);
    await setRole(managerAuth, staff.id, 'STAFF').expect(200);
    await request(app).get('/api/users').set('Authorization', staffAuth).expect(403);

    // Only managers can invite another manager
    const managerInvite = await request(app)
      .post('/api/users')
      .set('Authorization', managerAuth)
      .send({ fullName: 'Second Manager', email: 'second@store.com', role: 'MANAGER' });
    assert.equal(managerInvite.status, 201);
    assert.equal(managerInvite.body.user.role, 'MANAGER');
    await request(app).post('/api/users').set('Authorization', staffAuth)
      .send({ fullName: 'Another Manager', email: 'another@store.com', role: 'MANAGER' }).expect(403);

    // Manager invites valid STAFF member -> stored in users table
    const inviteOk = await request(app)
      .post('/api/users')
      .set('Authorization', managerAuth)
      .send({ fullName: 'New Cashier', email: 'cashier@store.com' });
    assert.equal(inviteOk.status, 201);
    assert.equal(inviteOk.body.user.role, 'STAFF');
    assert.equal(inviteOk.body.user.inviteStatus, 'PENDING');

    // Cannot change role via PATCH
    const rolePatch = await request(app)
      .patch(`/api/users/${staff.id}`)
      .set('Authorization', managerAuth)
      .send({ fullName: 'Staff One', role: 'MANAGER' });
    assert.equal(rolePatch.status, 400);

    // Manager cannot deactivate self or last active manager
    const selfDeactivate = await request(app)
      .patch(`/api/users/${manager.id}/status`)
      .set('Authorization', managerAuth)
      .send({ isActive: false });
    assert.equal(selfDeactivate.status, 400);

    // Cost price hidden from STAFF
    const catRes = await request(app)
      .post('/api/categories')
      .set('Authorization', managerAuth)
      .send({ name: 'Dairy' });
    const prodRes = await request(app)
      .post('/api/products')
      .set('Authorization', managerAuth)
      .send({
        categoryId: catRes.body.category.id,
        name: 'Whole Milk 1L',
        costPrice: '1.25',
        sellingPrice: '2.10',
        reorderLevel: '5',
      });
    assert.equal(prodRes.body.product.costPrice, '1.25');

    const staffProducts = await request(app).get('/api/products').set('Authorization', staffAuth);
    assert.equal(staffProducts.status, 200);
    assert.equal(staffProducts.body.products[0].sellingPrice, '2.10');
    assert.equal(staffProducts.body.products[0].costPrice, undefined);
  });

  it('enforces uniqueness and fractional reorder validation on products & customers', async () => {
    const app = createApp();
    const manager = await createTestUser({ email: 'manager@test.local', role: UserRole.MANAGER });
    const auth = authHeaderFor(manager);

    const catRes = await request(app)
      .post('/api/categories')
      .set('Authorization', auth)
      .send({ name: 'Produce' });

    const fracInvalid = await request(app)
      .post('/api/products')
      .set('Authorization', auth)
      .send({
        categoryId: catRes.body.category.id,
        name: 'Avocado',
        allowFractionalQty: false,
        sellingPrice: '1.50',
        reorderLevel: '2.5',
      });
    assert.equal(fracInvalid.status, 400);

    const cust1 = await request(app)
      .post('/api/customers')
      .set('Authorization', auth)
      .send({ fullName: 'Jane Doe', phone: '9876543210' });
    assert.equal(cust1.status, 201);

    const custDup = await request(app)
      .post('/api/customers')
      .set('Authorization', auth)
      .send({ fullName: 'Jane Two', phone: '9876543210' });
    assert.equal(custDup.status, 409);
  });
});
