// Turns human labels into what the composer uses. Labels are matched by the catalog words a clip covers
// (source + word range), never by playback times, so padding and trims cannot hide a label.
import { normalizeBlend } from '../playback/blend.mjs';
import { completedAudition, validateAnnotation } from './pairs.mjs';

const EPS = 1e-6;
const near = (a, b) => Math.abs(a - b) < EPS;
const clipsOf = (review) => [review.left, review.middle, review.right, review.shot].filter(Boolean);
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
/** A join is heard at its two edge words: the last word on the left and the first on the right. */
export const edgeKey = (a, b) => `${a.seg.id}#${a.to - 1}>${b.seg.id}#${b.from}`;

/**
 * applyLabels(segments, reviews) -> { segments, pairVerdicts(left, right), clipAllowed(clip), stats }
 * - Proposed start/end become corrected word boundaries (latest review wins) and are marked so no padding is added.
 * - Pair verdicts (latest per mode, completed auditions only) are keyed by word spans, and also by the
 *   join's edge words so one label covers every cut meeting there (except bad verdicts blamed on one side).
 * - A clip overlapping words heard as the wrong character is never used for that character.
 * - When the reviewer named who actually speaks, those words become a new take for that character.
 */
export function applyLabels(segments = [], reviews = []) {
  const byId = new Map(segments.map((s) => [s.id, s]));
  const ordered = reviews.filter(validateAnnotation).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  const starts = new Map(), ends = new Map(), verdicts = new Map(), blends = new Map(), edgeVerdicts = new Map(), edgeBlends = new Map(), outBlends = new Map(), inBlends = new Map(), exitStats = new Map(), entryStats = new Map(), wrong = new Map(), moved = new Map(), badStarts = new Set(), badEnds = new Set();
  const bump = (map, k, field) => { const cur = map.get(k) || { good: 0, bad: 0 }; cur[field]++; map.set(k, cur); };
  const voiceConfirmed = new Map(), visualReviews = new Map();
  const confirmVoice = (segId, count = 1) => voiceConfirmed.set(segId, (voiceConfirmed.get(segId) || 0) + count);
  const stats = { reviews: ordered.length, located: 0, fixes: 0, wrongCharacter: 0, reassigned: 0, visualVerified: 0 };
  const deferred = [];
  const addVisual = (review, span) => {
    if (!completedAudition(review)) return;
    const shot = review.shot;
    const start = shot.proposedStart ?? shot.start, end = shot.proposedEnd ?? shot.end;
    if (review.verdict === 'good') {
      if (shot.characterCorrect === false) {
        visualReviews.set(span.seg.id, { status: 'rejected' });
        const actual = shot.actualCharacter?.trim();
        if (actual && actual !== span.seg.character) {
          const movedId = `${span.seg.id}~${span.from}-${span.to}`;
          visualReviews.set(movedId, { status: 'verified', speakingCharacter: actual, start, end });
          confirmVoice(movedId, span.to - span.from);
        }
      } else {
        visualReviews.set(span.seg.id, { status: 'verified', speakingCharacter: span.seg.character, start, end });
        confirmVoice(span.seg.id, span.to - span.from);
      }
    } else if (review.verdict === 'bad') {
      visualReviews.set(span.seg.id, { status: 'rejected' });
    }
  };
  const addVerdict = (review, spans) => {
    if (review.mode === 'visual') { addVisual(review, spans[0]); return; }
    if (review.middle || !completedAudition(review)) return;
    if (review.verdict === 'good') {
      clipsOf(review).forEach((clip, i) => {
        if (clip.characterCorrect !== false) confirmVoice(spans[i].seg.id, spans[i].to - spans[i].from);
      });
    }
    const key = pairKey(spanKey(spans[0]), spanKey(spans[1]));
    verdicts.set(key, { audio: 'unknown', audiovisual: 'unknown', ...verdicts.get(key), [review.mode]: review.verdict });
    // The overlap and fade heard on the latest good audio label is how this join should play.
    if (review.mode === 'audio') {
      const b = review.verdict === 'good' ? normalizeBlend(review.blend) : null;
      blends.set(key, b);
      const outKey = `${spans[0].seg.id}#${spans[0].to - 1}`, inKey = `${spans[1].seg.id}#${spans[1].from}`;
      if (review.verdict === 'good') {
        bump(exitStats, outKey, 'good');
        bump(entryStats, inKey, 'good');
        if (b) { outBlends.set(outKey, b); inBlends.set(inKey, b); }
      } else if (review.verdict === 'bad' && review.problemSide === 'join') {
        bump(exitStats, outKey, 'bad');
        bump(entryStats, inKey, 'bad');
      }
    }
    // Good joins and joins heard as bad at the cut hold for any piece lengths meeting at the same edges;
    // a bad verdict blamed on one side stays with those exact pieces.
    if (review.verdict !== 'bad' || review.problemSide === 'join') {
      const edge = edgeKey(spans[0], spans[1]);
      edgeVerdicts.set(edge, { audio: 'unknown', audiovisual: 'unknown', ...edgeVerdicts.get(edge), [review.mode]: review.verdict });
      if (review.mode === 'audio') edgeBlends.set(edge, review.verdict === 'good' ? normalizeBlend(review.blend) : null);
    }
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
    const id = `${seg.id}~${from}-${to}`;
    confirmVoice(id, words.length);
    return { ...seg, id, character, speaker: null, words, start: words[0].start, end: words.at(-1).end, reassignedFrom: seg.id };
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
  // Words heard as another voice can no longer be matched for this character, so the editor marks them
  // missing while typing instead of failing at play time.
  const marked = !wrong.size ? corrected : corrected.map((seg) => {
    const ranges = wrong.get(seg.id);
    if (!ranges) return seg;
    return { ...seg, words: seg.words.map((w, i) => ranges.some(([from, to]) => i >= from && i < to) ? { ...w, norm: null, ruledOut: true } : w) };
  });
  const attachVisual = (seg) => {
    const vr = visualReviews.get(seg.id);
    return vr ? { ...seg, visualReview: vr } : seg;
  };
  const baseSegments = reassigned.length ? [...marked, ...reassigned] : marked;
  const allSegments = visualReviews.size ? baseSegments.map(attachVisual) : baseSegments;
  stats.visualVerified = allSegments.filter((s) => s.visualReview?.status === 'verified').length;
  return {
    segments: allSegments,
    voiceConfirmed,
    stats,
    pairVerdicts(left, right) {
      const a = spanOf(left, byId), b = spanOf(right, byId);
      if (!a || !b) return unknown;
      const exact = verdicts.get(pairKey(spanKey(a), spanKey(b))), edge = edgeVerdicts.get(edgeKey(a, b));
      const out = { ...unknown, ...edge };
      for (const mode in exact) if (exact[mode] !== 'unknown') out[mode] = exact[mode];
      return out;
    },
    pairBlend(left, right) {
      const a = spanOf(left, byId), b = spanOf(right, byId);
      if (!a || !b) return null;
      const key = pairKey(spanKey(a), spanKey(b));
      return blends.has(key) ? blends.get(key) : edgeBlends.get(edgeKey(a, b)) ?? null;
    },
    suggestedBlend(left, right) {
      const a = spanOf(left, byId), b = spanOf(right, byId);
      if (!a || !b) return null;
      const out = outBlends.get(`${a.seg.id}#${a.to - 1}`), inn = inBlends.get(`${b.seg.id}#${b.from}`);
      if (out && inn) return normalizeBlend({ overlap: (out.overlap + inn.overlap) / 2, fade: (out.fade + inn.fade) / 2 });
      return out || inn || null;
    },
    /** Per-edge recombination health learned from prior audio labels (O(N) edges instead of O(N^2) pairs). */
    edgeHealth(left, right) {
      const a = spanOf(left, byId), b = spanOf(right, byId);
      const zero = { good: 0, bad: 0 };
      if (!a || !b) return { left: zero, right: zero, tier: 'unknown' };
      const l = exitStats.get(`${a.seg.id}#${a.to - 1}`) || zero;
      const r = entryStats.get(`${b.seg.id}#${b.from}`) || zero;
      const tier = (l.good > 0 && l.bad === 0 && r.good > 0 && r.bad === 0) ? 'proven'
        : (l.good > l.bad && r.good > r.bad) ? 'strong'
        : ((l.bad >= l.good && l.bad > 0) || (r.bad >= r.good && r.bad > 0)) ? 'noisy'
        : (l.good > 0 || r.good > 0) ? 'partial'
        : 'unknown';
      return { left: l, right: r, tier };
    },
    clipAllowed(clip) {
      const span = spanOf(clip, byId);
      if (!span) return true;
      if (badStarts.has(`${span.seg.id}#${span.from}`) || badEnds.has(`${span.seg.id}#${span.to - 1}`)) return false;
      return !(wrong.get(span.seg.id) || []).some(([from, to]) => span.from < to && span.to > from);
    },
  };
}
