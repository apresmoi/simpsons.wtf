import test from 'node:test';
import assert from 'node:assert/strict';
import {buildPredictor,predictWords,wordContext,completeWord} from '../src/catalog/predictor.mjs';
let offset=0;
const segment=(character,text)=>({character,id:String(offset),videoId:'same',words:text.split(' ').map(word=>({word,start:++offset,end:offset+.5}))});
test('character frequency, prefix and accents only return available words',()=>{
  const model=buildPredictor([segment('Homero','hola hola horno aquí'),segment('Bart','hombre hombre hombre')]);
  assert.deepEqual(predictWords(model,'Homero','ho').suggestions.map(w=>w.word),['hola','horno']);
  assert.equal(predictWords(model,'Homero','aq').suggestions[0].word,'aquí');
  assert.deepEqual(predictWords(model,'Lisa','').suggestions,[]);
  assert.deepEqual(predictWords(model,'Homero','xyz').suggestions,[]);
});
test('two word context outranks one word context and global frequency',()=>{
 const model=buildPredictor([segment('Homero','quiero comer pastel'),segment('Homero','voy comer pan'),segment('Homero','voy comer pan'),segment('Homero','pizza pizza pizza pizza')]);
 assert.equal(predictWords(model,'Homero','quiero comer p').suggestions[0].word,'pastel');
 assert.equal(predictWords(model,'Homero','comer p').suggestions[0].word,'pan');
 assert.equal(predictWords(model,'Homero','p').suggestions[0].word,'pizza');
});
test('repeated catalog excerpt does not double word frequency',()=>{
 const a=segment('Homero','hola mundo');
 const model=buildPredictor([a,{...a,id:'copy'}]);
 assert.equal(predictWords(model,'Homero','ho').suggestions[0].count,1);
});
test('does not learn transitions between segments, pauses, or sentences',()=>{
 const a=segment('Homero','hola. mundo');const b=segment('Homero','come pan');b.words[1].start+=3;b.words[1].end+=3;
 const model=buildPredictor([a,b]);
 assert.equal(predictWords(model,'Homero','hola m').suggestions[0].pair,0);
 assert.equal(predictWords(model,'Homero','mundo c').suggestions[0].pair,0);
 assert.equal(predictWords(model,'Homero','come p').suggestions[0].pair,0);
});
test('insertion replaces current token and preserves following text and capitalization',()=>{
 const text='Quiero Holxx, Marge';const context=wordContext(text,10);
 assert.deepEqual(completeWord(text,context,'hola'),{text:'Quiero Hola, Marge',cursor:11});
 assert.deepEqual(completeWord('ho',wordContext('ho'),'hola'),{text:'hola ',cursor:5});
 assert.deepEqual(wordContext('hola. quiero comer ').previous,['quiero','comer']);
});
