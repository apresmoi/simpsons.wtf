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
export function createJoinPolicy({reviews=[], labels=null, profiles={}, thresholds=null, strict=false}={}) {
  const wrong = labels ? null : new Set(reviews.filter(validateAnnotation).flatMap(r=>[r.left,r.right]).filter(c=>c.characterCorrect===false).map(cutId));
  const clipAllowed = labels ? labels.clipAllowed : clip => !wrong.has(cutId(clip));
  const verdictsOf = labels ? labels.pairVerdicts : (left,right) => pairPreference(left,right,reviews);
  // Uncalibrated measurements rank candidates only. Unknown never means approved.
  const policy = (left,right) => {
    if (!clipAllowed(left) || !clipAllowed(right)) return {allowed:false,status:'wrong-character',penalty:0};
    if (left.character !== right.character) return {allowed:false,status:'different-character',penalty:0};
    const verdicts=Object.values(verdictsOf(left,right));
    if (verdicts.includes('bad')) return {allowed:false,status:'rejected',penalty:0};
    if (verdicts.includes('good')) return {allowed:true,status:'approved',penalty:APPROVED_BONUS,blend:labels?.pairBlend?.(left,right) ?? null};
    const distance=acousticDistance(profiles[cutKey(left)]?.end, profiles[cutKey(right)]?.start);
    const calibrated=thresholds?.validated === true && ['loudness','pitch','spectrum'].every(k=>Number.isFinite(thresholds[k]) && thresholds[k]>0);
    if (!distance) return {allowed:!strict,status:'unknown',penalty:1};
    const penalty=distance.loudness/6+distance.pitch/4+distance.spectrum;
    if (!calibrated) return {allowed:!strict,status:'unvalidated',penalty};
    const allowed=Object.keys(distance).every(k=>distance[k]<=thresholds[k]);
    return {allowed,status:allowed?'compatible':'incompatible',penalty,distance};
  };
  policy.clipAllowed = clipAllowed;
  return policy;
}
