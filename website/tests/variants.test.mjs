import test from 'node:test';
import assert from 'node:assert/strict';
import { tokenize, normalizeName, manualSegment, compileSteps } from '../src/editor/compiler.mjs';
import { findPlans, chooseAlternative, MAX_LIMIT } from '../src/editor/variants.mjs';

const VID = (c) => c.repeat(11);
let tSeed = 0;
function seg(id, character, text, { kind = 'youtube', t0 = (tSeed += 100), videoId = VID('a') } = {}) {
  const words = tokenize(text).map((t, k) => ({ word: t.raw, norm: t.norm, start: t0 + k, end: t0 + k + 0.8 }));
  return { id, kind, origin: 'jianglens', videoId, character, label: `L ${id}`, atomic: false, start: words[0].start, end: words.at(-1).end, words };
}
const manual = (character, text, start, end, c = 'm') => manualSegment({ videoId: VID(c), character, text, start, end });

// Invariants every proposed plan must satisfy.
function checkPlan(plan, text, character, kind, library) {
  const want = tokenize(text).map((t) => t.norm);
  const got = [];
  const byId = new Map(library.map((s) => [s.id, s]));
  for (const c of plan.clips) {
    assert.equal(normalizeName(c.character), normalizeName(character));
    assert.equal(c.kind, kind);
    const src = byId.get(c.sourceId);
    assert.ok(src, 'clip source exists');
    assert.equal(c.videoId, src.videoId ?? null);
    for (const k of ['character', 'kind', 'sourceId', 'sourceLabel', 'videoId', 'text', 'start', 'end', 'words', 'atomic']) assert.ok(k in c, k);
    if (c.atomic) {
      assert.equal(c.words, null);
      assert.equal(c.start, src.start); assert.equal(c.end, src.end);
      assert.deepEqual(tokenize(c.text).map((t) => t.norm), src.words.map((w) => w.norm), 'atomic uses whole segment');
    } else {
      const span = src.words.slice(c.srcFrom, c.srcTo);
      assert.deepEqual(c.words, span.map(({ word, start, end }) => ({ word, start, end })));
      assert.equal(c.start, span[0].start); assert.equal(c.end, span.at(-1).end);
    }
    assert.ok(c.end > c.start);
    got.push(...tokenize(c.text).map((t) => t.norm));
  }
  assert.deepEqual(got, want, 'exact normalized coverage');
  assert.ok(Math.abs(plan.duration - plan.clips.reduce((a, c) => a + c.end - c.start, 0)) < 1e-9);
}

test('alternative takes across two Bart sources', () => {
  const lib = [seg('bart-A', 'Bart', '¡Ay, caramba!', { videoId: VID('a') }), seg('bart-B', 'Bart', 'ay caramba otra vez', { videoId: VID('b') })];
  const plans = findPlans('Ay caramba', 'bart', lib, 'youtube');
  assert.ok(plans.length >= 3, `got ${plans.length}`);
  const singles = plans.filter((p) => p.clips.length === 1).map((p) => p.clips[0].sourceId).sort();
  assert.deepEqual(singles, ['bart-A', 'bart-B']);
  assert.ok(plans.some((p) => new Set(p.clips.map((c) => c.sourceId)).size === 2), 'multi-source combination');
  assert.equal(plans[0].clips.length, 1, 'fewest cuts first');
  assert.equal(new Set(plans.map((p) => p.id)).size, plans.length);
  for (const p of plans) checkPlan(p, 'Ay caramba', 'Bart', 'youtube', lib);
});

