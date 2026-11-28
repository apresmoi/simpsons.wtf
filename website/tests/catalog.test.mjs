import test from 'node:test';
import assert from 'node:assert/strict';
import { manualSegment } from '../src/editor/compiler.mjs';
import { findPlans } from '../src/editor/variants.mjs';
import { composeScene, makeVisual } from '../src/editor/scene.mjs';
import { buildStory, importStory, parseCatalog, mergeCatalog, libraryForStorage } from '../src/sharing/story.mjs';

const VA = 'aaaaaaaaaaa', VB = 'bbbbbbbbbbb', VU = 'uuuuuuuuuuu';
const w = (word, start, end) => ({ word, start, end });
const seg = (id, videoId, character, words, extra = {}) => ({
  id, kind: 'youtube', origin: 'curated', videoId, character, label: `L ${id}`, atomic: false,
  start: words[0].start, end: words.at(-1).end, words, ...extra,
});
const INF = { method: 'dialogue_inference', confidence: 'medium', reviewed: false };
const segCur = seg('A@1.00-2.20', VA, 'Bart', [w('Ay,', 1, 1.4), w('caramba!', 1.5, 2.2)]);
const segInf = seg('B#t0w0-1', VB, 'Bart', [w('ay', 10, 10.3), w('caramba', 10.4, 11)], { attribution: INF });
const visA = makeVisual({ label: 'Bart corre', videoId: VA, start: 40, end: 42 });
const CAT = { version: 1, videos: [VA, VB], segments: [segCur, segInf], visuals: [visA], summary: { anything: 1 } };
const snap = (x) => JSON.parse(JSON.stringify(x));

test('catálogo: valida completo, conserva atribución inferida y calcula el resumen', () => {
  const c = parseCatalog(JSON.stringify(CAT));
  assert.deepEqual(c.videos, [VA, VB]);
  assert.equal(c.segments.length, 2);
  assert.equal(c.segments[0].attribution, undefined);
  assert.equal(c.segments[0].origin, 'curated');
  assert.deepEqual(c.segments[1].attribution, INF);
  assert.deepEqual(c.summary, { videos: 2, segments: 2, visuals: 1, characters: 1, inferred: { high: 0, medium: 1 } });
  // objetos de video { videoId } también se aceptan
  assert.deepEqual(parseCatalog({ ...CAT, videos: [{ videoId: VA }, { videoId: VB }] }).videos, [VA, VB]);
});

test('catálogo mal formado: se rechaza entero con código CATALOG_INVALID', () => {
  const bad = [
    'no json', { ...CAT, version: 2 }, { ...CAT, videos: ['x'] },
    { ...CAT, segments: [{ ...segCur, character: '' }] },
    { ...CAT, segments: [{ ...segCur, words: [w('a', 2, 1)] }] },
    { ...CAT, segments: [segCur, segCur] },
    { ...CAT, segments: [{ ...segInf, attribution: { ...INF, method: 'guess' } }] },
    { ...CAT, segments: [{ ...segInf, attribution: { ...INF, confidence: 'low' } }] },
    { ...CAT, segments: [{ ...segInf, attribution: { ...INF, reviewed: 'no' } }] },
    { ...CAT, videos: [VA] }, // segInf usa VB, que no está listado
  ];
  for (const b of bad) assert.throws(() => parseCatalog(typeof b === 'string' ? b : JSON.stringify(b)), (e) => e.code === 'CATALOG_INVALID');
});

test('merge: conserva lo del usuario, actualiza lo generado de forma idempotente y quita lo retirado', () => {
  const manual = manualSegment({ videoId: VU, character: 'Homero', text: 'no puede ser', start: 30, end: 31.5 });
  const clash = { ...segCur, words: [w('Otra', 1, 1.4), w('cosa', 1.5, 2.2)] }; // mismo id, otro contenido
  const lib = { videos: [VU, VA], segments: [manual, clash], visuals: [] };
  const before = snap(lib);
  const cat = parseCatalog(CAT);
  const m1 = mergeCatalog(lib, cat, {});
  assert.deepEqual(lib, before, 'puro: no muta la biblioteca de entrada');
  assert.deepEqual(m1.stats, { added: 2, updated: 0, removed: 0, conflicts: 1 });
  assert.ok(m1.library.segments.includes(manual));
  assert.ok(m1.library.segments.includes(clash), 'conflicto: gana el fragmento del usuario');
  assert.deepEqual(m1.owned, { segments: [segInf.id], visuals: [visA.id], videos: [VB] });
  // idempotente
  const m2 = mergeCatalog(m1.library, cat, m1.owned);
  assert.deepEqual(snap(m2.library), snap(m1.library));
  assert.deepEqual(m2.owned, m1.owned);
  // catálogo nuevo: el inferido pasa a confianza alta y se retira el clip visual
  const cat2 = parseCatalog({ ...CAT, segments: [segCur, { ...segInf, attribution: { ...INF, confidence: 'high' } }], visuals: [] });
  const m3 = mergeCatalog(m2.library, cat2, m2.owned);
  assert.equal(m3.library.segments.find((s) => s.id === segInf.id).attribution.confidence, 'high');
  assert.equal(m3.library.visuals.length, 0);
  assert.equal(m3.stats.removed, 1);
  // catálogo sin VB: se quita el video que aportó el catálogo; VU y VA (del usuario) quedan
  const m4 = mergeCatalog(m3.library, parseCatalog({ version: 1, videos: [VA], segments: [], visuals: [] }), m3.owned);
  assert.deepEqual(m4.library.videos, [VU, VA]);
  assert.deepEqual(m4.library.segments, [manual, clash]);
});

