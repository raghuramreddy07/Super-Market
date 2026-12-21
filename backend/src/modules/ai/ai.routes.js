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
  if (!env.GROQ_API_KEY || env.GROQ_API_KEY === 'your_api_key') {
    return next(new AppError(503, 'AI_UNAVAILABLE', 'The assistant is not configured yet.'));
  }

  try {
    const client = new OpenAI({
      baseURL: 'https://api.groq.com/openai/v1',
      apiKey: env.GROQ_API_KEY,
      timeout: 30000,
      maxRetries: 0,
    });
    const input = req.body.history.flatMap(({ message, reply }) => [
      { role: 'user', content: message },
      { role: 'assistant', content: reply },
    ]);
    input.push({ role: 'user', content: req.body.message });

    const response = await client.chat.completions.create({
      model: 'openai/gpt-oss-20b',
      messages: [
        {
          role: 'system',
          content: 'You are the AI Supermarket Assistant. Answer general questions briefly in plain text. You cannot access store records or perform actions. For requests to see sales, explain this and direct the manager to Sales history. Do not analyze store data, forecast demand or make business recommendations.',
        },
        ...input,
      ],
      reasoning_effort: 'low',
      include_reasoning: false,
      max_completion_tokens: 800,
    });
    const choice = response.choices?.[0];
    const reply = choice?.message?.content?.trim();
    if (!reply || choice.finish_reason !== 'stop') {
      return next(new AppError(502, 'AI_INCOMPLETE', 'No complete answer received. Try a shorter question.'));
    }
    return res.json({ reply });
  } catch (err) {
    if (env.NODE_ENV !== 'test') {
      console.error('Groq chat failed', { status: err.status, type: err.name, code: err.code });
    }
    if (err.code === 'model_not_found') {
      return next(new AppError(503, 'AI_MODEL_UNAVAILABLE', 'The configured AI model is unavailable. Please contact the administrator.'));
    }
    if (err.status === 401 || err.status === 403) {
      return next(new AppError(503, 'AI_ACCESS_ERROR', 'The assistant is unavailable. Check the AI provider configuration.'));
    }
    if (err.status === 429) return next(tooManyRequests());
    return next(new AppError(502, 'AI_ERROR', 'The assistant could not respond. Please try again.'));
  }
});
