import { ZodError } from 'zod';
import { badRequest } from '../lib/errors.js';

export function validate(schemas) {
  return function validateMiddleware(req, res, next) {
    try {
      if (schemas.params) {
        req.params = schemas.params.parse(req.params);
      }
      if (schemas.query) {
        req.validatedQuery = schemas.query.parse(req.query);
      }
      if (schemas.body) {
        req.body = schemas.body.parse(req.body);
      }
      return next();
    } catch (err) {
      if (err instanceof ZodError) {
        return next(badRequest('Validation failed', err.flatten().fieldErrors));
      }
      return next(err);
    }
  };
}
