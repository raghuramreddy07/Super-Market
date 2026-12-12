import { Prisma } from '@prisma/client';
import { toScaledInt } from './decimal.js';

// Preserve all digits of a 22-digit cost times a 12-digit quantity before division.
const Decimal = Prisma.Decimal.clone({ precision: 50, rounding: Prisma.Decimal.ROUND_HALF_UP });

export function incomingCost(product, quantity, unitCost) {
  const remaining = new Decimal(product.currentStock);
  const added = new Decimal(quantity);
  return remaining.times(product.costPrice).plus(added.times(unitCost))
    .div(remaining.plus(added)).toFixed(12);
}

export function costCents(quantity, unitCost) {
  return toScaledInt(new Decimal(quantity).times(unitCost).toFixed(2), 2);
}
