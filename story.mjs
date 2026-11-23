// story.mjs: historias portables (.simpsons.json). Funciones puras: sin DOM, sin red.
// Una historia comparte la COMPOSICIÓN editable (guion, tomas, recortes, pausas, acciones y solo los
// fragmentos/clips visuales necesarios). No contiene video ni audio.
import { kindOf, normalizeWord, normalizeName, timeError, parseVideoId, tokenize, DEMO_SEGMENTS } from './compiler.mjs';
import { findPlans } from './variants.mjs';
import {
  composeScene, normalizeStep, resolvePlan, validDuration, validVisual, DEMO_VISUALS, STEP_TYPES, STEP_ID_RE,
  PAUSE_MIN, PAUSE_MAX,
} from './scene.mjs';

export const STORY_FORMAT = 'simpsons-story';
export const STORY_VERSION = 1;
export const STORY_EXT = '.simpsons.json';
export const LIMITS = {
  bytes: 2_000_000, steps: 300, segments: 2000, words: 5000, visuals: 500, trims: 3000,
  text: 2000, name: 80, label: 120, title: 120, take: 20000, id: 200,
};

const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const okVid = (v) => { try { return typeof v === 'string' && parseVideoId(v) === v; } catch { return false; } };
const short = (s, n = 40) => { const t = String(s); return t.length > n ? t.slice(0, n) + '...' : t; };
function fail(msg) { const e = new Error(msg); e.code = 'STORY_INVALID'; throw e; }
const byteLength = (s) => (typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(s).length : s.length * 3);

// Atribución de personaje inferida (no revisada por una persona). Se conserva tal cual para no presentarla como verificada.
export const ATTRIBUTION_METHODS = ['dialogue_inference'];
export const ATTRIBUTION_CONFIDENCE = ['high', 'medium'];
const ORIGIN_RE = /^[a-z][a-z0-9_]{0,39}$/;
function checkAttribution(a, at) {
  if (a == null) return null;
  if (!isObj(a) || !ATTRIBUTION_METHODS.includes(a.method) || !ATTRIBUTION_CONFIDENCE.includes(a.confidence) || typeof a.reviewed !== 'boolean')
    fail(`El ${at} tiene una atribución de personaje no válida.`);
  return { method: a.method, confidence: a.confidence, reviewed: a.reviewed };
}
const attrOut = (a) => (isObj(a) && ATTRIBUTION_METHODS.includes(a.method) && ATTRIBUTION_CONFIDENCE.includes(a.confidence) && typeof a.reviewed === 'boolean'
  ? { attribution: { method: a.method, confidence: a.confidence, reviewed: a.reviewed } } : {});
const segOut = (s) => ({
  id: s.id, kind: s.kind, origin: s.origin ?? null, videoId: s.videoId ?? null, character: s.character,
  ...(s.speaker ? { speaker: s.speaker } : {}), label: s.label ?? null, atomic: !!s.atomic, start: s.start, end: s.end,
  words: s.words.map((w) => ({ word: w.word, start: s.atomic ? null : w.start, end: s.atomic ? null : w.end })),
  ...attrOut(s.attribution),
});
const visOut = (v) => ({
  id: v.id, kind: v.kind, origin: v.origin ?? null, label: v.label, character: v.character || '', videoId: v.videoId ?? null,
  start: v.start, end: v.end, ...(v.kind === 'demo' ? { synthetic: true } : {}),
});
// Contenido canónico para comparar fragmentos con el mismo id.
const segSig = (s) => JSON.stringify([s.kind, s.videoId ?? null, normalizeName(s.character), !!s.atomic,
  s.atomic ? [s.start, s.end] : null, s.words.map((w) => [normalizeWord(w.word), s.atomic ? null : w.start, s.atomic ? null : w.end])]);
const visSig = (v) => JSON.stringify([v.kind, v.videoId ?? null, v.label, v.character || '', v.start, v.end]);

