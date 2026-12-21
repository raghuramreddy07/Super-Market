import { z } from 'zod';

export const uuidSchema = z.string().uuid('Must be a valid UUID');

export const uuidParamSchema = z.object({
  id: uuidSchema,
});

export const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export function isValidDateOnly(str) {
  if (!DATE_ONLY_REGEX.test(str)) return false;
  const [y, m, d] = str.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export const dateOnlySchema = (label = 'date') =>
  z
    .string()
    .trim()
    .refine(isValidDateOnly, `${label} must be a valid date in YYYY-MM-DD format`);

export const optionalDateOnlySchema = (label = 'date') =>
  z
    .union([z.string(), z.null(), z.undefined()])
    .transform((v) => (v == null || String(v).trim() === '' ? null : String(v).trim()))
    .refine((v) => v === null || isValidDateOnly(v), `${label} must be a valid date in YYYY-MM-DD format`);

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
