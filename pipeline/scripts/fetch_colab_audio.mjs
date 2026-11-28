// Resumable range transfer. Credentials stay inside the configured harness session.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
const [job, file, receiptFile, output] = process.argv.slice(2);
if (!job || !file || !receiptFile || !output || !/^[a-zA-Z0-9-]+$/.test(job) || !/^[a-zA-Z0-9_.-]+$/.test(file)) throw Error('Expected job, filename, receipt JSON, output path');
const session=JSON.parse(await fs.readFile(path.join(process.env.COLAB_HARNESS_HOME || path.join(os.homedir(),'.colab-harness'),'sessions/default.json'),'utf8'));
const receipt=JSON.parse(await fs.readFile(receiptFile,'utf8'));
if(!Number.isSafeInteger(receipt.bytes)||receipt.bytes<=0||!/^[a-f0-9]{64}$/.test(receipt.sha256)) throw Error('Invalid receipt');
const url=`${session.url}/jobs/${job}/files/${file}`;
const headers={authorization:`Bearer ${session.token}`};
const probe=await fetch(url,{headers:{...headers,range:'bytes=0-0'},signal:AbortSignal.timeout(30000)});
if(probe.status!==206){await probe.body?.cancel();throw Error('Server does not support range transfer');}
if(probe.headers.get('content-range')!==`bytes 0-0/${receipt.bytes}`){await probe.body?.cancel();throw Error('Remote size mismatch');}
await probe.arrayBuffer();console.log('Verified byte-range support and remote size');
const dir=output+'.parts';await fs.mkdir(dir,{recursive:true});
const chunk=256*1024, count=Math.ceil(receipt.bytes/chunk);let cursor=0;
async function worker(){
 for(;;){
  const i=cursor++;if(i>=count)return;
  const lo=i*chunk,hi=Math.min(receipt.bytes,lo+chunk)-1,dest=path.join(dir,String(i));
  if((await fs.stat(dest).catch(()=>null))?.size===hi-lo+1)continue;
  for(let retry=0;;retry++){
   try{
    const r=await fetch(url,{headers:{...headers,range:`bytes=${lo}-${hi}`},signal:AbortSignal.timeout(180000)});
    if(r.status!==206||r.headers.get('content-range')!==`bytes ${lo}-${hi}/${receipt.bytes}`){await r.body?.cancel();throw Error('Range response mismatch');}
    const bytes=Buffer.from(await r.arrayBuffer());if(bytes.length!==hi-lo+1)throw Error('Truncated range');
    await fs.writeFile(dest+'.tmp',bytes);await fs.rename(dest+'.tmp',dest);if((i+1)%16===0||i+1===count)console.log(`Saved chunk ${i+1}/${count}`);break;
   }catch(e){console.log(`Retry chunk ${i+1}: ${e.name}`);if(retry>=2)throw e;}
  }
 }
}
await Promise.all(Array.from({length:6},worker));
const hash=crypto.createHash('sha256');const handle=await fs.open(output+'.tmp','w');
try{for(let i=0;i<count;i++){const b=await fs.readFile(path.join(dir,String(i)));hash.update(b);await handle.writeFile(b);}}finally{await handle.close();}
if(hash.digest('hex')!==receipt.sha256)throw Error('Hash mismatch; remote must be retained');
await fs.rename(output+'.tmp',output);await fs.rm(dir,{recursive:true});console.log('Full SHA256 verified; audio retained locally');
