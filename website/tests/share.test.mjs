import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { encodeStory, decodeStory, storyURL } from '../src/sharing/share.mjs';
import { composeScene } from '../src/editor/scene.mjs';
import { importStory } from '../src/sharing/story.mjs';

test('compressed URL restores the exact chosen clips and timing without a server', async () => {
  const original = JSON.parse(await readFile(new URL('../public/stories/custom.simpsons.json', import.meta.url)));
  const before = importStory(original);
  const options = { kind: 'youtube', segments: before.library.segments, visuals: before.library.visuals, trims: before.trims };
  const composition = composeScene(before.steps, options);
  for (const c of composition.clips) if (c.type !== 'pause') original.trims[c.key] = { start: c.start, end: c.end, srcStart: c.srcStart, srcEnd: c.srcEnd };
  const token = await encodeStory(original);
  assert.ok(token.length < JSON.stringify(original).length / 2);
  const decoded = await decodeStory(token);
  const imported = importStory(decoded);
  const after = composeScene(imported.steps, { ...options, segments: imported.library.segments, visuals: imported.library.visuals, trims: imported.trims });
  const bounds = c => [c.videoId, c.start, c.end];
  assert.deepEqual(after.clips.map(bounds), composition.clips.map(bounds));
  const url = new URL(await storyURL(original, 'https://simpsons.wtf/?story=pilot#old'));
  assert.equal(url.search, ''); assert.ok(url.hash.startsWith('#s=1.'));
});
test('invalid shared data is rejected before import', async () => {
  for (const value of ['', '2.abc', '1.%%', '1.a', '1.' + 'a'.repeat(180000)]) await assert.rejects(decodeStory(value));
});

test('catalog references shorten links and reject changed source timing', async()=>{
  const original=JSON.parse(await readFile(new URL('../public/stories/homero-moe.simpsons.json',import.meta.url)));
  const catalog=JSON.parse(await readFile(new URL('../public/catalog/catalog.json',import.meta.url)));
  const legacy=await encodeStory(original), compact=await encodeStory(original,catalog);
  assert.ok(compact.startsWith('2.')); assert.ok(compact.length<legacy.length);
  const decoded=await decodeStory(compact,catalog);
  const before=importStory(original),after=importStory(decoded);
  const compile=x=>composeScene(x.steps,{kind:'youtube',segments:x.library.segments,visuals:x.library.visuals,trims:x.trims}).clips.map(c=>[c.videoId,c.start,c.end]);
  assert.deepEqual(compile(before),compile(after));
  assert.deepEqual(decoded.steps,original.steps);
  const altered=structuredClone(catalog);altered.segments.find(s=>s.id===original.segments[0].id).words[0].end+=.01;
  await assert.rejects(decodeStory(compact,altered));
});
