const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : {}) });
  try {
    const page = await browser.newPage();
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
    await page.goto('http://127.0.0.1:8873/?story=grease');
    await page.waitForFunction(() => window.__builder?.comp?.playable);
    // Production inferred labels must not create independent picture tracks.
    assert.equal(await page.evaluate(() => __builderApi.playbackSnapshot().picturePlan.length), 0);
    // Explicit synthetic review evidence exercises the optional picture controller.
    await page.evaluate(() => {
      for (const segment of __builder.real.segments) segment.visualReview = {
        status: 'verified', speakingCharacter: segment.character,
        start: segment.start, end: segment.end,
      };
      __builder.comp = {...__builder.comp};
    });
    await page.click('#playBtn');
    await page.waitForFunction(() => __builderApi.playbackSnapshot().players.some(p => p.role === 'picture' && p.visible && p.state === 1));
    const sample = await page.evaluate(() => __builderApi.playbackSnapshot());
    assert.ok(sample.players.filter(p => p.role === 'picture').every(p => p.muted));
    assert.ok(sample.players.some(p => p.role === 'sound' && !p.muted && !p.visible));
    assert.ok(sample.picturePlan.length < await page.evaluate(() => __builder.comp.clips.filter(c => c.type === 'dialogue').length));

    await page.evaluate(() => {
      const snapshot = __builderApi.playbackSnapshot();
      const visible = snapshot.players.find(p => p.role === 'picture' && p.visible);
      const player = testPlayers.find(p => p.slot === visible.key);
      player.seekTo(snapshot.picturePlan[snapshot.pictureIndex].sourceEnd);
    });
    await page.waitForFunction(() => __builderApi.playbackSnapshot().players.some(p => p.role === 'sound' && p.visible && !p.muted));
    await page.waitForFunction(() => !__builder.playing && __builder.t >= __builder.comp.duration - .02, {}, { timeout: 35000 });
    const checks = await page.evaluate(() => transportChecks);
    assert.equal(checks.created, 5, 'Keep three sound players and two picture players');
    assert.ok(checks.reused > 0);
    assert.ok(checks.audible > 10);
    assert.equal(checks.silent, 0, 'Recover a persisted zero YouTube volume');
    console.log(checks);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });
