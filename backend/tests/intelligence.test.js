import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { after, beforeEach, test } from 'node:test';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { startForecast, catchUp } from '../src/jobs/forecastJob.js';
import { todayDateString } from '../src/lib/date.js';
import { prisma } from '../src/lib/prisma.js';
import { authHeaderFor, createTestUser, resetTestDatabase } from './testDb.js';

const app = createApp();
const base = '/api/intelligence';
const day = todayDateString();
const midnight = new Date(day + 'T00:00:00+05:30');
const ago = days => new Date(+midnight - days * 86400000);
beforeEach(resetTestDatabase);
after(() => prisma.$disconnect());

async function catalog() {
  const user = await createTestUser();
  const audit = { createdById: user.id, updatedById: user.id };
  const category = await prisma.category.create({ data: { name: 'Food' } });
  const create = (sku, days, stock) => prisma.product.create({ data: {
    ...audit, name: sku, sku, categoryId: category.id, sellingPrice: 10, currentStock: stock,
    reorderLevel: 2, createdAt: ago(days),
  } });
  const product = await create('Rice', 120, 10);
  await create('New', 5, 0);
  await create('Quiet', 90, 3);
  return { user, product };
}

test('net IST demand, draft and expired supply, no writes to inventory, failure fallback', async () => {
  const { user, product } = await catalog();
  const auth = authHeaderFor(user);
  const productId = product.id;
  const supplier = await prisma.supplier.create({ data: { name: 'Wholesale' } });
  for (const [status, quantity, expiryDate] of [
    ['RECEIVED', 4, ago(1)], ['RECEIVED', 6, ago(-1)], ['DRAFT', 3, null], ['CANCELLED', 80, null],
  ]) {
    await prisma.purchase.create({ data: {
      purchaseNumber: crypto.randomUUID(), supplierId: supplier.id, createdById: user.id,
      status, subtotalAmount: quantity, totalAmount: quantity,
      ...(status === 'RECEIVED' && { receivedAt: ago(10), receivedById: user.id }),
      ...(status === 'CANCELLED' && { cancelledAt: ago(2), cancelledById: user.id }),
      items: { create: { productId, quantity, remainingQty: status === 'RECEIVED' ? quantity : null,
        expiryDate, unitCost: 1, lineTotal: quantity } },
    } });
  }
  const sales = Array.from({ length: 92 }, (_, i) => ({
    id: crypto.randomUUID(), saleNumber: String(i), completedAt: ago(i),
    cashierId: user.id, paymentMethod: 'CASH', subtotalAmount: 40, totalAmount: 40,
  }));
  await prisma.sale.createMany({ data: sales });
  await prisma.sale.update({ where: { id: sales[2].id }, data: {
    status: 'VOIDED', voidedAt: ago(1), voidedById: user.id, voidReason: 'Test void',
  } });
  const items = sales.map(({ id }, i) => ({
    id: crypto.randomUUID(), saleId: id, productId, unitCostSnapshot: 1, unitPrice: 10,
    quantity: [0, 91].includes(i) ? 100 : 4, lineTotal: [0, 91].includes(i) ? 1000 : 40,
  }));
  await prisma.saleItem.createMany({ data: items });
  for (const condition of ['GOOD', 'DAMAGED']) {
    await prisma.salesReturn.create({ data: {
      saleId: sales[1].id, returnNumber: condition, totalRefundAmount: 10, refundMethod: 'CASH',
      processedById: user.id, items: { create: { saleItemId: items[1].id, productId, quantity: 1,
        condition, unitPrice: 10, refundAmount: 10 } },
    } });
  }
  await Promise.all([catchUp(), catchUp()]);
  await catchUp();
  assert.equal(await prisma.forecastRun.count(), 1);
  const get = path => request(app).get(base + path).set('Authorization', auth).expect(200);
  const { run, results } = (await get('/latest')).body;
  assert.equal(results.length, 3);
  const rice = results.find(r => r.productId === productId);
  const replay = JSON.parse(execFileSync(env.FORECAST_PYTHON, [
    '-I', fileURLToPath(new URL('../ml/forecast.py', import.meta.url)), '--replay',
  ], { input: JSON.stringify(rice.forecast), encoding: 'utf8' }));
  assert.deepEqual(replay.slice(0, 7), rice.forecast.dailyPredictions.map(d => d.quantity));
  // The only transaction two days ago was voided, leaving no store observation.
  assert.equal(rice.forecast.days, 89);
  assert.equal(rice.forecast.sellingDays, 89);
  assert.equal(rice.forecast.next7Days, 27.846);
  assert.equal(rice.forecast.dailyPredictions[0].date, day);
  assert.equal(rice.recommendation.sellable, 6);
  assert.equal(rice.recommendation.incoming, 3);
  assert.equal(rice.recommendation.suggested, 21);
  assert.equal(results.find(r => r.product.sku === 'New').forecast.status, 'no_sales');
  assert.equal(results.find(r => r.product.sku === 'Quiet').forecast.status, 'no_sales');
  assert.equal((await get('/recommendations')).body.results.length, 1);
  assert.equal((await get('/forecasts')).body.results.length, 3);
  assert.equal(await prisma.purchase.count(), 4);
  assert.equal(+(await prisma.product.findUnique({ where: { id: productId } })).currentStock, 10);
  const python = env.FORECAST_PYTHON;
  try {
    env.FORECAST_PYTHON = '/missing/python';
    await (await startForecast('manual', new Date(Date.now() + 61000))).done;
  } finally {
    env.FORECAST_PYTHON = python;
  }
  const info = (await get('/status')).body;
  assert.equal(info.history[0].status, 'FAILED');
  assert.equal(info.lastSuccess.id, run.id);
  assert.equal((await get('/latest')).body.run.id, run.id);
  assert.equal(await prisma.inventoryForecast.count(), 3);
});

