import test from 'node:test';
import assert from 'node:assert/strict';
import { applyLabels } from '../src/review/labels.mjs';
import { clipMemory } from '../src/review/clip-memory.mjs';
import { pairId } from '../src/review/pairs.mjs';
import { coarticulationMatch, createJoinPolicy } from '../src/editor/acoustics.mjs';
import { findPlans } from '../src/editor/variants.mjs';
import { buildComposerQueue, MIN_BRIDGE } from '../src/review/composer-queue.mjs';

const makeSeg = (id, character, words, start = 0, wordDur = 0.5) => {
  let t = start;
  const list = words.map((word) => {
    const item = { word, text: word, norm: word.toLowerCase(), start: +t.toFixed(3), end: +(t + wordDur).toFixed(3) };
    t += wordDur;
    return item;
  });
  return { id, kind: 'youtube', videoId: `v-${id}`, character, text: words.join(' '), start, end: +t.toFixed(3), words: list };
};

const clipOf = (seg, from, to) => ({
  type: 'dialogue', videoId: seg.videoId, sourceId: seg.id, character: seg.character,
  start: seg.words[from].start, end: seg.words[to - 1].end,
  srcStart: seg.words[from].start, srcEnd: seg.words[to - 1].end, srcFrom: from, srcTo: to,
});

const audioReview = (left, right, { blend, verdict = 'good', createdAt = '2026-12-01T12:00:00Z' } = {}) => {
  const id = pairId(left, right);
  return {
    pairId: id, mode: 'audio', verdict, problemSide: verdict === 'good' ? 'none' : 'join',
    issues: [], heardBefore: '', heardAfter: '', notes: '', createdAt, left, right,
    ...(blend !== undefined && { blend }),
    audition: {
      pairId: id, mode: 'audio', part: 'pair', completed: true, failed: false,
      requested: [{ videoId: left.videoId, start: left.start, end: left.end }, { videoId: right.videoId, start: right.start, end: right.end }],
    },
  };
};

test('clipMemory.blendFor resolves exact pair, edge pair, and per-cut exit/entry memory', () => {
  const s1 = makeSeg('s1', 'Homero', ['hola', 'como', 'estas'], 0);
  const s2 = makeSeg('s2', 'Homero', ['mi', 'amigo'], 10);
  const s3 = makeSeg('s3', 'Homero', ['que', 'tal'], 20);
  const left = clipOf(s1, 0, 3), right = clipOf(s2, 0, 2);
  const rev = audioReview(left, right, { blend: { overlap: 0.06, fade: 0.08 } });
  const mem = clipMemory([rev]);

  // Exact pair
  assert.deepEqual(mem.blendFor(left, right), { blend: { overlap: 0.06, fade: 0.08 }, source: 'pair' });
  // Edge match (shorter left ending on same word, shorter right starting on same word)
  assert.deepEqual(mem.blendFor(clipOf(s1, 1, 3), clipOf(s2, 0, 1)), { blend: { overlap: 0.06, fade: 0.08 }, source: 'edge' });
  // Cut memory: same left exit paired with a brand-new right clip inherits left's exit blend
  assert.deepEqual(mem.blendFor(left, clipOf(s3, 0, 2)), { blend: { overlap: 0.06, fade: 0.08 }, source: 'cut' });
  // Unrelated pair has no memory (never locked to previous pair)
  assert.equal(mem.blendFor(clipOf(s3, 0, 2), clipOf(s1, 0, 2)), null);
});

