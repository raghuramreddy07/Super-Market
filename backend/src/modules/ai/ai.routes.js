import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import OpenAI from 'openai';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { AppError } from '../../lib/errors.js';
import { requireAuth, requireRole } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';

export const aiRouter = Router();

const message = z.string().trim().min(1).max(2000);
const chatBody = z.object({
  message,
  history: z.array(z.object({ message, reply: z.string().trim().min(1).max(8000) })).max(5).default([]),
});

function tooManyRequests() {
  return new AppError(429, 'AI_RATE_LIMIT', 'The assistant has reached its request limit. Try again later.');
}

const chatLimit = rateLimit({
  windowMs: 60_000,
  limit: 15,
  keyGenerator: (req) => String(req.user.id),
  handler: (_req, _res, next) => next(tooManyRequests()),
});

aiRouter.use(requireAuth, requireRole('MANAGER'));
aiRouter.post('/chat', chatLimit, validate({ body: chatBody }), async (req, res, next) => {
  if (!env.OPENAI_API_KEY || env.OPENAI_API_KEY === 'your_api_key') {
    return next(new AppError(503, 'AI_UNAVAILABLE', 'The assistant is not configured yet.'));
  }

  try {
    const client = new OpenAI({ apiKey: env.OPENAI_API_KEY, timeout: 30000, maxRetries: 0 });
    const input = req.body.history.flatMap(({ message, reply }) => [
      { role: 'user', content: message },
      { role: 'assistant', content: reply },
    ]);
    input.push({ role: 'user', content: req.body.message });

    const response = await client.responses.create({
      model: 'gpt-5.4-mini',
      instructions: 'You are the AI Supermarket Assistant. Answer general questions briefly in plain text. You cannot access store records or perform actions. Do not analyze store data, forecast demand or make business recommendations.',
      input,
      store: false,
      max_output_tokens: 800,
    });
    const reply = response.output_text?.trim();
    if (!reply || response.status !== 'completed') {
      return next(new AppError(502, 'AI_INCOMPLETE', 'No complete answer received. Try a shorter question.'));
    }
    return res.json({ reply });
  } catch (err) {
    if (err.status === 429) return next(tooManyRequests());
    return next(new AppError(502, 'AI_ERROR', 'The assistant could not respond. Please try again.'));
  }
});
