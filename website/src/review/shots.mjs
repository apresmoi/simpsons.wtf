// Voice-prioritized queue of candidate speaking shots for the 2-frame picture layer.
// Segments whose voice was already confirmed by audio labels come first; verifying a shot
// feeds back into both buildVisualPlan (picture playback) and applyLabels (speaker catalog).
import { applyLabels } from './labels.mjs';
import { shotId } from './pairs.mjs';

const MIN_SHOT_S = 0.8;
const MAX_GAP_S = 0.65;
const IDEAL_CAP_S = 8;

function continuousSpeech(seg) {
  if (!Array.isArray(seg.words) || !seg.words.length) return false;
  return !seg.words.some((w, i, words) =>
    w.ruledOut || w.speaker_uncertain || (i > 0 && w.start - words[i - 1].end > MAX_GAP_S));
}

/** @param {{ segments?: any[], reviews?: any[], characters?: string[] | null, limit?: number }} [opts] */
export function buildShotQueue({ segments = [], reviews = [], characters = null, limit = 200 } = {}) {
  const labeled = applyLabels(segments, reviews);
  const allowed = characters?.length ? new Set(characters) : null;
  /** @type {Record<string, number>} */
  const verifiedByChar = {};
  for (const seg of labeled.segments) {
    if (seg.visualReview?.status === 'verified') {
      const c = seg.visualReview.speakingCharacter || seg.character;
      verifiedByChar[c] = (verifiedByChar[c] || 0) + 1;
    }
  }
  const candidates = [];
  for (const seg of labeled.segments) {
    if (seg.kind !== 'youtube' || !seg.videoId || !seg.character) continue;
    if (allowed && !allowed.has(seg.character)) continue;
    if (seg.visualReview) continue; // already verified or rejected
    if (!Number.isFinite(seg.start) || !Number.isFinite(seg.end) || seg.end - seg.start < MIN_SHOT_S) continue;
    if (!continuousSpeech(seg)) continue;
    const confirmedWords = labeled.voiceConfirmed.get(seg.id) || 0;
    const shot = {
      type: 'dialogue',
      videoId: seg.videoId,
      sourceId: seg.id,
      character: seg.character,
      text: seg.text || seg.words.map((w) => w.text || w.word).filter(Boolean).join(' '),
      start: seg.start,
      end: seg.end,
      srcStart: seg.start,
      srcEnd: seg.end,
      srcFrom: 0,
      srcTo: seg.words.length,
    };
    candidates.push({
      id: shotId(shot),
      character: seg.character,
      voiceConfirmed: confirmedWords > 0,
      confirmedWords,
      verifiedForCharacter: verifiedByChar[seg.character] || 0,
      duration: seg.end - seg.start,
      shot,
    });
  }
  candidates.sort((a, b) =>
    Number(b.voiceConfirmed) - Number(a.voiceConfirmed)
    || a.verifiedForCharacter - b.verifiedForCharacter
    || b.confirmedWords - a.confirmedWords
    || Math.min(b.duration, IDEAL_CAP_S) - Math.min(a.duration, IDEAL_CAP_S)
    || a.id.localeCompare(b.id));
  return {
    queue: candidates.slice(0, limit),
    stats: {
      verifiedByChar,
      voiceConfirmedCandidates: candidates.filter((c) => c.voiceConfirmed).length,
      totalCandidates: candidates.length,
    },
  };
}
