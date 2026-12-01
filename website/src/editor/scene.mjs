// scene.mjs: funciones puras (sin DOM, sin red). Compone una escena con pasos tipados
// (diálogo / pausa / acción) en una sola línea de tiempo con stepId, claves de recorte y tomas elegidas.
import {
  tokenize, normalizeName, normalizeWord, kindOf, timeError, totalDuration, locate, compileSteps, toNum, parseVideoId,
} from './compiler.mjs';
import { findPlans } from './variants.mjs';

import { DEFAULT_BLEND } from '../playback/blend.mjs';
export const STEP_TYPES = ['dialogue', 'pause', 'action'];
export const PAUSE_MIN = 0.1, PAUSE_MAX = 30, PAUSE_DEFAULT = 1;
export const TAKE_LIMIT = 12;
export const DIALOGUE_PADDING = Object.freeze({ before: 0.10, after: 0.12 });
export const STEP_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const enc = encodeURIComponent;
const isNum = (x) => typeof x === 'number' && Number.isFinite(x);

export const validDuration = (d) => isNum(d) && d >= PAUSE_MIN - 1e-9 && d <= PAUSE_MAX + 1e-9;
const okVid = (v) => { try { return parseVideoId(v) === v; } catch { return false; } };

function hash36(s) { let h = 2166136261; for (const ch of String(s)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) >>> 0; } return h.toString(36); }

// ---------- Catálogo visual (etiquetas manuales; nunca inferidas del audio) ----------
export function makeVisual({ label, character, videoId, start, end }) {
  const vid = parseVideoId(videoId);
  const lb = String(label ?? '').trim().replace(/\s+/g, ' ');
  if (!lb) throw new Error('Missing visual clip label.');
  if (lb.length > 120) throw new Error('The label is too long (maximum 120 characters).');
  const ch = String(character ?? '').trim();
  if (ch.length > 80) throw new Error('The character name is too long.');
  const s = toNum(start), e = toNum(end);
  const err = timeError(s, e);
  if (err) throw new Error('Visual clip timestamps: ' + err + '.');
  return {
    id: `vis-${vid}@${s.toFixed(2)}-${e.toFixed(2)}~${hash36(normalizeName(lb))}`, kind: 'youtube', origin: 'visual',
    label: lb, character: ch, videoId: vid, start: s, end: e,
  };
}
export function validVisual(v, kind) {
  if (!v || typeof v !== 'object' || v.kind !== kind || typeof v.id !== 'string' || !v.id) return false;
  if (typeof v.label !== 'string' || !v.label.trim() || timeError(v.start, v.end)) return false;
  if (v.character != null && typeof v.character !== 'string') return false;
  return kind === 'youtube' ? okVid(v.videoId) : v.videoId == null;
}
// Clips visuales DEMO SINTÉTICOS: solo etiquetas y duraciones inventadas. No hay imagen ni audio.
function demoVisual(id, label, character, t0, dur) {
  return { id, kind: 'demo', origin: 'demo', synthetic: true, label, character, videoId: null, start: t0, end: +(t0 + dur).toFixed(2) };
}
export const DEMO_VISUALS = [
  demoVisual('demo-vis-pozo', 'Homero cava un pozo', 'Homero', 200, 3),
  demoVisual('demo-vis-hamaca', 'Homero en la hamaca', 'Homero', 210, 2.5),
  demoVisual('demo-vis-sanguche', 'Homero con un sánguche', 'Homero', 220, 2),
  demoVisual('demo-vis-bart-mira', 'Bart mira a Homero', 'Bart', 230, 1.5),
];

// ---------- Pasos ----------
export function normalizeStep(s = {}) {
  const d = s.duration;
  return {
    id: String(s.id ?? ''),
    type: STEP_TYPES.includes(s.type) ? s.type : 'dialogue',
    character: typeof s.character === 'string' ? s.character : '',
    text: typeof s.text === 'string' ? s.text : '',
    take: typeof s.take === 'string' && s.take ? s.take : null,
    prevTake: typeof s.prevTake === 'string' && s.prevTake ? s.prevTake : null,
    duration: d === undefined || d === null ? PAUSE_DEFAULT : toNum(d),
    visualId: typeof s.visualId === 'string' && s.visualId ? s.visualId : null,
    sound: s.sound === true,
  };
}

// ---------- Tomas ----------
// Mismo formato de id que variants.findPlans: kind|personaje|fuente@desde-hasta|...
export const planIdOf = (clips, kind, character) =>
  `${enc(kindOf(kind))}|${enc(normalizeName(character))}|` + clips.map((c) => `${enc(c.sourceId)}@${c.srcFrom}-${c.srcTo}`).join('|');

