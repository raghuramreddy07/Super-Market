import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';
import { UserRole } from '@prisma/client';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { authHeaderFor, createTestUser, resetTestDatabase } from './testDb.js';

const app = createApp();

async function seedCatalog(managerAuth) {
  const cat = await request(app)
    .post('/api/categories')
    .set('Authorization', managerAuth)
    .send({ name: 'Pantry' });
  const sup = await request(app)
    .post('/api/suppliers')
    .set('Authorization', managerAuth)
    .send({ name: 'Metro Supply', phone: '080-23456789' });
  assert.equal(sup.status, 201);
  assert.equal(sup.body.supplier.phone, '080-23456789');
  assert.ok(!('contactName' in sup.body.supplier));
  const prodA = await request(app)
    .post('/api/products')
    .set('Authorization', managerAuth)
    .send({
      categoryId: cat.body.category.id,
      name: 'Olive Oil 500ml',
      costPrice: '4.00',
      sellingPrice: '7.50',
      reorderLevel: '3',
    });
  const prodB = await request(app)
    .post('/api/products')
    .set('Authorization', managerAuth)
    .send({
      categoryId: cat.body.category.id,
      name: 'Basmati Rice 1kg',
      unitOfMeasure: 'kg',
      allowFractionalQty: true,
      costPrice: '1.50',
      sellingPrice: '3.00',
      reorderLevel: '2.500',
    });

  return {
    supplierId: sup.body.supplier.id,
    prodAId: prodA.body.product.id,
    prodBId: prodB.body.product.id,
  };
}

