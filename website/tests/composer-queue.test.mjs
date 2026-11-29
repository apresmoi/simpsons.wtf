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
