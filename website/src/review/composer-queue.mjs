// Labeling queue built from what the editor would actually play, ordered so the fewest labels make the
// most phrases fully verified. Labels then feed straight back into the same composer.
import { findPlans } from '../editor/variants.mjs';
import { composeScene } from '../editor/scene.mjs';
import { createJoinPolicy } from '../editor/acoustics.mjs';
import { normalizeName, tokenize } from '../editor/compiler.mjs';
import { applyLabels } from './labels.mjs';
import { pairId } from './pairs.mjs';

const KEEP = ['type', 'videoId', 'sourceId', 'character', 'text', 'start', 'end', 'srcStart', 'srcEnd', 'srcFrom', 'srcTo', 'words', 'kind'];
const pick = (clip) => Object.fromEntries(KEEP.filter((k) => clip[k] !== undefined).map((k) => [k, clip[k]]));
// Labels hold for every cut meeting at the same two edge words, so queue items are keyed by those.
const edgeOf = (left, right) => `${left.sourceId}#${left.srcTo - 1}>${right.sourceId}#${right.srcFrom}`;
export const SIDE_WORDS = 3;

/** Show a join with up to 3 words per side from the same source, so it is judged in context. Padding is kept. */
export function widen(clip, seg, side) {
  const words = seg?.words;
  if (!Array.isArray(words) || clip.srcTo - clip.srcFrom >= SIDE_WORDS) return clip;
  const from = side === 'left' ? Math.max(0, clip.srcTo - SIDE_WORDS) : clip.srcFrom;
  const to = side === 'left' ? clip.srcTo : Math.min(words.length, clip.srcFrom + SIDE_WORDS);
  const shiftStart = words[from].start - words[clip.srcFrom].start, shiftEnd = words[to - 1].end - words[clip.srcTo - 1].end;
  const span = words.slice(from, to).map(({ word, start, end }) => ({ word, start, end }));
  return { ...clip, srcFrom: from, srcTo: to, words: span, text: span.map((w) => w.word).join(' '),
    start: clip.start + shiftStart, end: clip.end + shiftEnd,
    ...(clip.srcStart != null && { srcStart: clip.srcStart + shiftStart }), ...(clip.srcEnd != null && { srcEnd: clip.srcEnd + shiftEnd }) };
}
/** Until a voice has this many good labels, its queue only joins pieces of 2+ words: each label then
 * checks more of that voice at once, and short words like "por" or "que" wait until the voice is known. */
export const WARMUP_LABELS = 30;
const windows = (run) => {
  const w = run.split(/\s+/);
  if (w.length <= 6) return [run];
  const out = [];
  for (let n = 4; n <= 6; n++) for (let i = 0; i + n <= w.length; i++) out.push(w.slice(i, i + n).join(' '));
  return out;
};
// Words lifted from one place need no label, so a warm-up phrase must join at least two pieces.
const chunky = (plan) => plan.clips.length > 1 && plan.clips.every((c) => c.srcTo - c.srcFrom >= 2);

/** The parts of a line a character can already say: runs of 2+ known words between missing ones. */
export function sayableRuns(text, known) {
  const runs = [];
  let run = [];
  for (const t of tokenize(text)) {
    if (known.has(t.norm)) { run.push(t.raw); continue; }
    if (run.length > 1) runs.push(run.join(' '));
    run = [];
  }
  if (run.length > 1) runs.push(run.join(' '));
  return runs;
}

/**
 * Greedy set cover: a join's value is the sum, over phrases that need it, of 1 / (that phrase's joins
 * still unlabeled). Labeling the best join first finishes shared and nearly-done phrases soonest.
 * phrases: [{joins: Set<key>}]. Returns [{key, uses, completes}] in labeling order.
 */
