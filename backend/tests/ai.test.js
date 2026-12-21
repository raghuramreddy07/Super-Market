import assert from 'node:assert/strict';
import test from 'node:test';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-only-secret-for-isolated-chat-tests';
process.env.DATABASE_URL = 'postgresql://localhost/unused';
process.env.OPENAI_API_KEY = 'unused-test-key';
const { createApp } = await import('../src/app.js');
const { prisma } = await import('../src/lib/prisma.js');
const { signAuthToken, AUTH_COOKIE_NAME } = await import('../src/lib/authToken.js');
const { env } = await import('../src/config/env.js');

test('manager chat uses session authorization and returns only safe results', async (t) => {
  const app = createApp();
  const original = prisma.user.findUnique;
  t.after(() => { prisma.user.findUnique = original; });
  prisma.user.findUnique = async ({ where }) => ({
    id: where.id, role: where.id, isActive: true,
  });
  let status = 200;
  const provider = t.mock.method(globalThis, 'fetch', async () => Response.json(
    status === 200
      ? { object: 'response', status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'Hello' }] }] }
      : { error: { message: 'private upstream details' } },
    { status },
  ));
  function chat(role) {
    const post = request(app).post('/api/ai/chat');
    if (role) post.set('Cookie', AUTH_COOKIE_NAME + '=' + signAuthToken({ id: role }));
    return post;
  }
  const body = { message: 'Hi', history: [{ message: 'First', reply: 'Answer' }] };
  await chat().send(body).expect(401);
  await chat('STAFF').send(body).expect(403);
  for (const message of [undefined, ' ', 42, 'a'.repeat(2001)]) {
    await chat('MANAGER').send({ message }).expect(400);
  }
  assert.equal(provider.mock.callCount(), 0);
  await chat('MANAGER').send(body).expect(200, { reply: 'Hello' });
  const payload = JSON.parse(provider.mock.calls[0].arguments[1].body);
  assert.equal(payload.store, false);
  assert.deepEqual(payload.input, [
    { role: 'user', content: 'First' },
    { role: 'assistant', content: 'Answer' },
    { role: 'user', content: 'Hi' },
  ]);
  for (status of [429, 500]) {
    const res = await chat('MANAGER').send(body).expect(status === 429 ? 429 : 502);
    assert.doesNotMatch(res.text, /private upstream details/);
  }
  const key = env.OPENAI_API_KEY;
  t.after(() => { env.OPENAI_API_KEY = key; });
  env.OPENAI_API_KEY = '';
  await chat('MANAGER').send(body).expect(503);
  assert.equal(provider.mock.callCount(), 3);
});