test('Homero text needing two source spans', () => {
  const lib = [seg('h3', 'Homero', 'hola Marge'), seg('h4', 'Homero', 'qué estás haciendo'), seg('m1', 'Marge', 'hola Marge qué estás haciendo')];
  const text = 'Hola Marge, ¿qué estás haciendo?';
  const plans = findPlans(text, 'Homero', lib, 'youtube');
  assert.ok(plans.length >= 1);
  assert.deepEqual(plans[0].clips.map((c) => c.sourceId), ['h3', 'h4']);
  for (const p of plans) { checkPlan(p, text, 'Homero', 'youtube', lib); assert.ok(p.clips.every((c) => c.sourceId !== 'm1')); }
  // Same text for Marge yields only Marge plans with different ids: no reuse across characters.
  const mp = findPlans(text, 'Marge', lib, 'youtube');
  assert.ok(mp.length >= 1);
  for (const p of mp) checkPlan(p, text, 'Marge', 'youtube', lib);
  assert.ok(mp.every((p) => !plans.some((q) => q.id === p.id)));
});

test('atomic manual segments match only their whole text, with exact times and words:null', () => {
  const m = manual('Homero', 'hola Marge', 12.5, 14.25);
  const lib = [m];
  const whole = findPlans('¡Hola, Marge!', 'Homero', lib, 'youtube');
  assert.equal(whole.length, 1);
  const c = whole[0].clips[0];
  assert.equal(c.atomic, true); assert.equal(c.words, null);
  assert.equal(c.start, 12.5); assert.equal(c.end, 14.25);
  checkPlan(whole[0], 'hola marge', 'Homero', 'youtube', lib);
  assert.deepEqual(findPlans('hola', 'Homero', lib, 'youtube'), []);
  assert.deepEqual(findPlans('marge', 'Homero', lib, 'youtube'), []);
  assert.deepEqual(findPlans('hola marge hola', 'Homero', lib, 'youtube'), []);
  // Repeated atomic use is fine when the text is the phrase twice.
  const twice = findPlans('hola marge hola marge', 'Homero', lib, 'youtube');
  assert.equal(twice.length, 1); assert.equal(twice[0].clips.length, 2);
});

test('missing word means no complete plan; empty text means []', () => {
  const lib = [seg('b1', 'Bart', 'no fui yo')];
  assert.deepEqual(findPlans('no fui yo lo juro', 'Bart', lib, 'youtube'), []);
  assert.deepEqual(findPlans('', 'Bart', lib, 'youtube'), []);
  assert.deepEqual(findPlans('  ¡¿?!  ', 'Bart', lib, 'youtube'), []);
  assert.deepEqual(findPlans('', 'Bart', [], 'youtube'), []);
  assert.deepEqual(findPlans('no fui', '', lib, 'youtube'), []);
  assert.deepEqual(findPlans('no fui', 'Bart', undefined, 'youtube'), []);
});

test('kind boundary: demo and youtube never mix', () => {
  const lib = [seg('d1', 'Bart', 'ay caramba', { kind: 'demo', videoId: null }), seg('y1', 'Bart', 'ay', { kind: 'youtube' })];
  const demo = findPlans('ay caramba', 'Bart', lib, 'demo');
  assert.ok(demo.length >= 1);
  for (const p of demo) checkPlan(p, 'ay caramba', 'Bart', 'demo', lib);
  assert.deepEqual(findPlans('ay caramba', 'Bart', lib, 'youtube'), [], 'youtube lacks "caramba"; demo not borrowed');
});

test('malformed segments are skipped and never leak timings', () => {
  const good = seg('ok', 'Lisa', 'me hace feliz');
  const badTime = seg('bad1', 'Lisa', 'me hace feliz'); badTime.words[1] = { ...badTime.words[1], end: badTime.words[1].start };
  const nonMono = seg('bad2', 'Lisa', 'me hace feliz'); nonMono.words[2] = { ...nonMono.words[2], start: 0, end: 0.5 };
  const nanW = seg('bad3', 'Lisa', 'me hace feliz'); nanW.words[0] = { ...nanW.words[0], start: NaN };
  const badAtom = { ...manual('Lisa', 'me hace feliz', 1, 2), id: 'bad4', start: 5, end: 3 };
  const dupA = seg('dup', 'Lisa', 'me hace feliz'), dupB = seg('dup', 'Lisa', 'me hace feliz');
  const lib = [badTime, nonMono, nanW, badAtom, dupA, dupB, good, null, { kind: 'youtube' }];
  const plans = findPlans('me hace feliz', 'Lisa', lib, 'youtube');
  assert.ok(plans.length >= 1);
  for (const p of plans) {
    assert.ok(p.clips.every((c) => c.sourceId === 'ok'), JSON.stringify(p.clips.map((c) => c.sourceId)));
    checkPlan(p, 'me hace feliz', 'Lisa', 'youtube', [good]);
  }
});