/**
 * buildStory: exporta la historia actual. Fija la toma efectiva de cada diálogo completo (aunque sea la
 * propuesta por defecto) para que otro navegador con otra biblioteca reproduzca exactamente lo mismo.
 */
export function buildStory({ mode, steps, segments = [], visuals = [], trims = {}, title = '', exportedAt = null, planCache = null }) {
  const k = kindOf(mode);
  const comp = composeScene(steps, { segments, visuals, kind: k, trims, planCache });
  const outSteps = comp.steps.map((r, i) => {
    const st = normalizeStep(steps[i]);
    if (st.type === 'pause') return { id: r.id, type: 'pause', duration: st.duration, visualId: st.visualId };
    if (st.type === 'action') return { id: r.id, type: 'action', visualId: st.visualId, sound: st.sound };
    return { id: r.id, type: 'dialogue', character: st.character, text: st.text, take: r.complete ? r.planId : null };
  });
  const segIds = new Set(), visIds = new Set();
  for (const c of comp.clips) {
    if (c.type === 'dialogue') segIds.add(c.sourceId);
    else if (c.type === 'action') visIds.add(c.visualId);
    else if (c.visual) visIds.add(c.visual.id);
  }
  const pick = (list, ids) => { const seen = new Set(); return list.filter((x) => x && x.kind === k && ids.has(x.id) && !seen.has(x.id) && seen.add(x.id)); };
  const segs = pick(segments, segIds).map(segOut), vis = pick(visuals, visIds).map(visOut);
  const outTrims = {};
  for (const c of comp.clips) if (c.adjusted) { const t = trims[c.key]; outTrims[c.key] = { start: t.start, end: t.end, srcStart: t.srcStart, srcEnd: t.srcEnd }; }
  return {
    format: STORY_FORMAT, version: STORY_VERSION, mode: k === 'demo' ? 'demo' : 'real', synthetic: k === 'demo',
    title: String(title || '').slice(0, LIMITS.title), exportedAt,
    note: k === 'demo'
      ? 'Historia editable DEMO SINTÉTICA: frases y tiempos inventados, sin video ni audio.'
      : 'Historia editable: guion, tomas, recortes y fragmentos de fuentes reales. No incluye video: se reproduce desde YouTube.',
    videos: [...new Set([...segs, ...vis].map((x) => x.videoId).filter(Boolean))],
    steps: outSteps, segments: segs, visuals: vis, trims: outTrims,
    duration: +comp.duration.toFixed(3), playable: comp.playable,
  };
}

