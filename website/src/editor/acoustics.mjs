import {pairPreference} from '../review/pairs.mjs';
import {validateAnnotation} from '../review/pairs.mjs';

export const cutKey = c => JSON.stringify([c.videoId, c.start, c.end]);
// Measurements describe the recording, not a verified speaker identity.
export function acousticDistance(a, b) {
  if (!a || !b || ![a.dbfs,b.dbfs,a.pitchHz,b.pitchHz].every(Number.isFinite)
      || a.pitchHz <= 0 || b.pitchHz <= 0 || a.voicedFraction < .5 || b.voicedFraction < .5
      || !Array.isArray(a.bands) || a.bands.length !== b.bands?.length || !a.bands.length
      || ![...a.bands,...b.bands].every(Number.isFinite)) return null;
  return {loudness: Math.abs(a.dbfs-b.dbfs), pitch: Math.abs(12*Math.log2(a.pitchHz/b.pitchHz)),
    spectrum: Math.sqrt(a.bands.reduce((sum,v,i)=>sum+(v-b.bands[i])**2,0))};
}

const cutId = c => JSON.stringify([c.videoId,c.sourceId,c.character,c.start,c.end]);

/**
 * Labeled joins: a bad verdict in either mode blocks, a good one is preferred. Wrong-character clips are never used.
 * Pass `labels` from applyLabels to match by catalog words; bare `reviews` match exact cuts only.
 */
export const APPROVED_BONUS = -1;
const phonetic = (word) => String(word || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zñ]/g, '')
  .replace(/h/g, '').replace(/v/g, 'b').replace(/ll/g, 'y').replace(/qu/g, 'k').replace(/c([ei])/g, 's$1').replace(/c/g, 'k');
const sharedPrefix = (a, b) => { let n = 0; while (n < 3 && n < a.length && n < b.length && a[n] === b[n]) n++; return n; };
const sharedSuffix = (a, b) => { let n = 0; while (n < 3 && n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++; return n; };

/** Coarticulation match: rewards left cuts whose next source word starts like right's first word (e.g. "no [eleonora]" + "elena"), and vice versa. */
export function coarticulationMatch(left, right, segById) {
  const sl = segById?.get(left?.sourceId), sr = segById?.get(right?.sourceId);
  if (!sl?.words || !sr?.words) return 0;
  let score = 0;
  if (Number.isInteger(left.srcTo) && Number.isInteger(right.srcFrom)) {
    const nextSrc = phonetic(sl.words[left.srcTo]?.word);
    const rightFirst = phonetic(sr.words[right.srcFrom]?.word);
    score += sharedPrefix(nextSrc, rightFirst);
    const prevSrc = phonetic(sr.words[right.srcFrom - 1]?.word);
    const leftLast = phonetic(sl.words[left.srcTo - 1]?.word);
    score += sharedSuffix(prevSrc, leftLast);
  }
  return score;
}

export function createJoinPolicy({reviews=[], labels=null, profiles={}, thresholds=null, strict=false}={}) {
  const wrong = labels ? null : new Set(reviews.filter(validateAnnotation).flatMap(r=>[r.left,r.right]).filter(c=>c.characterCorrect===false).map(cutId));
  const clipAllowed = labels ? labels.clipAllowed : clip => !wrong.has(cutId(clip));
  const verdictsOf = labels ? labels.pairVerdicts : (left,right) => pairPreference(left,right,reviews);
  const segById = labels?.segments ? new Map(labels.segments.map((s) => [s.id, s])) : null;
  // Uncalibrated measurements rank candidates only. Unknown never means approved.
  const policy = (left,right) => {
    if (!clipAllowed(left) || !clipAllowed(right)) return {allowed:false,status:'wrong-character',penalty:0};
    if (left.character !== right.character) return {allowed:false,status:'different-character',penalty:0};
    const verdicts=Object.values(verdictsOf(left,right));
    if (verdicts.includes('bad')) return {allowed:false,status:'rejected',penalty:0};
    if (verdicts.includes('good')) return {allowed:true,status:'approved',penalty:APPROVED_BONUS,blend:labels?.pairBlend?.(left,right) ?? null};
    const coart = Math.min(0.35, coarticulationMatch(left, right, segById) * 0.12);
    const tierPenalty = { proven: 0.25, strong: 0.4, partial: 0.75, unknown: 1, noisy: 1.35 };
    const health = labels?.edgeHealth?.(left, right);
    const basePenalty = tierPenalty[health?.tier || 'unknown'] ?? 1;
    const suggested = labels?.suggestedBlend?.(left, right) ?? null;
    const distance=acousticDistance(profiles[cutKey(left)]?.end, profiles[cutKey(right)]?.start);
    const calibrated=thresholds?.validated === true && ['loudness','pitch','spectrum'].every(k=>Number.isFinite(thresholds[k]) && thresholds[k]>0);
    if (!distance) return {allowed:!strict,status:'unknown',penalty:Math.max(0, basePenalty - coart),blend:suggested};
    const penalty=Math.max(0, distance.loudness/6+distance.pitch/4+distance.spectrum + (basePenalty - 1) - coart);
    if (!calibrated) return {allowed:!strict,status:'unvalidated',penalty,blend:suggested};
    const allowed=Object.keys(distance).every(k=>distance[k]<=thresholds[k]);
    return {allowed,status:allowed?'compatible':'incompatible',penalty,distance,blend:suggested};
  };
  policy.clipAllowed = clipAllowed;
  return policy;
}
