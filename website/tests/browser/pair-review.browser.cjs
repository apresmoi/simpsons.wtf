const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
(async () => {
 const browser = await chromium.launch({headless:true, ...(process.env.CHROME_BIN ? {executablePath:process.env.CHROME_BIN}: {})});
 try {
 const page = await browser.newPage();
 const errors=[]; page.on('pageerror',e=>errors.push(e.message));
    await page.addInitScript(() => {
      window.testPlayers = [];
      window.transportChecks = { created: 0, reused: 0, audible: 0, silent: 0 };
      window.YT = { Player: class {
        constructor(host, options) { this.slot = host.parentElement.dataset.slot; testPlayers.push(this); transportChecks.created++; this.time = 0; this.state = 2; this.volume = 0; this.at = performance.now(); setTimeout(() => options.events.onReady(), 0); }
        getCurrentTime() { return this.time + (this.state === 1 ? (performance.now() - this.at) / 1000 : 0); }
        getPlayerState() { return this.state; }
        seekTo(time) { this.time = time; this.at = performance.now(); }
        playVideo() { this.seekTo(this.getCurrentTime()); this.state = 1; }
        pauseVideo() { this.time = this.getCurrentTime(); this.state = 2; }
        loadVideoById({ startSeconds }) { transportChecks.reused++; this.seekTo(startSeconds); this.playVideo(); }
        mute() { this.muted = true; }
        unMute() { this.muted = false; transportChecks.audible++; if (!this.volume) transportChecks.silent++; }
        setVolume(volume) { this.volume = volume; }
        getVolume() { return this.volume; }
        isMuted() { return this.muted; }
        destroy() {}
      } };
    });

 const dataset=require('../../public/reviews/coverage.json');
 const fixture={...dataset,pairs:dataset.pairs.filter(p=>p.left.end-p.left.start>.2&&p.right.end-p.right.start>.2).slice(0,15)};
 await page.route('**/reviews/coverage.json',r=>r.fulfill({json:fixture}));
 await page.goto(`${process.env.TEST_URL || 'http://127.0.0.1:8873'}/label/audio/?story=grease`);
 await page.waitForFunction(()=>window.__builder?.comp?.playable);
 const panel=page.getByRole('region',{name:'Label audio'});
 await panel.waitFor();
 assert.equal(await panel.getByRole('checkbox').count(),0);
 assert.equal(await panel.getByText('Show video').count(),0);
 assert.equal(await panel.locator('.review-preview').getAttribute('data-mode'),'audio');
 const before=await page.evaluate(()=>JSON.stringify(__builder.comp));
 await panel.getByRole('button',{name:'Sounds good'}).click();
 await panel.getByText('Play the audio to the end before saving.').waitFor();
 assert.equal(await panel.locator('select').count(),0);
 await panel.getByRole('button',{name:'Play audio'}).click();
 await panel.getByText('Ready to label.').waitFor({timeout:20000});
 await panel.getByRole('button',{name:'Sounds good'}).click();
 await panel.getByText(`2 / ${fixture.pairs.length}`,{exact:true}).waitFor();
 assert.equal(await panel.getByRole('group',{name:'Audio timeline'}).count(),1);
 assert.equal(await panel.getByRole('slider').count(),4);
 assert.equal(await panel.locator('select, details').count(),0);
 await page.setViewportSize({width:1280,height:600});
 await page.evaluate(()=>window.scrollTo(0,0));
 await page.mouse.move(1200,400); await page.mouse.wheel(0,600);
 await page.waitForFunction(()=>window.scrollY>100);
 assert.ok(await page.evaluate(()=>getComputedStyle(document.body).overflowY!=='hidden'));

 const slider=panel.getByRole('slider',{name:'Second clip end'});
 const canvas=panel.locator('.cut-track canvas').nth(1);
 const fixed=await canvas.boundingBox();
 const handle=await slider.boundingBox();
 const originalEnd=Number(await slider.getAttribute('aria-valuenow'));
 await page.mouse.move(handle.x+handle.width/2,handle.y+handle.height/2);
 await page.mouse.down();await page.mouse.move(handle.x+handle.width/2-10,handle.y+handle.height/2,{steps:5});await page.mouse.up();
 assert.ok(Number(await slider.getAttribute('aria-valuenow'))<originalEnd);
 assert.deepEqual(await canvas.boundingBox(),fixed);
 await slider.focus();await page.keyboard.press('ArrowLeft');
 await panel.getByRole('button',{name:'Sounds good'}).click();
 await panel.getByText('Play the audio to the end before saving.').waitFor();
 await panel.getByRole('button',{name:'Play audio'}).click();
 await panel.getByText('Ready to label.').waitFor({timeout:20000});
 await panel.getByLabel('Left clip text',{exact:true}).fill('Corrected left words');
 await panel.getByLabel('Right clip text',{exact:true}).fill('Corrected right words');
 await panel.getByRole('group',{name:'Wrong character'}).getByRole('button',{name:'Both',exact:true}).click();
 await panel.getByRole('button',{name:'Sounds good'}).click();
 await panel.getByText(`3 / ${fixture.pairs.length}`,{exact:true}).waitFor();
 const records=await page.evaluate(()=>JSON.parse(localStorage.getItem('simpsons.wtf:pair-reviews:v1')));
 assert.equal(records.length,2);assert.equal(records[1].verdict,'good');
 assert.ok(records[1].right.proposedEnd<records[1].right.end);
 assert.equal(records[1].audition.requested[1].end,records[1].right.proposedEnd);
 assert.equal(records[1].left.proposedText,'Corrected left words');
 assert.equal(records[1].right.proposedText,'Corrected right words');
 assert.equal(records[1].left.characterCorrect,false);
 assert.equal(records[1].right.characterCorrect,false);
 assert.equal(records[1].problemSide,'none');
 assert.equal(await panel.getByRole('button',{name:'Both',exact:true}).getAttribute('aria-pressed'),'false');
 await page.screenshot({path:'/private/tmp/simple-review-desktop.png',fullPage:true});
 await page.setViewportSize({width:390,height:844});
 await page.screenshot({path:'/private/tmp/simple-review-mobile.png',fullPage:true});
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await panel.getByRole('button',{name:'Back to editor'}).click();
 assert.equal(await page.evaluate(()=>JSON.stringify(__builder.comp)),before);
 assert.equal(new URL(page.url()).pathname,'/');
 await page.getByRole('button',{name:'Label video + audio',exact:true}).click();
 const videoPanel=page.getByRole('region',{name:'Label video and audio'});
 assert.equal(new URL(page.url()).pathname,'/label/video');
 await page.reload();
 await videoPanel.getByText(`1 / ${fixture.pairs.length}`,{exact:true}).waitFor();
 assert.equal(await videoPanel.locator('.review-preview').getAttribute('data-mode'),'audiovisual');
 assert.equal(await videoPanel.getByRole('checkbox').count(),0);
 await videoPanel.getByRole('button',{name:'Back to editor'}).click();
 await page.getByRole('button',{name:'Label audio',exact:true}).click();
 await panel.getByText(`3 / ${fixture.pairs.length}`,{exact:true}).waitFor();
 await page.goBack();
 await page.waitForFunction(()=>location.pathname==='/');
 await page.goForward();
 await panel.waitFor();
 assert.equal(new URL(page.url()).pathname,'/label/audio');
 assert.deepEqual(errors,[]);
 console.log('Simple review PASS: direct route, one-click good, choice buttons, right-edge trim audition, persistence, editor unchanged, mobile fit.');
 } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exit(1)});
