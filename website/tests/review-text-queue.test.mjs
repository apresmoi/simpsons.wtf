import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildTextQueue,tokens} from '../src/review/text-queue.mjs';
const read=p=>JSON.parse(readFileSync(new URL(p,import.meta.url)));
const catalog=read('../public/catalog/catalog.json'),targets=read('../review/targets.json');
test('target phrases are exactly covered by two intact same-character spans',()=>{
 const result=buildTextQueue(catalog,targets);
 assert.ok(result.pairs.length>10);
 assert.deepEqual(result.pairs,read('../public/reviews/coverage.json').pairs);
 for(const p of result.pairs){
  assert.deepEqual(tokens(p.left.text+' '+p.right.text),tokens(p.targetText));
  assert.equal(p.left.character,p.right.character);
  for(const c of [p.left,p.right]){
   const s=catalog.segments.find(s=>s.id===c.sourceId),w=s.words.slice(c.tokenFrom,c.tokenTo);
   assert.equal(c.start,w[0].start);assert.equal(c.end,w.at(-1).end);
   assert.equal(c.text,w.map(w=>w.word).join(' '));
  }
 }
});
test('whole available phrases need no join and missing words are reported',()=>{
 const s={id:'a',character:'Homero',videoId:'abcdefghijk',words:[{word:'Hola',start:0,end:.3},{word:'amigo',start:.3,end:.8}]};
 const result=buildTextQueue({segments:[s]},[{character:'Homero',text:'Hola amigo'},{character:'Homero',text:'Hola extraterrestre'}]);
 assert.equal(result.pairs.length,0);
 assert.equal(result.skipped[0].reason,'already-contiguous');
 assert.deepEqual(result.skipped[1].missingWords,['extraterrestre']);
});
