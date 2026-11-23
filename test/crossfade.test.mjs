import test from 'node:test';
import assert from 'node:assert/strict';
import {crossfadePlan} from '../experiments/crossfade/mix.mjs';
test('overlap advances the second clip and reduces total duration exactly',()=>{
  assert.deepEqual(crossfadePlan([1,2],0),{overlap:0,starts:[0,1],duration:3});
  const p=crossfadePlan([1,2],40);assert.equal(p.starts[1],.96);assert.equal(p.duration,2.96);
});
test('short clips and invalid inputs cannot schedule negative starts',()=>{
  assert.equal(crossfadePlan([.02,1],80).overlap,.01);
  for(const [durations,ms] of [[[1,2],NaN],[[1,2],-1],[[1,2],81],[[0,1],40],[[1],40]]) assert.throws(()=>crossfadePlan(durations,ms));
});
test('maximum blend fits inside padding instead of fading annotated speech', async()=>{
  const {readFile}=await import('node:fs/promises');
  const {clips}=JSON.parse(await readFile(new URL('../experiments/crossfade/clips.json',import.meta.url)));
  assert.ok(clips[0].end-clips[0].wordEnd >= .08-1e-6);
  assert.ok(clips[1].wordStart-clips[1].start >= .08-1e-6);
});
