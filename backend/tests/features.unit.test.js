import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { diffDays, formatDateOnly, parseDateOnly, todayDateString } from '../src/lib/date.js';
import { multiplyQtyByMoney, toScaledInt, fromScaledInt } from '../src/lib/decimal.js';
import {
  buildExpiryAlertCopy,
  computeExpiryInfo,
  EXPIRY_STATUS,
  getExpiryMilestone,
} from '../src/lib/expiry.js';
import { computePurchasePaymentSummary, PAYMENT_STATUS } from '../src/lib/payments.js';
import { isValidDateOnly } from '../src/lib/schemas.js';

describe('Date helpers (Asia/Kolkata & DATE-only safety)', () => {
  it('validates real calendar dates and rejects invalid ones', () => {
    assert.equal(isValidDateOnly('2026-12-20'), true);
    assert.equal(isValidDateOnly('2028-02-29'), true);
    assert.equal(isValidDateOnly('2026-02-29'), false);
    assert.equal(isValidDateOnly('2026-13-01'), false);
    assert.equal(isValidDateOnly('20-12-2026'), false);
    assert.equal(isValidDateOnly(''), false);
  });

  it('round-trips UTC-midnight dates without off-by-one timezone shifts', () => {
    const dt = parseDateOnly('2026-12-20');
    assert.equal(formatDateOnly(dt), '2026-12-20');
    assert.equal(diffDays('2026-12-20', '2026-12-27'), 7);
    assert.equal(diffDays('2026-12-20', '2026-12-20'), 0);
    assert.equal(diffDays('2026-12-20', '2026-12-18'), -2);
  });

  it('uses Asia/Kolkata calendar day when computing todayDateString', () => {
    // 2026-12-20T19:00:00Z is already 2026-12-21 00:30 IST
    const utcEvening = new Date('2026-12-20T19:00:00.000Z');
    assert.equal(todayDateString(utcEvening, 'Asia/Kolkata'), '2026-12-21');
  });
});

describe('Expiry calculations & notification milestone deduplication', () => {
  const today = '2026-12-20';

  it('classifies all five expiry statuses accurately', () => {
    const safe = computeExpiryInfo('2027-02-15', today);
    assert.equal(safe.status, EXPIRY_STATUS.SAFE);
    assert.equal(safe.statusLabel, 'Safe');
    assert.equal(safe.daysRemaining, 57);

    const soon = computeExpiryInfo('2027-01-10', today);
    assert.equal(soon.status, EXPIRY_STATUS.EXPIRING_SOON);
    assert.equal(soon.statusLabel, 'Expiring soon');
    assert.equal(soon.daysRemaining, 21);

    const urgent = computeExpiryInfo('2026-12-25', today);
    assert.equal(urgent.status, EXPIRY_STATUS.URGENT);
    assert.equal(urgent.statusLabel, 'Urgent');
    assert.equal(urgent.daysRemaining, 5);

    const expiresToday = computeExpiryInfo('2026-12-20', today);
    assert.equal(expiresToday.status, EXPIRY_STATUS.EXPIRES_TODAY);
    assert.equal(expiresToday.statusLabel, 'Expires today');
    assert.equal(expiresToday.daysRemaining, 0);

    const expired = computeExpiryInfo('2026-12-17', today);
    assert.equal(expired.status, EXPIRY_STATUS.EXPIRED);
    assert.equal(expired.statusLabel, 'Expired');
    assert.equal(expired.daysRemaining, -3);
  });

  it('picks the most urgent milestone and generates deterministic dedup keys', () => {
    assert.equal(getExpiryMilestone('2027-02-15', today), null);

    const m30 = getExpiryMilestone('2027-01-19', today);
    assert.equal(m30.milestoneCode, 'DAYS_30');
    assert.equal(m30.milestoneKey, 'DAYS_30:2027-01-19');

    const m7 = getExpiryMilestone('2026-12-25', today);
    assert.equal(m7.milestoneCode, 'DAYS_7');
    assert.equal(m7.milestoneKey, 'DAYS_7:2026-12-25');

    const mToday = getExpiryMilestone('2026-12-20', today);
    assert.equal(mToday.milestoneCode, 'EXPIRES_TODAY');
    assert.equal(mToday.milestoneKey, 'EXPIRES_TODAY:2026-12-20');

    const mExpired = getExpiryMilestone('2026-12-19', today);
    assert.equal(mExpired.milestoneCode, 'EXPIRED');
    assert.equal(mExpired.milestoneKey, 'EXPIRED:2026-12-19');

    // Re-evaluating the same item/day produces the identical unique key
    assert.equal(getExpiryMilestone('2026-12-25', today).milestoneKey, m7.milestoneKey);

    const copy = buildExpiryAlertCopy({
      productName: 'Fresh Milk 1L',
      purchaseNumber: 'PO-20261215-ABC123',
      remainingQty: '4.000',
      unitOfMeasure: 'pack',
      milestone: mExpired,
    });
    assert.match(copy.title, /Expired: Fresh Milk 1L/);
    assert.match(copy.message, /4 pack/);
  });
});

describe('Supplier payment balance & status calculation', () => {
  it('computes Unpaid, Partially Paid, and Fully Paid accurately with multiple payments', () => {
    const unpaid = computePurchasePaymentSummary('1500.00', []);
    assert.equal(unpaid.paidAmount, '0.00');
    assert.equal(unpaid.balanceAmount, '1500.00');
    assert.equal(unpaid.paymentStatus, PAYMENT_STATUS.UNPAID);
    assert.equal(unpaid.paymentStatusLabel, 'Unpaid');
    assert.equal(unpaid.paymentCount, 0);

    const partial = computePurchasePaymentSummary('1500.00', [
      { amount: '400.25' },
      { amount: '299.75' },
    ]);
    assert.equal(partial.paidAmount, '700.00');
    assert.equal(partial.balanceAmount, '800.00');
    assert.equal(partial.paymentStatus, PAYMENT_STATUS.PARTIALLY_PAID);
    assert.equal(partial.paymentStatusLabel, 'Partially Paid');
    assert.equal(partial.paymentCount, 2);

    const full = computePurchasePaymentSummary('1500.00', [
      { amount: '400.25' },
      { amount: '299.75' },
      { amount: '800.00' },
    ]);
    assert.equal(full.paidAmount, '1500.00');
    assert.equal(full.balanceAmount, '0.00');
    assert.equal(full.paymentStatus, PAYMENT_STATUS.FULLY_PAID);
    assert.equal(full.paymentStatusLabel, 'Fully Paid');
    assert.equal(full.paymentCount, 3);
  });
});

describe('Exact decimal refund arithmetic', () => {
  it('computes partial return refunds from historical unit price without float drift', () => {
    // Original price 7.50, returning 1.500 kg -> 11.25
    const refundCents = multiplyQtyByMoney(toScaledInt('1.500', 3), toScaledInt('7.50', 2));
    assert.equal(fromScaledInt(refundCents, 2), '11.25');

    // Fractional rounding half-up: 0.333 * 10.00 = 3.33
    const fracCents = multiplyQtyByMoney(toScaledInt('0.333', 3), toScaledInt('10.00', 2));
    assert.equal(fromScaledInt(fracCents, 2), '3.33');
  });
});
