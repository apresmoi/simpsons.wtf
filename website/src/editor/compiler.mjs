// Pure composition functions shared by the editor and Node tests.

const stripMarks = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '');
export const normalizeWord = (w) => stripMarks(w).toLowerCase().replace(/[^a-z0-9]+/g, '');
export const normalizeName = (n) => stripMarks(n).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
export const tokenize = (text) =>
  String(text ?? '').split(/\s+/).map((raw) => ({ raw, norm: normalizeWord(raw) })).filter((t) => t.norm);
export const kindOf = (mode) => (mode === 'demo' ? 'demo' : 'youtube');

export const toNum = (v) => (typeof v === 'number' ? v : String(v ?? '').trim() === '' ? NaN : Number(v));
const isTime = (x) => typeof x === 'number' && Number.isFinite(x) && x >= 0;

export function timeError(start, end) {
  if (!isTime(start)) return `invalid start (${start}); must be a finite number >= 0`;
  if (!(typeof end === 'number' && Number.isFinite(end))) return `invalid end (${end}); must be a finite number`;
  if (end <= start) return `end (${end}) must be greater than start (${start})`;
  return null;
}

export function parseVideoId(input) {
  const s = String(input ?? '').trim();
  const ok = (v) => /^[A-Za-z0-9_-]{11}$/.test(v);
  if (ok(s)) return s;
  let u = null;
  try { u = new URL(/^https?:\/\//i.test(s) ? s : 'https://' + s); } catch { u = null; }
  if (u) {
    const h = u.hostname.replace(/^(www\.|m\.|music\.)/, '');
    let c = null;
    if (h === 'youtu.be') c = u.pathname.split('/')[1];
    else if (h === 'youtube.com' || h === 'youtube-nocookie.com') {
      c = u.searchParams.get('v');
      if (!c) { const m = u.pathname.match(/^\/(embed|shorts|live|v)\/([^/?#]+)/); if (m) c = m[2]; }
    }
    if (c && ok(c)) return c;
  }
  throw new Error(`Invalid YouTube ID or URL: "${s}". Use an 11-character ID or a link: youtube.com/watch?v=... or youtu.be/...`);
}

// Fragmento manual: bloque atómico. No se inventan tiempos por palabra; solo se usa la frase completa.
export function manualSegment({ videoId, character, text, start, end }) {
  const vid = parseVideoId(videoId);
  const ch = String(character ?? '').trim();
  if (!normalizeName(ch)) throw new Error('Missing clip character.');
  const words = tokenize(text);
  if (!words.length) throw new Error('Missing clip text.');
  const s = toNum(start), e = toNum(end);
  const err = timeError(s, e);
  if (err) throw new Error('Clip timestamps: ' + err + '.');
  return {
    id: `${vid}@${s.toFixed(2)}-${e.toFixed(2)}`, kind: 'youtube', origin: 'manual', videoId: vid, character: ch,
    label: `Manual ${vid}`, atomic: true, start: s, end: e,
    words: words.map((w) => ({ word: w.raw, norm: w.norm, start: null, end: null })),
  };
}

export function parseJiangLens(raw) {
  let d = raw;
  if (typeof raw === 'string') {
    try { d = JSON.parse(raw); } catch (e) { throw new Error('Invalid JSON: ' + e.message); }
  }
  if (!d || !Array.isArray(d.turns) || !d.turns.length)
    throw new Error('Unrecognized JiangLens format: missing nonempty turns array.');
  return d;
}

export function listSpeakers(raw) {
  const d = parseJiangLens(raw);
  const m = new Map();
  d.turns.forEach((t) => {
    const k = String(t?.speaker ?? '').trim() || '(sin hablante)';
    const e = m.get(k) || { speaker: k, turns: 0, sample: '' };
    e.turns++;
    if (!e.sample && t?.text) e.sample = String(t.text).slice(0, 60);
    m.set(k, e);
  });
  return [...m.values()];
}

// mapping: { SPEAKER_00: 'Homero', ... } válido solo para ESTE video. Vacío = ignorar hablante.
export function importJiangLens(raw, videoId, mapping = {}) {
  const vid = parseVideoId(videoId);
  const d = parseJiangLens(raw);
  const errors = [], segments = [], ignored = new Set();
  d.turns.forEach((t, i) => {
    const sp = String(t?.speaker ?? '').trim();
    const where = `Turn ${i} (${sp || 'sin hablante'})`;
    if (!sp) { errors.push(`${where}: missing speaker.`); return; }
    if (!Array.isArray(t.words) || !t.words.length) {
      errors.push(`${where}: missing timestamped words; timestamps are never fabricated.`); return;
    }
    const words = [];
    let prev = -Infinity;
    t.words.forEach((w, j) => {
      const label = `${where}, word ${j} "${w?.word ?? ''}"`;
      if (typeof w?.word !== 'string') { errors.push(`${label}: missing text.`); return; }
      const err = timeError(w.start, w.end);
      if (err) { errors.push(`${label}: ${err}.`); return; }
      if (w.start < prev - 1e-6) { errors.push(`${label}: timestamps are out of order.`); return; }
      prev = w.start;
      const norm = normalizeWord(w.word);
      if (norm) words.push({ word: w.word.trim(), norm, start: w.start, end: w.end });
    });
    const ch = String(mapping[sp] ?? '').trim();
    if (!ch) { ignored.add(sp); return; }
    if (words.length) segments.push({
      id: `${vid}#t${i}`, kind: 'youtube', origin: 'jianglens', videoId: vid, character: ch, speaker: sp,
      label: `JiangLens ${vid} turn ${i}`, atomic: false, start: words[0].start, end: words.at(-1).end, words,
    });
  });
  if (errors.length) {
    const e = new Error(`Import rejected (${errors.length} error(s)):\n` + errors.slice(0, 10).join('\n') +
      (errors.length > 10 ? `\n... and ${errors.length - 10} more` : ''));
    e.details = errors;
    throw e;
  }
  if (!segments.length) throw new Error('Assign a character to at least one speaker; empty assignments are ignored.');
  return { segments, ignoredSpeakers: [...ignored] };
}

export function parseDialogue(text) {
  const lines = [], errors = [];
  String(text ?? '').split(/\r?\n/).forEach((l, i) => {
    const s = l.trim();
    if (!s || s.startsWith('#')) return;
    const m = s.match(/^([^:]+):(.*)$/);
    if (!m || !normalizeName(m[1])) { errors.push(`Line ${i + 1}: use the format "Character: text".`); return; }
    const tokens = tokenize(m[2]);
    if (!tokens.length) { errors.push(`Line ${i + 1}: no words after "${m[1].trim()}:".`); return; }
    lines.push({ line: i + 1, character: m[1].trim(), tokens });
  });
  if (!lines.length && !errors.length) errors.push('The dialogue is empty.');
  return { lines, errors };
}

// Words labeled as another voice never match; segments without a stored norm get one computed.
const wordNorm = (w) => w.ruledOut ? null : w.norm ?? normalizeWord(w.word);
function bestMatch(tokens, i, cands) {
  let best = null;
  for (const seg of cands) {
    const W = seg.words;
    for (let j = 0; j < W.length; j++) {
      if (seg.atomic && j > 0) break;
      let L = 0;
      while (i + L < tokens.length && j + L < W.length && wordNorm(W[j + L]) === tokens[i + L].norm) L++;
      if (seg.atomic && L !== W.length) L = 0;
      if (L > 0 && (!best || L > best.L)) best = { seg, j, L };
    }
  }
  return best;
}

// Compila el diálogo contra los segmentos de un solo tipo (kind). Nunca mezcla demo con real.
export function compile(dialogue, segments, kind) {
  const { lines, errors } = parseDialogue(dialogue);
  const pool = (segments || []).filter((s) => s.kind === kind);
  const clips = [], missing = [];
  for (const ln of lines) {
    const key = normalizeName(ln.character);
    const cands = pool.filter((s) => normalizeName(s.character) === key);
    if (!cands.length) errors.push(`Line ${ln.line}: no clips for "${ln.character}" in this library (another character is never substituted).`);
    let i = 0;
    while (i < ln.tokens.length) {
      const b = cands.length ? bestMatch(ln.tokens, i, cands) : null;
      if (!b) { missing.push({ line: ln.line, character: ln.character, word: ln.tokens[i].raw }); i++; continue; }
      const span = b.seg.words.slice(b.j, b.j + b.L);
      clips.push({
        id: `c${clips.length + 1}`, line: ln.line, character: b.seg.character, kind: b.seg.kind,
        sourceId: b.seg.id, sourceLabel: b.seg.label, videoId: b.seg.videoId ?? null,
        text: span.map((w) => w.word).join(' '),
        start: b.seg.atomic ? b.seg.start : span[0].start,
        end: b.seg.atomic ? b.seg.end : span.at(-1).end,
        words: b.seg.atomic ? null : span.map(({ word, start, end }) => ({ word, start, end })),
        atomic: !!b.seg.atomic,
      });
      i += b.L;
    }
  }
  return { kind, clips, missing, errors, playable: !errors.length && !missing.length && clips.length > 0, duration: totalDuration(clips) };
}

// Constructor por intervenciones: cada paso tiene id estable, personaje y texto (sin sintaxis "Personaje:").
// Pasos en blanco se ignoran (borrador) y no bloquean el resto. Cada clip conserva su paso de origen.
export function compileSteps(steps, segments, kind) {
  const pool = (segments || []).filter((s) => s.kind === kind);
  const out = { kind, steps: [], clips: [], missing: [], errors: [] };
  (steps || []).forEach((st, n) => {
    const tokens = tokenize(st?.text);
    const character = String(st?.character ?? '').trim();
    const r = { id: String(st?.id ?? `step${n}`), index: n, character, tokens, blank: !tokens.length, clips: [], missing: [], error: null };
    out.steps.push(r);
    if (r.blank) return;
    const key = normalizeName(character);
    if (!key) { r.error = 'no-character'; out.errors.push(`Line ${n + 1}: missing character.`); return; }
    const cands = pool.filter((s) => normalizeName(s.character) === key);
    if (!cands.length) { r.error = 'no-material'; out.errors.push(`Line ${n + 1}: no clips for "${character}" in this library.`); }
    const ord = new Map();
    let i = 0;
    while (i < tokens.length) {
      const b = cands.length ? bestMatch(tokens, i, cands) : null;
      if (!b) {
        const m = { stepId: r.id, step: n + 1, line: n + 1, character, word: tokens[i].raw, token: i };
        r.missing.push(m); out.missing.push(m); i++; continue;
      }
      const span = b.seg.words.slice(b.j, b.j + b.L);
      const base = `${r.id}|${key}|${b.seg.id}|${b.j}-${b.j + b.L}`;
      const k = (ord.get(base) || 0) + 1; ord.set(base, k);
      const start = b.seg.atomic ? b.seg.start : span[0].start, end = b.seg.atomic ? b.seg.end : span.at(-1).end;
      const clip = {
        id: `c${out.clips.length + 1}`, stepId: r.id, step: n + 1, line: n + 1, character: b.seg.character, kind: b.seg.kind,
        sourceId: b.seg.id, sourceLabel: b.seg.label, origin: b.seg.origin ?? null, speaker: b.seg.speaker ?? null,
        videoId: b.seg.videoId ?? null, text: span.map((w) => w.word).join(' '), start, end, srcStart: start, srcEnd: end,
        words: b.seg.atomic ? null : span.map(({ word, start: ws, end: we }) => ({ word, start: ws, end: we })),
        atomic: !!b.seg.atomic, tokenFrom: i, tokenTo: i + b.L, srcFrom: b.j, srcTo: b.j + b.L, key: `${base}#${k}`,
      };
      r.clips.push(out.clips.length); out.clips.push(clip);
      i += b.L;
    }
  });
  out.playable = !out.errors.length && !out.missing.length && out.clips.length > 0;
  out.duration = totalDuration(out.clips);
  return out;
}

// Recortes por clave estable (paso + personaje + fuente + tramo). Solo se aplican si el tramo de origen no cambió.
export function applyTrims(comp, trims = {}) {
  const used = new Set();
  comp.clips = comp.clips.map((c) => {
    const t = trims[c.key];
    if (!t || Math.abs(t.srcStart - c.srcStart) > 1e-6 || Math.abs(t.srcEnd - c.srcEnd) > 1e-6) return c;
    if (timeError(t.start, t.end)) return c;
    used.add(c.key);
    return { ...c, start: t.start, end: t.end, adjusted: true };
  });
  comp.duration = totalDuration(comp.clips);
  return used;
}

export const stepsToDialogue = (steps) =>
  (steps || []).filter((s) => tokenize(s.text).length).map((s) => `${String(s.character).trim()}: ${String(s.text).trim()}`).join('\n');
export function dialogueToSteps(text) {
  const out = [];
  String(text ?? '').split(/\r?\n/).forEach((l) => {
    const m = l.trim().match(/^([^:#][^:]*):(.*)$/);
    if (m && normalizeName(m[1])) out.push({ character: m[1].trim(), text: m[2].trim() });
  });
  return out;
}

export const clipDuration = (c) => Math.max(0, c.end - c.start);
export const totalDuration = (cs) => cs.reduce((a, c) => a + clipDuration(c), 0);
export function clipBase(clips, idx) { let b = 0; for (let i = 0; i < idx; i++) b += clipDuration(clips[i]); return b; }
export function locate(clips, t) {
  let base = 0;
  for (let i = 0; i < clips.length; i++) {
    const d = clipDuration(clips[i]);
    if (t < base + d - 1e-9) return { index: i, offset: Math.max(0, t - base), base };
    base += d;
  }
  return null;
}
export function adjustClip(clip, start, end) {
  const s = toNum(start), e = toNum(end);
  const err = timeError(s, e);
  if (err) throw new Error(err);
  return { ...clip, start: s, end: e, adjusted: true };
}
export function exportComposition(comp, dialogue, exportedAt) {
  return {
    format: 'simpsons-dialogue-composition', version: 1, exportedAt, mode: comp.kind, synthetic: comp.kind === 'demo',
    dialogue, playable: comp.playable, missing: comp.missing, errors: comp.errors,
    clips: comp.clips.map(({ words, ...c }) => ({ ...c, duration: +clipDuration(c).toFixed(3) })),
    duration: +totalDuration(comp.clips).toFixed(3),
    note: comp.kind === 'demo' ? 'Synthetic demo library: invented timings, without video.' : 'Source timestamps; exact YouTube cut precision is not guaranteed.',
  };
}

// Biblioteca DEMO SINTÉTICA: textos y tiempos inventados, sin video ni audio. No es material de Los Simpson.
function demoSeg(id, character, text, t0) {
  const words = tokenize(text).map((t, k) => ({
    word: t.raw, norm: t.norm, start: +(t0 + k * 0.7).toFixed(2), end: +(t0 + k * 0.7 + 0.6).toFixed(2),
  }));
  return { id, kind: 'demo', origin: 'demo', videoId: null, character, label: `DEMO SINTÉTICO ${id}`, atomic: false, start: words[0].start, end: words.at(-1).end, words };
}
export const DEMO_SEGMENTS = [
  demoSeg('demo-homero-1', 'Homero', 'hola a todos los vecinos', 0),
  demoSeg('demo-homero-2', 'Homero', 'el mundo entero huele a rosquillas', 10),
  demoSeg('demo-marge-1', 'Marge', 'hola Homero ya llegaste a casa', 20),
  demoSeg('demo-bart-1', 'Bart', 'no fui yo lo juro', 30),
  demoSeg('demo-lisa-1', 'Lisa', 'el saxofón me hace feliz', 40),
  // Frases sintéticas del guion inicial del constructor. La línea de Homero se arma con dos fuentes separadas.
  demoSeg('demo-bart-2', 'Bart', 'ay caramba', 50),
  demoSeg('demo-homero-3', 'Homero', 'hola Marge', 60),
  demoSeg('demo-homero-4', 'Homero', 'qué estás haciendo', 70),
  // Tomas alternativas SINTÉTICAS (mismo personaje, mismas palabras, otra "fuente" inventada) para demostrar
  // "Tomas" y "Mezclar". Van al final: ante empates el compilador conserva las fuentes anteriores.
  demoSeg('demo-bart-3', 'Bart', 'ay caramba otra vez', 80),
  demoSeg('demo-homero-5', 'Homero', 'hola Marge cómo andás', 90),
  demoSeg('demo-homero-6', 'Homero', 'qué estás haciendo ahí', 100),
];
export const DEMO_STEPS = [
  { character: 'Bart', text: '¡Ay, caramba!' },
  { character: 'Homero', text: 'Hola Marge, ¿qué estás haciendo?' },
  { character: 'Marge', text: 'Hola Homero.' },
];
export const DEMO_DIALOGUE = 'Homero: hola mundo entero\nMarge: ¡Hola, Homero!\nBart: no fui yo\nLisa: me hace feliz el saxofón';
