import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compile, importJiangLens, manualSegment, parseVideoId, adjustClip, locate, DEMO_SEGMENTS, DEMO_DIALOGUE,
} from '../src/editor/compiler.mjs';
import { monitorClip, YT_STATE } from '../src/playback/playback.mjs';

const VID_A = 'aaaaaaaaaaa', VID_B = 'bbbbbbbbbbb';
const jl = (turns) => JSON.stringify({ turns });
const w = (word, start, end) => ({ word, start, end });
const LIB = importJiangLens(jl([
  { speaker: 'SPEAKER_00', start: 1, end: 3, text: 'Hola, mundo cruel', words: [w('Hola,', 1, 1.4), w('mundo', 1.5, 2), w('cruel.', 2.1, 2.8)] },
  { speaker: 'SPEAKER_01', start: 4, end: 5, text: 'Hola', words: [w('Hola', 4, 4.5)] },
  { speaker: 'SPEAKER_00', start: 6, end: 8, text: 'qué día', words: [w('Qué', 6, 6.4), w('día', 6.5, 7)] },
]), VID_A, { SPEAKER_00: 'Homero', SPEAKER_01: 'Marge' }).segments;

test('personaje exacto: no usa material de otro personaje', () => {
  const r = compile('Marge: hola mundo', LIB, 'youtube');
  assert.equal(r.clips.length, 1);
  assert.equal(r.clips[0].character, 'Marge');
  assert.equal(r.clips[0].start, 4);
  assert.deepEqual(r.missing.map((m) => m.word), ['mundo']);
  assert.equal(r.playable, false);
  const r2 = compile('Bart: hola', LIB, 'youtube');
  assert.equal(r2.clips.length, 0);
  assert.match(r2.errors[0], /Bart/);
});

test('frase contigua: un solo clip, normaliza mayúsculas, acentos y puntuación', () => {
  const r = compile('homero: ¡HOLA mundo, cruel!', LIB, 'youtube');
  assert.equal(r.clips.length, 1);
  assert.equal(r.clips[0].start, 1);
  assert.equal(r.clips[0].end, 2.8);
  assert.ok(r.playable);
  const r2 = compile('Homero: que dia', LIB, 'youtube');
  assert.equal(r2.clips.length, 1);
  assert.equal(r2.clips[0].sourceId, `${VID_A}#t2`);
});

test('composición no contigua: une tramos de varias fuentes, prefiriendo el más largo', () => {
  const r = compile('Homero: qué día mundo cruel hola', LIB, 'youtube');
  assert.deepEqual(r.clips.map((c) => [c.text, c.start, c.end]), [['Qué día', 6, 7], ['mundo cruel.', 1.5, 2.8], ['Hola,', 1, 1.4]]);
  assert.ok(r.playable);
  const d = compile(DEMO_DIALOGUE, DEMO_SEGMENTS, 'demo');
  assert.ok(d.playable, JSON.stringify(d.missing));
  assert.deepEqual(d.clips.slice(0, 2).map((c) => c.sourceId), ['demo-homero-1', 'demo-homero-2']);
});

test('palabra faltante bloquea reproducción y no mezcla demo con real', () => {
  const r = compile('Homero: hola rosquilla', LIB, 'youtube');
  assert.deepEqual(r.missing, [{ line: 1, character: 'Homero', word: 'rosquilla' }]);
  assert.equal(r.playable, false);
  const mixed = compile('Homero: hola', [...LIB, ...DEMO_SEGMENTS], 'demo');
  assert.ok(mixed.clips.every((c) => c.kind === 'demo'));
});

test('importación rechaza tiempos inválidos, words ausentes e IDs inválidos', () => {
  assert.throws(() => importJiangLens(jl([{ speaker: 'S', words: [w('a', 2, 1)] }]), VID_A, { S: 'Homero' }), /end \(1\) must be greater/);
  assert.throws(() => importJiangLens(jl([{ speaker: 'S', words: [w('a', -1, 1)] }]), VID_A, { S: 'Homero' }), /invalid start/);
  assert.throws(() => importJiangLens(jl([{ speaker: 'S', words: [{ word: 'a', start: '1', end: 2 }] }]), VID_A, { S: 'H' }), /invalid start/);
  assert.throws(() => importJiangLens(jl([{ speaker: 'S', text: 'hola', start: 1, end: 2 }]), VID_A, { S: 'Homero' }), /missing timestamped words/);
  assert.throws(() => importJiangLens(jl([{ speaker: 'S', words: [w('a', 1, 2)] }]), 'corto', { S: 'Homero' }), /Invalid/);
  assert.throws(() => importJiangLens('{"x":1}', VID_A, {}), /turns/);
  assert.throws(() => importJiangLens(jl([{ speaker: 'S', words: [w('a', 1, 2)] }]), VID_A, {}), /Assign a character/);
  assert.equal(parseVideoId(`https://www.youtube.com/watch?v=${VID_B}&t=3`), VID_B);
  assert.equal(parseVideoId(`https://youtu.be/${VID_B}`), VID_B);
  assert.throws(() => manualSegment({ videoId: VID_A, character: 'H', text: 'hola', start: '', end: 2 }), /invalid start/);
  assert.throws(() => adjustClip({ start: 1, end: 2 }, 3, 3), /greater/);
});

