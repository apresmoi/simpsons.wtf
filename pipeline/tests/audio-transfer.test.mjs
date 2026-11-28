import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import {spawn} from 'node:child_process';

test('range transfer verifies bytes, resumes, and rejects corrupted output', async () => {
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'simpsons-transfer-'));
 const bytes=Buffer.alloc(600000,73);const ranges=[];
 const server=http.createServer((req,res)=>{
  assert.equal(req.headers.authorization,'Bearer test-only');
  const [,a,b]=req.headers.range.match(/^bytes=(\d+)-(\d+)$/);const lo=+a,hi=+b;
  ranges.push([lo,hi]);res.writeHead(206,{'Content-Range':`bytes ${lo}-${hi}/${bytes.length}`});res.end(bytes.subarray(lo,hi+1));
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try {
  await fs.mkdir(path.join(dir,'sessions'));
  await fs.writeFile(path.join(dir,'sessions/default.json'),JSON.stringify({url:`http://127.0.0.1:${server.address().port}`,token:'test-only'}));
  const receipt=path.join(dir,'receipt.json'),out=path.join(dir,'audio.wav');
  await fs.writeFile(receipt,JSON.stringify({bytes:bytes.length,sha256:crypto.createHash('sha256').update(bytes).digest('hex')}));
  await fs.mkdir(out+'.parts');await fs.writeFile(path.join(out+'.parts','0'),bytes.subarray(0,256*1024));
  const run=()=>new Promise(resolve=>{
   const child=spawn(process.execPath,[new URL('../scripts/fetch_colab_audio.mjs', import.meta.url).pathname,'job-1','audio.wav',receipt,out],{env:{...process.env,COLAB_HARNESS_HOME:dir},stdio:'ignore'});
   child.on('exit',resolve);
  });
  assert.equal(await run(),0);assert.deepEqual(await fs.readFile(out),bytes);
  assert.equal(ranges.some(([a,b])=>a===0&&b>0),false);
  await fs.writeFile(receipt,JSON.stringify({bytes:bytes.length,sha256:'0'.repeat(64)}));
  assert.notEqual(await run(),0);
  assert.deepEqual(await fs.readFile(out),bytes,'Failed verification must not replace good audio');
 } finally {await new Promise(resolve=>server.close(resolve));await fs.rm(dir,{recursive:true,force:true});}
});
