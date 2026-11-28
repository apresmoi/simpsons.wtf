import test from 'node:test';
import assert from 'node:assert/strict';
import { clipMemory, heardAsSomeoneElse } from '../src/review/clip-memory.mjs';
import { pairId } from '../src/review/pairs.mjs';

const clip = (sourceId, srcFrom, extra = {}) => ({ videoId: 'v'.repeat(11), sourceId, character: 'Homero', start: 1, end: 2, srcFrom, srcTo: srcFrom + 1, ...extra });
const review = (left, right, createdAt) => ({ pairId: pairId(left, right), left, right, mode: 'audio', verdict: 'good', problemSide: 'none', issues: [], heardBefore: '', heardAfter: '', notes: '', createdAt });

test('a fix made in one pair is remembered for the same clip, latest judgement wins', () => {
  const fixed = clip('a', 0, { proposedEnd: 1.8, proposedText: 'hola' });
  let memory = clipMemory([review(fixed, clip('b', 0), '2026-11-28T10:00:00Z')]);
  assert.deepEqual(memory.get('a#0-1'), { proposedEnd: 1.8, proposedText: 'hola' });
  assert.deepEqual(memory.get('b#0-1'), {});
  assert.equal(memory.get('a#1-2'), undefined, 'different words are a different clip');
  memory = clipMemory([review(fixed, clip('b', 0), '2026-11-28T10:00:00Z'), review(clip('a', 0), clip('c', 0), '2026-11-28T11:00:00Z')]);
  assert.deepEqual(memory.get('a#0-1'), {}, 'reset later means the original was fine');
});

test('pairs with a clip heard as someone else are skipped, unless it is the queued character', () => {
  const wrong = clip('a', 0, { characterCorrect: false, actualCharacter: 'Bart' });
  const memory = clipMemory([review(wrong, clip('b', 0), '2026-11-28T10:00:00Z')]);
  assert.equal(heardAsSomeoneElse({ character: 'Homero', left: clip('a', 0), right: clip('c', 0) }, memory), true);
  assert.equal(heardAsSomeoneElse({ character: 'Bart', left: clip('a', 0), right: clip('c', 0) }, memory), false);
  assert.equal(heardAsSomeoneElse({ character: 'Homero', left: clip('c', 0), right: clip('b', 0) }, memory), false);
});
