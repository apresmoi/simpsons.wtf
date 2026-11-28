import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {buildCoverageQueue, REVIEW_CHARACTERS} from '../src/review/coverage.mjs';
import {pairId} from '../src/review/pairs.mjs';
const catalog=JSON.parse(await readFile(new URL('../public/catalog/catalog.json',import.meta.url)));
const dataset=buildCoverageQueue(catalog);
test('coverage queue is unique, bounded and reproducible',()=>{
  const pilot=buildCoverageQueue(catalog,20);
  assert.equal(pilot.pairs.length,20);
  assert.deepEqual(pilot.pairs,dataset.pairs.slice(0,20));
  assert.equal(dataset.pairs.length,12000);
  assert.equal(new Set(dataset.pairs.map(p=>p.id)).size,12000);
});
test('every cut uses actual word boundaries from distinct same-character source turns',()=>{
  const sources=new Map(catalog.segments.map(s=>[s.id,s]));
  for(const p of dataset.pairs){
    assert.equal(p.id,pairId(p.left,p.right));
    assert.notEqual(p.left.sourceId,p.right.sourceId);
    assert.equal(p.left.character,p.right.character);
    for(const c of [p.left,p.right]){
      const s=sources.get(c.sourceId),words=s.words.slice(c.tokenFrom,c.tokenTo);
      assert.equal(c.videoId,s.videoId);assert.equal(c.character,s.character);
      assert.equal(c.start,words[0].start);assert.equal(c.end,words.at(-1).end);
      assert.ok(words.every(w=>!w.speaker_uncertain));
      assert.ok(c.end>c.start);assert.ok(words.length<=3);
    }
  }
});
test('common observed word pairs come first without promoting speaker identity',()=>{
  assert.ok(dataset.pairs.every(p=>p.identityStatus==='unverified'));
  assert.ok(dataset.pairs.every((p,i)=>p.frequency>0 && (!i || dataset.pairs[i-1].frequency>=p.frequency)));
  assert.ok(dataset.pairs[0].frequency>dataset.pairs.at(-1).frequency);
});

test('queue excludes characters outside the requested family and recurring cast',()=>{
  assert.ok(dataset.pairs.every(p=>REVIEW_CHARACTERS.has(p.character)));
  const excluded={...catalog,segments:catalog.segments.filter(s=>!REVIEW_CHARACTERS.has(s.character))};
  assert.equal(buildCoverageQueue(excluded).pairs.length,0);
});
