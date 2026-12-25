import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import cron from 'node-cron';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { env } from '../config/env.js';
import { STORE_TIMEZONE, todayDateString, formatDateOnly } from '../lib/date.js';
import { prisma } from '../lib/prisma.js';

const DAY = 86400000;
const script = fileURLToPath(new URL('../../ml/forecast.py', import.meta.url));
const qty = z.number().finite().nonnegative();
const metadata = z.object({
  productId: z.string().uuid(), days: qty.int().max(90), sellingDays: qty.int(),
});
const result = z.union([
  metadata.extend({ status: z.literal('insufficient') }),
  metadata.extend({
    status: z.literal('no_sales'), next7Days: z.literal(0), next30Days: z.literal(0),
    averageDailyDemand: z.literal(0),
  }),
  metadata.extend({
    status: z.literal('available'),
    stage: z.enum(['preliminary', 'early', 'established']),
    recentDailyDemand: qty.optional(),
    model: z.enum(['observed_mean', 'mean', 'weekday', 'ses_0.15', 'ses_0.4']),
    state: z.array(qty).min(1).max(7),
    next7Days: qty, next30Days: qty, averageDailyDemand: qty,
    dailyPredictions: z.array(z.object({ date: z.string(), quantity: qty })).length(7),
    validation: z.object({ days: qty.int().positive(), mae: qty, baselineMae: qty }).nullable(),
  }),
]);

function predict(payload) {
  return new Promise((resolve, reject) => {
    const child = execFile(env.FORECAST_PYTHON, ['-I', script], {
      timeout: 90000, killSignal: 'SIGKILL', maxBuffer: 32 * 1024 * 1024,
      env: { PATH: process.env.PATH },
    }, (error, stdout) => error ? reject(error) : resolve(stdout));
    child.stdin.on('error', reject);
    child.stdin.end(JSON.stringify(payload));
  });
}

// One MVCC snapshot, without inventory locks. Aggregate returns per original
// line before grouping, so multiple partial refunds never multiply gross sales.
async function snapshot(day) {
  const end = new Date(day + 'T00:00:00+05:30');
  const start = new Date(+end - 90 * DAY);
  return prisma.$queryRaw`
    WITH daily AS (
      SELECT i.product_id, (s.completed_at AT TIME ZONE 'Asia/Kolkata')::date AS sold,
        SUM(GREATEST(0, i.quantity - COALESCE(r.qty, 0))) AS qty
      FROM sales s JOIN sale_items i ON i.sale_id = s.id
      LEFT JOIN LATERAL (
        SELECT SUM(quantity) AS qty FROM sales_return_items WHERE sale_item_id = i.id
      ) r ON true
      WHERE s.status = 'COMPLETED' AND s.completed_at >= ${start} AND s.completed_at < ${end}
      GROUP BY 1, 2
    ), history AS (
      SELECT product_id, jsonb_object_agg(sold, qty) AS sales FROM daily GROUP BY product_id
    ), supply AS (
      SELECT i.product_id,
        SUM(i.quantity) FILTER (WHERE p.status = 'DRAFT'
          AND (i.expiry_date IS NULL OR i.expiry_date >= ${day}::date)) AS incoming,
        SUM(i.remaining_qty) FILTER (WHERE p.status = 'RECEIVED'
          AND i.expiry_date < ${day}::date AND i.remaining_qty > 0) AS expired
      FROM purchase_items i JOIN purchases p ON p.id = i.purchase_id
      WHERE p.status = 'DRAFT' OR (i.remaining_qty > 0 AND i.expiry_date < ${day}::date)
      GROUP BY i.product_id
    )
    SELECT p.id, p.is_active AS active, p.allow_fractional_qty AS fractional, p.reorder_level AS buffer,
      GREATEST(0, p.current_stock - COALESCE(s.expired, 0)) AS stock,
      COALESCE(s.incoming, 0) AS incoming, h.sales,
      LEAST(90, GREATEST(0, ${day}::date - (p.created_at AT TIME ZONE 'Asia/Kolkata')::date)) AS days
    FROM products p LEFT JOIN history h ON h.product_id = p.id
    LEFT JOIN supply s ON s.product_id = p.id WHERE p.is_active OR h.sales IS NOT NULL ORDER BY p.id
  `;
}

function recommend(row, forecast) {
  const safety = row.buffer.mul(env.FORECAST_BUFFER_FACTOR).toDecimalPlaces(3);
  const base = { sellable: +row.stock, incoming: +row.incoming, safety: +safety };
  if (forecast.status !== 'available') {
    const reason = forecast.status === 'no_sales'
      ? 'No net sales on observed days. Review stock manually.'
      : 'No observed sales history for this product.';
    return { ...base, suggested: null, reason };
  }
  const target = safety.plus(forecast.next7Days);
  const gap = target.minus(row.stock).minus(row.incoming);
  const suggested = Math.max(0, gap.toDecimalPlaces(row.fractional ? 3 : 0, Prisma.Decimal.ROUND_CEIL).toNumber());
  const reason = suggested
    ? 'Sellable stock and drafts fall short of seven-day demand plus safety stock.'
    : 'Sellable stock and drafts cover seven-day demand plus safety stock.';
  const note = forecast.stage === 'preliminary' ? 'Preliminary estimate with low confidence. '
    : forecast.stage === 'early' ? 'Early forecast with limited history. ' : '';
  return { ...base, suggested, reason: note + reason };
}

