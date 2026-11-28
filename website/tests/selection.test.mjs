import test from 'node:test';
import assert from 'node:assert/strict';
import {timeSelection, clipToSelection} from '../src/timeline/selection.mjs';
test('selection normalizes reverse drag, clamps and rejects clicks',()=>{
 assert.deepEqual(timeSelection(2,.5,4),{start:.5,end:2});
 assert.deepEqual(timeSelection(-2,6,4),{start:0,end:4});
 assert.equal(timeSelection(1,1.01,4),null);
});
test('selection clips source end without mutating catalog or playing later clips',()=>{
 const c={start:100,end:102};
 assert.deepEqual(clipToSelection(c,1,{start:1.5,end:2}),{start:100,end:101});
 assert.deepEqual(c,{start:100,end:102});
 assert.equal(clipToSelection(c,3,{start:1.5,end:2}),null);
});
test('selection caps pause visual and duration together',()=>{
 const c={type:'pause',start:0,end:4,visual:{start:20,end:23}};
 const cut=clipToSelection(c,2,{start:2,end:3});
 assert.equal(cut.end,1);assert.equal(cut.visual.end,21);assert.equal(c.visual.end,23);
});