function segmentOk(seg) {
  if (!Array.isArray(seg.words) || !seg.words.length) return false;
  let prev = -Infinity;
  for (const w of seg.words) {
    if (!w || typeof w.word !== 'string' || !normalizeWord(w.word)) return false;
    if (!seg.atomic) {
      if (timeError(w.start, w.end) || w.start < prev - 1e-6) return false;
      prev = w.start;
    }
  }
  return seg.atomic ? !timeError(seg.start, seg.end) : true;
}

// Reconstruye una toma exacta a partir de su id. null si una fuente falta, es ambigua o no cubre el texto exacto.
export function resolvePlan(planId, text, character, segments, kind) {
  if (typeof planId !== 'string' || !planId || planId.length > 20000) return null;
  const k = kindOf(kind), key = normalizeName(character), tokens = tokenize(text);
  if (!key || !tokens.length) return null;
  const parts = planId.split('|');
  if (parts.length < 3 || parts[0] !== enc(k) || parts[1] !== enc(key)) return null;
  const byId = new Map();
  for (const s of segments || []) if (s && s.kind === k && typeof s.id === 'string') byId.set(s.id, byId.has(s.id) ? null : s);
  const clips = [];
  let tok = 0;
  for (const part of parts.slice(2)) {
    const m = part.match(/^([^@]+)@(\d+)-(\d+)$/);
    if (!m) return null;
    let id;
    try { id = decodeURIComponent(m[1]); } catch { return null; }
    const seg = byId.get(id);
    if (!seg || normalizeName(seg.character) !== key || !segmentOk(seg)) return null;
    const j = Number(m[2]), to = Number(m[3]), L = to - j;
    if (!(L > 0) || to > seg.words.length) return null;
    if (seg.atomic && (j !== 0 || L !== seg.words.length)) return null;
    const span = seg.words.slice(j, to);
    for (let q = 0; q < L; q++) if (span[q].ruledOut || normalizeWord(span[q].word) !== tokens[tok + q]?.norm) return null;
    clips.push({
      id: `c${clips.length + 1}`, character: seg.character, kind: seg.kind, sourceId: seg.id, sourceLabel: seg.label ?? null,
      videoId: seg.videoId ?? null, text: span.map((w) => w.word).join(' '),
      start: seg.atomic ? seg.start : span[0].start, end: seg.atomic ? seg.end : span.at(-1).end,
      words: seg.atomic ? null : span.map(({ word, start, end }) => ({ word, start, end })),
      atomic: !!seg.atomic, srcFrom: j, srcTo: to, tokenFrom: tok, tokenTo: tok + L,
    });
    tok += L;
  }
  if (tok !== tokens.length) return null;
  return { id: planId, clips, duration: totalDuration(clips) };
}

export function plansFor(text, character, segments, kind, cache, joinPolicy = null) {
  const k = kindOf(kind), key = normalizeName(character), tokens = tokenize(text);
  if (!key || !tokens.length) return [];
  const ck = `${k}\u0000${key}\u0000${tokens.map((t) => t.norm).join(' ')}`;
  if (!joinPolicy && cache?.has(ck)) return cache.get(ck);
  const plans = findPlans(text, character, segments, k, { limit: TAKE_LIMIT, joinPolicy });
  if (cache && !joinPolicy) { if (cache.size > 400) cache.clear(); cache.set(ck, plans); }
  return plans;
}

// ---------- Composición ----------
function trimmed(item, trims, used) {
  const t = trims?.[item.key];
  if (!t || !isNum(t.srcStart) || !isNum(t.srcEnd)) return item;
  if (Math.abs(t.srcStart - item.srcStart) > 1e-6 || Math.abs(t.srcEnd - item.srcEnd) > 1e-6 || timeError(t.start, t.end)) return item;
  used.add(item.key);
  return { ...item, start: t.start, end: t.end, adjusted: true };
}

/**
 * composeScene(steps, { segments, visuals, kind, trims, planCache })
 * Devuelve { kind, steps, clips, missing, errors, playable, duration, usedTrims }.
 * Cada clip tiene type ('dialogue' | 'pause' | 'action'), stepId, step (1-based), key, start/end, srcStart/srcEnd.
 */