describe('Stage 4: Transactional Purchases, Sales & Stock Adjustments', () => {
  beforeEach(async () => {
    await resetTestDatabase();
  });

  after(async () => {
    await prisma.$disconnect();
  });

  it('resolves concurrent mobile registrations and rolls back failed checkouts', async () => {
    const auth = authHeaderFor(await createTestUser());
    const { prodAId } = await seedCatalog(auth);
    await prisma.product.update({ where: { id: prodAId }, data: { currentStock: 3 } });
    const checkout = (customerPhone, customerName = 'Jane') => request(app)
      .post('/api/sales').set('Authorization', auth)
      .send({ customerPhone, customerName, checkoutId: crypto.randomUUID(), paymentMethod: 'CASH',
        items: [{ productId: prodAId, quantity: '1' }] });

    await checkout('123').expect(400);
    await checkout(undefined).expect(400);
    await checkout('9876543210', ' ').expect(400);
    await Promise.all([
      checkout('9876543210').expect(201),
      checkout('+91 98765-43210').expect(201),
    ]);
    await checkout('9876543210', 'Different').expect(201);
    await checkout('8765432109').expect(409);
    const customers = await prisma.customer.findMany();
    assert.equal(customers.length, 1);
    const [customer] = customers;
    assert.equal(customer.phone, '+919876543210');
    assert.equal(customer.fullName, 'Jane');
    const sales = await prisma.sale.findMany();
    assert.equal(sales.length, 3);
    assert.ok(sales.every((sale) => sale.customerId === customer.id));
    await prisma.customer.update({ where: { id: customer.id }, data: { isActive: false } });
    await checkout('9876543210').expect(400);
  });

  it('increases stock and costPrice only on purchase receive, and keeps received purchases immutable', async () => {
    const manager = await createTestUser({ email: 'manager@test.local', role: UserRole.MANAGER });
    const auth = authHeaderFor(manager);
    const { supplierId, prodAId } = await seedCatalog(auth);

    const draft = await request(app)
      .post('/api/purchases')
      .set('Authorization', auth)
      .send({
        supplierId,
        items: [{ productId: prodAId, quantity: '10', unitCost: '4.50' }],
      });
    assert.equal(draft.status, 201);
    assert.equal(draft.body.purchase.status, 'DRAFT');
    assert.equal(draft.body.purchase.totalAmount, '45.00');

    const beforeReceive = await request(app).get(`/api/products/${prodAId}`).set('Authorization', auth);
    assert.equal(beforeReceive.body.product.currentStock, '0.000');

    const receive = await request(app)
      .post(`/api/purchases/${draft.body.purchase.id}/receive`)
      .set('Authorization', auth);
    assert.equal(receive.status, 200);
    assert.equal(receive.body.purchase.status, 'RECEIVED');

    const afterReceive = await request(app).get(`/api/products/${prodAId}`).set('Authorization', auth);
    assert.equal(afterReceive.body.product.currentStock, '10.000');
    assert.equal(afterReceive.body.product.costPrice, '4.50');

    const receiveAgain = await request(app)
      .post(`/api/purchases/${draft.body.purchase.id}/receive`)
      .set('Authorization', auth);
    assert.equal(receiveAgain.status, 409);

    const editAfter = await request(app)
      .patch(`/api/purchases/${draft.body.purchase.id}`)
      .set('Authorization', auth)
      .send({ notes: 'tamper' });
    assert.equal(editAfter.status, 409);
  });

  it('preserves historical sale item prices after product price updates and enforces MANAGER void/discounts', async () => {
    const manager = await createTestUser({ email: 'manager@test.local', role: UserRole.MANAGER });
    const staff = await createTestUser({ fullName: 'Staff', email: 'staff@test.local', role: UserRole.STAFF });

    const managerAuth = authHeaderFor(manager);
    const staffAuth = authHeaderFor(staff);
    const { supplierId, prodAId, prodBId } = await seedCatalog(managerAuth);

    const po = await request(app)
      .post('/api/purchases')
      .set('Authorization', managerAuth)
      .send({
        supplierId,
        items: [
          { productId: prodAId, quantity: '5', unitCost: '4.00' },
          { productId: prodBId, quantity: '10.500', unitCost: '1.50' },
        ],
      });
    await request(app).post(`/api/purchases/${po.body.purchase.id}/receive`).set('Authorization', managerAuth);

    // Staff cannot apply discounts
    const discountForbidden = await request(app)
      .post('/api/sales')
      .set('Authorization', staffAuth)
      .send({
        customerName: 'Jane',
        customerPhone: '9876543210',
        checkoutId: crypto.randomUUID(), paymentMethod: 'CASH',
        discountAmount: '1.00',
        items: [{ productId: prodAId, quantity: '1' }],
      });
    assert.equal(discountForbidden.status, 403);

    // Customer sale with fractional quantity on prodB
    const saleRes = await request(app)
      .post('/api/sales')
      .set('Authorization', staffAuth)
      .send({
        customerName: 'Jane',
        customerPhone: '9876543210',
        checkoutId: crypto.randomUUID(), paymentMethod: 'CARD',
        items: [
          { productId: prodAId, quantity: '2' },
          { productId: prodBId, quantity: '1.500' },
        ],
      });
    assert.equal(saleRes.status, 201);
    assert.ok(saleRes.body.sale.customerId);
    assert.equal(saleRes.body.sale.totalAmount, '19.50');

    // Change product A selling price -> historical sale must stay 7.50 / 19.50
    await request(app)
      .patch(`/api/products/${prodAId}`)
      .set('Authorization', managerAuth)
      .send({ sellingPrice: '12.00' });

    const fetchedSale = await request(app)
      .get(`/api/sales/${saleRes.body.sale.id}`)
      .set('Authorization', managerAuth);
    assert.equal(fetchedSale.body.sale.totalAmount, '19.50');
    assert.equal(fetchedSale.body.sale.items[0].unitPrice, '7.50');
    assert.equal(fetchedSale.body.sale.items[0].unitCostSnapshot, '4.00');

    // Staff cannot void sale
    const staffVoid = await request(app)
      .post(`/api/sales/${saleRes.body.sale.id}/void`)
      .set('Authorization', staffAuth)
      .send({ reason: 'Test' });
    assert.equal(staffVoid.status, 403);

    // Manager voids sale -> restores stock
    const voidRes = await request(app)
      .post(`/api/sales/${saleRes.body.sale.id}/void`)
      .set('Authorization', managerAuth)
      .send({ reason: 'Customer returned unopened items' });
    assert.equal(voidRes.status, 200);
    assert.equal(voidRes.body.sale.status, 'VOIDED');

    const prodAAfterVoid = await request(app).get(`/api/products/${prodAId}`).set('Authorization', managerAuth);
    assert.equal(prodAAfterVoid.body.product.currentStock, '5.000');
  });

  it('prevents negative stock under concurrent sales without deadlocks', async () => {
    const manager = await createTestUser({ email: 'manager@test.local', role: UserRole.MANAGER });
    const auth = authHeaderFor(manager);
    const { supplierId, prodAId, prodBId } = await seedCatalog(auth);

    const po = await request(app)
      .post('/api/purchases')
      .set('Authorization', auth)
      .send({
        supplierId,
        items: [
          { productId: prodAId, quantity: '5', unitCost: '4.00' },
          { productId: prodBId, quantity: '5', unitCost: '1.50' },
        ],
      });
    await request(app).post(`/api/purchases/${po.body.purchase.id}/receive`).set('Authorization', auth);

    const [res1, res2] = await Promise.all([
      request(app)
        .post('/api/sales')
        .set('Authorization', auth)
        .send({
          customerName: 'Jane',
          customerPhone: '9876543210',
          checkoutId: crypto.randomUUID(), paymentMethod: 'CASH',
          items: [
            { productId: prodAId, quantity: '3' },
            { productId: prodBId, quantity: '2' },
          ],
        }),
      request(app)
        .post('/api/sales')
        .set('Authorization', auth)
        .send({
          customerName: 'Jane',
          customerPhone: '8765432109',
          checkoutId: crypto.randomUUID(), paymentMethod: 'CASH',
          items: [
            { productId: prodBId, quantity: '2' },
            { productId: prodAId, quantity: '3' },
          ],
        }),
    ]);

    const statuses = [res1.status, res2.status].sort();
    assert.deepEqual(statuses, [201, 409]);

    const prodAAfter = await request(app).get(`/api/products/${prodAId}`).set('Authorization', auth);
    const prodBAfter = await request(app).get(`/api/products/${prodBId}`).set('Authorization', auth);
    assert.equal(prodAAfter.body.product.currentStock, '2.000');
    assert.equal(prodBAfter.body.product.currentStock, '3.000');
  });

  it('records stock adjustments with audit snapshots and enforces role/negative-stock rules', async () => {
    const manager = await createTestUser({ email: 'manager@test.local', role: UserRole.MANAGER });
    const staff = await createTestUser({ fullName: 'Staff', email: 'staff@test.local', role: UserRole.STAFF });

    const managerAuth = authHeaderFor(manager);
    const staffAuth = authHeaderFor(staff);
    const { supplierId, prodAId } = await seedCatalog(managerAuth);

    const po = await request(app)
      .post('/api/purchases')
      .set('Authorization', managerAuth)
      .send({
        supplierId,
        items: [{ productId: prodAId, quantity: '4', unitCost: '4.00' }],
      });
    await request(app).post(`/api/purchases/${po.body.purchase.id}/receive`).set('Authorization', managerAuth);

    // Staff cannot do CORRECTION
    const staffCorrection = await request(app)
      .post('/api/stock-adjustments')
      .set('Authorization', staffAuth)
      .send({
        productId: prodAId,
        reason: 'CORRECTION',
        quantityDelta: '2',
        notes: 'Count mismatch',
      });
    assert.equal(staffCorrection.status, 403);

    // Staff records DAMAGED -1
    const dmg = await request(app)
      .post('/api/stock-adjustments')
      .set('Authorization', staffAuth)
      .send({
        productId: prodAId,
        reason: 'DAMAGED',
        quantityDelta: '-1',
        notes: 'Broken bottle in aisle 3',
      });
    assert.equal(dmg.status, 201);
    assert.equal(dmg.body.adjustment.stockBefore, '4.000');
    assert.equal(dmg.body.adjustment.stockAfter, '3.000');

    // Adjustment exceeding remaining stock fails
    const overAdj = await request(app)
      .post('/api/stock-adjustments')
      .set('Authorization', managerAuth)
      .send({
        productId: prodAId,
        reason: 'MISSING',
        quantityDelta: '-5',
        notes: 'Over count',
      });
    assert.equal(overAdj.status, 409);
  });
});

