import { startForecastScheduler } from './jobs/forecastJob.js';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { startExpiryScheduler, stopExpiryScheduler } from './jobs/expiryJob.js';
import { prisma } from './lib/prisma.js';

const app = createApp();
const stopForecastScheduler = startForecastScheduler();

const server = app.listen(env.PORT, () => {
  console.log(`Supermarket API listening on http://127.0.0.1:${env.PORT}`);
  startExpiryScheduler().catch((err) => console.error('[expiry-job] Startup failed:', err.message));
});

async function shutdown(signal) {
  console.log(`Received ${signal}, shutting down...`);
  stopExpiryScheduler();
  stopForecastScheduler();
  server.close(async () => {
    await prisma.$disconnect();
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