export function composeScene(steps, { segments = [], visuals = [], kind = 'demo', trims = {}, planCache = null, joinPolicy = null } = {}) {
  const k = kindOf(kind);
  const pool = (segments || []).filter((s) => s && s.kind === k);
  const segById = new Map(pool.map((s) => [s.id, s]));
  const visAll = (visuals || []).filter((v) => v && v.kind === k);
  const out = { kind: k, steps: [], clips: [], missing: [], errors: [], usedTrims: new Set() };
  let lastVisual = -1; // último clip con imagen (para "Mantener plano")
  (steps || []).forEach((raw, n) => {
    const st = normalizeStep(raw);
    const id = st.id || `step${n}`;
    const r = {
      id, index: n, type: st.type, character: st.character.trim(), text: st.text.trim(), tokens: [], blank: false, clips: [], missing: [], error: null,
      plans: [], planId: null, complete: false, takeSelected: false, takeLost: false, label: '',
    };
    out.steps.push(r);
    const push = (item) => {
      let it = item.type === 'pause' ? item : trimmed(item, trims, out.usedTrims);
      if (it.type === 'dialogue' && it.kind === 'youtube' && !it.adjusted) {
        const source = segById.get(it.sourceId);
        const previous = source?.words[it.srcFrom - 1], next = source?.words[it.srcTo];
        // Only use a known inter-word gap. A missing neighbor is not evidence of silence.
        // A reviewer-fixed boundary is already exactly what should be heard: no padding on that side.
        const before = previous && Number.isFinite(previous.end) && !source.words[it.srcFrom]?.startFixed ? Math.min(DIALOGUE_PADDING.before, Math.max(0, it.srcStart - previous.end) / 2) : 0;
        const after = next && Number.isFinite(next.start) && !source.words[it.srcTo - 1]?.endFixed ? Math.min(DIALOGUE_PADDING.after, Math.max(0, next.start - it.srcEnd) / 2) : 0;
        it = { ...it, start: Math.max(0, it.srcStart - before), end: it.srcEnd + after, padded: before > 0 || after > 0 };
      }
      r.clips.push(out.clips.length); out.clips.push({ ...it, id: `c${out.clips.length + 1}`, stepId: id, step: n + 1, line: n + 1 });
    };
    const fail = (code, msg) => { r.error = code; out.errors.push(`Line ${n + 1}: ${msg}`); };

    if (st.type === 'dialogue') {
      r.tokens = tokenize(st.text);
      r.blank = !r.tokens.length;
      if (r.blank) return;
      if (!normalizeName(st.character)) return fail('no-character', 'missing character.');
      r.plans = plansFor(st.text, st.character, pool, k, planCache, joinPolicy);
      let plan = null;
      if (st.take) {
        plan = r.plans.find((p) => p.id === st.take) || resolvePlan(st.take, st.text, st.character, pool, k);
        // A take whose join was later labeled bad or wrong-voice is lost too: the best allowed take plays instead.
        if (plan && joinPolicy && plan.clips.some((c, i) => i > 0 && !joinPolicy(plan.clips[i - 1], c).allowed)) plan = null;
        if (plan) r.takeSelected = true; else r.takeLost = true;
      }
      let partial = null;
      if (!plan) {
        if (r.plans.length) plan = r.plans[0];
        else {
          const g = compileSteps([{ id, character: st.character, text: st.text }], pool, k);
          if (g.steps[0].error === 'no-material') return fail('no-material', `no clips for "${r.character}" in this library.`);
          if (!g.missing.length) plan = { id: planIdOf(g.clips, k, st.character), clips: g.clips };
          else partial = g;
        }
      }
      const list = plan ? plan.clips : partial.clips;
      const tag = plan ? plan.id : '~partial';
      list.forEach((pc, q) => {
        const seg = segById.get(pc.sourceId);
        push({
          type: 'dialogue', character: pc.character, kind: pc.kind, sourceId: pc.sourceId, sourceLabel: pc.sourceLabel ?? null,
          origin: seg?.origin ?? null, speaker: seg?.speaker ?? null, videoId: pc.videoId ?? null, text: pc.text,
          start: pc.start, end: pc.end, srcStart: pc.start, srcEnd: pc.end, words: pc.words, atomic: !!pc.atomic,
          tokenFrom: pc.tokenFrom, tokenTo: pc.tokenTo, srcFrom: pc.srcFrom, srcTo: pc.srcTo,
          planId: plan ? plan.id : null, key: `${id}|${tag}|${q}`,
        });
        lastVisual = out.clips.length - 1;
      });
      if (plan) { r.planId = plan.id; r.complete = true; }
      else {
        for (const m of partial.missing) {
          const mm = { stepId: id, step: n + 1, line: n + 1, character: r.character, word: m.word, token: m.token };
          r.missing.push(mm); out.missing.push(mm);
        }
      }
      return;
    }

    const vRef = st.visualId ? visAll.find((v) => v.id === st.visualId) : null;
    const vOk = vRef && validVisual(vRef, k);
    if (st.type === 'pause') {
      const dur = st.duration;
      r.label = 'Pause';
      if (!validDuration(dur)) return fail('bad-duration', `pause duration must be between ${PAUSE_MIN} and ${PAUSE_MAX} s.`);
      if (st.visualId && !vRef) return fail('no-visual', 'The selected visual clip is not in the catalog.');
      if (st.visualId && !vOk) return fail('bad-range', 'el clip visual elegido has invalid timestamps.');
      const prev = lastVisual >= 0 ? out.clips[lastVisual] : null;
      const visual = vOk ? {
        id: vRef.id, label: vRef.label, character: vRef.character || '', videoId: vRef.videoId ?? null, synthetic: k === 'demo',
        start: vRef.start, end: Math.min(vRef.end, vRef.start + dur),
      } : null;
      const holdFrom = visual || !prev ? null : prev.type === 'pause'
        ? { index: lastVisual, videoId: prev.visual.videoId, time: prev.visual.end }
        : { index: lastVisual, videoId: prev.videoId, time: prev.end };
      push({
        type: 'pause', kind: k, character: '', text: '', words: null, atomic: true, sound: false, muted: true,
        start: 0, end: dur, srcStart: 0, srcEnd: dur, videoId: visual?.videoId ?? null, visual, holdFrom,
        holdIndex: visual ? -1 : lastVisual, key: `${id}|@pause`,
      });
      if (visual) lastVisual = out.clips.length - 1;
      return;
    }
    // Acción: clip visual elegido explícitamente del catálogo.
    if (!st.visualId) return fail('no-visual', 'Choose a visual clip.');
    if (!vRef) return fail('no-visual', 'The selected visual clip is not in the catalog.');
    if (!vOk) return fail('bad-range', 'el clip visual elegido has invalid timestamps.');
    r.label = vRef.label;
    push({
      type: 'action', kind: k, character: vRef.character || '', text: vRef.label, label: vRef.label, visualId: vRef.id,
      videoId: vRef.videoId ?? null, words: null, atomic: true, sound: st.sound === true, synthetic: k === 'demo',
      start: vRef.start, end: vRef.end, srcStart: vRef.start, srcEnd: vRef.end, key: `${id}|@action|${enc(vRef.id)}`,
    });
    lastVisual = out.clips.length - 1;
  });
  out.joins = [];
  if (joinPolicy) for (let i=1;i<out.clips.length;i++) {
    const left=out.clips[i-1], right=out.clips[i];
    if (left.type !== 'dialogue' || right.type !== 'dialogue' || left.stepId !== right.stepId) continue;
    const original=joinPolicy(left.padded ? {...left,start:left.srcStart,end:left.srcEnd} : left, right.padded ? {...right,start:right.srcStart,end:right.srcEnd} : right);
    const result=original.allowed ? joinPolicy(left,right) : original;
    out.joins.push({left:i-1,right:i,...result});
    // Approved joins play exactly as labeled (null = plain cut); unlabeled joins reuse learned cut memory or default.
    const blend = result.status === 'approved' ? result.blend : (result.blend ?? DEFAULT_BLEND);
    if (blend) out.clips[i].blend = blend;
    if (!result.allowed) out.errors.push(result.status === 'wrong-character'
      ? `Line ${right.line}: “${left.text}” or “${right.text}” was labeled as another voice, and no other take has these words. Try other words.`
      : `Line ${right.line}: audio join is ${result.status}. Choose another take.`);
  }
  out.playable = !out.errors.length && !out.missing.length && out.clips.length > 0;
  out.duration = totalDuration(out.clips);
  return out;
}

