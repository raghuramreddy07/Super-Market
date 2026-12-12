import crypto from 'node:crypto';
import { Prisma } from '@prisma/client';
import { hasFractionalPart, toScaledInt } from './decimal.js';
import { badRequest } from './errors.js';

export function generateDocumentNumber(prefix) {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const randPart = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `${prefix}-${datePart}-${randPart}`;
}

/**
 * Lock product rows in deterministic sorted UUID order using SELECT ... FOR UPDATE
 * so concurrent transactions touching overlapping products cannot deadlock.
 */
export async function lockProductsOrdered(tx, productIds) {
  const uniqueSorted = [...new Set(productIds)].sort();
  if (uniqueSorted.length === 0) {
    return new Map();
  }

  const rows = await tx.$queryRaw(
    Prisma.sql`
      SELECT
        id::text AS id,
        name,
        sku,
        is_active AS "isActive",
        allow_fractional_qty AS "allowFractionalQty",
        cost_price::text AS "costPrice",
        selling_price::text AS "sellingPrice",
        current_stock::text AS "currentStock"
      FROM products
      WHERE id = ANY(${uniqueSorted}::uuid[])
      ORDER BY id
      FOR UPDATE
    `
  );

  const map = new Map(rows.map((r) => [r.id, r]));
  for (const id of uniqueSorted) {
    if (!map.has(id)) {
      throw badRequest(`Product not found: ${id}`);
    }
  }
  return map;
}

export function validateProductQty(product, qtyInput, { allowNegative = false } = {}) {
  const scaled = toScaledInt(qtyInput, 3);
  if (!allowNegative && scaled <= 0n) {
    throw badRequest(`Quantity for ${product.name} must be greater than zero`);
  }
  if (allowNegative && scaled === 0n) {
    throw badRequest(`Quantity delta for ${product.name} cannot be zero`);
  }
  if (!product.allowFractionalQty && hasFractionalPart(scaled)) {
    throw badRequest(`Product "${product.name}" requires whole-unit quantities`);
  }
  return scaled;
}
