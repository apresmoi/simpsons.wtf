import test from 'node:test';
import assert from 'node:assert/strict';
import { importJiangLens, manualSegment, DEMO_SEGMENTS } from '../src/editor/compiler.mjs';
import { findPlans } from '../src/editor/variants.mjs';
import { composeScene, makeVisual, DEMO_VISUALS } from '../src/editor/scene.mjs';
import { buildStory, parseStory, importStory, exampleStory, EXAMPLES, STORY_FORMAT, LIMITS } from '../src/sharing/story.mjs';

const VA = 'aaaaaaaaaaa', VB = 'bbbbbbbbbbb', VC = 'ccccccccccc';
const w = (word, start, end) => ({ word, start, end });
const jl = (turns) => JSON.stringify({ turns });
const libA = importJiangLens(jl([
  { speaker: 'S0', words: [w('Ay,', 1, 1.4), w('caramba!', 1.5, 2.2)] },
  { speaker: 'S1', words: [w('Hola', 4, 4.5), w('Homero', 4.6, 5.2)] },
]), VA, { S0: 'Bart', S1: 'Marge' }).segments;
const libB = importJiangLens(jl([{ speaker: 'S0', words: [w('ay', 10, 10.3), w('caramba', 10.4, 11), w('otra', 11.1, 11.4)] }]), VB, { S0: 'Bart' }).segments;
const unrelated = importJiangLens(jl([{ speaker: 'X', words: [w('rosquillas', 20, 21)] }]), VC, { X: 'Homero' }).segments;
const manual = manualSegment({ videoId: VC, character: 'Homero', text: 'no puede ser', start: 30, end: 31.5 });
const vis = makeVisual({ label: 'Homero en la hamaca', character: 'Homero', videoId: VC, start: 40, end: 44 });
const visUnused = makeVisual({ label: 'Homero cava un pozo', videoId: VC, start: 50, end: 53 });
const LIB = { videos: [VA, VB, VC], segments: [...libA, ...libB, ...unrelated, manual], visuals: [vis, visUnused] };
const snap = (x) => JSON.parse(JSON.stringify(x));
const fp = (comp) => comp.clips.map((c) => [c.type, c.stepId, c.sourceId ?? c.visualId ?? null, c.videoId, +c.start.toFixed(3), +c.end.toFixed(3), c.adjusted || false, c.sound || false, c.key]);

function realStory() {
  const plans = findPlans('Ay, caramba', 'Bart', LIB.segments, 'youtube');
  const alt = plans.find((p) => p.clips.length === 1 && p.clips[0].videoId === VB); // no es la toma por defecto
  assert.ok(alt);
  const steps = [
    { id: 'b1', type: 'dialogue', character: 'Bart', text: 'Ay, caramba', take: alt.id },
    { id: 'p1', type: 'pause', duration: 1.5, visualId: vis.id },
    { id: 'm1', type: 'dialogue', character: 'Marge', text: 'Hola Homero' },
    { id: 'a1', type: 'action', visualId: vis.id, sound: true },
    { id: 'h1', type: 'dialogue', character: 'Homero', text: 'no puede ser' },
    { id: 'p2', type: 'pause', duration: 0.4 },
    { id: 'x1', type: 'dialogue', character: 'Marge', text: 'Hola rosquilla' },
    { id: 'd1', type: 'dialogue', character: 'Lisa', text: '' },
  ];
  const c0 = composeScene(steps, { ...LIB, kind: 'youtube' });
  const k0 = c0.clips[0].key, ka = c0.clips.find((c) => c.type === 'action').key;
  const trims = {
    [k0]: { start: 10.05, end: 10.9, srcStart: c0.clips[0].srcStart, srcEnd: c0.clips[0].srcEnd },
    [ka]: { start: 41, end: 43, srcStart: 40, srcEnd: 44 },
    'zz|gone|0': { start: 1, end: 2, srcStart: 1, srcEnd: 2 },
  };
  return { steps, trims, alt };
}

