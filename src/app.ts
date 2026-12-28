import express, { type ErrorRequestHandler, type RequestHandler } from 'express';
import { envInt, RateLimiter } from './limits.js';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { log } from './log.js';
import { requestSchema, type Handover, type HandoverRequest } from './schema.js';

export class GenerationError extends Error {
  constructor(public reason: string, public status = 502) {
    super(reason);
  }
}

export type Generator = (req: HandoverRequest, ctx: Record<string, unknown>) => Promise<Handover>;

const root = (p: string) => fileURLToPath(new URL(`../${p}`, import.meta.url));

export interface AppOptions {
  rateLimit?: { max: number; windowMs: number };
  behindRender?: boolean;
}

export function createApp(generate: Generator, opts: AppOptions = {}) {
  const app = express();
  app.disable('x-powered-by');
  const limit = opts.rateLimit ?? { max: envInt('RATE_LIMIT_PER_MINUTE', 10), windowMs: 60_000 };
  // Render's public traffic arrives through Cloudflare, which sets CF-Connecting-IP.
  const behindRender = opts.behindRender ?? !!process.env.RENDER;
  const limiter = new RateLimiter(limit.max, limit.windowMs);
  app.use((_req, res, next) => {
    res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  });

  app.get('/health', (_req, res) => { res.json({ ok: true }); });

  // Sample input for the browser demo only; generation never reads these files.
  app.get('/sample', (_req, res) => {
    const data = JSON.parse(readFileSync(root('data/events.json'), 'utf8'));
    res.json({
      hotel: data.hotel,
      events: data.events,
      proseText: readFileSync(root('data/night-logs.md'), 'utf8'),
    });
  });

  const throttle: RequestHandler = (req, res, next) => {
    const ip = (behindRender && req.get('cf-connecting-ip')) || req.socket.remoteAddress || 'unknown';
    const retryAfter = limiter.take(ip);
    if (!retryAfter) return next();
    log('warn', 'request_rejected', { reason: 'rate_limited', retryAfter });
    res.setHeader('Retry-After', String(retryAfter));
    res.status(429).json({ error: 'rate_limited', retryAfter });
  };

  app.post('/handover', throttle, express.json({ limit: '1mb' }), async (req, res) => {
    const started = Date.now();
    const requestId = randomUUID();
    const parsed = requestSchema.safeParse(req.body);
    if (!parsed.success) {
      const issues = parsed.error.issues.slice(0, 10).map((i) => `${i.path.join('.') || 'body'}: ${i.message}`);
      log('warn', 'request_rejected', { requestId, reason: 'validation_failed', issues });
      res.status(400).json({ error: 'invalid_request', issues, requestId });
      return;
    }
    const ctx = { requestId, hotel: parsed.data.hotel.id, morningDate: parsed.data.morningDate };
    log('info', 'handover_started', { ...ctx, events: parsed.data.events.length, proseChars: parsed.data.proseText.length });
    try {
      const result = await generate(parsed.data, ctx);
      log('info', 'handover_completed', {
        ...ctx, items: result.items.length, warnings: result.warnings.length, ms: Date.now() - started,
      });
      res.json(result);
    } catch (err) {
      const known = err instanceof GenerationError;
      const reason = known ? err.reason : 'internal_error';
      log('error', 'handover_failed', { ...ctx, reason, detail: known ? undefined : String(err), ms: Date.now() - started });
      res.status(known ? err.status : 500).json({ error: 'generation_failed', reason, requestId });
    }
  });

  app.use(express.static(root('public')));

  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    const status = typeof err?.status === 'number' && err.status < 500 ? err.status : 500;
    log(status < 500 ? 'warn' : 'error', 'request_error', { reason: err?.type ?? 'unknown', status });
    res.status(status).json({ error: status === 400 ? 'malformed_json' : status < 500 ? 'invalid_request' : 'internal_error' });
  };
  app.use(onError);
  return app;
}
