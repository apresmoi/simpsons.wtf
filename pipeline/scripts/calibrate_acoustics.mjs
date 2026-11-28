/** Fit a rectangular distance gate and check on unseen recording pairs. */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { acousticDistance, cutKey } from '../../website/src/editor/acoustics.mjs';
import { pairId, pairPreference, validateAnnotation } from '../../website/src/review/pairs.mjs';

const [reviewFile, profileDir, output, mode] = process.argv.slice(2);
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const reviews = read(reviewFile).filter(r => !r.middle && validateAnnotation(r) && r.mode === 'audio');
const effective = clip => ({...clip, start: clip.proposedStart ?? clip.start, end: clip.proposedEnd ?? clip.end});
const profiles = new Map();
const profile = clip => {
  if (!/^[\w-]{11}$/.test(clip.videoId)) return null;
  if (!profiles.has(clip.videoId)) profiles.set(clip.videoId, read(join(profileDir, clip.videoId+'.json')).profiles);
  return profiles.get(clip.videoId)[cutKey(clip)];
};

const distinct = new Map();
for (const r of reviews) {
  const left = effective(r.left), right = effective(r.right);
  const key = pairId(left, right);
  if (!distinct.has(key) || Date.parse(r.createdAt) >= Date.parse(distinct.get(key).record.createdAt))
    distinct.set(key, {left, right, record:r});
}
const trimmed = [];
const rows = [];
const counts = {records: reviews.length, distinct: distinct.size, wrongCharacter:0, incomplete:0, missing:0, unvoiced:0};
for (const {left, right, record} of distinct.values()) {
  if (left.characterCorrect === false || right.characterCorrect === false) { counts.wrongCharacter++; continue; }
  const verdict = pairPreference(left, right, [record]).audio;
  if (!['good','bad'].includes(verdict)) { counts.incomplete++; continue; }
  const a = profile(left), b = profile(right);
  if (!a || !b) {
    counts.missing++;
    for (const [c,p] of [[left,a],[right,b]]) if (!p) trimmed.push([c.videoId,c.start,c.end]);
    continue;
  }
  let d = acousticDistance(a.end, b.start);
  if (!d) {
    counts.unvoiced++;
    const x = a.end, y = b.start;
    if (mode !== 'no-pitch' || !x || !y || !Number.isFinite(x.dbfs) || !Number.isFinite(y.dbfs)) continue;
    d = {loudness: Math.abs(x.dbfs-y.dbfs),
      spectrum: Math.hypot(...x.bands.map((value,index)=>value-y.bands[index]))};
  }
  if (mode === 'no-pitch') delete d.pitch;
  const group = [left.videoId, right.videoId].sort().join('/');
  rows.push({d, verdict, group});
}
const groups = [...new Set(rows.map(r=>r.group))].sort((a,b) =>
  createHash('sha256').update(a).digest('hex').localeCompare(createHash('sha256').update(b).digest('hex')));
const heldOut = new Set(groups.slice(0, Math.ceil(groups.length / 3)));
const train = rows.filter(r=>!heldOut.has(r.group));
const test = rows.filter(r=>heldOut.has(r.group));
function evaluate(items, thresholds) {
  const out = {good:0,bad:0,blockedGood:0,blockedBad:0};
  for (const {d,verdict} of items) {
    out[verdict]++;
    if (Object.keys(d).some(k=>d[k]>thresholds[k])) out[verdict==='good'?'blockedGood':'blockedBad']++;
  }
  return out;
}
let best = null;
for (const loudness of [3,6,9,12,18,24,100])
  for (const pitch of (mode === 'no-pitch' ? [100] : [2,4,6,8,12,18,100]))
    for (const spectrum of [.15,.25,.35,.45,.55,.7,2]) {
      const thresholds = {loudness,pitch,spectrum};
      const stats = evaluate(train, thresholds);
      if (!stats.good || !stats.bad || stats.blockedGood/stats.good > .15) continue;
      const score = stats.blockedBad/stats.bad - 2*stats.blockedGood/stats.good;
      if (!best || score>best.score) best = {thresholds,score,train:stats};
    }
const holdout = best ? evaluate(test,best.thresholds) : evaluate(test,{loudness:Infinity,pitch:Infinity,spectrum:Infinity});
const validated = Boolean(best && holdout.good>=5 && holdout.bad>=5 && holdout.blockedBad>=5
  && holdout.blockedGood/holdout.good<=.15 && holdout.blockedBad/(holdout.blockedGood+holdout.blockedBad)>=.8);
const report = {mode: mode ?? 'voiced-only', counts, groups:groups.length, holdoutGroups:heldOut.size, fit:best, holdout, validated};
writeFileSync(output,JSON.stringify(report,null,2)+'\n');
writeFileSync(output.replace(/\.json$/,'-unmeasured.json'),JSON.stringify(trimmed));
console.log(JSON.stringify(report));
