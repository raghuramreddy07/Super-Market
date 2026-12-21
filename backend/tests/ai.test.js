import assert from 'node:assert/strict';
import test from 'node:test';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-only-secret-for-isolated-chat-tests';
process.env.DATABASE_URL = 'postgresql://localhost/unused';
process.env.GROQ_API_KEY = 'unused-test-key';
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
      ? { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'Hello' } }] }
      : { error: { code: status === 404 ? 'model_not_found' : undefined, message: 'private upstream details' } },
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
  const [url, options] = provider.mock.calls[0].arguments;
  assert.equal(String(url), 'https://api.groq.com/openai/v1/chat/completions');
  assert.equal(new Headers(options.headers).get('authorization'), 'Bearer unused-test-key');
  const payload = JSON.parse(options.body);
  assert.equal(payload.model, 'openai/gpt-oss-20b');
  assert.equal(payload.messages[0].role, 'system');
  assert.deepEqual(payload.messages.slice(1), [
    { role: 'user', content: 'First' },
    { role: 'assistant', content: 'Answer' },
    { role: 'user', content: 'Hi' },
  ]);
  status = 404;
  const unavailable = await chat('MANAGER').send(body).expect(503);
  assert.equal(unavailable.body.error.code, 'AI_MODEL_UNAVAILABLE');
  status = 401;
  await chat('MANAGER').send(body).expect(503);
  for (status of [429, 500]) {
    const res = await chat('MANAGER').send(body).expect(status === 429 ? 429 : 502);
    assert.doesNotMatch(res.text, /private upstream details/);
  }
  const key = env.GROQ_API_KEY;
  t.after(() => { env.GROQ_API_KEY = key; });
  env.GROQ_API_KEY = '';
  await chat('MANAGER').send(body).expect(503);
  assert.equal(provider.mock.callCount(), 5);
});