function checkSegment(s, k, n) {
  const at = `fragmento ${n + 1}`;
  if (!isObj(s)) fail(`El ${at} no es válido.`);
  if (typeof s.id !== 'string' || !s.id || s.id.length > LIMITS.id) fail(`El ${at} no tiene un id válido.`);
  if (s.kind !== k) fail(k === 'demo' ? 'Una historia demo no puede incluir fragmentos reales.' : 'Una historia real no puede incluir fragmentos demo.');
  if (k === 'demo') {
    const b = DEMO_SEGMENTS.find((x) => x.id === s.id);
    if (!b || !Array.isArray(s.words) || segSig(b) !== segSig({ ...s, words: s.words.filter(isObj) })) fail(`El fragmento demo "${short(s.id)}" no coincide con la demo.`);
    return b;
  }
  if (!okVid(s.videoId)) fail(`El ${at} tiene un ID de YouTube no válido.`);
  const ch = typeof s.character === 'string' ? s.character.trim() : '';
  if (!normalizeName(ch) || ch.length > LIMITS.name) fail(`El ${at} no tiene personaje.`);
  if (!Array.isArray(s.words) || !s.words.length || s.words.length > LIMITS.words) fail(`El ${at} no tiene palabras válidas.`);
  const atomic = s.atomic === true;
  if (atomic && timeError(s.start, s.end)) fail(`El ${at} tiene tiempos inválidos.`);
  let prev = -Infinity;
  const words = s.words.map((w) => {
    if (!isObj(w) || typeof w.word !== 'string' || !normalizeWord(w.word) || w.word.length > 200) fail(`El ${at} tiene una palabra vacía o inválida.`);
    if (atomic) return { word: w.word.trim(), norm: normalizeWord(w.word), start: null, end: null };
    if (timeError(w.start, w.end) || w.start < prev - 1e-6) fail(`El ${at} tiene tiempos de palabra inválidos.`);
    prev = w.start;
    return { word: w.word.trim(), norm: normalizeWord(w.word), start: w.start, end: w.end, ...(Number.isFinite(w.alignmentScore) && w.alignmentScore >= 0 && w.alignmentScore <= 1 ? { alignmentScore: w.alignmentScore } : {}) };
  });
  const origin = typeof s.origin === 'string' && ORIGIN_RE.test(s.origin) ? s.origin : (atomic ? 'manual' : 'jianglens');
  const attribution = checkAttribution(s.attribution, at);
  return {
    id: s.id, kind: 'youtube', origin, videoId: s.videoId, character: ch,
    ...(typeof s.speaker === 'string' && s.speaker ? { speaker: s.speaker.slice(0, 80) } : {}),
    label: typeof s.label === 'string' ? s.label.slice(0, 200) : `Fragmento ${s.videoId}`, atomic,
    start: atomic ? s.start : words[0].start, end: atomic ? s.end : words.at(-1).end, words,
    ...(attribution ? { attribution } : {}),
  };
}
function checkVisual(v, k, n) {
  const at = `clip visual ${n + 1}`;
  if (!isObj(v)) fail(`El ${at} no es válido.`);
  if (typeof v.id !== 'string' || !v.id || v.id.length > LIMITS.id) fail(`El ${at} no tiene un id válido.`);
  if (v.kind !== k) fail(k === 'demo' ? 'Una historia demo no puede incluir clips reales.' : 'Una historia real no puede incluir clips demo.');
  if (k === 'demo') {
    const b = DEMO_VISUALS.find((x) => x.id === v.id);
    if (!b || visSig(b) !== visSig(v)) fail(`El clip demo "${short(v.id)}" no coincide con la demo.`);
    return b;
  }
  if (!okVid(v.videoId)) fail(`El ${at} tiene un ID de YouTube no válido.`);
  if (timeError(v.start, v.end)) fail(`El ${at} tiene tiempos inválidos.`);
  const label = typeof v.label === 'string' ? v.label.trim() : '';
  if (!label || label.length > LIMITS.label) fail(`El ${at} no tiene etiqueta.`);
  if (v.character != null && (typeof v.character !== 'string' || v.character.length > LIMITS.name)) fail(`El ${at} tiene un personaje inválido.`);
  const out = { id: v.id, kind: 'youtube', origin: 'visual', label, character: (v.character || '').trim(), videoId: v.videoId, start: v.start, end: v.end };
  if (!validVisual(out, 'youtube')) fail(`El ${at} no es válido.`);
  return out;
}