test('fragmentos manuales de dos videos: bloque completo y orden secuencial', () => {
  const segs = [
    manualSegment({ videoId: VID_A, character: 'Homero', text: 'hola mundo', start: '10', end: '11.5' }),
    manualSegment({ videoId: VID_B, character: 'Marge', text: 'hola', start: 3, end: 4 }),
  ];
  const r = compile('Homero: hola mundo\nMarge: hola', segs, 'youtube');
  assert.deepEqual(r.clips.map((c) => [c.videoId, c.start, c.end]), [[VID_A, 10, 11.5], [VID_B, 3, 4]]);
  assert.equal(compile('Homero: hola', segs, 'youtube').playable, false); // no se parte un bloque manual
  assert.deepEqual(locate(r.clips, 1.6), { index: 1, offset: 1.6 - 1.5, base: 1.5 });
});

// Reproductor simulado: reloj falso, el seek cae en un keyframe anterior (múltiplo de 2 s).
function mockPlayer({ blocked = false } = {}) {
  const p = { ct: 0, st: YT_STATE.CUED, muted: false, log: [] };
  Object.assign(p, {
    mute() { p.muted = true; }, unMute() { p.muted = false; p.log.push(['unmute', p.ct]); },
    seekTo(t) { p.ct = Math.floor(t / 2) * 2; }, playVideo() { if (!blocked) p.st = YT_STATE.PLAYING; },
    pauseVideo() { p.st = YT_STATE.PAUSED; }, getCurrentTime() { return p.ct; }, getPlayerState() { return p.st; },
  });
  return p;
}
function fakeClock(p) {
  let t = 0;
  return { now: () => t, sleep: async (ms) => { t += ms; if (p.st === YT_STATE.PLAYING) p.ct += ms / 1000; } };
}

test('monitor (mock): silenciado hasta entrar en rango tras keyframe anterior; termina por tiempo de video', async () => {
  const p = mockPlayer(), clk = fakeClock(p);
  const clip = { start: 5.5, end: 6.5 };
  const r = await monitorClip({ player: p, clip, startAt: 5.5, isCurrent: () => true, ...clk, onActivate: () => p.unMute() });
  assert.ok(r.done);
  assert.equal(r.firstCt < 5, true);            // aterrizó en keyframe 4 s
  assert.ok(p.log[0][1] >= 5.25 - 1e-9);         // solo se desmuteó dentro del rango
  assert.ok(p.ct >= 6.48);
});

test('monitor (mock): búsqueda dentro del clip no desmutea antes de startAt', async () => {
  const p = mockPlayer(), clk = fakeClock(p);
  const clip = { start: 4.2, end: 12 };
  let at = null;
  const r = await monitorClip({ player: p, clip, startAt: 7.5, isCurrent: () => true, ...clk, onActivate: (ct) => { at = ct; p.unMute(); } });
  assert.ok(r.done);
  assert.ok(r.firstCt < 7.5);                     // aterrizó en keyframe 6 s, dentro del clip
  assert.ok(at >= 7.5 - 0.05 - 1e-9, `activó en ${at}`);
  assert.ok(p.log[0][1] >= 7.5 - 0.05 - 1e-9);
});

test('monitor (mock): token de generación cancela y autoplay bloqueado da error recuperable', async () => {
  const p = mockPlayer(), clk = fakeClock(p);
  let gen = 1;
  const pr = monitorClip({ player: p, clip: { start: 1, end: 9 }, startAt: 1, isCurrent: () => gen === 1, ...clk, onActivate: () => { gen = 2; } });
  assert.ok((await pr).cancelled);
  const b = mockPlayer({ blocked: true }), c2 = fakeClock(b);
  await assert.rejects(monitorClip({ player: b, clip: { start: 1, end: 2 }, startAt: 1, isCurrent: () => true, ...c2 }), { code: 'AUTOPLAY_BLOCKED' });
  assert.equal(b.muted, true);
});

import { compileSteps, applyTrims, DEMO_STEPS, dialogueToSteps, stepsToDialogue } from '../src/editor/compiler.mjs';

