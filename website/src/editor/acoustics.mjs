import {pairPreference, validateAnnotation} from '../review/pairs.mjs';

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

/** Uncalibrated measurements rank candidates only. Unknown never means approved. */
export function createJoinPolicy({reviews=[], profiles={}, thresholds=null, strict=false}={}) {
  const wrong = new Set(reviews.filter(validateAnnotation).flatMap(r=>[r.left,r.right])
    .filter(c=>c.characterCorrect===false).map(c=>JSON.stringify([c.videoId,c.sourceId,c.character,c.start,c.end])));
  return (left,right) => {
    if ([left,right].some(c=>wrong.has(JSON.stringify([c.videoId,c.sourceId,c.character,c.start,c.end]))))
      return {allowed:false,status:'wrong-character',penalty:0};
    if (left.character !== right.character) return {allowed:false,status:'different-character',penalty:0};
    const verdict=pairPreference(left,right,reviews).audio;
    if (verdict==='bad') return {allowed:false,status:'rejected',penalty:0};
    if (verdict==='good') return {allowed:true,status:'approved',penalty:0};
    const distance=acousticDistance(profiles[cutKey(left)]?.end, profiles[cutKey(right)]?.start);
    const calibrated=thresholds?.validated === true && ['loudness','pitch','spectrum'].every(k=>Number.isFinite(thresholds[k]) && thresholds[k]>0);
    if (!distance) return {allowed:!strict,status:'unknown',penalty:1};
    const penalty=distance.loudness/6+distance.pitch/4+distance.spectrum;
    if (!calibrated) return {allowed:!strict,status:'unvalidated',penalty};
    const allowed=Object.keys(distance).every(k=>distance[k]<=thresholds[k]);
    return {allowed,status:allowed?'compatible':'incompatible',penalty,distance};
  };
}
