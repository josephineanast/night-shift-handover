import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GenerationError } from '../src/app.js';
import { sample, withServer } from './helpers.js';

const ok = async (r: { morningDate: string }) => ({ morningDate: r.morningDate, items: [], sources: {}, warnings: [] });

test('rejects malformed and invalid input with 4xx', async () => {
  await withServer(ok, async (post) => {
    const s = sample();
    const ev = s.events[0]!;
    const cases: unknown[] = [
      '{not json',
      [],
      { ...s, morningDate: '2026-02-30' },
      { ...s, morningDate: 20260530 },
      { ...s, events: 'nope' },
      { ...s, proseText: 5 },
      { ...s, hotel: { ...s.hotel, timezone: 'Mars' } },
      { ...s, events: [{ ...ev, timestamp: 'yesterday' }] },
      { ...s, events: [{ ...ev, timestamp: '2026-13-01T00:00:00+08:00' }] },
      { ...s, events: [{ ...ev, room: 12 }] },
      { ...s, events: [ev, ev] },
    ];
    for (const c of cases) {
      const res = await post(c);
      assert.equal(res.status, 400, JSON.stringify(c).slice(0, 80));
    }
    assert.equal((await post(s)).status, 200);
  });
});

test('generation failures are 5xx', async () => {
  await withServer(async () => { throw new GenerationError('model_timeout', 504); }, async (post) => {
    const res = await post(sample());
    assert.equal(res.status, 504);
    assert.equal((await res.json()).error, 'generation_failed');
  });
  await withServer(async () => { throw new Error('boom'); }, async (post) => {
    assert.equal((await post(sample())).status, 500);
  });
});
