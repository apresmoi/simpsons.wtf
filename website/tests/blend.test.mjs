import test from 'node:test';
import assert from 'node:assert/strict';
import { blendTimes, joinGain, normalizeBlend } from '../src/playback/blend.mjs';

test('no blend is a plain cut at full volume', () => {
  const t = blendTimes(null, null, 1);
  assert.deepEqual(t, { overlap: 0, fadeIn: 0, fadeOut: 0 });
  assert.equal(joinGain(0.99, 1, 0.5, 0, 0), 1);
});

test('equal-power crossfade keeps combined power steady', () => {
  const fade = 0.06, end = 2;
  for (const p of [0, 0.25, 0.5, 0.75, 1]) {
    const out = joinGain(end - fade + p * fade, end, 1, 0, fade);
    const inn = joinGain(0, 9, p * fade, fade, 0);
    assert.ok(Math.abs(out ** 2 + inn ** 2 - 1) < 1e-9);
  }
  assert.equal(joinGain(end, end, 1, 0, fade) < 1e-9, true);
});

test('overlap and fades never exceed half the clip', () => {
  assert.deepEqual(blendTimes({ fade: 0.2 }, { overlap: 0.3, fade: 0.3 }, 0.2), { overlap: 0.1, fadeIn: 0.1, fadeOut: 0.1 });
});

test('saved blends are clamped and zero means none', () => {
  assert.equal(normalizeBlend({ overlap: 0, fade: 0 }), null);
  assert.deepEqual(normalizeBlend({ overlap: 0.9, fade: 0.04 }), { overlap: 0.25, fade: 0.04 });
});

test('the media clock moves smoothly between jumpy YouTube updates', async () => {
  const { mediaClock } = await import('../src/playback/blend.mjs');
  let t = 0; const clock = mediaClock(() => t);
  assert.equal(clock(10), 10);
  t = 100; assert.ok(Math.abs(clock(10) - 10.1) < 1e-9);
  t = 250; assert.ok(Math.abs(clock(10.26) - 10.26) < 1e-9);
  t = 266; assert.ok(Math.abs(clock(10.26) - 10.276) < 1e-9);
});
