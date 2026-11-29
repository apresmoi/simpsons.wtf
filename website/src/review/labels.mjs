// Turns human labels into what the composer uses. Labels are matched by the catalog words a clip covers
// (source + word range), never by playback times, so padding and trims cannot hide a label.
import { normalizeBlend } from '../playback/blend.mjs';
import { completedAudition, validateAnnotation } from './pairs.mjs';

const EPS = 1e-6;
const near = (a, b) => Math.abs(a - b) < EPS;
const clipsOf = (review) => [review.left, review.middle, review.right].filter(Boolean);
const pairKey = (a, b) => `${a}|${b}`;

/** Word range [from, to) of a clip in its source segment, or null when it cannot be located. */
export function spanOf(clip, byId) {
  const seg = byId.get(clip.sourceId);
  if (!seg || seg.atomic || !Array.isArray(seg.words)) return null;
  if (Number.isInteger(clip.srcFrom) && Number.isInteger(clip.srcTo) && clip.srcTo > clip.srcFrom) return { seg, from: clip.srcFrom, to: clip.srcTo };
  const start = clip.srcStart ?? clip.start, end = clip.srcEnd ?? clip.end;
  const from = seg.words.findIndex((w) => near(w.start, start)), last = seg.words.findIndex((w) => near(w.end, end));
  return from >= 0 && last >= from ? { seg, from, to: last + 1 } : null;
}
const spanKey = (span) => `${span.seg.id}#${span.from}-${span.to}`;

/**
 * applyLabels(segments, reviews) -> { segments, pairVerdicts(left, right), clipAllowed(clip), stats }
 * - Proposed start/end become corrected word boundaries (latest review wins) and are marked so no padding is added.
 * - Pair verdicts (latest per mode, completed auditions only) are keyed by word spans.
 * - A clip overlapping words heard as the wrong character is never used for that character.
 * - When the reviewer named who actually speaks, those words become a new take for that character.
 */
export function applyLabels(segments = [], reviews = []) {
  const byId = new Map(segments.map((s) => [s.id, s]));
  const ordered = reviews.filter(validateAnnotation).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  const starts = new Map(), ends = new Map(), verdicts = new Map(), blends = new Map(), wrong = new Map(), moved = new Map(), badStarts = new Set(), badEnds = new Set();
  const stats = { reviews: ordered.length, located: 0, fixes: 0, wrongCharacter: 0, reassigned: 0 };
  const deferred = [];
  const addVerdict = (review, spans) => {
    if (review.middle || !completedAudition(review)) return;
    const key = pairKey(spanKey(spans[0]), spanKey(spans[1]));
    verdicts.set(key, { audio: 'unknown', audiovisual: 'unknown', ...verdicts.get(key), [review.mode]: review.verdict });
    // The overlap and fade heard on the latest good audio label is how this join should play.
    if (review.mode === 'audio') blends.set(key, review.verdict === 'good' ? normalizeBlend(review.blend) : null);
  };
  for (const review of ordered) {
    const spans = clipsOf(review).map((clip) => spanOf(clip, byId));
    if (spans.some((s) => !s)) { deferred.push(review); continue; }
    stats.located++;
    clipsOf(review).forEach((clip, i) => {
      const { seg, from, to } = spans[i];
      if (clip.proposedStart != null && !near(clip.proposedStart, clip.start)) starts.set(`${seg.id}#${from}`, clip.proposedStart);
      if (clip.proposedEnd != null && !near(clip.proposedEnd, clip.end)) ends.set(`${seg.id}#${to - 1}`, clip.proposedEnd);
      // A cut heard as bad on its own: no clip may start or end on those edges (words inside longer clips are fine).
      if (clip.cutBad === true) { badStarts.add(`${seg.id}#${from}`); badEnds.add(`${seg.id}#${to - 1}`); }
      if (clip.characterCorrect === false) {
        if (!wrong.has(seg.id)) wrong.set(seg.id, []);
        wrong.get(seg.id).push([from, to]);
        const actual = clip.actualCharacter?.trim();
        if (actual && actual !== seg.character) moved.set(`${seg.id}#${from}-${to}`, { seg, from, to, character: actual });
        else moved.delete(`${seg.id}#${from}-${to}`);
      }
    });
    addVerdict(review, spans);
  }
  stats.fixes = starts.size + ends.size;
  stats.wrongCharacter = [...wrong.values()].reduce((n, list) => n + list.length, 0);
  const corrected = !stats.fixes ? segments : segments.map((seg) => {
    if (seg.atomic || !Array.isArray(seg.words)) return seg;
    let changed = false;
    const words = seg.words.map((w, i) => {
      const fixedStart = starts.get(`${seg.id}#${i}`), fixedEnd = ends.get(`${seg.id}#${i}`);
      if (fixedStart == null && fixedEnd == null) return w;
      // Keep word order valid: a start never moves before the previous word's start, and every word keeps a duration.
      const start = Math.max(fixedStart ?? w.start, seg.words[i - 1]?.start ?? 0), end = fixedEnd ?? w.end;
      if (end <= start) return w;
      changed = true;
      return { ...w, start, end, ...(fixedStart != null && { startFixed: true }), ...(fixedEnd != null && { endFixed: true }) };
    });
    return changed ? { ...seg, words, start: words[0].start, end: words.at(-1).end } : seg;
  });
  // Reassigned words keep their (possibly fixed) times and become a standalone take for the real speaker.
  const fixedById = new Map(corrected.map((s) => [s.id, s]));
  const reassigned = [...moved.values()].map(({ seg, from, to, character }) => {
    const words = fixedById.get(seg.id).words.slice(from, to);
    return { ...seg, id: `${seg.id}~${from}-${to}`, character, speaker: null, words, start: words[0].start, end: words.at(-1).end, reassignedFrom: seg.id };
  });
  stats.reassigned = reassigned.length;
  // Joins rated on a reassigned take can only be located once that take exists; they count as verdicts only.
  for (const seg of reassigned) byId.set(seg.id, seg);
  for (const review of deferred) {
    const spans = clipsOf(review).map((clip) => spanOf(clip, byId));
    if (spans.some((s) => !s)) continue;
    stats.located++;
    addVerdict(review, spans);
  }
  const unknown = { audio: 'unknown', audiovisual: 'unknown' };
  return {
    segments: reassigned.length ? [...corrected, ...reassigned] : corrected,
    stats,
    pairVerdicts(left, right) {
      const a = spanOf(left, byId), b = spanOf(right, byId);
      return (a && b && verdicts.get(pairKey(spanKey(a), spanKey(b)))) || unknown;
    },
    pairBlend(left, right) {
      const a = spanOf(left, byId), b = spanOf(right, byId);
      return (a && b && blends.get(pairKey(spanKey(a), spanKey(b)))) || null;
    },
    clipAllowed(clip) {
      const span = spanOf(clip, byId);
      if (!span) return true;
      if (badStarts.has(`${span.seg.id}#${span.from}`) || badEnds.has(`${span.seg.id}#${span.to - 1}`)) return false;
      return !(wrong.get(span.seg.id) || []).some(([from, to]) => span.from < to && span.to > from);
    },
  };
}