/** parseStory: valida estructura y referencias. Lanza un Error breve; no toca ningún estado. */
export function parseStory(input) {
  let d = input;
  if (typeof input === 'string') {
    if (byteLength(input) > LIMITS.bytes) fail('El archivo es demasiado grande (máximo 2 MB).');
    try { d = JSON.parse(input); } catch { fail('El archivo no es JSON válido.'); }
  }
  if (!isObj(d) || d.format !== STORY_FORMAT) fail('No es un archivo de historia (.simpsons.json).');
  if (d.version !== STORY_VERSION) fail(`Versión de historia no soportada (${short(d.version, 12)}).`);
  if (d.mode !== 'demo' && d.mode !== 'real') fail('Modo de historia no válido.');
  const k = kindOf(d.mode);
  if (!Array.isArray(d.steps) || !d.steps.length) fail('La historia no tiene intervenciones.');
  if (d.steps.length > LIMITS.steps) fail(`Demasiadas intervenciones (máximo ${LIMITS.steps}).`);
  const segsIn = d.segments ?? [], visIn = d.visuals ?? [];
  if (!Array.isArray(segsIn) || segsIn.length > LIMITS.segments) fail('Lista de fragmentos no válida.');
  if (!Array.isArray(visIn) || visIn.length > LIMITS.visuals) fail('Lista de clips visuales no válida.');
  const segments = segsIn.map((s, n) => checkSegment(s, k, n));
  const visuals = visIn.map((v, n) => checkVisual(v, k, n));
  const dup = (list, what) => { const ids = new Set(); for (const x of list) { if (ids.has(x.id)) fail(`${what} repetido: "${short(x.id)}".`); ids.add(x.id); } };
  dup(segments, 'Fragmento'); dup(visuals, 'Clip visual');
  if (d.videos != null && (!Array.isArray(d.videos) || !d.videos.every(okVid))) fail('Lista de videos no válida.');
  const visIds = new Set(visuals.map((v) => v.id));
  const ids = new Set();
  const steps = d.steps.map((s, n) => {
    const at = `Intervención ${n + 1}`;
    if (!isObj(s)) fail(`${at}: no es válida.`);
    if (typeof s.id !== 'string' || !STEP_ID_RE.test(s.id)) fail(`${at}: id no válido.`);
    if (ids.has(s.id)) fail(`${at}: id repetido.`);
    ids.add(s.id);
    if (!STEP_TYPES.includes(s.type)) fail(`${at}: tipo desconocido.`);
    if (s.type === 'pause') {
      if (!validDuration(s.duration)) fail(`${at}: la pausa debe durar entre ${PAUSE_MIN} y ${PAUSE_MAX} s.`);
      if (s.visualId != null && (typeof s.visualId !== 'string' || !visIds.has(s.visualId))) fail(`${at}: clip visual desconocido.`);
      return { id: s.id, type: 'pause', character: '', text: '', take: null, prevTake: null, duration: s.duration, visualId: s.visualId || null, sound: false };
    }
    if (s.type === 'action') {
      if (typeof s.visualId !== 'string' || !visIds.has(s.visualId)) fail(`${at}: clip visual desconocido.`);
      if (s.sound != null && typeof s.sound !== 'boolean') fail(`${at}: "sonido" no válido.`);
      return { id: s.id, type: 'action', character: '', text: '', take: null, prevTake: null, duration: null, visualId: s.visualId, sound: s.sound === true };
    }
    const ch = typeof s.character === 'string' ? s.character.trim() : '';
    if (typeof s.text !== 'string' || s.text.length > LIMITS.text) fail(`${at}: texto no válido.`);
    if (ch.length > LIMITS.name || (!normalizeName(ch) && tokenize(s.text).length)) fail(`${at}: falta el personaje.`);
    if (s.take != null) {
      if (typeof s.take !== 'string' || s.take.length > LIMITS.take) fail(`${at}: toma no válida.`);
      if (!resolvePlan(s.take, s.text, ch, k === 'demo' ? DEMO_SEGMENTS : segments, k)) fail(`${at}: la toma elegida no coincide con sus fragmentos.`);
    }
    return { id: s.id, type: 'dialogue', character: ch, text: s.text, take: s.take || null, prevTake: null, duration: null, visualId: null, sound: false };
  });
  const trims = {};
  if (d.trims != null) {
    if (!isObj(d.trims) || Object.keys(d.trims).length > LIMITS.trims) fail('Recortes no válidos.');
    for (const [key, t] of Object.entries(d.trims)) {
      const cut = key.indexOf('|'), sid = cut > 0 ? key.slice(0, cut) : '';
      if (!ids.has(sid) || key.length > LIMITS.take + 100) fail('Recorte de una intervención desconocida.');
      if (!isObj(t) || timeError(t.start, t.end) || !isNum(t.srcStart) || !isNum(t.srcEnd) || t.srcStart < 0 || t.srcEnd <= t.srcStart)
        fail('Recorte con tiempos inválidos.');
      trims[key] = { start: t.start, end: t.end, srcStart: t.srcStart, srcEnd: t.srcEnd };
    }
  }
  const title = typeof d.title === 'string' ? d.title.trim().slice(0, LIMITS.title) : '';
  return { mode: d.mode, kind: k, title, steps, segments, visuals, trims };
}