describe('Moving weighted average', () => {
  let auth, supplierId, productId;
  const post = (path, body) => request(app).post('/api/' + path).set('Authorization', auth).send(body);
  const receive = (id) => post('purchases/' + id + '/receive');
  async function draft(unitCost, quantity = '100') {
    const result = await post('purchases', { supplierId, items: [{ productId, quantity, unitCost }] }).expect(201);
    return result.body.purchase.id;
  }
  async function check(stock, cost) {
    const row = await prisma.product.findUniqueOrThrow({ where: { id: productId } });
    assert.equal(row.currentStock.toString(), stock);
    assert.equal(row.costPrice.toString(), cost);
  }
  beforeEach(async () => {
    await resetTestDatabase();
    auth = authHeaderFor(await createTestUser());
    ({ supplierId, prodAId: productId } = await seedCatalog(auth));
    await prisma.product.update({ where: { id: productId }, data: { sellingPrice: '12' } });
  });
  after(() => prisma.$disconnect());

  it('completes the first checkout after a product lock exceeds five seconds', async () => {
    await receive(await draft('10')).expect(200);
    auth = authHeaderFor(await createTestUser({ role: UserRole.STAFF, email: 'staff@test.local' }));
    const body = {
      checkoutId: crypto.randomUUID(), customerName: 'Jane', customerPhone: '9876543210',
      paymentMethod: 'CASH', items: [{ productId, quantity: '1' }],
    };
    let pending;
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM products WHERE id = ${productId}::uuid FOR UPDATE`;
      pending = post('sales', body).then((response) => response);
      await new Promise((resolve) => setTimeout(resolve, 5500));
    }, { timeout: 10_000 });

    const first = await pending;
    assert.equal(first.status, 201, first.body.error?.message);
    const retry = await post('sales', body).expect(201);
    assert.equal(retry.body.sale.id, first.body.sale.id);
    await check('99', '10');
    assert.equal(await prisma.sale.count(), 1);
    assert.equal(await prisma.saleItem.count(), 1);
    assert.equal(await prisma.saleItemBatchAllocation.count(), 1);
    assert.equal((await prisma.purchaseItem.findFirstOrThrow()).remainingQty.toString(), '99');
  });

  it('rolls back a failed batch allocation and safely replays a staff checkout', async () => {
    await receive(await draft('10')).expect(200);
    auth = authHeaderFor(await createTestUser({ role: UserRole.STAFF, email: 'staff@test.local' }));
    const body = {
      checkoutId: crypto.randomUUID(), customerName: 'Jane', customerPhone: '9876543210',
      paymentMethod: 'CASH', items: [{ productId, quantity: '1' }],
    };
    async function verify(count) {
      await check(String(100 - count), '10');
      assert.equal((await prisma.purchaseItem.findFirstOrThrow()).remainingQty.toString(), String(100 - count));
      for (const model of [prisma.customer, prisma.sale, prisma.saleItem, prisma.saleItemBatchAllocation]) {
        assert.equal(await model.count(), count);
      }
    }
    await post('sales', { ...body, items: [{ productId, quantity: '101' }] }).expect(409);
    await verify(0);

    // Force the final write to fail after stock, customer, sale and batch updates.
    await prisma.$executeRaw`ALTER TABLE sale_item_batch_allocations
      ADD CONSTRAINT test_reject_allocation CHECK (false) NOT VALID`;
    try {
      const failed = await post('sales', body).expect(500);
      assert.match(failed.body.error.message, /test_reject_allocation/);
      await verify(0);
    } finally {
      await prisma.$executeRaw`ALTER TABLE sale_item_batch_allocations DROP CONSTRAINT test_reject_allocation`;
    }
    const first = await post('sales', body).expect(201);
    await verify(1);
    const replay = await post('sales', body).expect(201);
    assert.deepEqual(replay.body, first.body);
    await verify(1);
    await post('sales', { ...body, paymentMethod: 'CARD' }).expect(409);
    await verify(1);
  });

  it('weights remaining stock, preserves snapshots, and processes checkout retries once', async () => {
    const first = await draft('10');
    await receive(first).expect(200);
    await check('100', '10');
    await receive(first).expect(409);
    await receive(await draft('8')).expect(200);
    await check('200', '9');
    const body = {
      checkoutId: crypto.randomUUID(), customerName: 'Jane', customerPhone: '9876543210',
      paymentMethod: 'CASH', items: [{ productId, quantity: '50' }],
    };
    const [a, b] = await Promise.all([post('sales', body).expect(201), post('sales', body).expect(201)]);
    assert.equal(a.body.sale.id, b.body.sale.id);
    assert.equal(a.body.sale.items[0].costOfGoodsSold, '450.00');
    await check('150', '9');
    const report = (name) => request(app).get('/api/reports/' + name).set('Authorization', auth);
    assert.equal((await report('overview')).body.costValuation, '1350.00');
    await receive(await draft('12')).expect(200);
    await check('250', '10.2');
    const summary = (await report('sales-summary')).body;
    assert.equal(summary.grossRevenue, '600.00');
    assert.equal(summary.estimatedCost, '450.00');
    assert.equal(summary.estimatedGrossProfit, '150.00');
    const item = await prisma.saleItem.findFirstOrThrow();
    assert.equal(item.unitCostSnapshot.toString(), '9');
    assert.equal(item.unitPrice.toString(), '12');
    assert.equal((await prisma.purchaseItem.findFirstOrThrow({ where: { purchaseId: first } })).unitCost.toString(), '10');
    await post('sales/' + a.body.sale.id + '/void', { reason: 'Return stock' }).expect(200);
    await check('300', '10');
  });

  it('serializes receipts, rejects cancellation retries and requires a positive correction basis', async () => {
    const ids = await Promise.all([draft('10'), draft('8')]);
    await Promise.all(ids.map((id) => receive(id).expect(200)));
    await check('200', '9');
    const cancelled = await draft('40');
    await post('purchases/' + cancelled + '/cancel').expect(200);
    await receive(cancelled).expect(409);
    await check('200', '9');
    const adjust = { productId, reason: 'DAMAGED', quantityDelta: '-100', notes: 'Count check' };
    await post('stock-adjustments', adjust).expect(201);
    await check('100', '9');
    const correction = { ...adjust, reason: 'CORRECTION', quantityDelta: '100' };
    await post('stock-adjustments', correction).expect(400);
    await post('stock-adjustments', { ...correction, unitCost: '15' }).expect(201);
    await check('200', '12');
  });

  it('keeps sub-cent costs and rolls back a failed receipt and oversale', async () => {
    await receive(await draft('1', '1')).expect(200);
    await receive(await draft('2', '2')).expect(200);
    await check('3', '1.666666666667');
    await post('sales', {
      checkoutId: crypto.randomUUID(), customerName: 'Jane', customerPhone: '9876543210',
      paymentMethod: 'CASH', items: [{ productId, quantity: '4' }],
    }).expect(409);
    await check('3', '1.666666666667');
    const id = await draft('1');
    // Force the header transition to fail after the product update.
    await prisma.$executeRaw`ALTER TABLE purchases ADD CONSTRAINT test_fail_receipt CHECK (status <> 'RECEIVED') NOT VALID`;
    try {
      const result = await receive(id);
      assert.ok(result.status >= 400);
      await check('3', '1.666666666667');
      assert.equal((await prisma.purchase.findUniqueOrThrow({ where: { id } })).status, 'DRAFT');
    } finally {
      await prisma.$executeRaw`ALTER TABLE purchases DROP CONSTRAINT test_fail_receipt`;
    }
  });
});
