import test from 'node:test';
import assert from 'node:assert/strict';
import { buildVisualPlan } from '../src/playback/visual-plan.mjs';
const cut = (stepId, character, duration = 1) => ({type:'dialogue', stepId, character, start:10, end:10+duration, videoId:'source', sourceId:'original'});
const turn = (id, character, start, end, words = []) => ({id, character, start, end, words, videoId:id, kind:'youtube', visualReview:{status:'verified',speakingCharacter:character,start,end}});
test('one continuous picture covers multiple sound cuts without changing speaker', () => {
  const clips = [cut('a','Homero'), cut('a','Homero'), {type:'pause',start:0,end:.3}, cut('b','Marge')];
  const shots = buildVisualPlan(clips,[turn('h','Homero',20,25),turn('m','Marge',50,52)]);
  assert.equal(shots.length,2);
  assert.deepEqual(shots.map(s => [s.videoId,s.start,s.end,s.timelineStart,s.timelineEnd]),[['h',20,22,0,2],['m',50,51,2.3,3.3]]);
});
test('never extends beyond a source turn and rejects uncertain or discontinuous speech', () => {
  const shots = buildVisualPlan([cut('a','Homero',3)],[turn('bad','Homero',0,20,[{speaker_uncertain:true}]),turn('gap','Homero',0,20,[{start:0,end:1},{start:10,end:20}]),turn('good','Homero',4,6)]);
  assert.deepEqual(shots, [], 'A short take must not loop to fill the dialogue');
});
test('empty catalog falls back to available sound source and leaves actions intact', () => {
  const shots = buildVisualPlan([{type:'action',start:0,end:2},cut('a','Homero')],[]);
  assert.deepEqual(shots, []);
});

test('inferred identity and visual presence alone never approve an alternate speaking shot', () => {
  const inferred = {...turn('h','Homero',0,10), visualReview:undefined};
  const visible = {...inferred, review:{character:'visual observation'}};
  assert.deepEqual(buildVisualPlan([cut('a','Homero')],[inferred,visible]), []);
});
test('alternate shots stay within the reviewed speaking interval', () => {
  const source = turn('h','Homero',0,10);
  source.visualReview.start = 4; source.visualReview.end = 6;
  const shots = buildVisualPlan([cut('a','Homero',1)],[source]);
  assert.deepEqual(shots.map(s => [s.start,s.end,s.sourceEnd]),[[4,5,6]]);
});
