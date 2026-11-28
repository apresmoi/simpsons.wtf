import test from 'node:test';
import assert from 'node:assert/strict';
import { withBreathingRoom } from '../src/editor/pacing.mjs';
test('breathing room preserves words, inserts editable pauses, and never doubles gaps', () => {
  const input = [{type:'dialogue',text:'hola mundo'}, {type:'dialogue',text:'hola'}];
  const result = withBreathingRoom(input, x=>x);
  assert.equal(result.length,3); assert.equal(result[0],input[0]); assert.equal(result[2],input[1]);
  assert.deepEqual(result[1],{type:'pause',duration:.25,visualId:null});
  assert.deepEqual(withBreathingRoom(result,x=>x),result);
  assert.deepEqual(withBreathingRoom([input[0],{type:'action'},input[1]],x=>x),[input[0],{type:'action'},input[1]]);
});