test('pasos demo: guion inicial reproducible y Homero cosido de dos fuentes', () => {
  const steps = DEMO_STEPS.map((s, i) => ({ id: `s${i}`, ...s }));
  const r = compileSteps(steps, DEMO_SEGMENTS, 'demo');
  assert.ok(r.playable, JSON.stringify(r.missing));
  assert.deepEqual(r.clips.map((c) => [c.stepId, c.sourceId]),
    [['s0', 'demo-bart-2'], ['s1', 'demo-homero-3'], ['s1', 'demo-homero-4'], ['s2', 'demo-marge-1']]);
  assert.ok(r.clips.every((c) => c.character === steps.find((s) => s.id === c.stepId).character));
});

test('pasos: borrador en blanco no bloquea; faltantes por paso; sin sustituir personaje', () => {
  const r = compileSteps([{ id: 'a', character: 'Marge', text: 'hola mundo' }, { id: 'b', character: 'Bart', text: '   ' }], LIB, 'youtube');
  assert.equal(r.steps[1].blank, true);
  assert.deepEqual(r.steps[0].missing.map((m) => [m.word, m.token]), [['mundo', 1]]);
  assert.equal(r.clips[0].character, 'Marge');
  assert.equal(r.playable, false);
  const ok = compileSteps([{ id: 'a', character: 'Homero', text: 'hola mundo' }, { id: 'b', character: 'Bart', text: '' }], LIB, 'youtube');
  assert.ok(ok.playable);
  const nm = compileSteps([{ id: 'a', character: 'Bart', text: 'hola' }], LIB, 'youtube');
  assert.equal(nm.steps[0].error, 'no-material');
  assert.equal(nm.clips.length, 0);
});

test('pasos: el orden de los pasos define el orden de reproducción y las claves son estables', () => {
  const A = { id: 'a', character: 'Homero', text: 'qué día' }, B = { id: 'b', character: 'Marge', text: 'hola' };
  const r1 = compileSteps([A, B], LIB, 'youtube'), r2 = compileSteps([B, A], LIB, 'youtube');
  assert.deepEqual(r2.clips.map((c) => c.stepId), ['b', 'a']);
  assert.equal(r1.clips[0].key, r2.clips[1].key);
});

test('recortes: persisten tras reordenar y se invalidan si cambia el tramo o el personaje', () => {
  const A = { id: 'a', character: 'Homero', text: 'hola mundo cruel' }, B = { id: 'b', character: 'Marge', text: 'hola' };
  const r = compileSteps([A, B], LIB, 'youtube');
  const k = r.clips[0].key;
  const trims = { [k]: { start: 1.1, end: 2.5, srcStart: r.clips[0].srcStart, srcEnd: r.clips[0].srcEnd } };
  const re = compileSteps([B, A], LIB, 'youtube');
  assert.ok(applyTrims(re, trims).has(k));
  assert.deepEqual([re.clips[1].start, re.clips[1].end, re.clips[1].adjusted], [1.1, 2.5, true]);
  assert.ok(Math.abs(re.duration - (0.5 + 1.4)) < 1e-9);
  const changed = compileSteps([{ ...A, text: 'hola mundo' }], LIB, 'youtube');
  assert.equal(applyTrims(changed, trims).size, 0);
  const other = compileSteps([{ ...A, character: 'Marge', text: 'hola' }], LIB, 'youtube');
  assert.equal(applyTrims(other, trims).size, 0);
  const bad = compileSteps([A], LIB, 'youtube');
  assert.equal(applyTrims(bad, { [k]: { ...trims[k], end: NaN } }).size, 0);
});

test('migración de diálogo v1 a pasos y vuelta', () => {
  const st = dialogueToSteps('Homero: hola\n# comentario\nbasura\nMarge:  qué tal ');
  assert.deepEqual(st, [{ character: 'Homero', text: 'hola' }, { character: 'Marge', text: 'qué tal' }]);
  assert.equal(stepsToDialogue([...st, { character: 'Bart', text: ' ' }]), 'Homero: hola\nMarge: qué tal');
});

test('monitor: un recorte saltado nunca se informa como reproducido', async () => {
  const p = mockPlayer(), clk = fakeClock(p);
  p.seekTo = () => { p.ct = 5; };
  let activated = false;
  await assert.rejects(monitorClip({ player: p, clip: { start: 1, end: 1.2 }, startAt: 1, isCurrent: () => true, ...clk, onActivate: () => { activated = true; } }), { code: 'SEEK_OVERSHOOT' });
  assert.equal(activated, false);
  assert.equal(p.muted, true);
});