test('merge: un fragmento importado idéntico adopta la atribución del catálogo sin pasar a ser del catálogo', () => {
  const imported = { ...segInf, origin: 'jianglens' }; delete imported.attribution;
  const m = mergeCatalog({ videos: [VB], segments: [imported], visuals: [] }, parseCatalog(CAT), {});
  const got = m.library.segments.find((s) => s.id === segInf.id);
  assert.deepEqual(got.attribution, INF);
  assert.equal(got.origin, 'jianglens');
  assert.ok(!m.owned.segments.includes(segInf.id));
  assert.ok(libraryForStorage(m.library, m.owned).segments.some((s) => s.id === segInf.id));
});

test('guardado local: excluye lo aportado por el catálogo y conserva videos con material del usuario', () => {
  const cat = parseCatalog(CAT);
  const mine = manualSegment({ videoId: VB, character: 'Lisa', text: 'hola', start: 1, end: 2 });
  const m = mergeCatalog({ videos: [], segments: [], visuals: [] }, cat, {});
  m.library.segments.push(mine);
  const st = libraryForStorage(m.library, m.owned);
  assert.deepEqual(st.segments, [mine]);
  assert.equal(st.visuals.length, 0);
  assert.ok(st.videos.includes(VB), 'VB queda porque tiene un fragmento del usuario');
});

test('roundtrip de historia: la atribución inferida sobrevive exportar e importar', () => {
  const cat = parseCatalog(CAT);
  const lib = mergeCatalog({ videos: [], segments: [], visuals: [] }, cat, {}).library;
  const plan = findPlans('ay caramba', 'Bart', lib.segments, 'youtube').find((p) => p.clips[0].sourceId === segInf.id);
  assert.ok(plan);
  const steps = [{ id: 'b1', type: 'dialogue', character: 'Bart', text: 'ay caramba', take: plan.id }];
  const story = buildStory({ mode: 'real', steps, segments: lib.segments, visuals: lib.visuals });
  assert.deepEqual(story.segments[0].attribution, INF);
  const res = importStory(JSON.stringify(story), { library: { videos: [], segments: [], visuals: [] } });
  assert.deepEqual(res.library.segments[0].attribution, INF);
  assert.equal(res.steps[0].take, plan.id);
  const again = buildStory({ mode: 'real', steps: res.steps, segments: res.library.segments, visuals: [] });
  assert.deepEqual(again.segments, story.segments);
  // la toma guardada se resuelve contra el catálogo cargado después
  const comp = composeScene(res.steps, { segments: lib.segments, kind: 'youtube' });
  assert.equal(comp.steps[0].planId, plan.id);
  assert.equal(comp.steps[0].takeLost, false);
  // segmento curado sin atribución sigue sin atribución
  const p2 = findPlans('ay caramba', 'Bart', lib.segments, 'youtube').find((p) => p.clips[0].sourceId === segCur.id);
  const s2 = buildStory({ mode: 'real', steps: [{ ...steps[0], take: p2.id }], segments: lib.segments, visuals: [] });
  assert.equal('attribution' in s2.segments[0], false);
  // atribución inválida dentro de una historia: se rechaza
  const bad = snap(story); bad.segments[0].attribution = { method: 'dialogue_inference', confidence: 'certain', reviewed: false };
  assert.throws(() => importStory(JSON.stringify(bad)), (e) => e.code === 'STORY_INVALID');
});

test('catalog retains valid alignment evidence for take ranking', () => {
  const raw = snap(CAT);
  raw.segments[0].words.forEach(w => w.alignmentScore = .7);
  raw.segments[1].words.forEach(w => w.alignmentScore = .98);
  const catalog = parseCatalog(raw);
  assert.equal(catalog.segments[1].words[0].alignmentScore, .98);
  assert.equal(findPlans('ay caramba', 'Bart', catalog.segments, 'youtube')[0].clips[0].sourceId, segInf.id);
  raw.segments[1].words[0].alignmentScore = 20;
  assert.equal(parseCatalog(raw).segments[1].words[0].alignmentScore, undefined);
});