test('staff forbidden, interrupted worker reclaimed, concurrent refresh deduplicated', async () => {
  const { user } = await catalog();
  const staff = authHeaderFor(await createTestUser({ role: 'STAFF', email: 'staff@test.local' }));
  for (const path of ['/latest', '/forecasts', '/recommendations', '/status']) {
    await request(app).get(base + path).set('Authorization', staff).expect(403);
  }
  await request(app).post(base + '/refresh').set('Authorization', staff).expect(403);
  await prisma.forecastRun.create({ data: { day: new Date(day), trigger: 'scheduled', startedAt: ago(1) } });
  const refresh = () => request(app).post(base + '/refresh').set('Authorization', authHeaderFor(user));
  const responses = await Promise.all([refresh(), refresh()]);
  assert.deepEqual(responses.map(r => r.status).sort(), [202, 409]);
  const id = responses.find(r => r.status === 202).body.run.id;
  for (let i = 0; i < 100; i++) {
    if ((await prisma.forecastRun.findUnique({ where: { id } })).status !== 'RUNNING') break;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  await catchUp();
  assert.equal(await prisma.forecastRun.count({ where: { status: 'FAILED' } }), 1);
  assert.equal(await prisma.forecastRun.count({ where: { status: 'SUCCEEDED' } }), 1);
  assert.equal(await prisma.inventoryForecast.count(), 3);
});

test('unbatched fractional inventory uses zero incoming and never suggests a negative order', async () => {
  const { user, product } = await catalog();
  await prisma.product.update({ where: { id: product.id }, data: { allowFractionalQty: true } });
  const sales = Array.from({ length: 90 }, (_, i) => ({
    id: crypto.randomUUID(), saleNumber: String(i), completedAt: ago(i + 1),
    cashierId: user.id, paymentMethod: 'CASH', subtotalAmount: 12.5, totalAmount: 12.5,
  }));
  await prisma.sale.createMany({ data: sales });
  await prisma.saleItem.createMany({ data: sales.map(({ id }) => ({
    saleId: id, productId: product.id, unitCostSnapshot: 1, unitPrice: 10, quantity: 1.25, lineTotal: 12.5,
  })) });
  const read = run => prisma.inventoryForecast.findFirstOrThrow({
    where: { runId: run.id, productId: product.id },
  });
  const first = await startForecast();
  await first.done;
  const { recommendation } = await read(first.run);
  assert.equal(recommendation.incoming, 0);
  assert.equal(recommendation.suggested, 0.75);
  await prisma.product.update({ where: { id: product.id }, data: { currentStock: 20 } });
  const second = await startForecast('manual', new Date(Date.now() + 61000));
  await second.done;
  assert.equal((await read(second.run)).recommendation.suggested, 0);
  assert.equal((await read(first.run)).recommendation.suggested, 0.75);
  assert.equal(await prisma.purchase.count(), 0);
});

test('short histories persist estimates, respect observed zeros and distinguish missing days', async () => {
  const { user, product } = await catalog();
  const fresh = await prisma.product.findUniqueOrThrow({ where: { sku: 'New' } });
  const quiet = await prisma.product.findUniqueOrThrow({ where: { sku: 'Quiet' } });
  await prisma.product.update({ where: { id: quiet.id }, data: { createdAt: midnight } });
  const sales = [1, 6, 9].map(i => ({
    id: crypto.randomUUID(), saleNumber: String(i), completedAt: ago(i),
    cashierId: user.id, paymentMethod: 'CASH', subtotalAmount: 100, totalAmount: 100,
  }));
  await prisma.sale.createMany({ data: sales });
  await prisma.saleItem.createMany({ data: sales.map(({ id }, i) => ({
    saleId: id, productId: i ? product.id : fresh.id, unitCostSnapshot: 1,
    unitPrice: 10, quantity: 10, lineTotal: 100,
  })) });
  await catchUp();
  const response = await request(app).get(base + '/latest').set('Authorization', authHeaderFor(user)).expect(200);
  const byId = id => response.body.results.find(row => row.productId === id);
  const { forecast, recommendation } = byId(fresh.id);
  assert.equal(forecast.stage, 'preliminary');
  assert.equal(forecast.days, 1);
  assert.equal(forecast.next7Days, 70);
  assert.equal(forecast.next30Days, 300);
  assert.equal(forecast.validation, null);
  assert.equal(recommendation.suggested, 72);
  assert.match(recommendation.reason, /Preliminary estimate/);
  const rice = byId(product.id);
  assert.equal(rice.forecast.days, 3);
  assert.equal(rice.forecast.sellingDays, 2);
  assert.equal(rice.forecast.next30Days, 200);
  assert.equal(rice.recommendation.suggested, 39);
  assert.equal(byId(quiet.id).forecast.status, 'insufficient');
  assert.equal(byId(quiet.id).recommendation.suggested, null);
  assert.equal(await prisma.purchase.count(), 0);
});
