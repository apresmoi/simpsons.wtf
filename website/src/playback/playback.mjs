// playback.mjs: monitor de un corte de YouTube, independiente del DOM (testeable con un reproductor simulado).
// Usa SOLO el tiempo del video (getCurrentTime) para decidir cuándo termina el clip; el reloj solo sirve para timeouts.
export const YT_STATE = { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 };

function fail(code, message) { const e = new Error(message); e.code = code; return e; }

export async function monitorClip({
  player, clip, startAt, isCurrent, sleep, now, onActivate = () => {}, onTime = () => {},
  prepared = false, tol = 0.05, pollMs = 50, startTimeoutMs = 8000, stallMs = 10000,
  clock = null, // optional smoothed media time, for ends that must land between YouTube's clock updates
}) {
  player.mute(); // silenciado mientras busca: evita audio fuera del rango
  const preparedReady = prepared && player.getPlayerState() === YT_STATE.PAUSED && Math.abs(player.getCurrentTime() - startAt) < .08;
  if (!preparedReady) player.seekTo(startAt, true);
  // A verified paused frame can be revealed and unmuted before play. Waiting for
  // YouTube's delayed state notification otherwise silences the first syllable.
  if (preparedReady) onActivate(player.getCurrentTime());
  player.playVideo();
  const t0 = now();
  let active = false, everPlaying = false, lastCt = NaN, lastProgress = t0;
  let startRetries = 0, lastStart = t0, retryMuted = false;
  let bufferRetries = 0;
  const info = { target: startAt, landedAt: null, seekMs: null, firstCt: null };
  for (;;) {
    await sleep(pollMs);
    if (!isCurrent()) return { cancelled: true, ...info };
    const ct = Number(player.getCurrentTime()) || 0;
    const st = player.getPlayerState();
    const tn = now();
    if (info.firstCt === null) info.firstCt = ct;
    if (st === YT_STATE.PLAYING) everPlaying = true;
    if (!(Math.abs(ct - lastCt) < 0.001)) { lastProgress = tn; lastCt = ct; }
    // A preloaded player can advance before its PLAYING notification arrives.
    // Enforce the end from its advancing media clock, even for very short cuts.
    if (!active && preparedReady && ct > startAt + .001) {
      active = true; info.landedAt = ct; info.seekMs = Math.round(tn - t0);
      lastProgress = tn;
    }
    // A paused preload can lose its buffer before activation. Retry only while
    // still at the requested start, never after audible media has progressed.
    if (!active && st === YT_STATE.BUFFERING && Math.abs(ct - startAt) < .001 &&
        tn - lastStart >= 1500 && startRetries < 2) {
      player.mute(); retryMuted = true;
      if (player.loadVideoById && clip.videoId) player.loadVideoById({videoId:clip.videoId,startSeconds:startAt});
      else { player.seekTo(startAt, true); player.playVideo(); }
      lastStart = tn; startRetries++;
    }
    if (!active) {
      const inRegion = ct >= startAt - tol && ct < clip.end;
      // Cerca del objetivo, o dentro del clip tras 1 s (evita aceptar un tiempo viejo justo después del seek).
      const nearTarget = ct <= startAt + 1.5 || tn - t0 > 1000;
      if (st === YT_STATE.PLAYING && inRegion && nearTarget) {
        active = true; info.landedAt = ct; info.seekMs = Math.round(tn - t0);
        if (!preparedReady) { onActivate(ct); retryMuted = false; } lastProgress = tn;
      } else if (st === YT_STATE.PLAYING && ct >= clip.end && tn - t0 > 1000) {
        throw fail('SEEK_OVERSHOOT', 'YouTube skipped this clip. Playback stopped to avoid missing words.');
      } else if (tn - t0 > startTimeoutMs) {
        if (!everPlaying && st !== YT_STATE.BUFFERING)
          throw fail('AUTOPLAY_BLOCKED', 'Your browser blocked autoplay.');
        throw fail('SEEK_TIMEOUT', `The video did not reach ${startAt.toFixed(2)} s en ${startTimeoutMs / 1000} s (state ${st}, time ${ct.toFixed(2)} s).`);
      }
    }
    // Check the same clock sample that activated playback. A short cut may
    // already be at its end; another poll would leak the following sound.
    if (active) {
      if (retryMuted && st === YT_STATE.PLAYING) { retryMuted = false; onActivate(ct); }
      if (st === YT_STATE.BUFFERING && tn - lastProgress >= 1500 && bufferRetries < 2 && player.loadVideoById && clip.videoId) {
        // Reload a wedged decoder at its current position, never at the clip's
        // beginning: already spoken words must not repeat during recovery.
        player.mute(); retryMuted = true;
        player.loadVideoById({videoId:clip.videoId,startSeconds:Math.max(startAt,ct)});
        bufferRetries++; lastProgress = tn;
      }
      onTime(ct);
      if ((clock ? clock(ct) : ct) >= clip.end - 0.02 || st === YT_STATE.ENDED) return { done: true, ...info };
      if (tn - lastProgress > stallMs)
        throw fail('STALL', `Playback stalled at ${ct.toFixed(2)} s for ${stallMs / 1000} s (state ${st}).`);
    }
  }
}
