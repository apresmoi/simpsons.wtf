import test from 'node:test';
import assert from 'node:assert/strict';
import { rankJoins, sayableRuns } from '../src/review/composer-queue.mjs';

test('a line is cut into the runs of 2+ words the voice can say', () => {
  const known = new Set(['hola', 'como', 'estas', 'mi', 'amigo']);
  assert.deepEqual(sayableRuns('Hola, cómo estás querido mi amigo y', known), ['Hola, cómo estás', 'mi amigo']);
  assert.deepEqual(sayableRuns('hola nada', known), []);
});

test('joins shared by many phrases and joins that finish phrases come first', () => {
  const order = rankJoins([
    { joins: ['a', 'x'] }, { joins: ['a', 'y'] }, { joins: ['a', 'z'] },
    { joins: ['solo'] },
    { joins: ['p', 'q', 'r'] },
  ]);
  assert.equal(order[0].key, 'a');
  assert.deepEqual(order.map((o) => o.key).slice(1, 5).sort(), ['solo', 'x', 'y', 'z']);
  assert.deepEqual(order.slice(-3).map((o) => o.key).sort(), ['p', 'q', 'r']);
  assert.equal(order.reduce((n, o) => n + o.completes, 0), 5);
  assert.deepEqual(order[0], { key: 'a', uses: 3, completes: 0 });
});

test('ranking finishes more phrases early than plain order on a mixed set', () => {
  const phrases = Array.from({ length: 60 }, (_, i) => ({ joins: [`j${i % 7}`, `k${i % 11}`, ...(i % 3 ? [] : [`u${i}`])] }));
  const done = (order) => { const left = phrases.map((p) => new Set(p.joins)); let n = 0; return order.map((j) => { for (const s of left) if (s.delete(j) && !s.size) n++; return n; }); };
  const ranked = done(rankJoins(phrases).map((o) => o.key)), plain = done([...new Set(phrases.flatMap((p) => p.joins))]);
  const area = (xs) => xs.reduce((a, b) => a + b, 0);
  assert.equal(ranked.at(-1), 60);
  assert.ok(area(ranked) > area(plain), JSON.stringify({ ranked, plain }));
});

test('a voice with few good labels only gets joins between pieces of 2+ words', async () => {
  const { buildComposerQueue } = await import('../src/review/composer-queue.mjs');
  const words = (list, t0) => list.split(' ').map((word, i) => ({ word, start: t0 + i * .5, end: t0 + i * .5 + .4 }));
  const seg = (id, text, t0) => ({ id, kind: 'youtube', videoId: 'v', character: 'Moe', start: t0, end: t0 + 5, words: words(text, t0) });
  const segments = [seg('a', 'que hay de nuevo', 0), seg('b', 'por favor', 10), seg('c', 'que', 20), seg('d', 'hay', 30)];
  const { queue } = buildComposerQueue({ segments, targets: [{ character: 'Moe', text: 'que hay por favor' }, { character: 'Moe', text: 'hay que' }] });
  assert.ok(queue.length > 0);
  for (const item of queue) for (const c of [item.left, item.right]) assert.ok(c.srcTo - c.srcFrom >= 2, JSON.stringify(item));
});

test('every queued side has 2 or 3 words, widened from its source with the padding kept', async () => {
  const { buildComposerQueue, widen } = await import('../src/review/composer-queue.mjs');
  const words = (list, t0) => list.split(' ').map((word, i) => ({ word, start: t0 + i, end: t0 + i + .8 }));
  const seg = (id, text, t0) => ({ id, kind: 'youtube', videoId: 'v', character: 'Moe', start: t0, end: t0 + 9, words: words(text, t0) });
  const a = seg('a', 'yo digo que', 0);
  const w = widen({ sourceId: 'a', srcFrom: 2, srcTo: 3, start: 1.9, end: 2.9, srcStart: 2, srcEnd: 2.8, text: 'que' }, a, 'left');
  assert.deepEqual([w.srcFrom, w.srcTo, w.text, +w.start.toFixed(3), w.end, w.srcStart], [0, 3, 'yo digo que', -.1, 2.9, 0]);
  const segments = [a, seg('b', 'le dije', 20), seg('c', 'que', 40), seg('d', 'le', 50)];
  const { queue } = buildComposerQueue({ segments, reviews: Array.from({ length: 40 }, () => ({ verdict: 'good', left: { character: 'Moe' } })),
    targets: [{ character: 'Moe', text: 'que le dije yo' }, { character: 'Moe', text: 'le que' }] });
  assert.ok(queue.length > 0);
  for (const item of queue) for (const c of [item.left, item.right]) assert.ok(c.srcTo - c.srcFrom >= 2, JSON.stringify(item));
});
