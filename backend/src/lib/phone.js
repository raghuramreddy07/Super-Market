import { z } from 'zod';

export const customerPhone = z.string().trim().max(40)
  .transform((value) => value.replace(/[-\s()]/g, ''))
  .pipe(z.string().regex(/^(?:\+?91|0)?[6-9]\d{9}$/, 'Enter a valid Indian mobile number'))
  .transform((digits) => '+91' + digits.slice(-10));

export const optionalCustomerPhone = z.preprocess(
  (value) => typeof value === 'string' && !value.trim() ? null : value,
  customerPhone.nullish()
);

// Suppliers may also use landlines or international numbers.
export const supplierPhone = z.string().trim().max(40)
  .refine((value) => !value || /^\+?[0-9]+$/.test(value.replace(/[-\s()]/g, '')) &&
    /^\d{7,15}$/.test(value.replace(/\D/g, '')), 'Enter a valid contact number')
  .nullish().transform((value) => value || null);
