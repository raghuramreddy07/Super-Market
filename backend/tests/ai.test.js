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

function call(name, args = {}, id = name) {
  return { id, type: 'function', function: { name, arguments: JSON.stringify(args) } };
}

function chatHarness(t, batches) {
  const app = createApp();
  const requests = [];
  function stub(model, method, fn) {
    const original = model[method];
    t.after(() => { model[method] = original; });
    model[method] = fn;
  }
  stub(prisma.user, 'findUnique', async () => ({ id: 'manager', role: 'MANAGER', isActive: true }));
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    requests.push(JSON.parse(options.body));
    const calls = batches.shift();
    return Response.json({ choices: [calls
      ? { finish_reason: 'tool_calls', message: { tool_calls: calls } }
      : { finish_reason: 'stop', message: { content: 'Done' } }] });
  });
  function send() {
    return request(app).post('/api/ai/chat')
      .set('Authorization', 'Bearer ' + signAuthToken({ id: 'manager' }))
      .send({ message: 'Show reports' });
  }
  return { send, requests, stub };
}

test('invalid names, extra keys, bad dates and out-of-range values stop before execution', async (t) => {
  const invalid = [
    call('constructor'), call('getTodaysSales', { sql: 'invalid' }),
    call('getExpiringProducts', { days: -1 }), call('getExpiringProducts', { days: '7' }),
    call('getTopSellingProducts', { limit: 21 }),
    call('getTopSellingProducts', { period: 'lastDays' }),
    call('getTopSellingProducts', { period: 'range', from: '2025-02-30', to: '2025-03-01' }),
  ];
  const { send, requests, stub } = chatHarness(t, invalid.map((bad) => [call('getTodaysSales', {}, 'first'), bad]));
  const query = t.mock.fn();
  stub(prisma.sale, 'aggregate', query);
  for (const bad of invalid) {
    const res = await send().expect(200);
    assert.match(res.body.reply, /clarify/, bad.function.name);
  }
  assert.equal(query.mock.callCount(), 0);
  assert.equal(requests.length, invalid.length);
});

test('multiple calls, empty data and sanitized failures return matching tool IDs', async (t) => {
  const { send, requests, stub } = chatHarness(t, [
    [call('getTodaysSales'), call('getLowStockProducts')],
    [call('getExpiringProducts', { days: 7 })],
  ]);
  stub(prisma.sale, 'aggregate', async () => ({ _count: 0, _sum: { totalAmount: null } }));
  stub(prisma.product, 'findMany', async () => []);
  stub(prisma.purchaseItem, 'findMany', async () => { throw new Error('private database details'); });
  await send().expect(200, { reply: 'Done' });
  const results = requests.at(-1).messages.filter((m) => m.role === 'tool');
  assert.deepEqual(results.map((r) => r.tool_call_id), ['getTodaysSales', 'getLowStockProducts', 'getExpiringProducts']);
  assert.equal(JSON.parse(results[0].content).grossRevenue, '0.00');
  assert.deepEqual(JSON.parse(results[1].content).rows, []);
  assert.match(results[2].content, /unavailable/);
  assert.doesNotMatch(results[2].content, /private/);
});

test('outstanding totals group partial payments by supplier once', async (t) => {
  const { send, requests, stub } = chatHarness(t, [[call('getOutstandingPayments')]]);
  stub(prisma.purchase, 'findMany', async () => [
    { supplierId: 'a', supplier: { name: 'A' }, totalAmount: '10', payments: [{ amount: '2' }, { amount: '3' }] },
    { supplierId: 'a', supplier: { name: 'A' }, totalAmount: '5', payments: [] },
    { supplierId: 'b', supplier: { name: 'B' }, totalAmount: '9', payments: [] },
  ]);
  await send().expect(200);
  const data = JSON.parse(requests.at(-1).messages.at(-1).content);
  assert.equal(data.totalOutstanding, '19.00');
  assert.deepEqual(data.highest, { name: 'A', balance: '10.00' });
});

test('loop stops even if provider requests more calls after tools are disabled', async (t) => {
  const { send, requests, stub } = chatHarness(t, Array.from({ length: 6 }, () => [call('getLowStockProducts')]));
  const query = t.mock.fn(async () => []);
  stub(prisma.product, 'findMany', query);
  await send().expect(502);
  assert.equal(query.mock.callCount(), 5);
  assert.equal(requests.at(-1).tools, undefined);
});

test('Kolkata business day uses a half-open timestamp range and date-only expiry windows', async (t) => {
  const { send, stub, requests } = chatHarness(t, [[
    call('getTodaysSales'), call('getExpiringProducts', { period: 'tomorrow' }),
    call('getExpiringProducts', { period: 'expired' }, 'past'),
  ]]);
  const sales = t.mock.fn(async () => ({ _count: 0, _sum: { totalAmount: null } }));
  const expiry = t.mock.fn(async () => []);
  stub(prisma.sale, 'aggregate', sales);
  stub(prisma.purchaseItem, 'findMany', expiry);
  await send().expect(200);
  const results = requests.at(-1).messages.filter((m) => m.role === 'tool');
  const { date } = JSON.parse(results[0].content);
  const where = sales.mock.calls[0].arguments[0].where;
  assert.equal(where.status, 'COMPLETED');
  assert.equal(where.completedAt.gte.getTime(), Date.parse(date + 'T00:00:00+05:30'));
  assert.equal(where.completedAt.lt - where.completedAt.gte, 86400000);
  const [tomorrow, past] = expiry.mock.calls.map((c) => c.arguments[0].where);
  assert.equal(tomorrow.expiryDate.equals.getTime(), Date.parse(date) + 86400000);
  assert.equal(past.expiryDate.lt.getTime(), Date.parse(date));
  assert.equal(past.purchase.status, 'RECEIVED');
  assert.equal(past.remainingQty.gt, 0);
});
