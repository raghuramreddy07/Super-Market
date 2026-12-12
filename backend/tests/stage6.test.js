import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';
import { UserRole } from '@prisma/client';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { authHeaderFor, createTestUser, resetTestDatabase } from './testDb.js';

const app = createApp();

describe('Stage 6: MVP Reports & 2-Role RBAC', () => {
  beforeEach(async () => {
    await resetTestDatabase();
  });

  after(async () => {
    await prisma.$disconnect();
  });

  it('computes overview, low-stock, sales margin, and adjustment summaries with MANAGER vs STAFF scoping', async () => {
    const manager = await createTestUser({ email: 'manager@test.local', role: UserRole.MANAGER });
    const staff = await createTestUser({ fullName: 'Staff', email: 'staff@test.local', role: UserRole.STAFF });

    const managerAuth = authHeaderFor(manager);
    const staffAuth = authHeaderFor(staff);

    const cat = await request(app)
      .post('/api/categories')
      .set('Authorization', managerAuth)
      .send({ name: 'Beverages' });
    const sup = await request(app)
      .post('/api/suppliers')
      .set('Authorization', managerAuth)
      .send({ name: 'Drinks Co' });
    const prod = await request(app)
      .post('/api/products')
      .set('Authorization', managerAuth)
      .send({
        categoryId: cat.body.category.id,
        name: 'Sparkling Water',
        costPrice: '1.00',
        sellingPrice: '2.50',
        reorderLevel: '5',
      });

    const po = await request(app)
      .post('/api/purchases')
      .set('Authorization', managerAuth)
      .send({
        supplierId: sup.body.supplier.id,
        items: [{ productId: prod.body.product.id, quantity: '8', unitCost: '1.00' }],
      });
    await request(app).post(`/api/purchases/${po.body.purchase.id}/receive`).set('Authorization', managerAuth);

    await request(app)
      .post('/api/sales')
      .set('Authorization', staffAuth)
      .send({
        customerName: 'Jane',
        customerPhone: '9876543210',
        checkoutId: crypto.randomUUID(), paymentMethod: 'CARD',
        items: [{ productId: prod.body.product.id, quantity: '4' }],
      });

    await request(app)
      .post('/api/stock-adjustments')
      .set('Authorization', staffAuth)
      .send({
        productId: prod.body.product.id,
        reason: 'DAMAGED',
        quantityDelta: '-1',
        notes: 'Dropped case',
      });

    // Staff sees overview without financial valuation
    const staffOv = await request(app).get('/api/reports/overview').set('Authorization', staffAuth);
    assert.equal(staffOv.status, 200);
    assert.equal(staffOv.body.lowStockCount, 1);
    assert.equal(staffOv.body.costValuation, undefined);

    // Staff forbidden from sales-summary financial report
    const staffSales = await request(app).get('/api/reports/sales-summary').set('Authorization', staffAuth);
    assert.equal(staffSales.status, 403);

    // Manager gets full overview + sales summary + adjustments summary
    const mgrOv = await request(app).get('/api/reports/overview').set('Authorization', managerAuth);
    assert.equal(mgrOv.status, 200);
    assert.equal(mgrOv.body.costValuation, '3.00');
    assert.equal(mgrOv.body.retailValuation, '7.50');

    const salesSum = await request(app).get('/api/reports/sales-summary').set('Authorization', managerAuth);
    assert.equal(salesSum.status, 200);
    assert.equal(salesSum.body.completedCount, 1);
    assert.equal(salesSum.body.grossRevenue, '10.00');
    assert.equal(salesSum.body.estimatedCost, '4.00');
    assert.equal(salesSum.body.estimatedGrossProfit, '6.00');

    const adjSum = await request(app).get('/api/reports/adjustments-summary').set('Authorization', managerAuth);
    assert.equal(adjSum.status, 200);
    assert.equal(adjSum.body.byReason[0].reason, 'DAMAGED');
    assert.equal(adjSum.body.byReason[0].netQuantityDelta, '-1.000');
  });
});