async function claim(trigger, now) {
  const day = new Date(todayDateString(now));
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended('inventory-forecast', 0))`;
    await tx.forecastRun.updateMany({
      where: { status: 'RUNNING', startedAt: { lt: new Date(+now - 10 * 60000) } },
      data: { status: 'FAILED', finishedAt: now, error: 'Worker interrupted or timed out.' },
    });
    const last = await tx.forecastRun.findFirst({ orderBy: { startedAt: 'desc' } });
    if (last?.status === 'RUNNING') return null;
    if (trigger === 'manual') {
      if (last && +now - last.startedAt < 60000) return null;
    } else {
      if (await tx.forecastRun.findFirst({ where: { day, status: 'SUCCEEDED' } })) return null;
      // Retry transient failures at most twice per day, with a cooldown.
      if (last?.status === 'FAILED' && +now - last.startedAt < 5 * 60000) return null;
      if (await tx.forecastRun.count({ where: { day, trigger: 'scheduled' } }) >= 3) return null;
    }
    return tx.forecastRun.create({ data: { day, trigger, startedAt: now } });
  });
}

async function generate(run) {
  const day = formatDateOnly(run.day);
  try {
    const history = await snapshot(day);
    const rows = history.filter(row => row.active);
    const dates = Array.from({ length: 90 }, (_, i) => formatDateOnly(new Date(+run.day + (i - 90) * DAY)));
    // Dates with completed sales anywhere in the store are observable.
    // Keep unobserved dates as gaps so Python can align weekdays.
    const observed = new Set(history.flatMap(row => Object.keys(row.sales ?? {})));
    const products = rows.map(row => ({
      productId: row.id,
      values: dates.slice(90 - row.days).map(date => observed.has(date) ? row.sales?.[date] ?? 0 : null),
    }));
    const output = z.array(result).length(rows.length).parse(JSON.parse(await predict({ day, products })));
    const data = rows.map((row, i) => {
      const forecast = output[i];
      if (forecast.productId !== row.id || forecast.days !== products[i].values.filter(value => value !== null).length ||
          forecast.dailyPredictions?.some((p, j) => p.date !== formatDateOnly(new Date(+run.day + j * DAY)))) {
        throw new Error('Forecast output does not match its input');
      }
      return { runId: run.id, productId: row.id, forecast, recommendation: recommend(row, forecast) };
    });
    // Fence off a worker whose lease was reclaimed. A failed insert rolls
    // back the status change as well as all product snapshots.
    await prisma.$transaction(async tx => {
      await tx.forecastRun.update({
        where: { id: run.id, status: 'RUNNING' },
        data: { status: 'SUCCEEDED', finishedAt: new Date() },
      });
      if (data.length) await tx.inventoryForecast.createMany({ data });
    }, { timeout: 30000 });
  } catch (err) {
    console.error('[forecast]', run.id, err.message.slice(0, 1000));
    await prisma.forecastRun.updateMany({
      where: { id: run.id, status: 'RUNNING' },
      data: { status: 'FAILED', finishedAt: new Date(), error: 'Forecast failed. Check the backend logs.' },
    });
  }
}

export async function startForecast(trigger = 'scheduled', now = new Date()) {
  const run = await claim(trigger, now);
  if (!run) return null;
  return { run, done: generate(run) };
}

export async function catchUp() {
  try {
    const task = await startForecast();
    await task?.done;
  } catch (err) {
    console.error('[forecast] Scheduler failed:', err.message);
  }
}

export function startForecastScheduler() {
  const timezone = STORE_TIMEZONE;
  // Avoid waking an idle database for recovery checks after today's success.
  // The database claim remains authoritative after a restart or on other replicas.
  let completedDay;
  async function check() {
    const day = todayDateString();
    if (completedDay === day) return;
    await catchUp();
    try {
      const success = await prisma.forecastRun.findFirst({
        where: { day: new Date(day), status: 'SUCCEEDED' }, select: { id: true },
      });
      if (success) completedDay = day;
    } catch (err) {
      console.error('[forecast] Recovery check failed:', err.message);
    }
  }
  const nightly = cron.schedule('0 0 * * *', check, { timezone });
  const recovery = cron.schedule('5,15,30,45 * * * *', check, { timezone });
  setImmediate(check);
  return () => { nightly.stop(); recovery.stop(); };
}
