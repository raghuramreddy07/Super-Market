import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';
import { UserRole } from '@prisma/client';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { runExpiryCheck } from '../src/jobs/expiryJob.js';
import { prisma } from '../src/lib/prisma.js';
import { authHeaderFor, createTestUser, resetTestDatabase } from './testDb.js';

const app = createApp();

async function seedBase(managerAuth) {
  const cat = await request(app)
    .post('/api/categories')
    .set('Authorization', managerAuth)
    .send({ name: 'Dairy' });
  const sup = await request(app)
    .post('/api/suppliers')
    .set('Authorization', managerAuth)
    .send({ name: 'Fresh Farm Supplies' });
  const prod = await request(app)
    .post('/api/products')
    .set('Authorization', managerAuth)
    .send({
      categoryId: cat.body.category.id,
      name: 'Greek Yogurt 500g',
      barcode: '8901234567890',
      costPrice: '3.00',
      sellingPrice: '5.00',
      reorderLevel: '2',
    });
  assert.equal(prod.status, 201);
  return {
    categoryId: cat.body.category.id,
    supplierId: sup.body.supplier.id,
    productId: prod.body.product.id,
  };
}

describe('New Features Integration Tests (run against dedicated _test DB after migrations)', () => {
  beforeEach(async () => {
    await resetTestDatabase();
  });

  const now = new Date('2030-01-10T12:00:00Z');

  async function inventory() {
    const auth = authHeaderFor(await createTestUser());
    const { supplierId, productId } = await seedBase(auth);
    async function receive(quantity, expiryDate = '2030-01-09') {
      const result = await request(app).post('/api/purchases').set('Authorization', auth).send({
        supplierId, items: [{ productId, quantity, unitCost: '3.00', expiryDate }],
      }).expect(201);
      const purchaseId = result.body.purchase.id;
      await request(app).post(`/api/purchases/${purchaseId}/receive`).set('Authorization', auth).expect(200);
      return prisma.purchaseItem.findFirstOrThrow({ where: { purchaseId } });
    }
    function sell(quantity) {
      return request(app).post('/api/sales').set('Authorization', auth).send({
        checkoutId: crypto.randomUUID(), customerName: 'Asha', customerPhone: '9876543210',
        paymentMethod: 'CASH', items: [{ productId, quantity }],
      });
    }
    async function stock() {
      return (await prisma.product.findUniqueOrThrow({ where: { id: productId } })).currentStock.toString();
    }
    return { receive, sell, stock, auth };
  }

  it('expires only the FEFO balance and survives retries, concurrent workers and restart', async () => {
    const { receive, sell, stock, auth } = await inventory();
    const first = await receive('100');
    await receive('5', '2030-01-10');
    await receive('7', '2030-04-01');
    const sale = await sell('60').expect(201);
    const runs = await Promise.all([runExpiryCheck({ now }), runExpiryCheck({ now })]);
    assert.equal(runs.filter((r) => r.batchesExpired === 1).length, 1);
    const restarted = await import('../src/jobs/expiryJob.js?restart');
    assert.equal((await restarted.runExpiryCheck({ now, reason: 'startup-catchup' })).skipped, true);
    assert.equal((await runExpiryCheck({ now, force: true })).batchesExpired, 0);
    assert.equal(await stock(), '12');
    const [adj] = await prisma.stockAdjustment.findMany();
    assert.equal(adj.expiredBatchId, first.id);
    assert.equal(adj.quantityDelta.toString(), '-40');
    assert.equal(adj.stockBefore.toString(), '52');
    assert.equal(adj.stockAfter.toString(), '12');
    const alerts = await prisma.notification.findMany({ where: { purchaseItemId: first.id } });
    assert.equal(alerts.length, 1);
    assert.match(alerts[0].message, /40 .*purchase .*2030-01-09/);
    await request(app).post(`/api/sales/${sale.body.sale.id}/void`).set('Authorization', auth)
      .send({ reason: 'Wrong bill' }).expect(200);
    assert.equal(await stock(), '12');
    assert.equal(await prisma.stockAdjustment.count({ where: { expiredBatchId: first.id } }), 1);
    assert.equal((await runExpiryCheck({ now, force: true })).batchesExpired, 0);
  });

  it('skips a fully sold batch with no stock', async () => {
    const { receive, sell, stock } = await inventory();
    await receive('5');
    await sell('5').expect(201);
    assert.equal((await runExpiryCheck({ now })).batchesExpired, 0);
    assert.equal(await stock(), '0');
    assert.equal(await prisma.stockAdjustment.count(), 0);
    assert.equal(await prisma.notification.count(), 0);
  });

  it('removes a good return to a batch that was fully sold at midnight', async () => {
    const { receive, sell, stock, auth } = await inventory();
    const batch = await receive('5', '2020-01-01');
    const { body: { sale } } = await sell('5').expect(201);
    assert.equal((await runExpiryCheck()).batchesExpired, 0);
    await request(app).post('/api/sales-returns').set('Authorization', auth).send({
      saleId: sale.id, refundMethod: 'CASH',
      items: [{ saleItemId: sale.items[0].id, quantity: '2', condition: 'GOOD', reason: 'Unopened' }],
    }).expect(201);
    assert.equal(await stock(), '0');
    const adj = await prisma.stockAdjustment.findUniqueOrThrow({ where: { expiredBatchId: batch.id } });
    assert.equal(adj.quantityDelta.toString(), '-2');
    const check = await request(app).post('/api/expiry/check').set('Authorization', auth).expect(200);
    assert.equal(check.body.result.batchesExpired, 0);
    assert.equal(await prisma.stockAdjustment.count(), 1);
  });

  it('serializes checkout and expiry without double deduction', async () => {
    const { receive, sell, stock } = await inventory();
    await receive('10');
    const [sale, result] = await Promise.all([sell('3'), runExpiryCheck({ now })]);
    assert.ok([201, 409].includes(sale.status), sale.text);
    assert.equal(result.batchesExpired, 1);
    const adj = await prisma.stockAdjustment.findFirstOrThrow();
    assert.equal(adj.quantityDelta.toString(), sale.status === 201 ? '-7' : '-10');
    assert.equal(await stock(), '0');
  });

  it('rolls back all writes on notification failure and can retry', async () => {
    const { receive, stock } = await inventory();
    const batch = await receive('9');
    const duplicate = await prisma.notification.create({ data: {
      purchaseItemId: batch.id, milestoneKey: 'WRITTEN_OFF:2030-01-09', title: 'Conflict', message: 'Test',
    } });
    assert.equal((await runExpiryCheck({ now })).failed, true);
    assert.equal(await stock(), '9');
    assert.equal((await prisma.purchaseItem.findUnique({ where: { id: batch.id } })).remainingQty.toString(), '9');
    assert.equal(await prisma.stockAdjustment.count(), 0);
    assert.equal(await prisma.jobExecution.count(), 0);
    await prisma.notification.delete({ where: { id: duplicate.id } });
    assert.equal((await runExpiryCheck({ now })).batchesExpired, 1);
    assert.equal(await stock(), '0');
  });

  after(async () => {
    await prisma.$disconnect();
  });

  it('enforces unique barcodes and supports exact barcode lookup', async () => {
    const manager = await createTestUser({ role: UserRole.MANAGER });
    const auth = authHeaderFor(manager);
    const { categoryId } = await seedBase(auth);

    const dup = await request(app)
      .post('/api/products')
      .set('Authorization', auth)
      .send({
        categoryId,
        name: 'Duplicate Barcode Item',
        barcode: '8901234567890',
        sellingPrice: '4.00',
      });
    assert.equal(dup.status, 409);

    const found = await request(app)
      .get('/api/products/barcode/8901234567890')
      .set('Authorization', auth);
    assert.equal(found.status, 200);
    assert.equal(found.body.product.name, 'Greek Yogurt 500g');

    const missing = await request(app)
      .get('/api/products/barcode/0000000000000')
      .set('Authorization', auth);
    assert.equal(missing.status, 404);
  });

  it('tracks purchase date, expiry batches via FEFO, and deduplicates expiry notifications', async () => {
    const manager = await createTestUser({ role: UserRole.MANAGER });
    const staff = await createTestUser({ email: 'staff@test.local', fullName: 'Staff', role: UserRole.STAFF });
    const mgrAuth = authHeaderFor(manager);
    const staffAuth = authHeaderFor(staff);
    const { supplierId, productId } = await seedBase(mgrAuth);

    const poEarly = await request(app)
      .post('/api/purchases')
      .set('Authorization', mgrAuth)
      .send({
        supplierId,
        purchaseDate: '2026-12-10',
        items: [{ productId, quantity: '4', unitCost: '3.00', expiryDate: '2026-12-23' }],
      });
    assert.equal(poEarly.status, 201);
    assert.equal(poEarly.body.purchase.purchaseDate, '2026-12-10');
    await request(app).post(`/api/purchases/${poEarly.body.purchase.id}/receive`).set('Authorization', mgrAuth).expect(200);

    const poLater = await request(app)
      .post('/api/purchases')
      .set('Authorization', mgrAuth)
      .send({
        supplierId,
        purchaseDate: '2026-12-15',
        items: [{ productId, quantity: '6', unitCost: '3.00', expiryDate: '2027-02-20' }],
      });
    await request(app).post(`/api/purchases/${poLater.body.purchase.id}/receive`).set('Authorization', mgrAuth).expect(200);

    // Sell 3 units -> FEFO should deduct from poEarly (4 -> 1 remaining), poLater stays 6
    await request(app)
      .post('/api/sales')
      .set('Authorization', staffAuth)
      .send({
        checkoutId: crypto.randomUUID(),
        customerName: 'Asha',
        customerPhone: '9876543210',
        paymentMethod: 'CASH',
        items: [{ productId, quantity: '3' }],
      })
      .expect(201);

    const expiryRes = await request(app).get('/api/expiry').set('Authorization', mgrAuth).expect(200);
    assert.equal(expiryRes.body.items.length, 2);
    const earlyBatch = expiryRes.body.items.find((i) => i.purchaseId === poEarly.body.purchase.id);
    const laterBatch = expiryRes.body.items.find((i) => i.purchaseId === poLater.body.purchase.id);
    assert.equal(earlyBatch.remainingQty, '1.000');
    assert.equal(earlyBatch.purchaseDate, '2026-12-10');
    assert.equal(laterBatch.remainingQty, '6.000');

    // Notification job creates alert once and deduplicates repeat runs
    const run1 = await runExpiryCheck({ force: false, now: new Date('2026-12-20T03:00:00Z') });
    assert.equal(run1.skipped, false);
    assert.equal(run1.alertsCreated, 1);

    const run2 = await runExpiryCheck({ force: true, now: new Date('2026-12-20T04:00:00Z') });
    assert.equal(run2.alertsCreated, 0);

    // Staff cannot access notifications
    await request(app).get('/api/notifications').set('Authorization', staffAuth).expect(403);

    const notifRes = await request(app).get('/api/notifications').set('Authorization', mgrAuth).expect(200);
    assert.equal(notifRes.body.unreadCount, 1);
    const notifId = notifRes.body.notifications[0].id;
    await request(app).patch(`/api/notifications/${notifId}/read`).set('Authorization', mgrAuth).expect(200);
    const countAfter = await request(app).get('/api/notifications/unread-count').set('Authorization', mgrAuth).expect(200);
    assert.equal(countAfter.body.unreadCount, 0);
  });

  it('handles partial returns, multiple returns, damaged vs good condition, and original price refunds', async () => {
    const manager = await createTestUser({ role: UserRole.MANAGER });
    const mgrAuth = authHeaderFor(manager);
    const { supplierId, productId } = await seedBase(mgrAuth);

    const po = await request(app)
      .post('/api/purchases')
      .set('Authorization', mgrAuth)
      .send({
        supplierId,
        purchaseDate: '2026-12-18',
        items: [{ productId, quantity: '10', unitCost: '3.00' }],
      });
    await request(app).post(`/api/purchases/${po.body.purchase.id}/receive`).set('Authorization', mgrAuth).expect(200);

    const saleRes = await request(app)
      .post('/api/sales')
      .set('Authorization', mgrAuth)
      .send({
        checkoutId: crypto.randomUUID(),
        customerName: 'Rohan',
        customerPhone: '9876543210',
        paymentMethod: 'CARD',
        items: [{ productId, quantity: '5' }],
      })
      .expect(201);
    const sale = saleRes.body.sale;
    const saleItemId = sale.items[0].id;

    // Raise product selling price AFTER sale -> refund MUST still use original 5.00
    await request(app).patch(`/api/products/${productId}`).set('Authorization', mgrAuth).send({ sellingPrice: '9.00' }).expect(200);

    // First partial return: 2 units GOOD -> stock 5 -> 7, refund = 10.00
    const ret1 = await request(app)
      .post('/api/sales-returns')
      .set('Authorization', mgrAuth)
      .send({
        saleId: sale.id,
        refundMethod: 'CASH',
        items: [{ saleItemId, quantity: '2', condition: 'GOOD', reason: 'Unopened' }],
      })
      .expect(201);
    assert.equal(ret1.body.salesReturn.totalRefundAmount, '10.00');
    assert.equal((await prisma.product.findUnique({ where: { id: productId } })).currentStock.toString(), '7');

    // Second partial return: 2 units DAMAGED -> stock stays 7 (no double deduction!), DAMAGED adjustment logged
    const ret2 = await request(app)
      .post('/api/sales-returns')
      .set('Authorization', mgrAuth)
      .send({
        saleId: sale.id,
        refundMethod: 'CARD',
        items: [{ saleItemId, quantity: '2', condition: 'DAMAGED', reason: 'Cracked seal' }],
      })
      .expect(201);
    assert.equal(ret2.body.salesReturn.totalRefundAmount, '10.00');
    assert.equal((await prisma.product.findUnique({ where: { id: productId } })).currentStock.toString(), '7');
    assert.equal(ret2.body.salesReturn.stockAdjustments.length, 1);
    assert.equal(ret2.body.salesReturn.stockAdjustments[0].reason, 'DAMAGED');
    assert.equal(ret2.body.salesReturn.stockAdjustments[0].quantityDelta, '0.000');

    // Cannot over-return remaining 1 unit with qty 2
    await request(app)
      .post('/api/sales-returns')
      .set('Authorization', mgrAuth)
      .send({
        saleId: sale.id,
        refundMethod: 'CASH',
        items: [{ saleItemId, quantity: '2', condition: 'GOOD' }],
      })
      .expect(409);

    // Cannot void a sale that already has returns
    await request(app)
      .post(`/api/sales/${sale.id}/void`)
      .set('Authorization', mgrAuth)
      .send({ reason: 'Try voiding after return' })
      .expect(409);
  });

  it('tracks multiple supplier payments, prevents overpayment, and enforces MANAGER RBAC', async () => {
    const manager = await createTestUser({ role: UserRole.MANAGER });
    const staff = await createTestUser({ email: 'staff@test.local', fullName: 'Staff', role: UserRole.STAFF });
    const mgrAuth = authHeaderFor(manager);
    const staffAuth = authHeaderFor(staff);
    const { supplierId, productId } = await seedBase(mgrAuth);

    const po = await request(app)
      .post('/api/purchases')
      .set('Authorization', mgrAuth)
      .send({
        supplierId,
        purchaseDate: '2026-12-19',
        items: [{ productId, quantity: '10', unitCost: '100.00' }],
      })
      .expect(201);
    const purchaseId = po.body.purchase.id;

    // Staff forbidden from supplier payments
    await request(app).get('/api/supplier-payments/outstanding').set('Authorization', staffAuth).expect(403);

    const initial = await request(app).get('/api/supplier-payments/outstanding').set('Authorization', mgrAuth).expect(200);
    assert.equal(initial.body.summary.totalPurchaseAmount, '1000.00');
    assert.equal(initial.body.summary.totalOutstandingAmount, '1000.00');
    assert.equal(initial.body.purchases[0].paymentStatus, 'UNPAID');

    // First partial payment: 400
    await request(app)
      .post('/api/supplier-payments')
      .set('Authorization', mgrAuth)
      .send({ purchaseId, amount: '400.00', paymentDate: '2026-12-20', paymentMethod: 'MOBILE', referenceNumber: 'UTR-1' })
      .expect(201);

    // Overpayment rejected
    await request(app)
      .post('/api/supplier-payments')
      .set('Authorization', mgrAuth)
      .send({ purchaseId, amount: '700.00', paymentDate: '2026-12-20', paymentMethod: 'CASH' })
      .expect(409);

    const mid = await request(app).get(`/api/supplier-payments/purchase/${purchaseId}`).set('Authorization', mgrAuth).expect(200);
    assert.equal(mid.body.purchase.paidAmount, '400.00');
    assert.equal(mid.body.purchase.balanceAmount, '600.00');
    assert.equal(mid.body.purchase.paymentStatus, 'PARTIALLY_PAID');

    // Final payment: 600
    await request(app)
      .post('/api/supplier-payments')
      .set('Authorization', mgrAuth)
      .send({ purchaseId, amount: '600.00', paymentDate: '2026-12-21', paymentMethod: 'CARD' })
      .expect(201);

    const done = await request(app).get('/api/supplier-payments/outstanding').set('Authorization', mgrAuth).expect(200);
    assert.equal(done.body.summary.totalPaidAmount, '1000.00');
    assert.equal(done.body.summary.totalOutstandingAmount, '0.00');
    assert.equal(done.body.summary.pendingPurchaseOrdersCount, 0);
    assert.equal(done.body.purchases[0].paymentStatus, 'FULLY_PAID');
    assert.equal(done.body.purchases[0].payments.length, 2);
  });
});
