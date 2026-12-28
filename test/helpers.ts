import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { createApp, type AppOptions, type Generator } from '../src/app.js';
import type { HandoverRequest } from '../src/schema.js';

process.env.LOG_SILENT = '1';

export function sample(morningDate = '2026-05-30'): HandoverRequest {
  const data = JSON.parse(readFileSync(new URL('../data/events.json', import.meta.url), 'utf8'));
  const proseText = readFileSync(new URL('../data/night-logs.md', import.meta.url), 'utf8');
  return { hotel: data.hotel, events: data.events, proseText, morningDate };
}

export async function withServer(gen: Generator, fn: (post: (body: unknown) => Promise<Response>, base: string) => Promise<void>, opts: AppOptions = { rateLimit: { max: 1000, windowMs: 60_000 } }) {
  const server = createApp(gen, opts).listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (body: unknown) => fetch(`${base}/handover`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  try { await fn(post, base); } finally { server.close(); }
}
