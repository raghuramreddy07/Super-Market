import { NotificationType, Prisma, PurchaseStatus } from '@prisma/client';
import { lockProductsOrdered } from '../lib/inventory.js';
import { expireBatch } from '../lib/expiryStock.js';
import { env } from '../config/env.js';
import { formatDateOnly, todayDateString } from '../lib/date.js';
import { buildExpiryAlertCopy, EXPIRY_THRESHOLDS, getExpiryMilestone } from '../lib/expiry.js';
import { prisma } from '../lib/prisma.js';

export const EXPIRY_JOB_NAME = 'expiry_daily_check';
const EXPIRY_ADVISORY_LOCK_KEY = 42871093; // stable int key for pg_try_advisory_xact_lock

let scheduledTask = null;

/**
 * Execute the expiry check inside a single transaction guarded by a PostgreSQL
 * advisory lock so multiple backend instances never run the job concurrently.
 *
 * - Normal daily/catch-up runs (`force: false`) skip if `job_executions` already
 *   recorded a COMPLETED run for `today` (YYYY-MM-DD).
 * - Manual runs (`force: true`) still acquire the advisory lock and deduplicate
 *   notifications via UNIQUE (purchase_item_id, milestone_key).
 */
export async function runExpiryCheck({ force = false, reason = 'scheduled', now = new Date() } = {}) {
  let runKey;
  try {
    const todayStr = todayDateString(now, env.EXPIRY_TIMEZONE);
    runKey = force ? `manual:${now.toISOString()}` : todayStr;
    return await prisma.$transaction(async (tx) => {
      const [lockRow] = await tx.$queryRaw(
        Prisma.sql`SELECT pg_try_advisory_xact_lock(${EXPIRY_ADVISORY_LOCK_KEY}) AS acquired`
      );
      if (!lockRow?.acquired) {
        return { skipped: true, reason: 'LOCK_HELD_BY_ANOTHER_INSTANCE', runKey };
      }

      if (!force) {
        const existingRun = await tx.jobExecution.findUnique({
          where: {
            jobName_runKey: {
              jobName: EXPIRY_JOB_NAME,
              runKey: todayStr,
            },
          },
        });
        if (existingRun && existingRun.status === 'COMPLETED') {
          return { skipped: true, reason: 'ALREADY_COMPLETED_FOR_DAY', runKey: todayStr };
        }
      }

      const execution = await tx.jobExecution.upsert({
        where: {
          jobName_runKey: {
            jobName: EXPIRY_JOB_NAME,
            runKey,
          },
        },
        create: {
          jobName: EXPIRY_JOB_NAME,
          runKey,
          status: 'RUNNING',
          startedAt: now,
        },
        update: {
          status: 'RUNNING',
          startedAt: now,
          finishedAt: null,
          errorMessage: null,
        },
      });

      const today = new Date(todayStr);
      const active = {
        remainingQty: { gt: 0 },
        purchase: { status: PurchaseStatus.RECEIVED },
        expiryAdjustment: { is: null },
      };
      const overdue = { ...active, expiryDate: { lt: today } };
      // Discover IDs only. A sale may commit while we wait for the product locks.
      const pending = await tx.purchaseItem.findMany({
        where: overdue,
        select: { productId: true },
        distinct: ['productId'],
      });
      const ids = pending.map((row) => row.productId);
      await lockProductsOrdered(tx, ids);
      const expired = ids.length ? await tx.purchaseItem.findMany({
        where: { ...overdue, productId: { in: ids } },
        include: { purchase: { select: { purchaseNumber: true } } },
        orderBy: [{ expiryDate: 'asc' }, { id: 'asc' }],
      }) : [];
      for (const batch of expired) await expireBatch(tx, batch);

      const items = await tx.purchaseItem.findMany({
        where: {
          ...active,
          expiryDate: { gte: today, lte: new Date(today.getTime() + EXPIRY_THRESHOLDS.EXPIRING_SOON_DAYS * 86400000) },
        },
        include: {
          product: { select: { id: true, name: true, sku: true, unitOfMeasure: true } },
          purchase: { select: { id: true, purchaseNumber: true } },
        },
      });

      const candidates = [];
      for (const item of items) {
        const expiryDateStr = formatDateOnly(item.expiryDate);
        const milestone = getExpiryMilestone(expiryDateStr, todayStr);
        if (!milestone) continue;

        const copy = buildExpiryAlertCopy({
          productName: item.product.name,
          purchaseNumber: item.purchase.purchaseNumber,
          remainingQty: item.remainingQty.toString(),
          unitOfMeasure: item.product.unitOfMeasure,
          milestone,
        });

        candidates.push({
          type: NotificationType.EXPIRY_ALERT,
          title: copy.title,
          message: copy.message,
          purchaseItemId: item.id,
          milestoneKey: milestone.milestoneKey,
          linkPath: `/expiry?highlight=${item.id}`,
        });
      }

      let alertsCreated = expired.length;
      if (candidates.length > 0) {
        const result = await tx.notification.createMany({
          data: candidates,
          skipDuplicates: true,
        });
        alertsCreated += result.count;
      }

      await tx.jobExecution.update({
        where: { id: execution.id },
        data: {
          status: 'COMPLETED',
          finishedAt: new Date(),
          itemsChecked: items.length + expired.length,
          alertsCreated,
        },
      });

      return {
        skipped: false,
        reason,
        runKey,
        today: todayStr,
        batchesExpired: expired.length,
        itemsChecked: items.length + expired.length,
        alertsCreated,
      };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 60000 });
  } catch (err) {
    // Log error without crashing the server loop.
    console.error(`[expiry-job] Failed (${reason}):`, err.message);
    return { skipped: false, failed: true, reason, runKey, error: err.message };
  }
}

/**
 * Start the daily node-cron expiry monitor in the configured timezone and
 * immediately trigger a catch-up run if today's execution was missed while offline.
 */
export async function startExpiryScheduler() {
  if (!env.EXPIRY_JOB_ENABLED || env.NODE_ENV === 'test') {
    return null;
  }

  let cron;
  try {
    const mod = await import('node-cron');
    cron = mod.default || mod;
  } catch {
    console.warn(
      '[expiry-job] node-cron is not installed. Run `npm install` in backend/ to enable scheduled expiry checks.'
    );
    return null;
  }

  const schedule = env.EXPIRY_CRON_SCHEDULE;
  const timezone = env.EXPIRY_TIMEZONE || 'Asia/Kolkata';

  if (!cron.validate(schedule)) {
    console.error(`[expiry-job] Invalid EXPIRY_CRON_SCHEDULE: "${schedule}"`);
    return null;
  }

  if (scheduledTask) return scheduledTask;
  todayDateString(new Date(), timezone); // Validate before registering cron.

  async function run(reason) {
    const result = await runExpiryCheck({ reason });
    if (!result.failed && !result.skipped) {
      console.log(
        `[expiry-job] ${reason} ${result.runKey}: expired ${result.batchesExpired} batches, created ${result.alertsCreated} alerts.`
      );
    }
  }

  scheduledTask = cron.schedule(schedule, () => run('cron'), { timezone });
  setImmediate(() => run('startup-catchup'));

  console.log(`[expiry-job] Scheduled daily check (${schedule}, ${timezone}).`);
  return scheduledTask;
}

export function stopExpiryScheduler() {
  if (scheduledTask) {
    scheduledTask.stop();
    scheduledTask = null;
  }
}