// Claves de recorte que ya no pueden aplicarse: paso borrado, toma que ya no cubre el texto actual
// o acción con otro clip. Se conservan los recortes de otras tomas válidas del mismo paso.
export function staleTrimKeys(trims, steps, used, { segments = [], kind = 'demo' } = {}) {
  const k = kindOf(kind);
  const byId = new Map((steps || []).map((s) => [String(s?.id), normalizeStep(s)]));
  const out = [];
  for (const key of Object.keys(trims || {})) {
    if (used?.has(key)) continue;
    const i = key.indexOf('|'), st = i > 0 ? byId.get(key.slice(0, i)) : null;
    if (!st) { out.push(key); continue; }
    const rest = key.slice(i + 1);
    if (rest.startsWith('@action|')) { if (!st.visualId || rest !== `@action|${enc(st.visualId)}`) out.push(key); continue; }
    const j = rest.lastIndexOf('|');
    if (j < 0 || !/^\d+$/.test(rest.slice(j + 1)) || !resolvePlan(rest.slice(0, j), st.text, st.character, segments, k)) out.push(key);
  }
  return out;
}

/** The line to show as a subtitle at scene time t: the whole typed line while any of its words play. */
export function subtitleAt(comp, t) {
  const at = locate(comp?.clips || [], t);
  const clip = at && comp.clips[at.index];
  if (clip?.type !== 'dialogue') return null;
  const step = comp.steps?.find((st) => st.id === clip.stepId);
  return step?.text ? { character: step.character, text: step.text } : null;
}
