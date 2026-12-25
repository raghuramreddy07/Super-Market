import { intelligenceRouter } from './modules/intelligence/intelligence.routes.js';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { env } from './config/env.js';
import { errorHandler } from './middleware/errorHandler.js';
import { aiRouter } from './modules/ai/ai.routes.js';
import { createAuthRouter } from './modules/auth/auth.routes.js';
import { categoriesRouter } from './modules/categories/categories.routes.js';
import { customersRouter } from './modules/customers/customers.routes.js';
import { expiryRouter } from './modules/expiry/expiry.routes.js';
import { notificationsRouter } from './modules/notifications/notifications.routes.js';
import { productsRouter } from './modules/products/products.routes.js';
import { purchasesRouter } from './modules/purchases/purchases.routes.js';
import { reportsRouter } from './modules/reports/reports.routes.js';
import { salesReturnsRouter } from './modules/sales-returns/salesReturns.routes.js';
import { salesRouter } from './modules/sales/sales.routes.js';
import { stockAdjustmentsRouter } from './modules/stock-adjustments/stockAdjustments.routes.js';
import { supplierPaymentsRouter } from './modules/supplier-payments/supplierPayments.routes.js';
import { suppliersRouter } from './modules/suppliers/suppliers.routes.js';
import { usersRouter } from './modules/users/users.routes.js';

export function createApp({ oauthVerifier } = {}) {
  const app = express();
  if (process.env.RENDER === 'true') app.set('trust proxy', 1);

  app.use(helmet());
  app.use(
    cors({
      origin: env.CORS_ORIGIN.split(',').map((s) => s.trim()),
      credentials: true,
    })
  );
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'supermarket-api' });
  });

  app.use('/api/auth', createAuthRouter({ oauthVerifier }));
  app.use('/api/ai', aiRouter);
  app.use('/api/intelligence', intelligenceRouter);
  app.use('/api/users', usersRouter);
  app.use('/api/categories', categoriesRouter);
  app.use('/api/products', productsRouter);
  app.use('/api/suppliers', suppliersRouter);
  app.use('/api/customers', customersRouter);
  app.use('/api/purchases', purchasesRouter);
  app.use('/api/expiry', expiryRouter);
  app.use('/api/notifications', notificationsRouter);
  app.use('/api/sales', salesRouter);
  app.use('/api/sales-returns', salesReturnsRouter);
  app.use('/api/supplier-payments', supplierPaymentsRouter);
  app.use('/api/stock-adjustments', stockAdjustmentsRouter);
  app.use('/api/reports', reportsRouter);

  app.use((_req, res) => {
    res.status(404).json({
      error: { code: 'NOT_FOUND', message: 'Endpoint not found' },
    });
  });

  app.use(errorHandler);
  return app;
}
