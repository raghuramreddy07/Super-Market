import { Router } from 'express';
import { requireAuth, requireRole } from '../../middleware/auth.js';
import { asyncHandler } from '../../lib/asyncHandler.js';
import { prisma } from '../../lib/prisma.js';
import { conflict } from '../../lib/errors.js';
import { todayDateString } from '../../lib/date.js';
import { startForecast } from '../../jobs/forecastJob.js';

export const intelligenceRouter = Router();
intelligenceRouter.use(requireAuth, requireRole('MANAGER'));

const latest = () => prisma.forecastRun.findFirst({
  where: { status: 'SUCCEEDED' }, orderBy: { startedAt: 'desc' },
});

intelligenceRouter.get('/status', asyncHandler(async (_req, res) => {
  const [history, lastSuccess] = await Promise.all([
    prisma.forecastRun.findMany({ orderBy: { startedAt: 'desc' }, take: 20 }), latest(),
  ]);
  const midnight = new Date(todayDateString() + 'T00:00:00+05:30');
  res.json({ history, lastSuccess, nextUpdate: new Date(+midnight + 86400000) });
}));

for (const path of ['/latest', '/forecasts', '/recommendations']) {
  intelligenceRouter.get(path, asyncHandler(async (_req, res) => {
    const run = await latest();
    const results = run ? await prisma.inventoryForecast.findMany({
      where: { runId: run.id, product: { isActive: true } },
      select: {
        productId: true, product: { select: { name: true, sku: true, unitOfMeasure: true } },
        forecast: true, recommendation: path !== '/forecasts',
      },
      orderBy: { product: { name: 'asc' } },
    }) : [];
    res.json({ run, results: path === '/recommendations'
      ? results.filter(row => row.recommendation.suggested > 0) : results });
  }));
}

intelligenceRouter.post('/refresh', asyncHandler(async (_req, res) => {
  const task = await startForecast('manual');
  if (!task) throw conflict('A forecast is running or was just requested. Wait a minute before retrying.');
  task.done.catch(err => console.error('[forecast] Failed to record status:', err.message));
  res.status(202).json({ run: task.run });
}));