test('roundtrip real: toma no por defecto, orden, recortes, pausa, acción y sonido; solo fuentes necesarias', () => {
  const { steps, trims, alt } = realStory();
  const before = composeScene(steps, { ...LIB, kind: 'youtube', trims });
  const story = buildStory({ mode: 'real', steps, ...LIB, trims, title: 'Prueba <b>', exportedAt: 'T' });
  assert.equal(story.format, STORY_FORMAT);
  assert.equal(story.steps[0].take, alt.id);
  assert.ok(story.steps.find((s) => s.id === 'm1').take, 'toma por defecto queda fijada');
  assert.equal(story.steps.find((s) => s.id === 'x1').take, null, 'con faltantes no hay toma');
  const ids = story.segments.map((s) => s.id).sort();
  assert.ok(!ids.includes(unrelated[0].id), 'no exporta material no usado');
  assert.ok(ids.includes(manual.id) && ids.includes(libB[0].id));
  assert.deepEqual(story.visuals.map((v) => v.id), [vis.id]);
  assert.deepEqual(Object.keys(story.trims).sort(), Object.keys(trims).filter((k) => !k.startsWith('zz')).sort());
  assert.ok(!('text' in story.steps.find((s) => s.id === 'a1')), 'la acción no lleva texto hablado');

  // Otro navegador: biblioteca vacía.
  const json = JSON.stringify(story);
  const imp = importStory(json, { library: { videos: [], segments: [], visuals: [] } });
  assert.equal(imp.mode, 'real');
  assert.equal(imp.title, 'Prueba <b>');
  const after = composeScene(imp.steps, { ...imp.library, kind: 'youtube', trims: imp.trims });
  assert.deepEqual(fp(after), fp(before));
  assert.equal(after.clips[0].videoId, VB);
  assert.deepEqual(after.missing.map((m) => m.word), ['rosquilla'], 'la palabra faltante sigue faltando');
  assert.equal(after.playable, false);
  assert.ok(Math.abs(after.duration - before.duration) < 1e-9);

  // Otro navegador con material extra que cambiaría la toma por defecto: la toma fijada se mantiene.
  const extra = importJiangLens(jl([{ speaker: 'Z', words: [w('Ay', 60, 60.2), w('caramba', 60.3, 60.6)] }]), 'ddddddddddd', { Z: 'Bart' }).segments;
  const lib2 = { videos: ['ddddddddddd'], segments: extra, visuals: [] };
  const lib2snap = snap(lib2);
  const imp2 = importStory(json, { library: lib2 });
  assert.deepEqual(snap(lib2), lib2snap, 'no muta la biblioteca de entrada');
  assert.ok(imp2.library.segments.some((s) => s.id === extra[0].id), 'conserva fuentes no relacionadas');
  assert.deepEqual(fp(composeScene(imp2.steps, { ...imp2.library, kind: 'youtube', trims: imp2.trims })), fp(before));
  // Reimportar sobre la misma biblioteca no duplica.
  const imp3 = importStory(json, { library: imp.library });
  assert.equal(imp3.library.segments.length, imp.library.segments.length);
  assert.deepEqual(imp3.added, { segments: 0, visuals: 0 });
});

