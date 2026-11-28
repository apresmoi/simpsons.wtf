import test from 'node:test';
import assert from 'node:assert/strict';
import {acousticDistance,createJoinPolicy,cutKey} from '../src/editor/acoustics.mjs';
import {findPlans} from '../src/editor/variants.mjs';
import {composeScene} from '../src/editor/scene.mjs';
const feature={dbfs:-20,pitchHz:150,voicedFraction:.8,bands:[.2,.8]};
const left={videoId:'a',sourceId:'a',character:'Homer',start:1,end:2};
const right={...left,videoId:'b',sourceId:'b'};
test('missing and unvoiced evidence stays unknown; thresholds require validation',()=>{
 assert.equal(acousticDistance(feature,{...feature,pitchHz:null}),null);
 assert.equal(createJoinPolicy({strict:true})(left,right).allowed,false);
 const profiles={[cutKey(left)]:{end:feature},[cutKey(right)]:{start:{...feature,dbfs:-40}}};
 assert.equal(createJoinPolicy({profiles})(left,right).status,'unvalidated');
 assert.equal(createJoinPolicy({profiles,thresholds:{validated:true,loudness:6,pitch:4,spectrum:.5}})(left,right).allowed,false);
 assert.equal(createJoinPolicy({profiles,strict:true})({...left,end:1.9},right).status,'unknown');
});
const segments=['hello','world'].map((word,i)=>({id:String(i),kind:'youtube',character:'Homer',videoId:String(i).repeat(11),words:[{word,norm:word,start:1,end:2}]}));
test('blocked joins cannot bypass search through fallback or a saved take',()=>{
 const take=findPlans('hello world','Homer',segments,'youtube')[0].id;
 const joinPolicy=()=>({allowed:false,status:'incompatible',penalty:0});
 assert.equal(findPlans('hello world','Homer',segments,'youtube',{joinPolicy}).length,0);
 for(const selected of [undefined,take]) {
 const scene=composeScene([{id:'x',character:'Homer',text:'hello world',take:selected}],{segments,kind:'youtube',joinPolicy});
 assert.equal(scene.playable,false);assert.match(scene.errors.join(' '),/incompatible/);
 }
});
test('join constraints preserve intact phrases',()=>{
 const whole={...segments[0],id:'whole',words:[{word:'hello',start:1,end:2},{word:'world',start:2,end:3}]};
 assert.equal(findPlans('hello world','Homer',[...segments,whole],'youtube',{joinPolicy:()=>({allowed:false})})[0].clips.length,1);
});

test('human bad is directional and exact, and beats acoustic acceptance', async()=>{
 const {pairId}=await import('../src/review/pairs.mjs');
 const review={pairId:pairId(left,right),left,right,mode:'audio',verdict:'bad',problemSide:'join',issues:[],heardBefore:'',heardAfter:'',notes:'',createdAt:'2026-11-28T12:00:00Z',audition:{pairId:pairId(left,right),mode:'audio',part:'pair',completed:true,failed:false,requested:[left,right]}};
 const policy=createJoinPolicy({reviews:[review]});
 assert.equal(policy(left,right).allowed,false);
 assert.equal(policy(right,left).status,'unknown');
 assert.equal(policy({...left,end:1.9},right).status,'unknown');
 const wrong={...review,left:{...left,characterCorrect:false}};
 assert.equal(createJoinPolicy({reviews:[wrong]})(left,right).status,'wrong-character');
});
