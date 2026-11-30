import test from 'node:test';
import assert from 'node:assert/strict';
import { applyLabels } from '../src/review/labels.mjs';
import { mergeReviews, pairId } from '../src/review/pairs.mjs';
import { createJoinPolicy, APPROVED_BONUS } from '../src/editor/acoustics.mjs';
import { findPlans } from '../src/editor/variants.mjs';
import { composeScene } from '../src/editor/scene.mjs';

// Two takes of each word; the composer must pick by labels, not by catalog order.
const seg = (id, videoId, words) => ({ id, kind: 'youtube', character: 'Homer', videoId, start: words[0][1], end: words.at(-1)[2],
  words: words.map(([word, start, end]) => ({ word, start, end, alignmentScore: 1 })) });
const segments = [
  seg('a', 'aaaaaaaaaaa', [['x', 0, .5], ['hola', 1, 2], ['y', 2.5, 3]]),
  seg('b', 'bbbbbbbbbbb', [['x', 0, .5], ['mundo', 1, 2], ['y', 2.5, 3]]),
  seg('c', 'ccccccccccc', [['x', 0, .5], ['hola', 1, 2], ['y', 2.5, 3]]),
  seg('d', 'ddddddddddd', [['x', 0, .5], ['mundo', 1, 2], ['y', 2.5, 3]]),
];
// Reviewed clips carry padded playback times (start/end) and word times (srcStart/srcEnd), like the labeler saves.
const cut = (id, extra = {}) => ({ videoId: id.repeat(11), sourceId: id, character: 'Homer', start: .9, end: 2.12, srcStart: 1, srcEnd: 2, ...extra });
const review = (left, right, verdict, extra = {}) => {
  const id = pairId(left, right);
  const requested = [left, right].map((c) => ({ videoId: c.videoId, start: c.proposedStart ?? c.start, end: c.proposedEnd ?? c.end }));
  return { pairId: id, left, right, mode: 'audio', verdict, problemSide: 'none', issues: [], heardBefore: '', heardAfter: '', notes: '', createdAt: '2026-11-28T12:00:00Z',
    audition: { pairId: id, mode: 'audio', part: 'pair', completed: true, failed: false, requested }, ...extra };
};
const plan = (reviews) => {
  const labels = applyLabels(segments, reviews);
  return findPlans('hola mundo', 'Homer', labels.segments, 'youtube', { joinPolicy: createJoinPolicy({ labels }) });
};
const sources = (p) => p.clips.map((c) => c.sourceId).join('+');

test('a good label matches by words despite padded times and becomes the first pick', () => {
  assert.notEqual(sources(plan([])[0]), 'c+d');
  const good = review(cut('c'), cut('d'), 'good');
  assert.equal(sources(plan([good])[0]), 'c+d');
  const labels = applyLabels(segments, [good]);
  assert.equal(createJoinPolicy({ labels })(plan([good])[0].clips[0], plan([good])[0].clips[1]).penalty, APPROVED_BONUS);
});

test('a bad label in either mode removes that join from every plan', () => {
  for (const mode of ['audio', 'audiovisual']) {
    const bad = review(cut('a'), cut('b'), 'bad', { mode });
    bad.audition.mode = mode;
    assert.ok(plan([bad]).every((p) => sources(p) !== 'a+b'), mode);
  }
});

test('a clip heard as the wrong character is never used, alone or inside a longer span', () => {
  const wrong = review(cut('a', { characterCorrect: false }), cut('b'), 'bad');
  assert.ok(plan([wrong]).every((p) => !p.clips.some((c) => c.sourceId === 'a')));
  const labels = applyLabels(segments, [wrong]);
  assert.equal(labels.clipAllowed({ sourceId: 'a', srcFrom: 0, srcTo: 3 }), false);
  assert.equal(labels.clipAllowed({ sourceId: 'a', srcFrom: 2, srcTo: 3 }), true);
});

test('proposed bounds fix the word and play exactly, with no padding added', () => {
  const fixed = review(cut('c', { proposedStart: .95, proposedEnd: 2.05 }), cut('d'), 'good');
  const labels = applyLabels(segments, [fixed]);
  const word = labels.segments.find((s) => s.id === 'c').words[1];
  assert.deepEqual([word.start, word.end, word.startFixed, word.endFixed], [.95, 2.05, true, true]);
  assert.equal(segments[2].words[1].start, 1, 'original catalog is untouched');
  const scene = composeScene([{ id: 's', character: 'Homer', text: 'hola mundo' }], { segments: labels.segments, kind: 'youtube', joinPolicy: createJoinPolicy({ labels }) });
  const first = scene.clips[0];
  assert.equal(first.sourceId, 'c');
  assert.deepEqual([first.start, first.end], [.95, 2.05]);
  assert.equal(scene.joins[0].status, 'approved');
});

test('merging labels keeps one copy per pair, mode and time', () => {
  const a = review(cut('a'), cut('b'), 'good'), b = review(cut('c'), cut('d'), 'bad', { createdAt: '2026-11-28T13:00:00Z' });
  assert.equal(mergeReviews([a], [a, b], [{ junk: true }]).length, 2);
});

test('naming who really speaks turns the flagged words into a take for that character', () => {
  assert.equal(findPlans('hola', 'Bart', segments, 'youtube').length, 0);
  const moved = review(cut('a', { characterCorrect: false, actualCharacter: 'Bart' }), cut('b'), 'bad');
  const labels = applyLabels(segments, [moved]);
  assert.equal(labels.stats.reassigned, 1);
  const [take] = findPlans('hola', 'Bart', labels.segments, 'youtube', { joinPolicy: createJoinPolicy({ labels }) });
  assert.equal(take.clips[0].videoId, 'aaaaaaaaaaa');
  assert.ok(findPlans('hola', 'Homer', labels.segments, 'youtube', { joinPolicy: createJoinPolicy({ labels }) }).every((p) => p.clips[0].sourceId !== 'a'));
});

