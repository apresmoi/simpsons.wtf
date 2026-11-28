import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createEditor} from '../src/editor/store.mjs';

test('playback clock updates do not notify document subscribers', () => {
  const editor = createEditor();
  let documents = 0, clocks = 0;
  editor.subscribe(() => documents++);
  editor.subscribeClock(() => clocks++);
  editor.state.t = 1;
  editor.tick();
  assert.equal(documents, 0);
  assert.equal(clocks, 1);
  editor.destroy();
});

test('React editor retains exact YouTube cuts across story export and import', async () => {
  const story = JSON.parse(await readFile(new URL('../public/stories/negocio.simpsons.json', import.meta.url)));
  const editor = createEditor();
  editor.open(story);
  assert.equal(editor.state.comp.playable, true);
  const cuts = () => editor.state.comp.clips.map(c => [c.type, c.videoId, c.start, c.end]);
  const before = cuts();
  editor.open(editor.exactStory());
  assert.deepEqual(cuts(), before);
  assert.equal(editor.state.steps.real.filter(s => s.type === 'dialogue').length, 7);
  editor.destroy();
});
