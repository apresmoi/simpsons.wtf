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

test('every join pairs two real pieces of the phrase, 2+ words each, never a lone "que" or "le"', async () => {
  const { buildComposerQueue } = await import('../src/review/composer-queue.mjs');
  const words = (list, t0) => list.split(' ').map((word, i) => ({ word, start: t0 + i, end: t0 + i + .8 }));
  const seg = (id, text, t0) => ({ id, kind: 'youtube', videoId: 'v', character: 'Moe', start: t0, end: t0 + 9, words: words(text, t0) });
  const said = [0, 1, 2].map((i) => ({ ...seg(`x${i}`, 'hay por ahi que le', 100 + i * 10), character: 'Lisa' }));
  const segments = [...said, seg('a', 'que hay del limonero', 0), seg('b', 'por favor', 10), seg('c', 'que', 20), seg('d', 'hay', 30), seg('e', 'le dije', 40)];
  const { queue } = buildComposerQueue({ segments, targets: [{ character: 'Moe', text: 'que hay por favor' }, { character: 'Moe', text: 'hay que le dije' }] });
  assert.deepEqual(queue.map((q) => q.targetText), ['que hay por favor']);
  assert.deepEqual([queue[0].left.text, queue[0].right.text], ['que hay', 'por favor']);
});

test('a join never crosses the end of a sentence', async () => {
  const { buildComposerQueue } = await import('../src/review/composer-queue.mjs');
  const words = (list, t0) => list.split(' ').map((word, i) => ({ word, start: t0 + i, end: t0 + i + .8 }));
  const seg = (id, text, t0) => ({ id, kind: 'youtube', videoId: 'v', character: 'Moe', start: t0, end: t0 + 9, words: words(text, t0) });
  const segments = [seg('a', 'sean así.', 0), seg('b', 'hay un', 10)];
  const { queue } = buildComposerQueue({ segments, targets: [{ character: 'Moe', text: 'sean así. hay un' }] });
  assert.deepEqual(queue, []);
});

test('only joins whose two meeting words are commonly said together are queued', async () => {
  const { buildComposerQueue, MIN_BRIDGE } = await import('../src/review/composer-queue.mjs');
  const words = (list, t0) => list.split(' ').map((word, i) => ({ word, start: t0 + i, end: t0 + i + .8 }));
  const seg = (id, text, t0, character = 'Moe') => ({ id, kind: 'youtube', videoId: 'v', character, start: t0, end: t0 + 9, words: words(text, t0) });
  const corpus = Array.from({ length: MIN_BRIDGE }, (_, i) => seg(`x${i}`, 'que hay de nuevo', 100 + i * 10, 'Lisa'));
  const segments = [...corpus, seg('a', 'dime que hay', 0), seg('b', 'de nuevo', 10), seg('c', 'el limonero', 20), seg('d', 'tengo frio', 30)];
  const { queue } = buildComposerQueue({ segments, targets: [{ character: 'Moe', text: 'que hay de nuevo' }, { character: 'Moe', text: 'el limonero tengo frio' }] });
  assert.deepEqual(queue.map((q) => q.targetText), ['que hay de nuevo']);
});

test('a join likely heard as good comes before an equally useful one likely heard as bad', () => {
  const phrases = [{ joins: ['risky'] }, { joins: ['safe'] }];
  assert.deepEqual(rankJoins(phrases).map((o) => o.key), ['risky', 'safe']);
  const chance = { risky: .2, safe: .9 };
  assert.deepEqual(rankJoins(phrases, (k) => chance[k]).map((o) => o.key), ['safe', 'risky']);
  // Usefulness still counts: a join three phrases need beats a safer one only one phrase needs.
  const shared = [{ joins: ['risky'] }, { joins: ['risky'] }, { joins: ['risky'] }, { joins: ['safe'] }];
  assert.equal(rankJoins(shared, (k) => chance[k])[0].key, 'safe');
  assert.equal(rankJoins(shared, (k) => ({ risky: .5, safe: .9 })[k])[0].key, 'risky');
});
