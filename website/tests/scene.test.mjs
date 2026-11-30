import test from 'node:test';
import assert from 'node:assert/strict';
import { DEMO_SEGMENTS, DEMO_STEPS, compileSteps, tokenize, locate } from '../src/editor/compiler.mjs';
import { findPlans } from '../src/editor/variants.mjs';
import {
  composeScene, resolvePlan, planIdOf, staleTrimKeys, makeVisual, DEMO_VISUALS, PAUSE_DEFAULT,
} from '../src/editor/scene.mjs';

const demo = (steps, trims = {}) => composeScene(steps, { segments: DEMO_SEGMENTS, visuals: DEMO_VISUALS, kind: 'demo', trims });

test('escena demo: mismo resultado que el compilador original para diálogos sin toma elegida', () => {
  const steps = DEMO_STEPS.map((s, i) => ({ id: `s${i}`, ...s }));
  const a = demo(steps), b = compileSteps(steps, DEMO_SEGMENTS, 'demo');
  assert.ok(a.playable);
  assert.deepEqual(a.clips.map((c) => [c.stepId, c.sourceId, c.start, c.end, c.tokenFrom, c.tokenTo]),
    b.clips.map((c) => [c.stepId, c.sourceId, c.start, c.end, c.tokenFrom, c.tokenTo]));
  assert.ok(a.clips.every((c) => c.type === 'dialogue' && c.planId));
});

test('el id de la toma por defecto coincide con una propuesta y resolvePlan la reconstruye exacta', () => {
  const text = 'Hola Marge, ¿qué estás haciendo?';
  const plans = findPlans(text, 'Homero', DEMO_SEGMENTS, 'demo');
  assert.ok(plans.length >= 4, `propuestas: ${plans.length}`);
  const g = compileSteps([{ id: 'x', character: 'Homero', text }], DEMO_SEGMENTS, 'demo');
  assert.ok(plans.some((p) => p.id === planIdOf(g.clips, 'demo', 'Homero')));
  for (const p of plans) {
    const r = resolvePlan(p.id, text, 'homero', [...DEMO_SEGMENTS].reverse(), 'demo');
    assert.deepEqual(r.clips, p.clips);
  }
  assert.equal(resolvePlan(plans[0].id, 'hola marge', 'Homero', DEMO_SEGMENTS, 'demo'), null, 'otro texto');
  assert.equal(resolvePlan(plans[0].id, text, 'Bart', DEMO_SEGMENTS, 'demo'), null, 'otro personaje');
  assert.equal(resolvePlan(plans[0].id, text, 'Homero', DEMO_SEGMENTS, 'youtube'), null, 'otro tipo');
  assert.equal(resolvePlan(plans[0].id, text, 'Homero', DEMO_SEGMENTS.filter((s) => !plans[0].clips.some((c) => c.sourceId === s.id)), 'demo'), null, 'fuente ausente');
});

test('toma elegida no por defecto: se usa, sobrevive a reordenar y a editar otro paso', () => {
  const text = '¡Ay, caramba!';
  const alt = findPlans(text, 'Bart', DEMO_SEGMENTS, 'demo').find((p) => p.clips.every((c) => c.sourceId === 'demo-bart-3'));
  assert.ok(alt);
  const A = { id: 'a', character: 'Bart', text, take: alt.id }, B = { id: 'b', character: 'Marge', text: 'hola Homero' };
  const r1 = demo([A, B]);
  assert.deepEqual(r1.clips.filter((c) => c.stepId === 'a').map((c) => c.sourceId), ['demo-bart-3']);
  assert.ok(r1.steps[0].takeSelected);
  const r2 = demo([{ ...B, text: 'hola Homero ya llegaste' }, A]);
  assert.deepEqual(r2.clips.filter((c) => c.stepId === 'a').map((c) => c.sourceId), ['demo-bart-3']);
  // Toma que no corresponde al texto: se marca perdida y se usa la propuesta por defecto (visible en UI).
  const lost = demo([{ ...A, text: 'no fui yo' }]);
  assert.ok(lost.steps[0].takeLost);
  assert.equal(lost.clips[0].sourceId, 'demo-bart-1');
});

