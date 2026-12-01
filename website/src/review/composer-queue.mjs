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
/** A join is only worth labeling when the two words meeting at it are said together this often in the catalog. */
export const MIN_BRIDGE = 3;
const normOf = (word) => tokenize(word)[0]?.norm;
/** How often each adjacent word pair is said, across every character's lines. */
export function bridgeCounts(segments) {
  const counts = new Map();
  for (const seg of segments) {
    const words = (seg.words || []).map((w) => normOf(w.word));
    for (let i = 1; i < words.length; i++) if (words[i - 1] && words[i]) {
      const key = `${words[i - 1]} ${words[i]}`;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
  }
  return counts;
}

/** Phrases are labeled as 4 to 6 word windows: short enough to plan in pieces of 2+ words each. */
const windows = (run) => run.split(/(?<=[.!?…])\s+/).flatMap((sentence) => {
  // Windows stay inside one sentence, so the two sides always read as one phrase.
  const w = sentence.split(/\s+/);
  if (w.length < 4) return w.length > 1 ? [sentence] : [];
  if (w.length <= 6) return [sentence];
  const out = [];
  for (let n = 4; n <= 6; n++) for (let i = 0; i + n <= w.length; i++) out.push(w.slice(i, i + n).join(' '));
  return out;
});
// Every piece has 2+ words and enough duration for YouTube to seek and crossfade reliably
// (sub-350ms micro-clips like fast "el que" fall below YouTube's clock/buffering floor).
export const MIN_CLIP_DURATION = 0.35;
const chunky = (plan) => plan.clips.length > 1
  && plan.clips.every((c) => c.srcTo - c.srcFrom >= 2 && (c.end - c.start) >= MIN_CLIP_DURATION);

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
 * phrases: [{joins: Set<key>}]. weight(key) scales a join's value, e.g. the chance it is heard as good:
 * a bad label unlocks nothing. Returns [{key, uses, completes}] in labeling order.
 */
export function rankJoins(phrases, weight = () => 1) {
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
    for (const [j, raw] of score) { const v = raw * weight(j); if (v > bestScore + 1e-12 || (Math.abs(v - bestScore) <= 1e-12 && j < best)) { best = j; bestScore = v; } }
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

/** Voices with enough material to build phrases from; "Everyone" in the labeler. */
export const MAIN_VOICE_WORDS = 150;
export function mainVoices(segments) {
  const words = new Map();
  for (const seg of segments) words.set(seg.character, (words.get(seg.character) || 0) + (seg.words?.length || 0));
  return [...words].filter(([, n]) => n >= MAIN_VOICE_WORDS).map(([c]) => c);
}
/** Your own lines first, then every catalog line of 3+ words re-voiced for each voice. */
export function catalogTargets(segments, fixed, voices) {
  const lines = [...new Set(segments.map((s) => (s.words || []).map((w) => w.word).join(' ')))].filter((text) => text.split(/\s+/).length >= 3);
  return [...fixed.filter((t) => voices.includes(t.character)), ...lines.flatMap((text) => voices.map((character) => ({ character, text })))];
}

/**
 * targets: [{character, text}]. Every line is cut into the runs each character can say, then the
 * editor's best take made of 2+ word pieces decides which joins need a label.
 * Returns {queue: [{id, character, targetText, left, right, uses, completes}], phrases: {total, ready}}.
 * @param {{segments: any[], targets: any[], reviews?: any[], limit?: number, goodChance?: {scores: Record<string, number>, average: number} | null}} options
 */
export function buildComposerQueue({ segments, targets, reviews = [], limit = 400, goodChance = null }) {
  const labels = applyLabels(segments, reviews), joinPolicy = createJoinPolicy({ labels });
  const vocab = new Map();
  for (const seg of labels.segments) {
    if (seg.kind !== 'youtube') continue;
    const key = normalizeName(seg.character);
    if (!vocab.has(key)) vocab.set(key, new Set());
    for (const w of seg.words || []) if (!w.ruledOut) vocab.get(key).add(tokenize(w.word)[0]?.norm);
  }
  const bridges = bridgeCounts(segments);
  const bridgeOf = (left, right) => bridges.get(`${normOf(left.text.split(/\s+/).at(-1))} ${normOf(right.text.split(/\s+/)[0])}`) || 0;
  const phrases = [], items = new Map(), seen = new Set();
  for (const { character, text } of targets) {
    const known = vocab.get(normalizeName(character || ''));
    if (!known || !text?.trim()) continue;
    for (const run of sayableRuns(text, known).flatMap(windows)) {
      const line = `${normalizeName(character)}\0${run.toLowerCase()}`;
      if (seen.has(line)) continue;
      seen.add(line);
      const plan = findPlans(run, character, labels.segments, 'youtube', { limit: 12, joinPolicy }).find(chunky);
      if (!plan) continue;
      const scene = composeScene([{ id: 'q', character, text: run, take: plan.id }], { segments: labels.segments, kind: 'youtube', joinPolicy });
      const clips = scene.clips.filter((c) => c.type === 'dialogue'), joins = new Set();
      for (let i = 1; i < clips.length; i++) {
        const left = pick(clips[i - 1]), right = pick(clips[i]);
        if (Object.values(labels.pairVerdicts(left, right)).some((v) => v === 'good' || v === 'bad')) continue;
        // Both cut edges already proven clean with zero bad history (100% held-out pass rate): no re-label needed.
        if (labels.edgeHealth(left, right).tier === 'proven') continue;
        const key = edgeOf(left, right);
        joins.add(key);
        // A bridge nobody says ("limonero tengo") is not worth a label; the phrase just waits.
        if (!items.has(key)) items.set(key, bridgeOf(left, right) < MIN_BRIDGE ? null : { id: pairId(left, right), character,
          targetText: `${left.text} ${right.text}`, bridge: bridgeOf(left, right), left: { ...left, type: 'dialogue' }, right: { ...right, type: 'dialogue' } });
      }
      phrases.push({ joins });
    }
  }
  // Predicted chance each join is heard as good (scored offline from the audio); unscored joins get the average.
  const chances = goodChance?.scores || {}, average = goodChance?.average ?? 1;
  const queue = rankJoins(phrases, (key) => chances[key] ?? average).filter(({ key }) => items.get(key)).slice(0, limit).map(({ key, uses, completes }) => ({ ...items.get(key), key, uses, completes }));
  return { queue, phrases: { total: phrases.length, ready: phrases.filter((p) => !p.joins.size).length } };
}
