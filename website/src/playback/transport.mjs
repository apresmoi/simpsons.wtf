import { clipToSelection } from "../timeline/selection.mjs";
import { kindOf, locate, clipBase, clipDuration } from "../editor/compiler.mjs";
import { buildVisualPlan } from "./visual-plan.mjs";
import { blendTimes, joinGain, mediaClock } from "./blend.mjs";
import { monitorClip } from "./playback.mjs";

// YouTube owns its iframe DOM. React owns only the stable host element.
// The site renders its own subtitles; YouTube's would show the source episode's words instead.
// YouTube turns captions on by itself (account setting, or a video language unlike the viewer's) and loads
// them lazily once playback starts, so they are switched off again whenever a video starts playing.
function hideCaptions(player) {
  try { player.setOption?.("captions", "track", {}); } catch {}
  try { player.unloadModule?.("captions"); player.unloadModule?.("cc"); } catch {}
}

export function createTransport({ host, state: S, changed, message, flush }) {
  const now = () => performance.now();
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const notice = message;
  const playerMsg = message;
  const setPlayingUi = changed;
  const updatePlayhead = changed;
  const flushCompose = flush;
  const firstProblem = () =>
    S.comp?.steps.find((s) => !s.blank && (s.error || s.missing.length));
  const currentItem = () => {
    const loc = locate(S.comp?.clips || [], S.t);
    return loc ? { loc, c: S.comp.clips[loc.index] } : null;
  };
  let auditionRange = null;
  function ytErrorText(code, vid) {
    const m = {
      2: "invalid link",
      5: "player failed",
      100: "video is missing or private",
      101: "embedding is disabled",
      150: "embedding is disabled",
      153: "open this page over HTTP or HTTPS",
    };
    return `Could not use video ${vid}: ${m[code] || `error ${code}`}.`;
  }
  const yt = {
    api: null,
    players: new Map(),
    loadApi() {
      if (this.api) return this.api;
      this.api = new Promise((res, rej) => {
        if (window.YT?.Player) return res(window.YT);
        const fail = () =>
          rej(
            new Error(
              "Could not load YouTube. Check your connection and try again.",
            ),
          );
        const to = setTimeout(fail, 15000);
        const prev = window.onYouTubeIframeAPIReady;
        window.onYouTubeIframeAPIReady = () => {
          clearTimeout(to);
          prev?.();
          res(window.YT);
        };
        const s = document.createElement("script");
        s.src = "https://www.youtube.com/iframe_api";
        s.onerror = () => {
          clearTimeout(to);
          s.remove();
          fail();
        };
        document.head.append(s);
      });
      this.api.catch(() => {
        this.api = null;
      });
      return this.api;
    },
    async ensure(items, valid = () => true) {
      if (!items.length || !valid()) return;
      const YT = await this.loadApi();
      if (!valid()) return;
      await Promise.all(
        items.map(({ key, videoId }) => this.create(YT, key, videoId)),
      );
    },
    async create(YT, id, videoId) {
      const ex = this.players.get(id);
      if (ex && !ex.error && ex.videoId === videoId) return ex.ready;
      if (ex && !ex.error) {
        await ex.ready;
        ++ex.ticket;
        ex.warmed = null;
        ex.warming = null;
        ex.player.mute();
        ex.player.pauseVideo();
        ex.videoId = videoId;
        ex.wrap.dataset.vid = videoId;
        ex.needsLoad = true;
        return ex;
      }
      if (ex) {
        try {
          ex.player.destroy();
        } catch {}
        ex.wrap.remove();
        this.players.delete(id);
      }
      const wrap = document.createElement("div");
      wrap.className = "ytw";
      wrap.dataset.vid = videoId;
      wrap.dataset.slot = id;
      const playerHost = document.createElement("div");
      wrap.append(playerHost);
      host.append(wrap);
      const e = {
        wrap,
        videoId,
        player: null,
        error: null,
        timedOut: false,
        ticket: 0,
        warmed: null,
      };
      const playerVars = {
        playsinline: 1,
        controls: 0,
        rel: 0,
        disablekb: 1,
        iv_load_policy: 3,
        cc_load_policy: 0,
      };
      if (location.origin.startsWith("http"))
        playerVars.origin = location.origin;
      e.ready = new Promise((res, rej) => {
        const to = setTimeout(() => {
          e.timedOut = true;
          e.error = `Video ${id} took too long to load. Try again.`;
          rej(new Error(e.error));
        }, 15000);
        e.player = new YT.Player(playerHost, {
          videoId,
          width: "100%",
          height: "100%",
          playerVars,
          events: {
            onReady: () => {
              if (e.timedOut) return;
              clearTimeout(to);
              e.player.mute();
              hideCaptions(e.player);
              res(e);
            },
            // A viewer's "always show captions" setting loads the module later; drop it again.
            onApiChange: () => hideCaptions(e.player),
            onStateChange: (ev) => { if (ev.data === 1) hideCaptions(e.player); },
            onError: (ev) => {
              if (e.timedOut) return;
              clearTimeout(to);
              e.error = ytErrorText(ev.data, e.videoId);
              rej(new Error(e.error));
              if (e.wrap.classList.contains("active")) onPlayerError(e.error);
            },
          },
        });
      });
      e.ready.catch(() => {});
      this.players.set(id, e);
      return e.ready;
    },
    anyActive() {
      for (const e of this.players.values())
        if (e.wrap.classList.contains("active")) return true;
      return false;
    },
    show(id) {
      for (const [vid, e] of this.players)
        e.wrap.classList.toggle("active", vid === id);
    },
    haltAll() {
      for (const e of this.players.values()) {
        try {
          e.player.mute();
          e.player.pauseVideo();
        } catch {}
      }
    },
    destroyAll() {
      for (const e of this.players.values()) {
        try {
          e.player.destroy();
        } catch {}
        e.wrap.remove();
      }
      this.players.clear();
    },
  };
  // Two alternating speech decks (current + next queued) paired with two picture decks.
  const PRELOAD_SLOTS = 2;
  let playbackIndex = -1;
  let tailKey = null, tailDone = null;
  const slotKey = (index) => `slot-${index % PRELOAD_SLOTS}`;
  const visualFor = (clip) => (clip?.type === "pause" ? clip.visual : clip);
  async function warmClip(index, offset, isCurrent) {
    if (!isCurrent()) return null;
    const clip = S.comp.clips[index],
      visual = visualFor(clip);
    if (!visual?.videoId) return null;
    const key = slotKey(index),
      target = visual.start + offset;
    return warmMedia(key, visual.videoId, target, `${clip.key}:${target}`, isCurrent);
  }
  async function warmMedia(key, videoId, target, signature, isCurrent) {
    if (tailKey === key && tailDone) {
      await tailDone;
      if (!isCurrent()) return null;
    }
    await yt.ensure([{ key, videoId }], isCurrent);
    if (!isCurrent()) return null;
    const e = playerFor(key);
    if (
      e.warmed === signature &&
      e.player.getPlayerState() === 2 &&
      Math.abs(e.player.getCurrentTime() - target) < 0.08
    )
      return e;
    if (e.warming?.signature === signature) {
      await e.warming.promise;
      if (!isCurrent()) return null;
      if (e.warmed === signature) return e;
    }
    const ticket = ++e.ticket;
    const valid = () =>
      isCurrent() && e.ticket === ticket && yt.players.get(key) === e;
    e.warmed = null;
    const promise = (async () => {
      e.player.mute();
      if (e.needsLoad) {
        e.needsLoad = false;
        e.player.loadVideoById({ videoId: e.videoId, startSeconds: target });
      } else {
        e.player.seekTo(target, true);
        e.player.playVideo();
      }
      const deadline = now() + 8000;
      while (valid() && now() < deadline) {
        await sleep(40);
        if (!valid()) return;
        if (e.error) throw new Error(e.error);
        if (
          e.player.getPlayerState() === 1 &&
          Math.abs(e.player.getCurrentTime() - target) < 0.4
        ) {
          e.player.pauseVideo();
          e.player.seekTo(target, true);
          // Wait for pause acknowledgement instead of treating an API command as readiness.
          while (valid() && now() < deadline) {
            await sleep(40);
            if (!valid()) return;
            if (
              e.player.getPlayerState() === 2 &&
              Math.abs(e.player.getCurrentTime() - target) < 0.08
            ) {
              e.warmed = signature;
              return;
            }
          }
          break;
        }
      }
      if (valid()) e.player.pauseVideo();
    })();
    e.warming = { signature, promise };
    try {
      await promise;
    } finally {
      if (e.warming?.promise === promise) e.warming = null;
    }
    return valid() ? e : null;
  }
  function warmAhead(index, isCurrent) {
    for (
      let next = index + 1;
      next < Math.min(index + PRELOAD_SLOTS, S.comp.clips.length);
      next++
    ) {
      if (S.comp.clips[next].type === "pause") continue;
      // Let the next clip finish its existing warmup when it becomes current.
      warmClip(
        next,
        0,
        () => isCurrent() && (!S.playing || next >= playbackIndex),
      ).catch(() => {}); // Failure retries when this cut becomes current.
    }
  }
  let picturePlan = [], pictureComp = null, pictureIndex = -1, pictureRequest = 0;
  let pictureError = null;
  function refreshPictures() {
    if (pictureComp === S.comp) return;
    pictureComp = S.comp;
    picturePlan = buildVisualPlan(S.comp?.clips || [], S.labeledSegments || S.real?.segments || []);
    pictureIndex = -1;
    ++pictureRequest;
  }
  const pictureKey = (index) => `picture-${index % 2}`;
  function pictureAt(time) {
    return picturePlan.findIndex(p => time >= p.timelineStart - .001 && time < p.timelineEnd - .001);
  }
  async function warmPicture(index, offset, valid) {
    const shot = picturePlan[index];
    if (!shot) return null;
    return warmMedia(pictureKey(index), shot.videoId, shot.start + offset,
      `${shot.key}:${shot.start + offset}`, valid);
  }
  function stopPicture() {
    ++pictureRequest;
    pictureIndex = -1;
    for (const [key, entry] of yt.players) if (key.startsWith('picture-')) {
      entry.player.mute(); entry.player.pauseVideo();
    }
  }
  function updatePicture(time, valid) {
    refreshPictures();
    const index = pictureAt(time);
    if (index < 0) { if (pictureIndex >= 0) stopPicture(); return; }
    if (index === pictureIndex) {
      const entry = yt.players.get(pictureKey(index));
      // Never run beyond the selected speaking turn while audio is buffering.
      if (entry?.player.getCurrentTime() >= picturePlan[index].sourceEnd) finishPicture(entry);
      return;
    }
    stopPicture();
    pictureIndex = index;
    const request = pictureRequest;
    const current = () => valid() && request === pictureRequest;
    const shot = picturePlan[index];
    warmPicture(index, Math.max(0, time - shot.timelineStart), current).then(entry => {
      if (!entry || !current()) return;
      entry.player.mute();
      entry.player.playVideo();
      yt.show(pictureKey(index));
      pictureError = null;
      warmPicture(index + 1, 0, current).catch(error => { pictureError = error.message; });
    }).catch(error => { if (current()) pictureError = error.message; });
  }
  function finishPicture(entry) {
    entry.player.mute();
    entry.player.pauseVideo();
    // Use the actual speaking source if the independent take runs out.
    // Do not leave a frozen unrelated face over continuing dialogue.
    if (playbackIndex >= 0 && S.playing) yt.show(slotKey(playbackIndex));
  }
  const pictureGuard = setInterval(() => {
    if (pictureIndex < 0) return;
    const entry = yt.players.get(pictureKey(pictureIndex));
    if (entry?.player.getCurrentTime() >= picturePlan[pictureIndex]?.sourceEnd) finishPicture(entry);
  }, 40);
  let previewRequest = 0;
  async function preparePausedPreview() {
    const request = ++previewRequest,
      gen = S.gen,
      item = currentItem();
    const visual = visualFor(item?.c);
    if (!visual?.videoId || S.mode !== "real" || S.playing) {
      yt.show(null);
      return;
    }
    const current = () =>
      request === previewRequest && gen === S.gen && !S.playing;
    yt.haltAll();
    try {
      const index = item.loc.index;
      refreshPictures();
      const shotIndex = pictureAt(S.t);
      warmAhead(index, current);
      const entry = await warmClip(
        index,
        item.c.type === "pause" ? 0 : item.loc.offset,
        current,
      );
      if (current() && entry) yt.show(slotKey(index));
      if (shotIndex >= 0) {
        const picture = await warmPicture(shotIndex, Math.max(0, S.t - picturePlan[shotIndex].timelineStart), current);
        if (current() && picture) yt.show(pictureKey(shotIndex));
      }
    } catch (error) {
      if (current()) notice(error.message, "err");
    }
  }
  function onPlayerError(msg) {
    if (S.playing) halt();
    notice(msg, "err");
  }

  // ---------- Transporte ----------
  function halt() {
    // invalida todos los callbacks pendientes
    auditionRange = null;
    stopPicture();
    S.gen++;
    S.loading = false;
    if (S.playing) {
      S.playing = false;
      setPlayingUi(false);
    }
    yt.haltAll();
    playerMsg("");
  }
  async function play() {
    flushCompose(); // un clic justo después de teclear usa el texto actual, no el de hace 200 ms
    const c = S.comp;
    if (!c?.playable) {
      const p = firstProblem();
      notice(
        p
          ? `Review line ${p.index + 1} before playing.`
          : c?.errors?.[0] || "Write a line to play.",
        "warn",
      );
      return;
    }
    if (c.kind !== kindOf(S.mode) || S.playing) return;
    const gen = ++S.gen;
    S.loading = S.mode === "real";
    S.playing = true;
    setPlayingUi(true);
    notice("");
    if (S.selection && !auditionRange) S.t = S.selection.start;
    else if (S.t >= c.duration - 0.01) S.t = 0;
    try {
      if (S.mode === "real") {
        const first = locate(c.clips, S.t);
        playbackIndex = first?.index ?? -1;
        if (first)
          await Promise.all(
            c.clips
              .slice(first.index, first.index + PRELOAD_SLOTS)
              .map((clip, n) =>
                clip.type === "pause"
                  ? null
                  : warmClip(
                      first.index + n,
                      n === 0 ? first.offset : 0,
                      () => gen === S.gen && S.playing,
                    ),
              ),
          );
        if (gen !== S.gen) return;
      }
      let r;
      do {
        r = await playReal(gen);
        if (gen !== S.gen || !auditionRange || S.mode !== "real" || r !== "end")
          break;
        S.t = clipBase(S.comp.clips, auditionRange.start);
      } while (true);
      if (gen === S.gen && r === "end") {
        S.playing = false;
        S.loading = false;
        setPlayingUi(false);
        playerMsg("");
        stopPicture();
        yt.haltAll();
      }
    } catch (e) {
      if (gen !== S.gen) return;
      halt();
      if (e.code === "AUTOPLAY_BLOCKED")
        notice("Your browser paused playback. Press play again.", "warn", 6000);
      else
        notice(
          e.code === "SEEK_TIMEOUT" || e.code === "STALL"
            ? "The video did not respond in time. Press play to retry."
            : e.message,
          "err",
        );
    }
  }
  async function playReal(gen) {
    const clips = S.comp.clips;
    const loc = locate(clips, S.t);
    if (!loc) return "end";
    for (let i = loc.index; i < clips.length; i++) {
      if (auditionRange && i > auditionRange.end) return "end";
      playbackIndex = i;
      const base = clipBase(clips, i),
        off = i === loc.index ? loc.offset : 0;
      const c = clipToSelection(
        clips[i],
        base,
        auditionRange ? null : S.selection,
      );
      if (!c) return "end";
      const waitingAt = now();
      if (c.type !== "pause") {
        await warmClip(i, off, () => gen === S.gen && S.playing);
        if (gen !== S.gen) return "cancel";
      } else if (c.visual) {
        await warmClip(i, off, () => gen === S.gen && S.playing);
        if (gen !== S.gen) return "cancel";
      }
      S.lastWarmWaitMs = now() - waitingAt;
      const r =
        c.type === "pause"
          ? await playPause(gen, c, i, base, off, i === loc.index)
          : await playVideoItem(gen, c, i, base, off, clips[i + 1]);
      if (r === "cancel" || gen !== S.gen) return "cancel";
      S.t = base + clipDuration(c);
      updatePlayhead();
    }
    return "end";
  }
  function playerFor(vid) {
    const e = yt.players.get(vid);
    if (!e || e.error)
      throw Object.assign(
        new Error(e?.error || `Video ${vid} is not loaded.`),
        { code: "EMBED" },
      );
    return e;
  }
  async function playVideoItem(gen, c, i, base, off, next) {
    const key = slotKey(i),
      e = playerFor(key);
    ++e.ticket;
    for (const [slot, other] of yt.players)
      if (slot !== key && slot !== tailKey) {
        try {
          other.player.mute();
        } catch {}
      }
    const startAt = c.start + off;
    const commandAt = now();
    const audible =
      c.type === "dialogue" || (c.type === "action" && c.sound === true); // acción: sonido solo si se eligió
    // Joins between dialogue clips can overlap and fade (next.blend describes the join after this clip).
    const into = c.type === "dialogue" && off === 0 ? c.blend : null;
    const out = c.type === "dialogue" && next?.type === "dialogue" ? next.blend : null;
    const { overlap, fadeIn, fadeOut } = blendTimes(into, out, c.end - startAt);
    const blended = audible && (overlap > 0 || fadeIn > 0 || fadeOut > 0);
    // YouTube's clock moves in jumps; fades and the overlap handoff follow a smoothed copy of it.
    const clock = mediaClock(now);
    let fader = null, faderStop = false;
    const startFader = () => {
      const activatedAt = now(), limit = activatedAt + (c.end - startAt + 1) * 1000;
      // Avoid YouTube's silent-unmute quirk: start fade-in at 1% instead of 0% right after unMute.
      let volume = fadeIn ? 1 : 100;
      e.player.setVolume(volume);
      fader = (async () => {
        while (gen === S.gen && !faderStop && now() < limit) {
          const t = clock(Number(e.player.getCurrentTime()) || 0);
          const v = Math.round(100 * joinGain(t, c.end, (now() - activatedAt) / 1000, fadeIn, fadeOut));
          if (v !== volume) { volume = v; e.player.setVolume(v); }
          if (S.heads) markHead(i, t);
          if (t >= c.end - 0.005) break;
          await sleep(8); // small volume steps: no audible stair-stepping
        }
      })();
    };
    const loadingTimer = setTimeout(() => {
      if (gen === S.gen) playerMsg("Loading…");
    }, 250);
    let info;
    try {
      info = await monitorClip({
        player: e.player,
        clip: overlap ? { ...c, end: c.end - overlap } : c,
        clock: blended ? clock : undefined,
        startAt,
        pollMs: 16,
        prepared: !!e.warmed,
        isCurrent: () => gen === S.gen,
        sleep,
        now,
        onActivate: () => {
          if (gen !== S.gen) return;
          S.loading = false;
          setPlayingUi(true);
          clearTimeout(loadingTimer);
          playerMsg("");
          if (c.type === "dialogue") {
            const visiblePicture = [...yt.players.values()].some(p => p.wrap.classList.contains("active") && p.wrap.dataset.slot.startsWith("picture-") && p.player.getPlayerState() === 1);
            if (!visiblePicture) yt.show(key);
            updatePicture(base + off, () => gen === S.gen && S.playing);
          }
          else { stopPicture(); yt.show(key); }
          if (audible) {
            if (blended) {
              e.player.setVolume(fadeIn ? 1 : 100);
              e.player.unMute();
              startFader();
            } else {
              e.player.setVolume(100);
              e.player.unMute();
            }
          }
          warmAhead(i, () => gen === S.gen && S.playing);
        },
        onTime: (ct) => {
          if (gen !== S.gen) return;
          if (S.heads && !blended) markHead(i, ct);
          S.t = Math.min(
            base + clipDuration(c),
            base + Math.max(0, ct - c.start),
          );
          if (c.type === "dialogue") updatePicture(S.t, () => gen === S.gen && S.playing);
          updatePlayhead();
        },
      });
    } finally {
      clearTimeout(loadingTimer);
      if (!overlap || !info?.done) faderStop = true;
    }
    if (info.cancelled || gen !== S.gen) return "cancel";
    S.cuts.push(
      info.overshoot
        ? {
            clip: i + 1,
            type: c.type,
            videoId: c.videoId,
            target: startAt,
            overshoot: true,
          }
        : {
            clip: i + 1,
            type: c.type,
            videoId: c.videoId,
            target: startAt,
            landedAt: info.landedAt,
            seekMs: info.seekMs,
            firstCt: info.firstCt,
            commandAt,
            finishedAt: now(),
            warmWaitMs: S.lastWarmWaitMs,
          },
    );
    if (overlap && audible) {
      // Keep this clip sounding under the next one until its real end; wait before reusing its deck.
      tailKey = key;
      const done = (async () => {
        await fader;
        if (tailKey === key) { tailKey = null; tailDone = null; }
        if (gen !== S.gen) return;
        e.player.mute();
        e.player.pauseVideo();
        e.warmed = null;
      })();
      tailDone = done;
      return "done";
    }
    e.player.mute();
    e.player.pauseVideo();
    e.warmed = null;
    return "done";
  }
  // Labeler playheads: last media time per clip and when it was read, for smooth drawing.
  function markHead(i, ct) {
    const h = S.heads[i];
    if (!h || Math.abs(h.ct - ct) > 0.001) S.heads[i] = { ct, at: now() };
  }
  function showFrame(vid, t) {
    const entry = [...yt.players].find(
      ([, e]) => e.videoId === vid && !e.error,
    );
    if (!entry) return;
    const [key, e] = entry;
    try {
      e.player.mute();
      e.player.seekTo(Math.max(0, t - 0.05), true);
      e.player.pauseVideo();
    } catch {}
    yt.show(key);
  }
  // Pause: siempre en silencio. Clip visual opcional (tiempo del video, muted) y luego frozen frame por reloj.
  async function playPause(gen, c, i, base, off, first) {
    S.loading = false;
    setPlayingUi(true);
    stopPicture();
    // The preceding cut is already paused. Keep future muted buffers running.
    warmAhead(i, () => gen === S.gen && S.playing);
    const dur = clipDuration(c);
    if (c.visual) {
      const vlen = c.visual.end - c.visual.start;
      if (off < vlen - 0.02) {
        const e = playerFor(slotKey(i));
        const startAt = c.visual.start + off;
        const info = await monitorClip({
          player: e.player,
          clip: { start: c.visual.start, end: c.visual.end },
          startAt,
          isCurrent: () => gen === S.gen,
          sleep,
          now,
          onActivate: () => {
            if (gen !== S.gen) return;
            playerMsg("");
            e.player.mute();
            yt.show(slotKey(i));
          }, // nunca desmutea
          onTime: (ct) => {
            if (gen !== S.gen) return;
            S.t = base + Math.min(vlen, Math.max(0, ct - c.visual.start));
            updatePlayhead();
          },
        });
        if (info.cancelled || gen !== S.gen) return "cancel";
        S.cuts.push({
          clip: i + 1,
          type: "pause-visual",
          videoId: c.visual.videoId,
          target: startAt,
          landedAt: info.landedAt ?? null,
          muted: true,
        });
        e.player.mute();
        e.player.pauseVideo();
        off = vlen;
      } else if (first) showFrame(c.visual.videoId, c.visual.end);
    } else if (c.holdFrom) {
      if (first) showFrame(c.holdFrom.videoId, c.holdFrom.time);
    } else yt.show(null);
    return (await holdWall(gen, base, dur, off)) ? "done" : "cancel";
  }
  async function holdWall(gen, base, dur, from) {
    const t0 = now() - from * 1000;
    for (let k = 0; ; k++) {
      if (gen !== S.gen) return false;
      const el = (now() - t0) / 1000;
      S.t = base + Math.min(dur, el);
      updatePlayhead();
      if (el >= dur) return true;
      await sleep(Math.min(50, Math.max(5, (dur - el) * 1000)));
    }
  }
  function pause() {
    halt();
    updatePlayhead();
  }
  function restart() {
    halt();
    S.t = 0;
    updatePlayhead();
    if (S.mode === "real") preparePausedPreview();
  }
  function toggle() {
    if (S.playing) pause();
    else play();
  }
  function seek(t) {
    if (S.playing) pause();
    S.t = Math.max(0, Math.min(S.comp?.duration || 0, t));
    updatePlayhead();
    if (S.mode === "real") preparePausedPreview();
  }

  return {
    play,
    pause,
    restart,
    toggle,
    seek,
    prepare: preparePausedPreview,
    audition(index) {
      pause();
      auditionRange = {
        start: index,
        end: Math.min(index + 1, S.comp.clips.length - 1),
      };
      S.t = clipBase(S.comp.clips, index);
      play();
    },
    isAudition: () => !!auditionRange,
    snapshot: () => ({
      time: S.t,
      playing: S.playing,
      cuts: S.cuts,
      picturePlan,
      pictureIndex,
      pictureError,
      players: [...yt.players].map(([key, e]) => ({
        key,
        videoId: e.videoId,
        role: key.startsWith("picture-") ? "picture" : "sound",
        visible: e.wrap.classList.contains("active"),
        state: e.player?.getPlayerState?.(),
        time: e.player?.getCurrentTime?.(),
        muted: e.player?.isMuted?.(),
        volume: e.player?.getVolume?.(),
        warmed: !!e.warmed,
        error: e.error,
      })),
    }),
    destroy() {
      clearInterval(pictureGuard);
      halt();
      ++previewRequest;
      yt.destroyAll();
    },
  };
}
