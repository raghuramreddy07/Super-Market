import { z } from 'zod';

export const uuidSchema = z.string().uuid('Must be a valid UUID');

export const uuidParamSchema = z.object({
  id: uuidSchema,
});

export function decimalSchema({ min = 0, allowZero = true, maxDecimals = 2, label = 'value' } = {}) {
  return z
    .union([z.number(), z.string()])
    .transform((val) => (typeof val === 'number' ? val.toString() : val.trim()))
    .refine((str) => /^-?\d+(\.\d+)?$/.test(str), `${label} must be a valid decimal number`)
    .refine((str) => {
      const [, frac = ''] = str.split('.');
      return frac.length <= maxDecimals;
    }, `${label} can have at most ${maxDecimals} decimal places`)
    .refine((str) => {
      const num = Number(str);
      if (!Number.isFinite(num)) return false;
      return allowZero ? num >= min : num > min;
    }, `${label} must be ${allowZero ? '>=' : '>'} ${min}`);
}

export const optionalString = (max = 500) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .nullable()
    .transform((v) => (v === '' ? null : v ?? null));
