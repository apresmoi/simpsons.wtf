import test from 'node:test';
import assert from 'node:assert/strict';
import { applyLabels } from '../src/review/labels.mjs';
import { compactReview, mergeReviews, pairId, shotId, validateAnnotation } from '../src/review/pairs.mjs';
import { buildShotQueue } from '../src/review/shots.mjs';
import { buildVisualPlan } from '../src/playback/visual-plan.mjs';

const seg = (id, character, start, words) => {
  let t = start;
  const list = words.map((w) => {
    const item = { text: w, norm: w.toLowerCase(), start: t, end: +(t + 0.5).toFixed(2) };
    t = item.end;
    return item;
  });
  return { id, kind: 'youtube', videoId: `vid-${id}`, character, text: words.join(' '), start, end: t, words: list };
};

const clipFrom = (s, from = 0, to = s.words.length) => ({
  type: 'dialogue', videoId: s.videoId, sourceId: s.id, character: s.character,
  start: s.words[from].start, end: s.words[to - 1].end,
  srcStart: s.words[from].start, srcEnd: s.words[to - 1].end, srcFrom: from, srcTo: to,
});

const audioGood = (a, b, createdAt = '2026-12-01T10:00:00Z') => {
  const left = clipFrom(a), right = clipFrom(b), id = pairId(left, right);
  return {
    pairId: id, mode: 'audio', verdict: 'good', problemSide: 'none', issues: [],
    heardBefore: '', heardAfter: '', notes: '', createdAt, left, right,
    audition: {
      pairId: id, mode: 'audio', part: 'pair', completed: true, failed: false,
      requested: [{ videoId: left.videoId, start: left.start, end: left.end }, { videoId: right.videoId, start: right.start, end: right.end }],
    },
  };
};

const shotReview = (s, { verdict = 'good', proposedStart, proposedEnd, characterCorrect, actualCharacter, createdAt = '2026-12-01T11:00:00Z' } = {}) => {
  const base = clipFrom(s);
  const shot = {
    ...base,
    ...(proposedStart != null && { proposedStart }),
    ...(proposedEnd != null && { proposedEnd }),
    ...(characterCorrect != null && { characterCorrect }),
    ...(actualCharacter && { actualCharacter }),
  };
  const id = shotId(base);
  return {
    pairId: id, mode: 'visual', verdict, shot, issues: [], notes: '', createdAt,
    audition: {
      pairId: id, mode: 'visual', part: 'shot', completed: true, failed: false,
      requested: [{ videoId: shot.videoId, start: proposedStart ?? shot.start, end: proposedEnd ?? shot.end }],
    },
  };
};

test('voice-confirmed segments rank ahead of unconfirmed segments in shot queue', () => {
  const unconfirmed = seg('u', 'Homero', 0, ['uno', 'dos', 'tres', 'cuatro', 'cinco']);
  const confirmedA = seg('a', 'Homero', 10, ['hola', 'mundo']);
  const confirmedB = seg('b', 'Homero', 20, ['buen', 'dia']);
  const { queue, stats } = buildShotQueue({ segments: [unconfirmed, confirmedA, confirmedB], reviews: [audioGood(confirmedA, confirmedB)] });
  assert.equal(stats.voiceConfirmedCandidates, 2);
  assert.equal(queue[0].voiceConfirmed, true);
  assert.equal(queue[1].voiceConfirmed, true);
  assert.equal(queue[2].shot.sourceId, 'u');
  assert.equal(queue[2].voiceConfirmed, false);
});

test('verified speaking shot feeds buildVisualPlan and compacts cleanly', () => {
  const homer = seg('h1', 'Homero', 5, ['hola', 'a', 'todos', 'aqui']);
  const rev = shotReview(homer, { proposedStart: 5.2, proposedEnd: 6.8 });
  assert.equal(validateAnnotation(rev), true);
  const compacted = mergeReviews([compactReview(rev)]);
  assert.equal(compacted.length, 1);

  const labeled = applyLabels([homer], compacted);
  assert.equal(labeled.stats.visualVerified, 1);
  assert.equal(labeled.segments[0].visualReview.status, 'verified');
  assert.equal(labeled.segments[0].visualReview.start, 5.2);
  assert.equal(labeled.segments[0].visualReview.end, 6.8);

  const plan = buildVisualPlan([{ type: 'dialogue', stepId: 's1', character: 'Homero', start: 0, end: 1.2 }], labeled.segments);
  assert.equal(plan.length, 1);
  assert.equal(plan[0].videoId, 'vid-h1');
  assert.equal(plan[0].start, 5.2);
  assert.equal(buildShotQueue({ segments: [homer], reviews: compacted }).queue.length, 0);
});

test('wrong-speaker shot review updates both voice catalog and verified speaking shots', () => {
  const mislabeled = seg('m1', 'Homero', 1, ['ay', 'homero', 'basta']);
  const rev = shotReview(mislabeled, { verdict: 'good', characterCorrect: false, actualCharacter: 'Marge' });
  const labeled = applyLabels([mislabeled], [rev]);

  const orig = labeled.segments.find((s) => s.id === 'm1');
  const moved = labeled.segments.find((s) => s.reassignedFrom === 'm1');
  assert.ok(orig.words.every((w) => w.ruledOut));
  assert.equal(orig.visualReview.status, 'rejected');
  assert.equal(moved.character, 'Marge');
  assert.equal(moved.visualReview.status, 'verified');
  assert.equal(moved.visualReview.speakingCharacter, 'Marge');
  assert.ok(labeled.voiceConfirmed.get(moved.id) > 0);

  const margePlan = buildVisualPlan([{ type: 'dialogue', stepId: 's1', character: 'Marge', start: 0, end: 1.0 }], labeled.segments);
  assert.equal(margePlan.length, 1);
  assert.equal(margePlan[0].character, 'Marge');
});

test('rejected shot leaves audio words usable while excluding visual shot', () => {
  const offscreen = seg('o1', 'Bart', 2, ['ay', 'caramba', 'amigo']);
  const rev = shotReview(offscreen, { verdict: 'bad' });
  const labeled = applyLabels([offscreen], [rev]);
  assert.equal(labeled.segments[0].visualReview.status, 'rejected');
  assert.ok(labeled.segments[0].words.every((w) => !w.ruledOut));
  assert.equal(buildShotQueue({ segments: [offscreen], reviews: [rev] }).queue.length, 0);
  assert.equal(buildVisualPlan([{ type: 'dialogue', stepId: 's1', character: 'Bart', start: 0, end: 1 }], labeled.segments).length, 0);
});
