import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeGenerator } from '../src/handover.js';
import { DailyBudget, RateLimiter } from '../src/limits.js';
import { anthropicAnalyzer } from '../src/model.js';
import { sample, withServer } from './helpers.js';

const ok = async (r: { morningDate: string }) => ({ morningDate: r.morningDate, items: [], sources: {}, warnings: [] });

test('rate limit returns 429 and resets after the window', async () => {
  await withServer(ok, async (post) => {
    assert.equal((await post(sample())).status, 200);
    assert.equal((await post(sample())).status, 200);
    const res = await post(sample());
    assert.equal(res.status, 429);
    assert.ok(res.headers.get('retry-after'));
  }, { rateLimit: { max: 2, windowMs: 60_000 } });

  let t = 0;
  const rl = new RateLimiter(1, 1000, () => t);
  assert.equal(rl.take('a'), 0);
  assert.equal(rl.take('a'), 1);
  assert.equal(rl.take('b'), 0);
  t = 1000;
  assert.equal(rl.take('a'), 0);
});

test('rate limit keys on the Cloudflare client IP only behind Render', async () => {
  const send = (base: string, ip: string) => fetch(`${base}/handover`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip }, body: '{}',
  }).then((r) => r.status);
  const rateLimit = { max: 1, windowMs: 60_000 };
  await withServer(ok, async (_p, base) => {
    assert.equal(await send(base, '1.1.1.1'), 400);
    assert.equal(await send(base, '2.2.2.2'), 400);
    assert.equal(await send(base, '1.1.1.1'), 429);
  }, { rateLimit, behindRender: true });
  await withServer(ok, async (_p, base) => {
    assert.equal(await send(base, '1.1.1.1'), 400);
    assert.equal(await send(base, '2.2.2.2'), 429);
  }, { rateLimit, behindRender: false });
});

test('daily cap stops model calls, including retries', async () => {
  let calls = 0;
  const analyze = anthropicAnalyzer({
    apiKey: 'test', budget: new DailyBudget(1),
    fetchImpl: (async () => { calls++; return new Response('{}', { status: 500 }); }) as typeof fetch,
  });
  await withServer(makeGenerator(analyze), async (post) => {
    const res = await post(sample());
    assert.equal(res.status, 429);
    assert.equal((await res.json()).reason, 'daily_model_limit');
    assert.equal((await post(sample())).status, 429);
  });
  assert.equal(calls, 1);

  let t = Date.parse('2027-01-01T23:00:00Z');
  const b = new DailyBudget(1, () => t);
  assert.ok(b.take());
  assert.ok(!b.take());
  t += 2 * 3600_000;
  assert.ok(b.take());
});

test('oversized requests are rejected', async () => {
  await withServer(ok, async (post) => {
    const res = await post({ ...sample(), proseText: 'x'.repeat(1_100_000) });
    assert.equal(res.status, 413);
  });
});