test('monitor: a paused prepared clip starts without seeking again', async () => {
  const p = mockPlayer(); p.ct = 5.5; p.st = YT_STATE.PAUSED;
  let seeks = 0; p.seekTo = () => { seeks++; };
  const r = await monitorClip({ player: p, clip: { start: 5.5, end: 6 }, startAt: 5.5, prepared: true, isCurrent: () => true, ...fakeClock(p) });
  assert.ok(r.done); assert.equal(seeks, 0); assert.equal(r.seekMs, 50);
});
test('monitor: stale preload must seek to the requested cut', async () => {
  const p = mockPlayer(); p.ct = 2; p.st = YT_STATE.PAUSED;
  let seeks = 0; p.seekTo = t => { seeks++; p.ct = t; };
  await monitorClip({ player: p, clip: { start: 5.5, end: 6 }, startAt: 5.5, prepared: true, isCurrent: () => true, ...fakeClock(p) });
  assert.equal(seeks, 1);
});

test('monitor: a verified preload exposes audio before play to avoid losing the first syllable', async () => {
  const p = mockPlayer(); p.ct = 5.5; p.st = YT_STATE.PAUSED;
  const events = []; p.playVideo = () => { events.push('play'); p.st = YT_STATE.PLAYING; };
  await monitorClip({ player: p, clip: { start: 5.5, end: 6 }, startAt: 5.5, prepared: true, isCurrent: () => true, ...fakeClock(p), onActivate: () => { events.push('activate'); p.unMute(); } });
  assert.deepEqual(events, ['activate', 'play']);
});

test('monitor: prepared short clip ends before delayed PLAYING notification', async () => {
  const p = mockPlayer(); p.ct = 5.5; p.st = YT_STATE.PAUSED;
  p.playVideo = () => {};
  let elapsed = 0;
  const result = await monitorClip({
    player: p, clip: { start: 5.5, end: 5.62 }, startAt: 5.5,
    prepared: true, isCurrent: () => true, now: () => elapsed,
    sleep: async ms => { elapsed += ms; p.ct = 5.5 + elapsed / 1000; if (elapsed >= 350) p.st = YT_STATE.PLAYING; },
    onActivate: () => p.unMute(),
  });
  assert.ok(result.done);
  assert.ok(elapsed <= 150, `short cut leaked for ${elapsed}ms`);
});


test('monitor: delayed first clock update stops immediately at the end of a short cut', async () => {
  const p = mockPlayer(); p.ct = 10; p.st = YT_STATE.PAUSED;
  let polls = 0, elapsed = 0;
  const result = await monitorClip({
    player: p, clip: {start: 10, end: 10.16}, startAt: 10,
    prepared: false, isCurrent: () => true, now: () => elapsed,
    sleep: async ms => { elapsed += ms; polls++; p.ct = 10.15; },
    onActivate: () => p.unMute(),
  });
  assert.ok(result.done);
  assert.equal(polls, 1, 'must not wait another poll after observing the end');
});

test('monitor recovers a prepared clip stuck buffering before its first audible sample', async () => {
  const p = mockPlayer();
  p.ct = 4.74; p.st = YT_STATE.PAUSED;
  let starts = 0;
  p.seekTo = t => { p.ct = t; };
  p.playVideo = () => { p.st = ++starts === 1 ? YT_STATE.BUFFERING : YT_STATE.PLAYING; };
  const result = await monitorClip({ player:p, clip:{start:4.74,end:5.38},startAt:4.74,prepared:true,isCurrent:()=>true,...fakeClock(p) });
  assert.ok(result.done);
  assert.equal(starts,2);
});

test('monitor never restarts a clip that stalls after audible progress', async () => {
  const p = mockPlayer();
  p.ct = 4.74; p.st = YT_STATE.PAUSED;
  let starts = 0, time = 0;
  p.playVideo = () => { starts++; p.st = YT_STATE.PLAYING; };
  await assert.rejects(monitorClip({player:p,clip:{start:4.74,end:6},startAt:4.74,prepared:true,isCurrent:()=>true,
    now:()=>time,sleep:async ms=>{time+=ms;if(time<=100)p.ct+=ms/1000;else p.st=YT_STATE.BUFFERING;}}),{code:'STALL'});
  assert.equal(starts,1);
});

test('monitor reloads a wedged decoder at the current word position, not the beginning', async () => {
  const p = mockPlayer();
  p.ct = 4.74; p.st = YT_STATE.PAUSED;
  let time = 0, reload = null;
  p.playVideo = () => { p.st = YT_STATE.PLAYING; };
  p.loadVideoById = args => { reload = args; p.ct = args.startSeconds; p.st = YT_STATE.PLAYING; };
  const result=await monitorClip({player:p,clip:{videoId:'test',start:4.74,end:6},startAt:4.74,prepared:true,isCurrent:()=>true,
    now:()=>time,sleep:async ms=>{time+=ms;if(time<=100||reload)p.ct+=ms/1000;else p.st=YT_STATE.BUFFERING;}});
  assert.ok(result.done);
  assert.equal(reload.videoId,'test');
  assert.ok(reload.startSeconds>=4.83&&reload.startSeconds<4.85);
});