test('coarticulation matching prefers "no [eleonora]" + "elena" over "no [puedo]" + "elena"', () => {
  const goodContext = makeSeg('ele', 'Homero', ['no', 'eleonora'], 0);
  const badContext = makeSeg('pue', 'Homero', ['no', 'puedo'], 10);
  const targetRight = makeSeg('ena', 'Homero', ['elena', 'ven'], 20);
  const segments = [badContext, goodContext, targetRight];
  const labels = applyLabels(segments, []);
  const segById = new Map(segments.map((s) => [s.id, s]));

  const scoreGood = coarticulationMatch(clipOf(goodContext, 0, 1), clipOf(targetRight, 0, 2), segById);
  const scoreBad = coarticulationMatch(clipOf(badContext, 0, 1), clipOf(targetRight, 0, 2), segById);
  assert.ok(scoreGood >= 3 && scoreBad === 0, `expected coarticulation scoreGood>=3, got ${scoreGood} vs ${scoreBad}`);

  const joinPolicy = createJoinPolicy({ labels });
  const plans = findPlans('no elena ven', 'Homero', labels.segments, 'youtube', { limit: 6, joinPolicy });
  assert.equal(plans[0].clips[0].sourceId, 'ele');
});

test('composer queue filters out sub-350ms micro-clips that YouTube cannot reliably crossfade', () => {
  const corpus = Array.from({ length: MIN_BRIDGE }, (_, i) => makeSeg(`x${i}`, 'Lisa', ['el', 'que', 'dice', 'hola'], 100 + i * 10, 0.5));
  const micro = makeSeg('m1', 'Moe', ['el', 'que'], 0, 0.12); // 0.24s total < 0.35s
  const normal = makeSeg('n1', 'Moe', ['dice', 'hola'], 10, 0.5); // 1.0s total >= 0.35s
  const { queue } = buildComposerQueue({
    segments: [...corpus, micro, normal],
    targets: [{ character: 'Moe', text: 'el que dice hola' }],
  });
  assert.deepEqual(queue, []);
});

test('proven-clean edge recombination ranks ahead of unreviewed takes and needs no re-label', () => {
  const aGood = makeSeg('a1', 'Homero', ['yo', 'quiero'], 0);
  const aUnknown = makeSeg('a2', 'Homero', ['yo', 'quiero'], 10);
  const bHelper = makeSeg('b1', 'Homero', ['una', 'duff'], 20);
  const dHelper = makeSeg('d1', 'Homero', ['vamos', 'todos'], 30);
  const cGood = makeSeg('c1', 'Homero', ['ir', 'ahora'], 40);
  const cUnknown = makeSeg('c2', 'Homero', ['ir', 'ahora'], 50);
  const segments = [aUnknown, aGood, bHelper, dHelper, cUnknown, cGood];
  const reviews = [
    audioReview(clipOf(aGood, 0, 2), clipOf(bHelper, 0, 2), { blend: { overlap: 0.05, fade: 0.06 } }),
    audioReview(clipOf(dHelper, 0, 2), clipOf(cGood, 0, 2), { blend: { overlap: 0.03, fade: 0.04 } }),
  ];
  const labels = applyLabels(segments, reviews);
  assert.equal(labels.edgeHealth(clipOf(aGood, 0, 2), clipOf(cGood, 0, 2)).tier, 'proven');
  assert.equal(labels.edgeHealth(clipOf(aUnknown, 0, 2), clipOf(cUnknown, 0, 2)).tier, 'unknown');

  const joinPolicy = createJoinPolicy({ labels });
  const plans = findPlans('yo quiero ir ahora', 'Homero', labels.segments, 'youtube', { limit: 6, joinPolicy });
  assert.equal(plans[0].clips[0].sourceId, 'a1');
  assert.equal(plans[0].clips[1].sourceId, 'c1');

  const corpus = Array.from({ length: MIN_BRIDGE }, (_, i) => makeSeg(`k${i}`, 'Lisa', ['quiero', 'ir'], 100 + i * 10));
  const { queue, phrases } = buildComposerQueue({
    segments: [...corpus, ...segments],
    targets: [{ character: 'Homero', text: 'yo quiero ir ahora' }],
    reviews,
  });
  assert.equal(queue.length, 0);
  assert.equal(phrases.ready, 1);
});