test('palabra faltante bloquea y no se inventa; borrador en blanco se ignora', () => {
  const r = demo([{ id: 'a', character: 'Bart', text: 'ay caramba rosquilla' }, { id: 'b', type: 'dialogue', character: 'Lisa', text: '  ' }]);
  assert.equal(r.playable, false);
  assert.deepEqual(r.missing.map((m) => [m.stepId, m.word]), [['a', 'rosquilla']]);
  assert.equal(r.steps[1].blank, true);
  assert.equal(r.steps[0].plans.length, 0);
});

test('pausa y acción entran en orden, duración y stepId; mantener plano apunta al clip anterior', () => {
  const steps = [
    { id: 'p0', type: 'pause', duration: 0.5 },
    { id: 'a', character: 'Bart', text: 'ay caramba' },
    { id: 'p1', type: 'pause', duration: 1.25 },
    { id: 'act', type: 'action', visualId: 'demo-vis-pozo', sound: true, text: 'esto no se dice' },
    { id: 'p2', type: 'pause', duration: 2, visualId: 'demo-vis-sanguche' },
  ];
  const r = demo(steps);
  assert.ok(r.playable, r.errors.join());
  assert.deepEqual(r.clips.map((c) => [c.type, c.stepId, c.step]),
    [['pause', 'p0', 1], ['dialogue', 'a', 2], ['pause', 'p1', 3], ['action', 'act', 4], ['pause', 'p2', 5]]);
  const durs = r.clips.map((c) => +(c.end - c.start).toFixed(3));
  assert.deepEqual(durs, [0.5, 1.3, 1.25, 3, 2]);
  assert.ok(Math.abs(r.duration - durs.reduce((a, b) => a + b, 0)) < 1e-9);
  assert.equal(r.clips[0].holdIndex, -1, 'sin plano previo: marcador neutro');
  assert.equal(r.clips[0].holdFrom, null);
  assert.equal(r.clips[2].holdIndex, 1);
  assert.equal(r.clips[4].visual.id, 'demo-vis-sanguche');
  assert.equal(r.clips[4].visual.end - r.clips[4].visual.start, 2, 'extracto limitado a la duración de la pausa');
  assert.ok(r.clips.filter((c) => c.type === 'pause').every((c) => c.sound === false && c.muted));
  assert.equal(r.clips[3].sound, true);
  assert.equal(r.clips[3].text, 'Homero cava un pozo', 'acción usa la etiqueta del catálogo, no el texto oculto');
  assert.ok(!r.clips.some((c) => c.type === 'dialogue' && /esto/.test(c.text)));
  assert.equal(locate(r.clips, 0.6).index, 1);
  assert.equal(r.steps[3].plans.length, 0, 'tomas solo en diálogos');
});