test('determinism and invariance of ids under library ordering', () => {
  const lib = [
    seg('s1', 'Bart', 'ay caramba no fui yo'), seg('s2', 'Bart', 'no fui yo'), seg('s3', 'Bart', 'ay caramba'),
    seg('s4', 'Bart', 'yo no fui'), manual('Bart', 'ay caramba', 3, 4),
  ];
  const text = 'ay caramba no fui yo';
  const a = findPlans(text, 'Bart', lib, 'youtube');
  const b = findPlans(text, 'Bart', [...lib].reverse(), 'youtube');
  const c = findPlans(text, 'Bart', [lib[2], lib[4], lib[0], lib[3], lib[1]], 'youtube');
  assert.ok(a.length > 3);
  assert.deepEqual(a, b); assert.deepEqual(a, c);
  assert.deepEqual(a, findPlans(text, 'Bart', lib, 'youtube'));
  for (const p of a) checkPlan(p, text, 'Bart', 'youtube', lib);
});

test('bounded output on repeated words', () => {
  const lib = [];
  for (let k = 0; k < 20; k++) lib.push(seg(`na${String(k).padStart(2, '0')}`, 'Homero', Array(30).fill('na').join(' ')));
  const text = Array(40).fill('na').join(' ');
  const t0 = performance.now();
  const plans = findPlans(text, 'Homero', lib, 'youtube');
  const ms = performance.now() - t0;
  assert.equal(plans.length, 12);
  assert.equal(new Set(plans.map((p) => p.id)).size, 12);
  for (const p of plans) checkPlan(p, text, 'Homero', 'youtube', lib);
  assert.equal(plans[0].clips.length, 2, 'fewest cuts: 30 + 10');
  assert.ok(ms < 2000, `took ${ms}ms`);
  assert.equal(findPlans(text, 'Homero', lib, 'youtube', { limit: 1000 }).length, MAX_LIMIT);
  assert.equal(findPlans(text, 'Homero', lib, 'youtube', { limit: 3 }).length, 3);
  assert.deepEqual(findPlans(text, 'Homero', lib, 'youtube', { limit: 0 }), []);
});

test('non-greedy: longest initial atomic phrase blocks remainder but a shorter path completes', () => {
  const lib = [
    manual('Homero', 'a b', 1, 2, 'x'),  // greedy longest at offset 0, leaves "c" unreachable
    manual('Homero', 'b c', 3, 4, 'y'),  // atomic: only usable as whole "b c"
    seg('h-a', 'Homero', 'a'),
  ];
  const greedy = compileSteps([{ id: 's', character: 'Homero', text: 'a b c' }], lib, 'youtube');
  assert.ok(greedy.missing.length > 0, 'reference greedy compiler fails here');
  const plans = findPlans('a b c', 'Homero', lib, 'youtube');
  assert.equal(plans.length, 1);
  assert.deepEqual(plans[0].clips.map((c) => c.sourceId), ['h-a', lib[1].id]);
  checkPlan(plans[0], 'a b c', 'Homero', 'youtube', lib);
});