test('the overlap and fade of a good audio label play on that join in the editor', () => {
  const good = review(cut('c'), cut('d'), 'good', { blend: { overlap: .04, fade: .05 } });
  const labels = applyLabels(segments, [good]);
  const scene = composeScene([{ id: 's', character: 'Homer', text: 'hola mundo' }], { segments: labels.segments, kind: 'youtube', joinPolicy: createJoinPolicy({ labels }) });
  assert.equal(scene.clips.map((c) => c.sourceId).join('+'), 'c+d');
  assert.deepEqual(scene.clips[1].blend, { overlap: .04, fade: .05 });
  assert.equal(scene.clips[0].blend, undefined);
  const later = review(cut('c'), cut('d'), 'good', { createdAt: '2026-11-29T12:00:00Z' });
  assert.equal(applyLabels(segments, [good, later]).pairBlend(scene.clips[0], scene.clips[1]), null);
});

test('unlabeled joins get the default blend; approved joins without one stay plain cuts', async () => {
  const { DEFAULT_BLEND } = await import('../src/playback/blend.mjs');
  const compose = (reviews) => { const labels = applyLabels(segments, reviews);
    return composeScene([{ id: 's', character: 'Homer', text: 'hola mundo' }], { segments: labels.segments, kind: 'youtube', joinPolicy: createJoinPolicy({ labels }) }); };
  assert.deepEqual(compose([]).clips[1].blend, DEFAULT_BLEND);
  assert.equal(compose([review(cut('c'), cut('d'), 'good')]).clips[1].blend, undefined);
});

test('a cut marked bad everywhere blocks clips cut on its edges, not words inside longer clips', () => {
  const bad = review(cut('a', { srcFrom: 1, srcTo: 2, cutBad: true }), cut('b'), 'bad');
  const labels = applyLabels(segments, [bad]);
  assert.equal(labels.clipAllowed({ sourceId: 'a', srcFrom: 1, srcTo: 2 }), false);
  assert.equal(labels.clipAllowed({ sourceId: 'a', srcFrom: 1, srcTo: 3 }), false);
  assert.equal(labels.clipAllowed({ sourceId: 'a', srcFrom: 0, srcTo: 2 }), false);
  assert.equal(labels.clipAllowed({ sourceId: 'a', srcFrom: 0, srcTo: 3 }), true);
  assert.ok(plan([bad]).every((p) => !p.clips.some((c) => c.sourceId === 'a')));
});

test('a label covers every cut meeting at the same edge words; a bad side stays with its exact pieces', () => {
  const span = (id, from, to) => ({ sourceId: id, srcFrom: from, srcTo: to });
  const wide = [cut('c', { srcFrom: 0, srcTo: 2, start: 0, srcStart: 0 }), cut('d', { srcFrom: 1, srcTo: 3, end: 3.12, srcEnd: 3 })];
  const good = applyLabels(segments, [review(...wide, 'good', { blend: { overlap: .04, fade: .1 } })]);
  assert.equal(good.pairVerdicts(span('c', 1, 2), span('d', 1, 2)).audio, 'good');
  assert.deepEqual(good.pairBlend(span('c', 1, 2), span('d', 1, 2)), { overlap: .04, fade: .1 });
  assert.equal(good.pairVerdicts(span('c', 1, 2), span('d', 2, 3)).audio, 'unknown');
  const sideBad = applyLabels(segments, [review(...wide, 'bad', { problemSide: 'left' })]);
  assert.equal(sideBad.pairVerdicts(span('c', 1, 2), span('d', 1, 2)).audio, 'unknown');
  assert.equal(sideBad.pairVerdicts(span('c', 0, 2), span('d', 1, 3)).audio, 'bad');
  const joinBad = applyLabels(segments, [review(...wide, 'bad', { problemSide: 'join' })]);
  assert.equal(joinBad.pairVerdicts(span('c', 1, 2), span('d', 1, 2)).audio, 'bad');
});

test('a saved take whose join was later labeled bad falls back to an allowed take and still plays', () => {
  const saved = findPlans('hola mundo', 'Homer', segments, 'youtube', { limit: 12 }).find((p) => sources(p) === 'a+b');
  const labels = applyLabels(segments, [review(cut('a'), cut('b'), 'bad', { problemSide: 'join' })]);
  const scene = composeScene([{ id: 's', character: 'Homer', text: 'hola mundo', take: saved.id }],
    { segments: labels.segments, kind: 'youtube', joinPolicy: createJoinPolicy({ labels }) });
  assert.equal(scene.steps[0].takeLost, true);
  assert.equal(scene.playable, true, scene.errors.join());
  assert.notEqual(scene.clips.map((c) => c.sourceId).join('+'), 'a+b');
});

test('a word only heard as another voice is marked missing while typing, not failed at play time', () => {
  const one = [seg('a', 'aaaaaaaaaaa', [['x', 0, .5], ['hola', 1, 2], ['y', 2.5, 3]]), seg('b', 'bbbbbbbbbbb', [['x', 0, .5], ['mundo', 1, 2], ['y', 2.5, 3]])];
  const labels = applyLabels(one, [review(cut('a'), cut('b', { characterCorrect: false }), 'bad', { problemSide: 'right' })]);
  const scene = composeScene([{ id: 's', character: 'Homer', text: 'hola mundo' }],
    { segments: labels.segments, kind: 'youtube', joinPolicy: createJoinPolicy({ labels }) });
  assert.deepEqual(scene.missing.map((m) => m.word), ['mundo']);
  assert.equal(scene.clips.some((c) => c.sourceId === 'b'), false);
});