test('pausa/acción inválidas bloquean la reproducción', () => {
  for (const bad of [0, 0.05, 31, NaN, '', 'x', -1, Infinity]) {
    const r = demo([{ id: 'p', type: 'pause', duration: bad }]);
    assert.equal(r.playable, false, String(bad));
    assert.equal(r.steps[0].error, 'bad-duration');
  }
  assert.equal(demo([{ id: 'p', type: 'pause' }]).clips[0].end, PAUSE_DEFAULT);
  assert.equal(demo([{ id: 'x', type: 'action' }]).steps[0].error, 'no-visual');
  assert.equal(demo([{ id: 'x', type: 'action', visualId: 'nope' }]).steps[0].error, 'no-visual');
  assert.equal(demo([{ id: 'x', type: 'pause', duration: 1, visualId: 'nope' }]).steps[0].error, 'no-visual');
  const badVis = { ...DEMO_VISUALS[0], id: 'bad', start: 5, end: 4 };
  const r = composeScene([{ id: 'x', type: 'action', visualId: 'bad' }], { segments: DEMO_SEGMENTS, visuals: [badVis], kind: 'demo' });
  assert.equal(r.steps[0].error, 'bad-range');
  // Demo y real no se mezclan: un clip real no existe en la demo.
  const real = makeVisual({ label: 'Homero en la hamaca', videoId: 'aaaaaaaaaaa', start: 1, end: 3 });
  assert.equal(composeScene([{ id: 'x', type: 'action', visualId: real.id }], { visuals: [real], kind: 'demo' }).steps[0].error, 'no-visual');
  assert.ok(composeScene([{ id: 'x', type: 'action', visualId: real.id }], { visuals: [real], kind: 'youtube' }).playable);
});

test('recortes por toma: se conservan los de otra toma válida y se podan al cambiar el texto', () => {
  const text = 'ay caramba';
  const plans = findPlans(text, 'Bart', DEMO_SEGMENTS, 'demo');
  const [p1, p2] = plans;
  const A = { id: 'a', character: 'Bart', text, take: p1.id };
  const r1 = demo([A]);
  const c1 = r1.clips[0];
  const trims = { [c1.key]: { start: c1.start + 0.1, end: c1.end, srcStart: c1.srcStart, srcEnd: c1.srcEnd } };
  assert.equal(demo([A], trims).clips[0].adjusted, true);
  const r2 = demo([{ ...A, take: p2.id }], trims);
  assert.ok(!r2.clips.some((c) => c.adjusted), 'el recorte es de la otra toma');
  assert.deepEqual(staleTrimKeys(trims, [{ ...A, take: p2.id }], r2.usedTrims, { segments: DEMO_SEGMENTS, kind: 'demo' }), [], 'se conserva');
  assert.equal(demo([A], trims).clips[0].adjusted, true, 'volver a la toma restaura el recorte');
  assert.deepEqual(staleTrimKeys(trims, [{ ...A, text: 'ay' }], new Set(), { segments: DEMO_SEGMENTS, kind: 'demo' }), [c1.key]);
  assert.deepEqual(staleTrimKeys(trims, [], new Set(), { segments: DEMO_SEGMENTS, kind: 'demo' }), [c1.key]);
  // Acción: el recorte sigue mientras el paso conserve el mismo clip visual.
  const act = { id: 'v', type: 'action', visualId: 'demo-vis-hamaca' };
  const k = demo([act]).clips[0].key;
  const at = { [k]: { start: 210.5, end: 212, srcStart: 210, srcEnd: 212.5 } };
  assert.equal(demo([act], at).clips[0].end, 212);
  assert.deepEqual(staleTrimKeys(at, [{ ...act, type: 'pause' }], new Set(), { kind: 'demo' }), []);
  assert.deepEqual(staleTrimKeys(at, [{ ...act, visualId: 'demo-vis-pozo' }], new Set(), { kind: 'demo' }), [k]);
});

test('makeVisual valida etiqueta, video y rango', () => {
  const v = makeVisual({ label: ' Homero  cava un pozo ', character: '', videoId: 'https://youtu.be/aaaaaaaaaaa', start: '1', end: '4.5' });
  assert.equal(v.label, 'Homero cava un pozo');
  assert.equal(v.videoId, 'aaaaaaaaaaa');
  assert.throws(() => makeVisual({ label: '', videoId: 'aaaaaaaaaaa', start: 1, end: 2 }), /label/);
  assert.throws(() => makeVisual({ label: 'x', videoId: 'corto', start: 1, end: 2 }), /Invalid/);
  assert.throws(() => makeVisual({ label: 'x', videoId: 'aaaaaaaaaaa', start: 3, end: 2 }), /greater/);
  assert.equal(tokenize(v.label).length, 4);
});

