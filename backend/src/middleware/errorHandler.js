import { Prisma } from '@prisma/client';
import { env } from '../config/env.js';
import { AppError } from '../lib/errors.js';

export function errorHandler(err, req, res, _next) {
  if (err instanceof AppError) {
    return res.status(err.statusCode).json({
      error: {
        code: err.code,
        message: err.message,
        ...(err.details ? { details: err.details } : {}),
      },
    });
  }

  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === 'P2002') {
      const target = Array.isArray(err.meta?.target)
        ? err.meta.target.join(',')
        : String(err.meta?.target ?? '');
      let message = 'A record with the same unique identifier already exists';
      let code = 'UNIQUE_VIOLATION';
      if (target.includes('barcode')) {
        code = 'DUPLICATE_BARCODE';
        message = 'A product with this barcode already exists';
      } else if (target.includes('sku')) {
        code = 'DUPLICATE_SKU';
        message = 'A product with this SKU already exists';
      }
      return res.status(409).json({
        error: {
          code,
          message,
          details: err.meta?.target,
        },
      });
    }
    if (err.code === 'P2003') {
      return res.status(409).json({
        error: {
          code: 'REFERENCE_CONFLICT',
          message: 'Operation violates a record reference constraint',
        },
      });
    }
    if (err.code === 'P2025') {
      return res.status(404).json({
        error: {
          code: 'NOT_FOUND',
          message: 'Requested record was not found',
        },
      });
    }
  }

  if (env.NODE_ENV !== 'test') {
    console.error('Unhandled error:', err);
  }

  return res.status(500).json({
    error: {
      code: 'INTERNAL_SERVER_ERROR',
      message: env.NODE_ENV === 'production' ? 'An unexpected error occurred' : err.message,
    },
  });
}