/**
 * importStory(input, { library }) -> { mode, title, steps, trims, library|null, added }
 * Puro: no modifica `library`. Para historias reales devuelve una biblioteca NUEVA = existente + lo necesario.
 * Un id existente con otro contenido es un conflicto y rechaza la importación completa.
 */
export function importStory(input, { library = { videos: [], segments: [], visuals: [] } } = {}) {
  const st = parseStory(input);
  const base = { mode: st.mode, title: st.title, steps: st.steps, trims: st.trims };
  if (st.kind === 'demo') return { ...base, library: null, added: { segments: 0, visuals: 0 } };
  const segs = [...(library.segments || [])], vis = [...(library.visuals || [])];
  const segMap = new Map(segs.map((s) => [s.id, s])), visMap = new Map(vis.map((v) => [v.id, v]));
  let addS = 0, addV = 0;
  for (const s of st.segments) {
    const ex = segMap.get(s.id);
    if (ex) { if (!Array.isArray(ex.words) || segSig(ex) !== segSig(s)) fail(`El fragmento "${short(s.id)}" ya existe en tu biblioteca con otro contenido.`); }
    else { segs.push(s); segMap.set(s.id, s); addS++; }
  }
  for (const v of st.visuals) {
    const ex = visMap.get(v.id);
    if (ex) { if (visSig(ex) !== visSig(v)) fail(`El clip visual "${short(v.id)}" ya existe en tu biblioteca con otro contenido.`); }
    else { vis.push(v); visMap.set(v.id, v); addV++; }
  }
  const videos = [...new Set([...(library.videos || []), ...st.segments.map((s) => s.videoId), ...st.visuals.map((v) => v.videoId)])];
  return { ...base, library: { videos, segments: segs, visuals: vis }, added: { segments: addS, visuals: addV } };
}

// ---------- Catálogo agregado (dataset/catalog.json) ----------
// { version: 1, videos: [id], segments: [...], visuals: [...], summary: {...} }. Se valida completo con las mismas
// reglas que los fragmentos y clips de una historia real; cualquier error rechaza el catálogo entero.
export const CATALOG_LIMITS = { bytes: 64_000_000, videos: 5000, segments: 200_000, visuals: 20_000 };
export function parseCatalog(input) {
  try {
    let d = input;
    if (typeof input === 'string') {
      if (input.length > CATALOG_LIMITS.bytes) fail('el catálogo es demasiado grande.');
      try { d = JSON.parse(input); } catch { fail('no es JSON válido.'); }
    }
    if (!isObj(d) || d.version !== 1) fail('versión de catálogo no soportada.');
    if (!Array.isArray(d.videos) || d.videos.length > CATALOG_LIMITS.videos) fail('lista de videos no válida.');
    const videos = [];
    for (const v of d.videos) {
      const id = isObj(v) ? v.videoId : v;
      if (!okVid(id)) fail(`video no válido: "${short(id)}".`);
      if (!videos.includes(id)) videos.push(id);
    }
    const segsIn = d.segments ?? [], visIn = d.visuals ?? [];
    if (!Array.isArray(segsIn) || segsIn.length > CATALOG_LIMITS.segments) fail('lista de fragmentos no válida.');
    if (!Array.isArray(visIn) || visIn.length > CATALOG_LIMITS.visuals) fail('lista de clips visuales no válida.');
    const segments = segsIn.map((s, n) => checkSegment(s, 'youtube', n));
    const visuals = visIn.map((v, n) => checkVisual(v, 'youtube', n));
    const vids = new Set(videos);
    for (const list of [segments, visuals]) {
      const ids = new Set();
      for (const x of list) {
        if (ids.has(x.id)) fail(`id repetido: "${short(x.id)}".`);
        ids.add(x.id);
        if (!vids.has(x.videoId)) fail(`"${short(x.id)}" usa un video que no está en la lista.`);
      }
    }
    return { videos, segments, visuals, summary: catalogSummary({ videos, segments, visuals }) };
  } catch (e) {
    const err = new Error(`Catálogo no válido: ${e.message}`); err.code = 'CATALOG_INVALID'; throw err;
  }
}
/** Resumen calculado (no se confía en `summary` del archivo). */
export function catalogSummary({ videos = [], segments = [], visuals = [] }) {
  const inferred = { high: 0, medium: 0 }, chars = new Set();
  for (const s of segments) {
    chars.add(normalizeName(s.character));
    if (s.attribution && s.attribution.reviewed !== true && inferred[s.attribution.confidence] != null) inferred[s.attribution.confidence]++;
  }
  return { videos: videos.length, segments: segments.length, visuals: visuals.length, characters: chars.size, inferred };
}
/**
 * mergeCatalog(library, catalog, owned) -> { library, owned, stats }. Puro.
 * `owned` = ids que agregó el catálogo antes (se actualizan o se quitan si el catálogo ya no los trae).
 * Lo que no es del catálogo (fragmentos manuales, transcripciones, historias importadas) se conserva:
 * si coincide en contenido toma la atribución del catálogo; si difiere, gana lo del usuario (conflicto).
 */
