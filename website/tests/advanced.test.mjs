import test from 'node:test';
import assert from 'node:assert/strict';
import {timelineLayout, trimEdge} from '../src/timeline/advanced.mjs';
import {composeScene} from '../src/editor/scene.mjs';
import fs from 'node:fs';

test('timeline uses composition time and shares one row per source video', () => {
  const r = timelineLayout([{type:'dialogue',videoId:'a',start:100,end:101}, {type:'pause',start:0,end:.5}, {type:'dialogue',videoId:'b',start:2,end:4}, {type:'dialogue',videoId:'a',start:9,end:10}]);
  assert.deepEqual(r.items.map(x => [x.row,x.time,x.duration]), [[0,0,1],[1,1,.5],[2,1.5,2],[0,3.5,1]]);
  assert.equal(r.duration,4.5);
});
test('trim prevents negative and inverted ranges and retains source identity', () => {
  const c = {start:1,end:2,srcStart:1.1,srcEnd:1.9};
  assert.equal(trimEdge(c,'start',-10).start,0);
  assert.equal(trimEdge(c,'start',10).start,1.96);
  assert.equal(trimEdge(c,'end',-10).end,1.04);
  assert.equal(trimEdge(c,'end',.01).srcEnd,1.9);
});
test('timeline trim moves later clips without changing the dialogue', () => {
  const story=JSON.parse(fs.readFileSync(new URL('../public/stories/marge.simpsons.json', import.meta.url)));
  const options={kind:'youtube',segments:story.segments,visuals:story.visuals || [],trims:story.trims};
  const before=composeScene(story.steps,options), c=before.clips[0];
  const trims={...story.trims,[c.key]:trimEdge(c,'end',.1)};
  const after=composeScene(story.steps,{...options,trims});
  assert.ok(after.playable); assert.ok(Math.abs(after.duration-before.duration-.1)<1e-8);
  assert.deepEqual(after.clips.map(c=>c.text),before.clips.map(c=>c.text));
  assert.ok(Math.abs(timelineLayout(after.clips).items[1].time-timelineLayout(before.clips).items[1].time-.1)<1e-8);
});