test('diálogo real: sin margen desconocido, origen intacto y recorte manual prioritario', () => {
  const segments = [{ id: 'padded', kind: 'youtube', videoId: 'aaaaaaaaaaa', character: 'Homero', start: 0.04, end: 1,
    words: [{ word: 'hola', start: 0.04, end: 1 }] }];
  const steps = [{ id: 'h', type: 'dialogue', character: 'Homero', text: 'hola' }];
  const a = composeScene(steps, { segments, kind: 'youtube' });
  const c = a.clips[0];
  assert.equal(c.start, 0.04);
  assert.equal(c.end, 1);
  assert.equal(c.srcStart, 0.04);
  assert.equal(c.srcEnd, 1);
  assert.equal(a.duration, .96);
  assert.deepEqual(composeScene(steps, { segments, kind: 'youtube' }).clips, a.clips);
  const b = composeScene(steps, { segments, kind: 'youtube', trims: { [c.key]: { start: 0.02, end: 1.05, srcStart: 0.04, srcEnd: 1 } } });
  assert.equal(b.clips[0].start, 0.02);
  assert.equal(b.clips[0].end, 1.05);
  assert.equal(b.clips[0].adjusted, true);
  assert.equal(b.clips[0].padded, undefined);
});

test('padding no altera acciones ni pausas reales', () => {
  const visual = makeVisual({ label: 'Plano', videoId: 'aaaaaaaaaaa', start: 4, end: 6 });
  const result = composeScene([{ id: 'a', type: 'action', visualId: visual.id }, { id: 'p', type: 'pause', duration: 1 }], { visuals: [visual], kind: 'youtube' });
  assert.equal(result.duration, 3);
  assert.equal(result.clips[0].start, 4);
  assert.equal(result.clips[0].end, 6);
  assert.equal(result.clips[1].end - result.clips[1].start, 1);
});

test('automatic margins cannot include the neighboring word onset', () => {
  const segments = [{ id: 'neighbors', kind: 'youtube', videoId: 'aaaaaaaaaaa', character: 'Bart',
    words: [{ word: 'otra', start: 1, end: 1.3 }, { word: 'vez', start: 1.3, end: 1.6 }, { word: 'Bart', start: 1.6, end: 2 }] }];
  const clip = composeScene([{ id:'x', character:'Bart', text:'vez' }], { segments, kind:'youtube' }).clips[0];
  assert.equal(clip.start, 1.3); assert.equal(clip.end, 1.6);
  segments[0].words[0].end = 1.2; segments[0].words[2].start = 1.7;
  const spaced = composeScene([{ id:'x', character:'Bart', text:'vez' }], { segments, kind:'youtube' }).clips[0];
  assert.ok(Math.abs(spaced.start-1.25)<1e-9); assert.ok(Math.abs(spaced.end-1.65)<1e-9);
});

test('the subtitle is the whole typed line while any of its clips plays, nothing during a pause', async () => {
  const { subtitleAt } = await import('../src/editor/scene.mjs');
  const comp = demo([{ id: 'a', character: DEMO_SEGMENTS[0].character, text: ` ${DEMO_SEGMENTS[0].words.map((w) => w.word).join(' ')}! ` },
    { id: 'p', type: 'pause', duration: 1 }]);
  const dialogue = comp.clips.filter((c) => c.type === 'dialogue');
  assert.ok(dialogue.length);
  const end = dialogue.reduce((a, c) => a + c.end - c.start, 0);
  for (const t of [0, end / 2, end - .01]) assert.deepEqual(subtitleAt(comp, t), { character: DEMO_SEGMENTS[0].character, text: `${DEMO_SEGMENTS[0].words.map((w) => w.word).join(' ')}!` });
  assert.equal(subtitleAt(comp, end + .5), null);
  assert.equal(subtitleAt(comp, end + 5), null);
});
