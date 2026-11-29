import test from 'node:test';
import assert from 'node:assert/strict';
import { clipMemory, ruledOut } from '../src/review/clip-memory.mjs';
import { pairId } from '../src/review/pairs.mjs';

const clip = (sourceId, srcFrom, srcTo, extra = {}) => ({ videoId: 'v'.repeat(11), sourceId, character: 'Homero', start: 1, end: 2, srcFrom, srcTo, ...extra });
const review = (left, right, createdAt = '2026-11-28T10:00:00Z') => ({ pairId: pairId(left, right), left, right, mode: 'audio', verdict: 'good', problemSide: 'none', issues: [], heardBefore: '', heardAfter: '', notes: '', createdAt });

test('a fixed edge carries over to any clip that starts or ends on the same word', () => {
  // "hola como andas" = words 0..3; start fixed on "hola", end fixed on "andas".
  const memory = clipMemory([review(clip('a', 0, 3, { proposedStart: .9, proposedEnd: 2.2, proposedText: 'hola cómo andás' }), clip('b', 0, 1))]);
  assert.deepEqual(memory.get(clip('a', 0, 2)), { proposedStart: .9 }, '"hola como" keeps the known start');
  assert.deepEqual(memory.get(clip('a', 2, 3)), { proposedEnd: 2.2 }, '"andas" keeps the known end');
  assert.equal(memory.get(clip('a', 1, 2)), null, '"como" has no known edge');
  assert.equal(memory.get(clip('a', 0, 3)).proposedText, 'hola cómo andás', 'text only for the exact clip');
  assert.equal(memory.get(clip('a', 0, 2)).proposedText, undefined);
});

test('latest fix of an edge wins', () => {
  const memory = clipMemory([review(clip('a', 0, 1, { proposedStart: .9 }), clip('b', 0, 1)), review(clip('a', 0, 2, { proposedStart: .95 }), clip('c', 0, 1), '2026-11-28T11:00:00Z')]);
  assert.equal(memory.get(clip('a', 0, 1)).proposedStart, .95);
});

test('a speaker flag covers the clips inside it; partial overlap is wrong with unknown speaker', () => {
  const memory = clipMemory([review(clip('a', 0, 3, { characterCorrect: false, actualCharacter: 'Bart' }), clip('b', 0, 1))]);
  assert.deepEqual(memory.get(clip('a', 0, 2)), { characterCorrect: false, actualCharacter: 'Bart' });
  assert.deepEqual(memory.get(clip('a', 2, 5)), { characterCorrect: false });
  assert.equal(ruledOut({ character: 'Homero', left: clip('a', 1, 2), right: clip('c', 0, 1) }, memory), true);
  assert.equal(ruledOut({ character: 'Bart', left: clip('a', 1, 2), right: clip('c', 0, 1) }, memory), false);
  assert.equal(ruledOut({ character: 'Homero', left: clip('a', 3, 4), right: clip('c', 0, 1) }, memory), false);
});

test('a cut marked bad everywhere rules out every queued pair cut on its edges', async () => {
  const { pairId } = await import('../src/review/pairs.mjs');
  const c = (source, from, to, extra = {}) => ({ videoId: 'v'.repeat(11), sourceId: source, character: 'Homero', start: from, end: to, srcFrom: from, srcTo: to, ...extra });
  const left = c('y', 4, 5, { cutBad: true }), right = c('z', 0, 1);
  const memory = clipMemory([{ pairId: pairId(left, right), left, right, mode: 'audio', verdict: 'bad', problemSide: 'join', issues: [], heardBefore: '', heardAfter: '', notes: '', createdAt: '2026-11-29T10:00:00Z' }]);
  assert.equal(ruledOut({ character: 'Homero', left: c('q', 0, 1), right: c('y', 4, 5) }, memory), true);
  assert.equal(ruledOut({ character: 'Homero', left: c('y', 4, 6), right: c('q', 0, 1) }, memory), true);
  assert.equal(ruledOut({ character: 'Homero', left: c('y', 3, 6), right: c('q', 0, 1) }, memory), false);
});
