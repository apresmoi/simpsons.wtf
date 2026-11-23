import test from 'node:test';
import assert from 'node:assert/strict';
import {audioSlices,scheduleAudio} from '../continuous-audio.mjs';
const manifest={chunkSeconds:30,sources:{v:{duration:90}}};
const clips=[{type:'dialogue',videoId:'v',start:29.9,end:30.1},{type:'pause',start:0,end:.25},{type:'dialogue',videoId:'v',start:10,end:10.5}];
test('sample timeline has no inserted gaps at chunk seams and preserves explicit silence',()=>{
 const {slices,duration}=audioSlices(clips,0,manifest);
 assert.equal(slices.length,3);assert.ok(Math.abs(duration-.95)<1e-9);
 assert.equal(slices[0].fadeOut,false);assert.equal(slices[1].fadeIn,false);
 assert.ok(Math.abs(slices[0].at+slices[0].duration-slices[1].at)<1e-9);
 assert.ok(Math.abs(slices[2].at-.45)<1e-9);
 const resume=audioSlices(clips,.1,manifest);assert.ok(Math.abs(resume.slices[0].offset)<1e-9);
 assert.throws(()=>audioSlices([{...clips[0],videoId:'missing'}],0,manifest));
});
test('all sources scheduled before playback on a common clock and cancellable',()=>{
 let starts=[],stopped=0;
 const ctx={currentTime:12,destination:{},createBufferSource(){return {connect(){},disconnect(){},start(...args){starts.push(args)},stop(){stopped++}}},createGain(){return {connect(){},disconnect(){},gain:{setValueAtTime(){},linearRampToValueAtTime(){}}}}};
 const plan=audioSlices(clips,0,manifest);
 const buffers=new Map(plan.slices.map(s=>[s.key,{duration:30}]));
 const run=scheduleAudio(ctx,plan,buffers);
 assert.equal(starts.length,3);assert.ok(Math.abs(starts[0][0]+starts[0][2]-starts[1][0])<1e-9);
 assert.ok(Math.abs(starts[2][0]-12.55)<1e-9);run.stop();assert.equal(stopped,3);
});
