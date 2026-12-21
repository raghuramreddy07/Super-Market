import { fromScaledInt, toScaledInt } from './decimal.js';

export const PAYMENT_STATUS = {
  UNPAID: 'UNPAID',
  PARTIALLY_PAID: 'PARTIALLY_PAID',
  FULLY_PAID: 'FULLY_PAID',
};

export const PAYMENT_STATUS_LABELS = {
  UNPAID: 'Unpaid',
  PARTIALLY_PAID: 'Partially Paid',
  FULLY_PAID: 'Fully Paid',
};

/**
 * Dynamically calculate paid amount, remaining balance, and payment status
 * from SupplierPayment records. Avoids redundant persisted balance columns.
 */
export function computePurchasePaymentSummary(totalAmountValue, payments = []) {
  const totalCents = toScaledInt(totalAmountValue.toString(), 2);
  let paidCents = 0n;
  for (const p of payments) {
    paidCents += toScaledInt(p.amount.toString(), 2);
  }
  const balanceCents = totalCents - paidCents;

  let paymentStatus;
  if (balanceCents <= 0n) {
    paymentStatus = PAYMENT_STATUS.FULLY_PAID;
  } else if (paidCents > 0n) {
    paymentStatus = PAYMENT_STATUS.PARTIALLY_PAID;
  } else {
    paymentStatus = PAYMENT_STATUS.UNPAID;
  }

  return {
    totalAmount: fromScaledInt(totalCents, 2),
    paidAmount: fromScaledInt(paidCents, 2),
    balanceAmount: fromScaledInt(balanceCents < 0n ? 0n : balanceCents, 2),
    paymentStatus,
    paymentStatusLabel: PAYMENT_STATUS_LABELS[paymentStatus],
    paymentCount: payments.length,
    totalCents,
    paidCents,
    balanceCents,
  };
}
