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
const spanKey = (c) => `${c.sourceId}#${c.srcFrom}-${c.srcTo}`;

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
  const vocab = new Map();
  for (const seg of labels.segments) {
    if (seg.kind !== 'youtube') continue;
    const key = normalizeName(seg.character);
    if (!vocab.has(key)) vocab.set(key, new Set());
    for (const w of seg.words || []) vocab.get(key).add(tokenize(w.word)[0]?.norm);
  }
  const phrases = [], items = new Map(), seen = new Set();
  for (const { character, text } of targets) {
    const known = vocab.get(normalizeName(character || ''));
    if (!known || !text?.trim()) continue;
    for (const run of sayableRuns(text, known)) {
      const line = `${normalizeName(character)}\0${run.toLowerCase()}`;
      if (seen.has(line)) continue;
      seen.add(line);
      const plan = findPlans(run, character, labels.segments, 'youtube', { limit: 1, joinPolicy })[0];
      if (!plan) continue;
      const scene = composeScene([{ id: 'q', character, text: run, take: plan.id }], { segments: labels.segments, kind: 'youtube', joinPolicy });
      const clips = scene.clips.filter((c) => c.type === 'dialogue'), joins = new Set();
      for (let i = 1; i < clips.length; i++) {
        const left = pick(clips[i - 1]), right = pick(clips[i]);
        if (Object.values(labels.pairVerdicts(left, right)).some((v) => v === 'good' || v === 'bad')) continue;
        const key = `${spanKey(left)}|${spanKey(right)}`;
        joins.add(key);
        if (!items.has(key)) items.set(key, { id: pairId(left, right), character, targetText: run, left: { ...left, type: 'dialogue' }, right: { ...right, type: 'dialogue' } });
      }
      phrases.push({ joins });
    }
  }
  const queue = rankJoins(phrases).slice(0, limit).map(({ key, uses, completes }) => ({ ...items.get(key), uses, completes }));
  return { queue, phrases: { total: phrases.length, ready: phrases.filter((p) => !p.joins.size).length } };
}
