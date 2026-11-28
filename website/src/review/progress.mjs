// How much has been annotated: the current queue, joins judged, and how much of each voice has been heard.
import { spanOf } from './labels.mjs';
import { mergeReviews } from './pairs.mjs';
import { heardAsSomeoneElse } from './clip-memory.mjs';

/**
 * labelProgress({segments, reviews, queue, memory, mode, characters}) ->
 *   { queue: {good, bad, skipped, left, total}, joins: {good, bad}, edges, speakers,
 *     voices: [{character, words, heard}] }  (voices in the order of `characters`)
 * @param {{segments: any[], reviews: any[], queue: any[], memory: any, mode: string, characters: string[]}} options
 * @returns {{queue: Record<'good'|'bad'|'skipped'|'left'|'total', number>, joins: {good: number, bad: number}, edges: number, speakers: number, voices: {character: string, words: number, heard: number}[]}}
 */
export function labelProgress({ segments, reviews, queue, memory, mode, characters }) {
  const valid = mergeReviews(reviews);
  const verdict = new Map(valid.filter((r) => r.mode === mode).map((r) => [r.pairId, r.verdict]));
  const q = { good: 0, bad: 0, skipped: 0, left: 0, total: queue.length };
  for (const item of queue) {
    const v = verdict.get(item.id);
    if (v === 'good' || v === 'bad') q[v]++;
    else if (heardAsSomeoneElse(item, memory)) q.skipped++;
    else q.left++;
  }
  const byId = new Map(segments.map((s) => [s.id, s]));
  const heard = new Set(), joins = { good: 0, bad: 0 };
  let edges = 0, speakers = 0;
  for (const r of valid) {
    if (!r.middle && (r.verdict === 'good' || r.verdict === 'bad')) joins[r.verdict]++;
    for (const clip of [r.left, r.middle, r.right].filter(Boolean)) {
      if (clip.proposedStart != null) edges++;
      if (clip.proposedEnd != null) edges++;
      if (clip.characterCorrect === false) speakers++;
      const span = spanOf(clip, byId);
      if (span) for (let i = span.from; i < span.to; i++) heard.add(`${span.seg.id}#${i}`);
    }
  }
  const totals = new Map(), done = new Map();
  for (const seg of segments) {
    totals.set(seg.character, (totals.get(seg.character) || 0) + (seg.words?.length || 0));
    seg.words?.forEach((_, i) => { if (heard.has(`${seg.id}#${i}`)) done.set(seg.character, (done.get(seg.character) || 0) + 1); });
  }
  return { queue: q, joins, edges, speakers, voices: characters.map((c) => ({ character: c, words: totals.get(c) || 0, heard: done.get(c) || 0 })) };
}
