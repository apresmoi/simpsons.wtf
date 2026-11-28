const {chromium}=require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert=require('node:assert/strict');
(async()=>{
  const browser=await chromium.launch({headless:true,...(process.env.CHROME_BIN?{executablePath:process.env.CHROME_BIN}:{})});
  try {
    const page=await browser.newPage();
    const errors=[]; page.on('pageerror',e=>errors.push(e.message));
    await page.goto(`${process.env.SITE_URL || 'http://127.0.0.1:8873/'}?story=negocio`);
    await page.waitForFunction(()=>window.__builder?.comp?.steps?.filter(s=>s.type==='dialogue').length===7);
    await page.waitForTimeout(10000);
    await page.click('#playBtn');
    await page.waitForFunction(()=>!__builder.playing,null,{timeout:90000});
    const result=await page.evaluate(()=>({
      ...__builderApi.playbackSnapshot(),duration:__builder.comp.duration,
      expected:__builder.comp.clips.flatMap((c,i)=>c.type==='dialogue'?[i+1]:[]),
      notice:document.querySelector('#notice').textContent,
    }));
    result.media=[];
    for(const frame of page.frames()){
      try { const media=await frame.evaluate(()=>[...document.querySelectorAll('video')].map(v=>({time:v.currentTime,paused:v.paused,ready:v.readyState,network:v.networkState,error:v.error?.message,buffered:Array.from({length:v.buffered.length},(_,i)=>[v.buffered.start(i),v.buffered.end(i)])}))); if(media.length)result.media.push({url:frame.url(),media}); } catch {}
    }
    console.log(JSON.stringify(result));
    assert.deepEqual(result.cuts.map(c=>c.clip),result.expected,'Every dialogue cut must finish, without skipping');
    assert.ok(Math.abs(result.time-result.duration)<.03,'Must reach the end, not just stop');
    assert.deepEqual(errors,[]);
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exit(1)});
