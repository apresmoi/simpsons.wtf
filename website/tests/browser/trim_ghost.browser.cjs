const {chromium}=require(process.env.PLAYWRIGHT_MODULE || 'playwright');const assert=require('node:assert/strict');
(async()=>{const b=await chromium.launch({headless:true,...(process.env.CHROME_BIN ? {executablePath:process.env.CHROME_BIN} : {})});try{const p=await b.newPage({viewport:{width:1440,height:1000}});const errors=[];p.on('pageerror',e=>errors.push(e.message));await p.goto('http://127.0.0.1:8873/?story=marge');await p.waitForFunction(()=>window.__builder?.comp?.playable);await p.click('#advancedBtn');await p.waitForTimeout(500);
const blocks=p.locator('.adv-clip');const block=blocks.nth(2);await block.scrollIntoViewIfNeeded();
async function snap(){return p.evaluate(()=>({boxes:[...document.querySelectorAll('.adv-clip')].map(x=>({left:x.offsetLeft,width:x.offsetWidth})),canvas:[...document.querySelectorAll('.adv-clip canvas')].map(x=>x.getBoundingClientRect().width),bounds:__builder.comp.clips.map(c=>[c.start,c.end])}));}
const original=await snap();
for (const edge of ['start','end']){
 const grip=block.locator('.adv-grip.'+edge);const box=await grip.boundingBox();await p.mouse.move(box.x+3,box.y+30);await p.mouse.down();
 await p.waitForFunction(()=>document.querySelector('.adv-trim-wave')?.width>1);
 const waveBefore=await p.locator('.adv-trim-wave').boundingBox();
 await p.mouse.move(box.x+35,box.y+30);assert.deepEqual(await snap(),original);
 const waveAfter=await p.locator('.adv-trim-wave').boundingBox();assert.deepEqual(waveAfter,waveBefore);
 assert.equal(await p.locator('.adv-trim-selection').count(),1);
 if(edge==='start'){await p.keyboard.press('Escape');await p.mouse.up();assert.deepEqual(await snap(),original);assert.equal(await p.locator('.adv-trim-ghost').count(),0);}else{await p.mouse.up();await p.waitForFunction(old=>__builder.comp.clips[2].end>old+.19,original.bounds[2][1]);}
}
assert.deepEqual(errors,[]);console.log(JSON.stringify({fixedBlocks:true,fixedWaveform:true,cancelRestores:true,releaseCommits:true,errors}));}finally{await b.close();}})().catch(e=>{console.error(e);process.exit(1)});