test('chooseAlternative: never repeats when alternatives exist; graceful with one or none', () => {
  const lib = [seg('A', 'Bart', 'ay caramba'), seg('B', 'Bart', 'ay caramba'), seg('C', 'Bart', 'ay caramba')];
  const plans = findPlans('ay caramba', 'Bart', lib, 'youtube');
  assert.ok(plans.length >= 3);
  const ids = new Set(plans.map((p) => p.id));
  for (const cur of ids) {
    const hits = new Map();
    for (let k = 0; k < 200; k++) {
      const pick = chooseAlternative(plans, cur, () => (k + 0.5) / 200);
      assert.notEqual(pick.id, cur);
      hits.set(pick.id, (hits.get(pick.id) || 0) + 1);
    }
    assert.equal(hits.size, ids.size - 1, 'every other plan is reachable');
    const counts = [...hits.values()];
    assert.ok(Math.max(...counts) - Math.min(...counts) <= 1, 'uniform over others');
  }
  assert.notEqual(chooseAlternative(plans, plans[0].id, () => 0.9999999).id, plans[0].id);
  assert.notEqual(chooseAlternative(plans, plans[0].id, () => 1).id, plans[0].id, 'random()==1 clamps');
  assert.equal(chooseAlternative([plans[0]], plans[0].id), plans[0]);
  assert.equal(chooseAlternative([plans[0], plans[0]], plans[0].id), plans[0], 'duplicates are one plan');
  assert.equal(chooseAlternative([plans[0]], 'other'), plans[0]);
  assert.equal(chooseAlternative([], 'x'), null);
  assert.equal(chooseAlternative(null, 'x'), null);
});

test('alignment evidence ranks takes before pruning, without increasing cuts', () => {
  const pool = Array.from({length: 8}, (_, i) => seg(`take-${i}`, 'Homero', 'hola mundo'));
  pool[7].words.forEach(w => w.alignmentScore = .95);
  pool[6].words.forEach(w => w.alignmentScore = .6);
  const plans = findPlans('hola mundo', 'Homero', pool, 'youtube');
  assert.equal(plans[0].clips[0].sourceId, 'take-7');
  assert.equal(plans[0].clips.length, 1);
  const parts = [seg('better-hola', 'Homero', 'hola'), seg('better-mundo', 'Homero', 'mundo')];
  parts.forEach(s => s.words.forEach(w => w.alignmentScore = 1));
  assert.equal(findPlans('hola mundo', 'Homero', [pool[0], ...parts], 'youtube')[0].clips.length, 1);
  assert.deepEqual(findPlans('hola mundo', 'Homero', [...pool].reverse(), 'youtube'), plans);
});

test('isolated boundaries win while unknown context and internal gaps do not', () => {
  const make = (id, before, after) => {
    const s = seg(id, 'Homero', 'antes hola mundo después', {t0: 0});
    s.words = [
      {word:'antes', start:0, end:1-before},
      {word:'hola', start:1, end:1.3},
      {word:'mundo', start:1.31, end:1.7},
      {word:'después', start:1.7+after, end:2.3},
    ].map(w => ({...w, alignmentScore:.9}));
    s.start=0;s.end=2.3;return s;
  };
  const tight=make('a-tight', .01, .01), isolated=make('z-isolated', .2, .2);
  const choice = pool => findPlans('hola mundo', 'Homero', pool, 'youtube')[0].clips;
  assert.equal(choice([tight, isolated])[0].sourceId, isolated.id);
  assert.equal(choice([tight, isolated]).length, 1);
  const oneSide=make('b-one-side', .2, 0);
  assert.equal(choice([oneSide, isolated])[0].sourceId, isolated.id);
  const unknown=make('a-unknown', .3, .3);
  delete unknown.words[0].alignmentScore;
  assert.equal(choice([unknown, isolated])[0].sourceId, isolated.id);
  const edge=seg('a-edge', 'Homero', 'hola mundo');
  edge.words.forEach(w => w.alignmentScore=.9);
  assert.equal(choice([edge, isolated])[0].sourceId, isolated.id);
});
