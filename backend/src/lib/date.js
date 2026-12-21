import { badRequest } from './errors.js';
import { isValidDateOnly } from './schemas.js';

export const STORE_TIMEZONE = 'Asia/Kolkata';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Returns today's calendar date string (YYYY-MM-DD) in the given IANA timezone.
 */
export function todayDateString(now = new Date(), timeZone = STORE_TIMEZONE) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);

  const year = parts.find((p) => p.type === 'year')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  const day = parts.find((p) => p.type === 'day')?.value;
  return `${year}-${month}-${day}`;
}

/**
 * Strictly parse a YYYY-MM-DD string into a UTC-midnight Date suitable for Prisma @db.Date columns.
 */
export function parseDateOnly(value, label = 'date') {
  const str = String(value ?? '').trim();
  if (!isValidDateOnly(str)) {
    throw badRequest(`${label} must be a valid date in YYYY-MM-DD format`);
  }
  const [y, m, d] = str.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

/**
 * Format a Prisma @db.Date value (Date at UTC midnight) or YYYY-MM-DD string to YYYY-MM-DD.
 */
export function formatDateOnly(value) {
  if (!value) return null;
  if (typeof value === 'string') {
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
    return new Date(value).toISOString().slice(0, 10);
  }
  return value.toISOString().slice(0, 10);
}

/**
 * Whole calendar day difference: (toYmd - fromYmd).
 * Example: diffDays('2026-12-20', '2026-12-23') === 3
 * Example: diffDays('2026-12-20', '2026-12-19') === -1
 */
export function diffDays(fromYmd, toYmd) {
  const a = parseDateOnly(fromYmd, 'fromDate').getTime();
  const b = parseDateOnly(toYmd, 'toDate').getTime();
  return Math.round((b - a) / MS_PER_DAY);
}