test('importación mal formada: rechaza con mensaje breve y no cambia nada', () => {
  const { steps, trims } = realStory();
  const good = buildStory({ mode: 'real', steps, ...LIB, trims });
  const lib = snap(LIB);
  const mut = (fn) => { const d = snap(good); fn(d); return d; };
  const cases = {
    'no json': '{nope',
    formato: { ...good, format: 'otra-cosa' },
    version: { ...good, version: 99 },
    modo: { ...good, mode: 'mix' },
    'sin pasos': { ...good, steps: [] },
    'id repetido': mut((d) => { d.steps[1].id = d.steps[0].id; }),
    'id raro': mut((d) => { d.steps[0].id = 'a|b'; }),
    'pausa 0': mut((d) => { d.steps[1].duration = 0; }),
    'pausa larga': mut((d) => { d.steps[1].duration = 31; }),
    'pausa texto': mut((d) => { d.steps[1].duration = '2'; }),
    'tiempo negativo': mut((d) => { d.segments[0].words[0].start = -1; }),
    'fin <= inicio': mut((d) => { d.segments[0].words[0].end = d.segments[0].words[0].start; }),
    'tiempo null': mut((d) => { d.segments[0].words[0].end = null; }),
    'video malo': mut((d) => { d.segments[0].videoId = 'corto'; }),
    'clip visual malo': mut((d) => { d.visuals[0].end = d.visuals[0].start; }),
    'visual desconocido': mut((d) => { d.steps[3].visualId = 'nope'; }),
    'mezcla demo/real': mut((d) => { d.segments.push({ ...DEMO_SEGMENTS[0] }); }),
    'sin personaje': mut((d) => { d.steps[0].character = ' '; }),
    'toma ajena': mut((d) => { d.steps[2].take = d.steps[0].take; }),
    'toma sin fuente': mut((d) => { d.segments = d.segments.filter((s) => s.videoId !== VB); }),
    'recorte malo': mut((d) => { const k = Object.keys(d.trims)[0]; d.trims[k].end = d.trims[k].start; }),
    'recorte huérfano': mut((d) => { d.trims['nadie|x|0'] = { start: 1, end: 2, srcStart: 1, srcEnd: 2 }; }),
    sonido: mut((d) => { d.steps[3].sound = 'si'; }),
    tamaño: JSON.stringify(good) + ' '.repeat(LIMITS.bytes),
    conflicto: mut((d) => { d.segments.find((s) => s.id === libA[1].id).words[0].end = 4.45; }),
  };
  for (const [name, input] of Object.entries(cases)) {
    let err = null;
    try { importStory(typeof input === 'string' ? input : JSON.stringify(input), { library: lib }); } catch (e) { err = e; }
    assert.ok(err, `${name}: debería rechazar`);
    assert.ok(err.message.length < 140 && !/\n/.test(err.message), `${name}: mensaje breve (${err.message})`);
  }
  assert.deepEqual(lib, snap(LIB), 'la biblioteca no cambió');
});

test('historia demo: solo fragmentos y clips sintéticos idénticos a la demo', () => {
  const st = exampleStory('demo-caramba');
  assert.equal(st.mode, 'demo');
  assert.ok(st.segments.every((s) => s.kind === 'demo' && s.videoId === null));
  const imp = importStory(JSON.stringify(st));
  assert.equal(imp.library, null);
  const bad = snap(st); bad.segments[0].words[0].start = 0.33;
  assert.throws(() => importStory(JSON.stringify(bad)), /does not match the demo/);
  const real = snap(st); real.segments[0] = { ...real.segments[0], kind: 'youtube', videoId: VA };
  assert.throws(() => importStory(JSON.stringify(real)), /demo story cannot include/);
});

test('ejemplos DEMO: reproducibles, con pausa/acción y una toma alternativa explícita', () => {
  assert.ok(EXAMPLES.length >= 2 && EXAMPLES.length <= 3);
  for (const ex of EXAMPLES) {
    assert.match(ex.title, /DEMO/);
    const st = exampleStory(ex.id);
    const imp = importStory(JSON.stringify(st));
    const comp = composeScene(imp.steps, { segments: DEMO_SEGMENTS, visuals: DEMO_VISUALS, kind: 'demo', trims: imp.trims });
    assert.ok(comp.playable, `${ex.id}: ${comp.errors.join()} ${JSON.stringify(comp.missing)}`);
    assert.ok(comp.clips.some((c) => c.type !== 'dialogue'), `${ex.id} incluye pausa o acción`);
  }
  const c = exampleStory('demo-caramba');
  const comp = composeScene(importStory(c).steps, { segments: DEMO_SEGMENTS, visuals: DEMO_VISUALS, kind: 'demo' });
  assert.deepEqual(comp.clips.filter((x) => x.stepId === 'ex1-bart').map((x) => x.sourceId), ['demo-bart-3']);
  assert.deepEqual(comp.clips.filter((x) => x.stepId === 'ex1-homero').map((x) => x.sourceId), ['demo-homero-5', 'demo-homero-4']);
  assert.equal(exampleStory('nope'), null);
});

test('parseStory acepta objeto y texto equivalentes', () => {
  const st = exampleStory('demo-pozo');
  assert.deepEqual(parseStory(st), parseStory(JSON.stringify(st)));
});