export function mergeCatalog(library = {}, catalog, owned = {}) {
  const ownS = new Set(owned.segments || []), ownV = new Set(owned.visuals || []), ownVid = new Set(owned.videos || []);
  const catS = new Map(catalog.segments.map((s) => [s.id, s])), catV = new Map(catalog.visuals.map((v) => [v.id, v]));
  const next = { segments: new Set(), visuals: new Set(), videos: new Set() };
  const stats = { added: 0, updated: 0, removed: 0, conflicts: 0 };
  const merge = (list, cat, own, nextOwn, sig, adopt) => {
    const out = [], seen = new Set();
    for (const x of list || []) {
      if (!x || typeof x.id !== 'string') continue;
      const c = cat.get(x.id);
      if (!c) { if (own.has(x.id)) stats.removed++; else out.push(x); continue; }
      if (seen.has(x.id)) continue;
      seen.add(x.id);
      if (own.has(x.id)) { out.push(c); nextOwn.add(x.id); stats.updated++; }
      else if (sig(x) === sig(c)) { out.push(adopt(x, c)); stats.updated++; }
      else { out.push(x); stats.conflicts++; }
    }
    for (const c of cat.values()) if (!seen.has(c.id)) { out.push(c); nextOwn.add(c.id); stats.added++; }
    return out;
  };
  const segments = merge(library.segments, catS, ownS, next.segments,
    (s) => (Array.isArray(s.words) ? segSig(s) : '\u0000'),
    (x, c) => { const { attribution, ...rest } = x; return c.attribution ? { ...rest, attribution: { ...c.attribution } } : rest; });
  const visuals = merge(library.visuals, catV, ownV, next.visuals, visSig, (x) => x);
  const used = new Set([...segments, ...visuals].map((x) => x.videoId));
  const catVids = new Set(catalog.videos), videos = [];
  for (const v of library.videos || []) {
    if (videos.includes(v)) continue;
    if (ownVid.has(v) && !catVids.has(v) && !used.has(v)) continue;
    videos.push(v);
    if (ownVid.has(v) && catVids.has(v)) next.videos.add(v);
  }
  for (const v of catalog.videos) if (!videos.includes(v)) { videos.push(v); next.videos.add(v); }
  const own = { segments: [...next.segments], visuals: [...next.visuals], videos: [...next.videos] };
  return { library: { videos, segments, visuals }, owned: own, stats };
}
/** Biblioteca para guardar en localStorage: sin lo que aporta el catálogo (se vuelve a cargar al iniciar). */
export function libraryForStorage(library, owned = {}) {
  const ownS = new Set(owned.segments || []), ownV = new Set(owned.visuals || []), ownVid = new Set(owned.videos || []);
  const segments = (library.segments || []).filter((s) => !ownS.has(s?.id));
  const visuals = (library.visuals || []).filter((v) => !ownV.has(v?.id));
  const used = new Set([...segments, ...visuals].map((x) => x?.videoId));
  return { videos: (library.videos || []).filter((v) => !ownVid.has(v) || used.has(v)), segments, visuals };
}

