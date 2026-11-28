// Real YouTube smoke test. Telemetry verifies transport, not spoken identity.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
(async () => {
  const browser = await chromium.launch({headless: true,
    ...(process.env.CHROME_BIN ? {executablePath: process.env.CHROME_BIN} : {})});
  try {
    const page = await browser.newPage();
    await page.goto('http://127.0.0.1:8873/?story=grease');
    await page.waitForFunction(() => window.__builder?.comp?.playable);
    await page.click('#playBtn');
    const started = Date.now();
    let samples = 0, bufferingSamples = 0, last;
    const hiddenSince = new Map();
    while (Date.now() - started < 60000) {
      await page.waitForTimeout(100);
      last = await page.evaluate(() => ({...__builderApi.playbackSnapshot(),
        duration: __builder.comp.duration,
        expectedCuts: __builder.comp.clips.filter(c => c.type !== 'pause').length}));
      const audible = last.players.filter(p => !p.muted && p.state === 1);
      if (audible.length) {
        samples++;
        // This catalog has no reviewed alternate speaking shots. The picture
        // must therefore be the very same player that produces the sound.
        assert.equal(last.picturePlan.length, 0);
        // Iframe API mute/state reports arrive asynchronously after a handoff.
        // Fail sustained disagreement, while recording that transient window.
        for (const player of last.players) {
          if (!player.muted && player.state === 1 && !player.visible) {
            if (!hiddenSince.has(player.key)) hiddenSince.set(player.key, Date.now());
            assert.ok(Date.now() - hiddenSince.get(player.key) < 500,
              `Audible source stayed hidden: ${JSON.stringify(last)}`);
          } else hiddenSince.delete(player.key);
        }
      }
      if (last.players.some(p => p.visible && p.state === 3)) bufferingSamples++;
      if (!last.playing && last.time >= last.duration - .02) break;
    }
    assert.ok(last.time >= last.duration - .02 && !last.playing, 'Story failed to finish');
    assert.equal(last.cuts.length, last.expectedCuts);
    assert.ok(samples > 10, 'No sustained real playback observed');
    console.log(JSON.stringify({duration: last.duration, wallSeconds: (Date.now()-started)/1000,
      completedCuts: last.cuts.length, audibleVisibleSamples: samples, bufferingSamples,
      maxStartupMs: Math.max(...last.cuts.map(c => c.seekMs || 0))}));
  } finally { await browser.close(); }
})().catch(error => {console.error(error); process.exit(1);});