export function rankJoins(phrases) {
  const left = phrases.map((p) => new Set(p.joins)), byJoin = new Map(), score = new Map();
  left.forEach((set, i) => {
    for (const j of set) {
      if (!byJoin.has(j)) byJoin.set(j, []);
      byJoin.get(j).push(i);
      score.set(j, (score.get(j) || 0) + 1 / set.size);
    }
  });
  const order = [];
  while (score.size) {
    let best = null, bestScore = -1;
    for (const [j, v] of score) if (v > bestScore + 1e-12 || (Math.abs(v - bestScore) <= 1e-12 && j < best)) { best = j; bestScore = v; }
    const users = byJoin.get(best);
    score.delete(best);
    let completes = 0;
    for (const i of users) {
      const set = left[i], before = set.size;
      set.delete(best);
      if (!set.size) { completes++; continue; }
      // The phrase's other joins are now each worth more: it is one label closer to done.
      for (const k of set) score.set(k, score.get(k) + 1 / set.size - 1 / before);
    }
    order.push({ key: best, uses: users.length, completes });
  }
  return order;
}

/**
 * targets: [{character, text}]. Every line is cut into the runs each character can say, then the
 * editor's first take for each run decides which joins need a label.
 * Returns {queue: [{id, character, targetText, left, right, uses, completes}], phrases: {total, ready}}.
 * @param {{segments: any[], targets: any[], reviews?: any[], limit?: number}} options
 */
export function buildComposerQueue({ segments, targets, reviews = [], limit = 400 }) {
  const labels = applyLabels(segments, reviews), joinPolicy = createJoinPolicy({ labels });
  const byId = new Map(labels.segments.map((seg) => [seg.id, seg]));
  const vocab = new Map();
  for (const seg of labels.segments) {
    if (seg.kind !== 'youtube') continue;
    const key = normalizeName(seg.character);
    if (!vocab.has(key)) vocab.set(key, new Set());
    for (const w of seg.words || []) vocab.get(key).add(tokenize(w.word)[0]?.norm);
  }
  const goodLabels = new Map();
  for (const r of reviews) if (r.verdict === 'good' && r.left?.character) {
    const key = normalizeName(r.left.character);
    goodLabels.set(key, (goodLabels.get(key) || 0) + 1);
  }
  const phrases = [], items = new Map(), seen = new Set();
  for (const { character, text } of targets) {
    const warmup = (goodLabels.get(normalizeName(character || '')) || 0) < WARMUP_LABELS;
    const known = vocab.get(normalizeName(character || ''));
    if (!known || !text?.trim()) continue;
    // A new voice learns from short phrases: every 4 to 6 word window of what it can say.
    const runs = sayableRuns(text, known);
    for (const run of warmup ? runs.flatMap(windows) : runs) {
      const line = `${normalizeName(character)}\0${run.toLowerCase()}`;
      if (seen.has(line)) continue;
      seen.add(line);
      const plan = warmup
        ? findPlans(run, character, labels.segments, 'youtube', { limit: 12, joinPolicy }).find(chunky)
        : findPlans(run, character, labels.segments, 'youtube', { limit: 1, joinPolicy })[0];
      if (!plan) continue;
      const scene = composeScene([{ id: 'q', character, text: run, take: plan.id }], { segments: labels.segments, kind: 'youtube', joinPolicy });
      const clips = scene.clips.filter((c) => c.type === 'dialogue'), joins = new Set();
      for (let i = 1; i < clips.length; i++) {
        const left = pick(clips[i - 1]), right = pick(clips[i]);
        if (Object.values(labels.pairVerdicts(left, right)).some((v) => v === 'good' || v === 'bad')) continue;
        const key = edgeOf(left, right);
        joins.add(key);
        if (items.has(key)) continue;
        const l = widen(left, byId.get(left.sourceId), 'left'), r = widen(right, byId.get(right.sourceId), 'right');
        // One-word sides ("que", "le") are too short to judge; such joins wait for a longer source.
        items.set(key, l.srcTo - l.srcFrom < 2 || r.srcTo - r.srcFrom < 2 ? null
          : { id: pairId(l, r), character, targetText: run, left: { ...l, type: 'dialogue' }, right: { ...r, type: 'dialogue' } });
      }
      phrases.push({ joins });
    }
  }
  const queue = rankJoins(phrases).filter(({ key }) => items.get(key)).slice(0, limit)
    .map(({ key, uses, completes }) => ({ ...items.get(key), uses, completes }));
  return { queue, phrases: { total: phrases.length, ready: phrases.filter((p) => !p.joins.size).length } };
}