// ---------- Historias de ejemplo (DEMO SINTÉTICA) ----------
// Solo usan frases y clips visuales sintéticos de la demo. No contienen tiempos de ninguna fuente real.
const EXAMPLE_DEFS = [
  {
    id: 'demo-caramba', title: '¡Ay, caramba! (DEMO)', summary: 'Bart, Homero y Marge · con toma alternativa y pausa',
    steps: [
      { id: 'ex1-bart', type: 'dialogue', character: 'Bart', text: '¡Ay, caramba!', takeFrom: ['demo-bart-3'] },
      { id: 'ex1-pausa', type: 'pause', duration: 0.8, visualId: null },
      { id: 'ex1-homero', type: 'dialogue', character: 'Homero', text: 'Hola Marge, ¿qué estás haciendo?', takeFrom: ['demo-homero-5', 'demo-homero-4'] },
      { id: 'ex1-marge', type: 'dialogue', character: 'Marge', text: 'Hola Homero.' },
    ],
  },
  {
    id: 'demo-hamaca', title: 'Rosquillas en la hamaca (DEMO)', summary: 'Acción, diálogo y pausa con clip visual sin sonido',
    steps: [
      { id: 'ex2-hamaca', type: 'action', visualId: 'demo-vis-hamaca', sound: false },
      { id: 'ex2-homero', type: 'dialogue', character: 'Homero', text: 'El mundo entero huele a rosquillas.' },
      { id: 'ex2-pausa', type: 'pause', duration: 1.5, visualId: 'demo-vis-sanguche' },
      { id: 'ex2-marge', type: 'dialogue', character: 'Marge', text: 'Hola Homero, ya llegaste a casa.' },
    ],
  },
  {
    id: 'demo-pozo', title: 'No fui yo (DEMO)', summary: 'Homero cava un pozo, Bart se defiende',
    steps: [
      { id: 'ex3-pozo', type: 'action', visualId: 'demo-vis-pozo', sound: false },
      { id: 'ex3-bart', type: 'dialogue', character: 'Bart', text: 'No fui yo, lo juro.' },
      { id: 'ex3-mira', type: 'action', visualId: 'demo-vis-bart-mira', sound: false },
      { id: 'ex3-pausa', type: 'pause', duration: 1, visualId: null },
      { id: 'ex3-lisa', type: 'dialogue', character: 'Lisa', text: 'El saxofón me hace feliz.' },
    ],
  },
];
export const EXAMPLES = EXAMPLE_DEFS.map(({ id, title, summary }) => ({ id, title, summary }));
export function exampleStory(id, exportedAt = null) {
  const def = EXAMPLE_DEFS.find((e) => e.id === id);
  if (!def) return null;
  const steps = def.steps.map(({ takeFrom, ...s }) => {
    if (!takeFrom) return s;
    const plan = findPlans(s.text, s.character, DEMO_SEGMENTS, 'demo', { limit: 50 })
      .find((p) => p.clips.every((c) => takeFrom.includes(c.sourceId)) && takeFrom.every((x) => p.clips.some((c) => c.sourceId === x)));
    return { ...s, take: plan ? plan.id : null };
  });
  return buildStory({ mode: 'demo', steps, segments: DEMO_SEGMENTS, visuals: DEMO_VISUALS, title: def.title, exportedAt });
}
