import { clipToSelection } from './selection.mjs';
import { mountAdvanced } from './advanced.mjs?v=20261123-selection';
import { withBreathingRoom } from './pacing.mjs';
import { attachSuggestions } from './suggestions.mjs';
import { decodeStory, storyURL } from './share.mjs';
import {
  kindOf, parseVideoId, normalizeName,
  tokenize, clipDuration, clipBase, locate, timeError, toNum, dialogueToSteps,
  DEMO_SEGMENTS, DEMO_STEPS, DEMO_DIALOGUE,
} from './compiler.mjs';
import { monitorClip } from './playback.mjs?v=20261123-start-retry';
import { chooseAlternative } from './variants.mjs';
import {
  composeScene, staleTrimKeys, normalizeStep, validVisual, validDuration, DEMO_VISUALS,
  PAUSE_DEFAULT, PAUSE_MIN, PAUSE_MAX, STEP_ID_RE,
} from './scene.mjs';
import {
  buildStory, importStory, parseStory, exampleStory, EXAMPLES, STORY_EXT, parseCatalog, mergeCatalog, libraryForStorage,
} from './story.mjs';

// ---------- Utilidades ----------
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => performance.now();
const clock = (t) => {
  const v = Math.max(0, Number.isFinite(t) ? t : 0), m = Math.floor(v / 60), s = v - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
};
const secs = (t) => `${Number(t).toFixed(2)} s`;
const icon = (name) => `<svg class="ic" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const clone = (x) => JSON.parse(JSON.stringify(x));
const STORE = 'simpsons-builder-v2', STORE_V1 = 'simpsons-pilot-v1';
const BASE_CHARS = ['Homero', 'Marge', 'Bart', 'Lisa'];
const COMPOSE_MS = 200;
const TYPE_LABEL = { dialogue: 'Diálogo', pause: 'Pausa', action: 'Acción' };

let idSeq = 0;
const newId = () => `s${Date.now().toString(36)}${(idSeq++).toString(36)}${Math.random().toString(36).slice(2, 5)}`;
const mkStep = (o = {}) => ({ ...normalizeStep({ ...o, id: o.id || newId() }), prevTake: null });
const withIds = (list) => list.map((s) => mkStep({ character: s.character, text: s.text }));

// ---------- Estado ----------
const S = {
  mode: 'real',
  real: { videos: [], segments: [], visuals: [] },
  steps: { demo: withIds(DEMO_STEPS), real: [] },
  trims: { demo: {}, real: {} },
  titles: { demo: 'Escena 01', real: 'Escena 01' },
  prevStory: null,
  selection: null, comp: null, sel: null, t: 0, playing: false, gen: 0, cuts: [], storage: true, activeClip: -1,
  random: Math.random,
  catalog: null, // { owned, summary, stats } del dataset/catalog.json cargado en esta sesión
};
window.__pilot = S; // para pruebas headless
window.__builder = S;
let auditionRange = null;
const advanced = mountAdvanced({root: $('advancedPanel'), button: $('advancedBtn'), state: () => S,
  setSelection: range => { pause(); S.selection = range; if (range) seek(range.start); },
  seek, stop: () => pause(), isAudition: () => !!auditionRange,
  trim: (c, value) => { S.trims[S.mode][c.key] = value; save(); compose(); },
  reset: c => { delete S.trims[S.mode][c.key]; save(); compose(); },
  audition: index => { pause(); auditionRange = {start: index, end: Math.min(index + 1, S.comp.clips.length - 1)}; S.t = clipBase(S.comp.clips, index); play(); },
});
let planCache = new Map();

const okVid = (v) => { try { return parseVideoId(v) === v; } catch { return false; } };
const cleanSteps = (a) => (Array.isArray(a) ? a : [])
  .filter((s) => s && typeof s === 'object')
  .map((s) => mkStep({ ...s, id: typeof s.id === 'string' && STEP_ID_RE.test(s.id) ? s.id : newId(), prevTake: s.prevTake }))
  .map((s, i, all) => (all.findIndex((x) => x.id === s.id) === i ? s : { ...s, id: newId() }));
const cleanTrims = (o) => {
  const r = {};
  if (o && typeof o === 'object') for (const [k, t] of Object.entries(o))
    if (t && !timeError(t.start, t.end) && Number.isFinite(t.srcStart) && Number.isFinite(t.srcEnd)) r[k] = t;
  return r;
};
function loadLibrary(d) {
  if (Array.isArray(d?.real?.videos)) S.real.videos = d.real.videos.filter(okVid);
  if (Array.isArray(d?.real?.segments))
    S.real.segments = d.real.segments.filter((s) => s && s.kind === 'youtube' && S.real.videos.includes(s.videoId) && Array.isArray(s.words));
  if (Array.isArray(d?.real?.visuals))
    S.real.visuals = d.real.visuals.filter((v) => validVisual(v, 'youtube') && S.real.videos.includes(v.videoId));
}
function load() {
  let raw = null;
  try { raw = localStorage.getItem(STORE); } catch { S.storage = false; return; }
  if (raw) {
    try {
      const d = JSON.parse(raw);
      loadLibrary(d);
      if (Array.isArray(d.steps?.demo)) S.steps.demo = cleanSteps(d.steps.demo);
      if (Array.isArray(d.steps?.real)) S.steps.real = cleanSteps(d.steps.real);
      S.trims.demo = cleanTrims(d.trims?.demo); S.trims.real = cleanTrims(d.trims?.real);
      for (const m of ['demo', 'real']) if (typeof d.titles?.[m] === 'string' && d.titles[m].trim()) S.titles[m] = d.titles[m].slice(0, 120);
      if (d.prevStory && (d.prevStory.mode === 'demo' || d.prevStory.mode === 'real') && Array.isArray(d.prevStory.steps))
        S.prevStory = { mode: d.prevStory.mode, steps: cleanSteps(d.prevStory.steps), trims: cleanTrims(d.prevStory.trims), title: String(d.prevStory.title || '') };
      if (d.mode === 'real' || d.mode === 'demo') S.mode = d.mode;
      return;
    } catch {
      // Copia de seguridad antes de sobrescribir: nunca se borra en silencio una biblioteca real.
      try { localStorage.setItem(`${STORE}-backup-${Date.now()}`, raw); } catch {}
    }
  }
  try {
    const d = JSON.parse(localStorage.getItem(STORE_V1) || 'null');
    if (!d) return;
    loadLibrary(d);
    if (typeof d.dialogue?.real === 'string') S.steps.real = withIds(dialogueToSteps(d.dialogue.real));
    const demo = d.dialogue?.demo;
    if (typeof demo === 'string' && demo.trim() && demo.trim() !== DEMO_DIALOGUE.trim()) {
      const st = dialogueToSteps(demo);
      if (st.length) S.steps.demo = withIds(st);
    }
  } catch {}
}
let saveTimer = 0;
let urlReady = false, urlRevision = 0, urlTimer = 0;
function save() {
  clearTimeout(saveTimer); saveTimer = 0;
  try {
    localStorage.setItem(STORE, JSON.stringify({ v: 3, mode: S.mode, real: libraryForStorage(S.real, S.catalog?.owned), steps: S.steps, trims: S.trims, titles: S.titles, prevStory: S.prevStory }));
    S.storage = true;
  } catch { S.storage = false; }
  scheduleURL();
}
const saveSoon = () => { clearTimeout(saveTimer); saveTimer = setTimeout(save, 400); };
window.addEventListener('pagehide', () => { if (saveTimer) save(); });

const steps = () => S.steps[S.mode];
const segsForMode = () => (S.mode === 'demo' ? DEMO_SEGMENTS : S.real.segments);
const visualsForMode = () => (S.mode === 'demo' ? DEMO_VISUALS : S.real.visuals);
const stepById = (id) => steps().find((s) => s.id === id);
const resultById = (id) => S.comp?.steps.find((r) => r.id === id) || null;
let segCharsMemo = { list: null, names: [] };
function segChars() {
  const list = segsForMode();
  if (segCharsMemo.list !== list) segCharsMemo = { list, names: [...new Set(list.map((s) => s.character))] };
  return segCharsMemo.names;
}
// Atribución de personaje del fragmento de origen (solo catálogo/historias reales). Nunca se presenta como verificada.
let segIndex = { list: null, map: new Map() };
function segAttribution(sourceId) {
  if (segIndex.list !== S.real.segments) segIndex = { list: S.real.segments, map: new Map(S.real.segments.map((s) => [s.id, s])) };
  const a = segIndex.map.get(sourceId)?.attribution;
  return a && a.method === 'dialogue_inference' ? a : null;
}
const CONF_LABEL = { high: 'alta', medium: 'media' };
const attrShort = (a) => `personaje inferido (${CONF_LABEL[a.confidence] || a.confidence})`;
const attrLong = (a) => `Personaje inferido por el diálogo · confianza ${CONF_LABEL[a.confidence] || a.confidence} · ${a.reviewed ? 'marcado como revisado en el catálogo' : 'sin revisar'}`;
function characters() {
  const set = new Map();
  for (const c of [...BASE_CHARS, ...segChars(), ...steps().filter((s) => s.type === 'dialogue').map((s) => s.character)]) {
    const k = normalizeName(c);
    if (k && !set.has(k)) set.set(k, String(c).trim());
  }
  return [...set.values()];
}
const visualName = (v) => (v.kind === 'demo' ? `DEMO · ${v.label}` : `${v.label} · ${v.videoId} ${Number(v.start).toFixed(2)}–${Number(v.end).toFixed(2)} s`);

// ---------- Navegación responsiva ----------
const phoneMQ = window.matchMedia('(max-width: 600px)');
const isPhone = () => phoneMQ.matches;
const previewVisible = () => !(isPhone() && document.body.dataset.view === 'story');
let navOpen = false;
function setView(v) {
  document.body.dataset.view = v;
  if (v === 'story') { closeNav(false); if (S.playing) halt(); }
}
function openNav() {
  if (!isPhone() || navOpen) return;
  navOpen = true; closePop(false); closeTakes(false); closeRowMenu(false); hideTip();
  const tl = $('timeline');
  document.body.classList.add('nav-open');
  tl.setAttribute('role', 'dialog'); tl.setAttribute('aria-modal', 'true');
  $('navBackdrop').hidden = false;
  $('storyDrawerBtn').setAttribute('aria-expanded', 'true');
  $('storyCloseBtn').focus();
}
function closeNav(returnFocus = true) {
  if (!navOpen) return;
  navOpen = false; closePop(false); closeTakes(false); closeRowMenu(false); hideTip();
  const tl = $('timeline');
  document.body.classList.remove('nav-open');
  tl.removeAttribute('role'); tl.removeAttribute('aria-modal');
  $('navBackdrop').hidden = true;
  $('storyDrawerBtn').setAttribute('aria-expanded', 'false');
  if (returnFocus && isPhone()) $('storyDrawerBtn').focus();
}
$('viewVideoBtn').onclick = () => { setView('video'); ($('playBtn').disabled ? $('storyDrawerBtn') : $('playBtn')).focus(); };
$('storyDrawerBtn').onclick = openNav;
$('storyCloseBtn').onclick = () => closeNav();
$('storyPageBtn').onclick = () => { setView('story'); $('viewVideoBtn').focus(); };
$('navBackdrop').onclick = () => closeNav();
const FOCUSABLE = 'button:not([disabled]), select:not([disabled]), textarea, input:not([disabled]):not([type=hidden]), [href], [tabindex]:not([tabindex="-1"])';
const inPop = (el) => !!el?.closest?.('#clipPop, #takePop, #storiesMenu, #rowMenu, #srcTip');
document.addEventListener('keydown', (ev) => {
  if (!navOpen) return;
  if (ev.key === 'Escape' && !ev.defaultPrevented && !inPop(ev.target)) { ev.preventDefault(); closeNav(); return; }
  if (ev.key !== 'Tab' || inPop(document.activeElement)) return;
  const f = [...$('timeline').querySelectorAll(FOCUSABLE)].filter((e) => e.offsetParent !== null);
  if (!f.length) return;
  const i = f.indexOf(document.activeElement);
  if (ev.shiftKey && (i <= 0)) { ev.preventDefault(); f.at(-1).focus(); }
  else if (!ev.shiftKey && (i === -1 || i === f.length - 1)) { ev.preventDefault(); f[0].focus(); }
});
document.addEventListener('focusin', (ev) => {
  if (navOpen && !$('timeline').contains(ev.target) && !inPop(ev.target)) $('storyCloseBtn').focus();
});
phoneMQ.addEventListener('change', () => {
  if (!isPhone()) closeNav(false);
  else if (document.body.dataset.view === 'story' && S.playing) halt();
  closePop(false); closeTakes(false); closeMenu(false); closeRowMenu(false); hideTip();
});

// ---------- Avisos ----------
let noticeTimer = 0;
function notice(msg, level = 'info', ms = level === 'err' ? 0 : 3200) {
  const show = previewVisible() ? $('notice') : $('toast');
  const other = show === $('notice') ? $('toast') : $('notice');
  clearTimeout(noticeTimer);
  other.hidden = true;
  if (!msg) { show.hidden = true; return; }
  show.textContent = msg; show.dataset.level = level; show.hidden = false;
  show.setAttribute('role', level === 'err' ? 'alert' : 'status');
  if (ms) noticeTimer = setTimeout(() => { show.hidden = true; }, ms);
}
function playerMsg(msg) { const el = $('playerMsg'); el.textContent = msg || ''; el.hidden = !msg; }

// ---------- Filas compactas (sin re-render del textarea al teclear) ----------
const cards = new Map();
function hue(s) { let h = 0; for (const ch of normalizeName(s)) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h % 360; }
// Caras originales en SVG local: se distinguen por peinado, color de pelo y accesorios (el nombre siempre está al lado).
const FACES = {
  homero: { hair: '#7c7f86', style: 'receding', skin: '#f1c9a0', shirt: '#e9e6dc', stubble: true },
  marge: { hair: '#2f6f8f', style: 'bun', skin: '#f3d0b0', shirt: '#7fbf8e' },
  bart: { hair: '#9a5b2a', style: 'messy', skin: '#efc29a', shirt: '#e0613f' },
  lisa: { hair: '#e2b33c', style: 'pigtails', skin: '#f4cfac', shirt: '#e2763f' },
  maggie: { hair: '#e2b33c', style: 'tuft', skin: '#f6d6b8', shirt: '#7ea6d8' },
  milhouse: { hair: '#4d3f78', style: 'part', skin: '#f2cdb0', shirt: '#c6534a', glasses: true },
  'abuelo': { hair: '#d9d9d9', style: 'receding', skin: '#ecc7a6', shirt: '#b7a98f', glasses: true },
  'abe': { hair: '#d9d9d9', style: 'receding', skin: '#ecc7a6', shirt: '#b7a98f', glasses: true },
  'burns': { hair: '#bdbdbd', style: 'receding', skin: '#e9cfb4', shirt: '#4b5a6b' },
  'flanders': { hair: '#6a4a2e', style: 'part', skin: '#f0c8a2', shirt: '#5f9b5f', glasses: true, mustache: true },
  'moe': { hair: '#4a4a4a', style: 'messy', skin: '#e3b894', shirt: '#7a7a7a' },
  'apu': { hair: '#1f1f1f', style: 'part', skin: '#b98a63', shirt: '#4f7f6a', mustache: true },
};
function faceSpec(name) {
  const k = normalizeName(name);
  if (FACES[k]) return FACES[k];
  const first = k.split(' ')[0];
  if (FACES[first]) return FACES[first];
  const h = hue(name || '?');
  return { hair: `hsl(${h} 35% 34%)`, style: ['messy', 'part', 'bun', 'pigtails'][h % 4], skin: '#ecc8a4', shirt: `hsl(${(h + 140) % 360} 32% 46%)` };
}
const CAP = 'M7 16.5c0-6.2 4-9.5 9-9.5s9 3.3 9 9.5c-2.3-2.6-5.4-3.8-9-3.8s-6.7 1.2-9 3.8z';
const CHARACTER_FACES = {
  bart: '<path d="M8 23V6l3 2 2-4 3 3 3-3 2 4 3-2v18l-5 4h-6z" fill="#ffd72e"/><path d="M10 31v-5h12v5" fill="#ef633f"/>',
  homero: '<path d="M7 23V14C7 2 25 2 25 14v9l-5 6h-8z" fill="#ffd72e"/><path d="M11 8q-1-6 4-5m1 5q-1-6 4-4" fill="none"/><path d="M8 31l3-5h11l3 5" fill="white"/><ellipse cx="17" cy="23" rx="8" ry="5" fill="#c6a16c"/>',
  marge: '<path d="M8 20V8C5 4 9 1 12 3c1-3 6-3 7 0 5-2 8 2 5 5v13z" fill="#3575b8"/><path d="M9 23v-9q7-4 14 0v9l-5 5h-4z" fill="#ffd72e"/><path d="M8 32l3-6h11l3 6" fill="#7cbd4d"/><path d="M11 27h11" stroke="#ef4b36" stroke-width="3"/>',
  lisa: '<path d="M6 13L2 9l7-1 1-7 5 5 5-5 2 7 7-1-3 7 5 4-7 3 1 7-7-3-5 5-3-7-7 1 3-7z" fill="#ffd72e"/><path d="M9 32l4-7h7l5 7" fill="#eb5c3f"/><path d="M11 26l3 2 3-1 3 1 3-2" fill="none" stroke="white" stroke-width="2"/>',
  milhouse: '<path d="M7 19V9q2-8 10-6 11-2 10 13l-4 6z" fill="#3f71bb"/><path d="M8 23V13q7 1 15-4v15l-6 5-7-3z" fill="#ffd72e"/><path d="M8 32l3-6h11l4 6" fill="#bd90c9"/>',
};
function characterFaceSvg(name) {
  const key = normalizeName(name).split(' ')[0], body = CHARACTER_FACES[key];
  if (!body) return null;
  const eyeY = key === 'marge' ? 18 : 16;
  const glasses = key === 'milhouse' ? `<g fill="none" stroke="#dc483e" stroke-width="1.8"><circle cx="12" cy="${eyeY}" r="4.2"/><circle cx="20" cy="${eyeY}" r="4.2"/><path d="M16 ${eyeY}h.3"/></g>` : '';
  return `<svg viewBox="0 0 32 32" aria-hidden="true" focusable="false"><rect width="32" height="32" fill="#293341"/><g stroke="#353026" stroke-width=".85" stroke-linejoin="round">${body}<g fill="white"><ellipse cx="12" cy="${eyeY}" rx="4" ry="4.5"/><ellipse cx="20" cy="${eyeY}" rx="4" ry="4.5"/></g><g fill="#222" stroke="none"><circle cx="13" cy="${eyeY}" r="1.1"/><circle cx="21" cy="${eyeY}" r="1.1"/></g><path d="M16 ${eyeY+2}q6-1 5 3h-5" fill="#ffd72e"/><path d="M12 24q5 3 10-1" fill="none"/>${glasses}</g></svg>`;
}
function faceSvg(name) {
  const character = characterFaceSvg(name); if (character) return character;
  const f = faceSpec(name), hair = f.hair;
  const back = f.style === 'pigtails' ? `<circle cx="6.3" cy="16.5" r="3.2" fill="${hair}"/><circle cx="25.7" cy="16.5" r="3.2" fill="${hair}"/>` : '';
  let top = '';
  if (f.style === 'bun') top = `<ellipse cx="16" cy="6.2" rx="4.6" ry="4" fill="${hair}"/><path d="${CAP}" fill="${hair}"/>`;
  else if (f.style === 'messy') top = `<path d="M7 16.5c-.4-6.6 3.6-10 9-10s9.6 3.4 9 10l-2.2-3.4-2 2-2-3-2.4 2.4-2-3-2.3 2.6-2-2.6z" fill="${hair}"/>`;
  else if (f.style === 'part') top = `<path d="M7 17c0-6.4 4-10 9-10s9 3.4 9 9.6c-1.4-3-3.6-5-7-5.2-3.6.6-7.8 2.6-11 5.6z" fill="${hair}"/>`;
  else if (f.style === 'receding') top = `<path d="M7.4 19.5c-.4-3.4.2-5.6 1.6-7v7zM24.6 19.5c.4-3.4-.2-5.6-1.6-7v7z" fill="${hair}"/>`;
  else if (f.style === 'tuft') top = `<path d="M14.5 8.5c.5-2 1.5-3 3-3.2-.8 1-1 2-.6 3.2z" fill="${hair}"/>`;
  else if (f.style === 'pigtails') top = `<path d="${CAP}" fill="${hair}"/>`;
  const stubble = f.stubble ? '<path d="M9.6 21.2c1.2 4.4 3.8 6.4 6.4 6.4s5.2-2 6.4-6.4c-1.8 1.6-4 2.4-6.4 2.4s-4.6-.8-6.4-2.4z" fill="rgba(90,80,70,.32)"/>' : '';
  const glasses = f.glasses ? '<g fill="none" stroke="#2b2d31" stroke-width="1"><circle cx="12.8" cy="17.4" r="2.5"/><circle cx="19.2" cy="17.4" r="2.5"/><path d="M15.3 17.4h1.4"/></g>' : '';
  const stache = f.mustache ? `<path d="M12.8 21.4c1.2-.9 2.3-.9 3.2 0 .9-.9 2-.9 3.2 0-1 .9-2.2 1.2-3.2.5-1 .7-2.2.4-3.2-.5z" fill="${hair}"/>` : '';
  return `<svg viewBox="0 0 32 32" aria-hidden="true" focusable="false"><rect width="32" height="32" fill="#2a2d33"/>
    <path d="M5 33c.8-4.6 5-7 11-7s10.2 2.4 11 7z" fill="${f.shirt}"/>${back}
    <ellipse cx="16" cy="18" rx="9" ry="9.8" fill="${f.skin}"/>${stubble}${top}
    <circle cx="12.8" cy="17.4" r="1.15" fill="#2b2d31"/><circle cx="19.2" cy="17.4" r="1.15" fill="#2b2d31"/>${glasses}
    ${stache || '<path d="M13.4 22.2c1.7 1.4 3.5 1.4 5.2 0" fill="none" stroke="#7a4a3a" stroke-width="1.1" stroke-linecap="round"/>'}</svg>`;
}
const PAUSE_SVG = '<svg viewBox="0 0 32 32" aria-hidden="true" focusable="false"><rect width="32" height="32" fill="#22303f"/><rect x="11" y="10" width="3.4" height="12" rx="1" fill="#b9c3d6"/><rect x="17.6" y="10" width="3.4" height="12" rx="1" fill="#b9c3d6"/></svg>';
const ACTION_SVG = '<svg viewBox="0 0 32 32" aria-hidden="true" focusable="false"><rect width="32" height="32" fill="#3a3524"/><rect x="8" y="11" width="16" height="11" rx="2" fill="none" stroke="#d9d2b4" stroke-width="1.6"/><path d="M14 13.8v5.4l4.4-2.7z" fill="#d9d2b4"/></svg>';
const GRIP_SVG = '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><g fill="currentColor"><circle cx="9" cy="6" r="1.5"/><circle cx="15" cy="6" r="1.5"/><circle cx="9" cy="12" r="1.5"/><circle cx="15" cy="12" r="1.5"/><circle cx="9" cy="18" r="1.5"/><circle cx="15" cy="18" r="1.5"/></g></svg>';
const MORE_SVG = '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><g fill="currentColor"><circle cx="5.5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="18.5" cy="12" r="1.7"/></g></svg>';
function paintAvatar(el, st) {
  let key;
  if (st.type === 'pause') key = 'p';
  else if (st.type === 'action') key = 'a';
  else key = `d|${normalizeName(st.character)}`;
  el.dataset.kind = st.type === 'dialogue' ? '' : st.type;
  if (el.dataset.face !== key) { el.dataset.face = key; el.innerHTML = key === 'p' ? PAUSE_SVG : key === 'a' ? ACTION_SVG : faceSvg(st.character); }
}
function fillSelect(sel, current) {
  const list = characters();
  if (current && !list.some((c) => normalizeName(c) === normalizeName(current))) list.push(current);
  const sig = list.join('\u0001');
  if (sel.dataset.sig !== sig) {
    sel.innerHTML = list.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
    sel.dataset.sig = sig;
  }
  const match = list.find((c) => normalizeName(c) === normalizeName(current));
  if (match !== undefined) sel.value = match;
}
function fillVisualSelect(sel, current, first) {
  const list = visualsForMode();
  const opts = [`<option value="">${esc(first)}</option>`, ...list.map((v) => `<option value="${esc(v.id)}">${esc(visualName(v))}</option>`)];
  if (current && !list.some((v) => v.id === current)) opts.push(`<option value="${esc(current)}">(clip no disponible)</option>`);
  const sig = opts.join('');
  if (sel.dataset.sig !== sig) { sel.innerHTML = sig; sel.dataset.sig = sig; }
  sel.value = current || '';
}
function autoGrow(ta) { if (ta.offsetParent === null) return; ta.style.height = '0px'; ta.style.height = ta.scrollHeight + 2 + 'px'; }
function syncCard(c, st) {
  c.li.dataset.type = st.type;
  const dlg = st.type === 'dialogue';
  c.select.hidden = !dlg; c.fDialogue.hidden = !dlg;
  c.fPause.hidden = st.type !== 'pause'; c.fAction.hidden = st.type !== 'action';
  c.kindLabel.hidden = dlg;
  c.kindLabel.textContent = st.type === 'pause' ? 'Pausa' : 'Acción';
  if (dlg) {
    fillSelect(c.select, st.character);
    if (document.activeElement !== c.ta && c.ta.value !== st.text) c.ta.value = st.text;
  }
  if (st.type === 'pause') {
    if (document.activeElement !== c.dur) c.dur.value = Number.isFinite(st.duration) ? String(st.duration) : '';
    fillVisualSelect(c.pauseVis, st.visualId, 'Mantener plano');
  }
  if (st.type === 'action') {
    fillVisualSelect(c.actionVis, st.visualId, 'Elegí un clip visual…');
    c.sound.checked = st.sound === true;
    c.actionEmpty.hidden = !!visualsForMode().length;
  }
  paintAvatar(c.avatar, st);
}
function makeCard(step) {
  const li = document.createElement('li');
  li.className = 'step'; li.dataset.id = step.id;
  const nid = `n-${step.id}`;
  li.innerHTML = `
    <button type="button" class="grip" data-act="grip">${GRIP_SVG}</button>
    <span class="avatar" aria-hidden="true"></span>
    <select class="step-char"></select>
    <span class="step-kind" hidden></span>
    <div class="f-dialogue">
      <div class="step-view" aria-hidden="true"></div>
      <textarea class="step-text" rows="1" spellcheck="true" placeholder="Escribí lo que dice…" aria-describedby="${nid}"></textarea>
    </div>
    <div class="f-pause step-fields" hidden>
      <label class="mini"><input class="pause-dur" type="number" min="${PAUSE_MIN}" max="${PAUSE_MAX}" step="0.1" inputmode="decimal"><span>s</span></label>
      <select class="pause-vis"></select>
    </div>
    <div class="f-action step-fields" hidden>
      <select class="action-vis"></select>
      <label class="mini check"><input type="checkbox" class="action-sound"> Sonido</label>
      <span class="action-empty" hidden>No hay escenas disponibles.</span>
    </div>
    <span class="step-sum" hidden></span>
    <button type="button" class="icon-btn row-btn" data-act="remove">${icon('trash')}</button>
    <button type="button" class="icon-btn row-btn" data-act="more" aria-haspopup="menu" aria-expanded="false">${MORE_SVG}</button>
    <p class="step-note" id="${nid}" hidden></p>`;
  const q = (s) => li.querySelector(s);
  const c = {
    li, grip: q('.grip'), avatar: q('.avatar'), select: q('.step-char'), kindLabel: q('.step-kind'),
    fDialogue: q('.f-dialogue'), fPause: q('.f-pause'), fAction: q('.f-action'), ta: q('.step-text'), view: q('.step-view'),
    dur: q('.pause-dur'), pauseVis: q('.pause-vis'), actionVis: q('.action-vis'), sound: q('.action-sound'), actionEmpty: q('.action-empty'),
    sum: q('.step-sum'), note: q('p.step-note'), remove: q('[data-act=remove]'), more: q('[data-act=more]'),
  };
  attachSuggestions(c.ta, () => ({ segments: segsForMode(), character: stepById(step.id)?.character || step.character }));
  c.ta.value = step.text;
  syncCard(c, step);
  const st = () => stepById(step.id);
  c.ta.addEventListener('input', () => {
    const s = st(); if (!s) return;
    halt(); // nunca seguir el audio viejo mientras se espera la recomposición
    s.text = c.ta.value; s.take = null; s.prevTake = null;
    autoGrow(c.ta); saveSoon(); scheduleCompose();
  });
  c.ta.addEventListener('focus', () => { hideTip(); c.li.classList.add('is-editing'); autoGrow(c.ta); });
  c.ta.addEventListener('blur', () => {
    c.li.classList.remove('is-editing');
    flushCompose(); // la vista con fuentes refleja el texto final
    const r = resultById(step.id); if (r) renderView(c, r);
  });
  c.ta.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && !ev.defaultPrevented) { ev.preventDefault(); c.ta.blur(); c.more.focus(); } });
  bindView(c, step.id);
  c.select.addEventListener('change', () => {
    const s = st(); if (!s) return;
    halt(); s.character = c.select.value; s.take = null; s.prevTake = null;
    paintAvatar(c.avatar, s); save(); compose();
  });
  c.dur.addEventListener('input', () => {
    const s = st(); if (!s) return;
    halt(); s.duration = toNum(c.dur.value); saveSoon(); scheduleCompose();
  });
  c.pauseVis.addEventListener('change', () => { const s = st(); if (!s) return; halt(); s.visualId = c.pauseVis.value || null; save(); compose(); });
  c.actionVis.addEventListener('change', () => { const s = st(); if (!s) return; halt(); s.visualId = c.actionVis.value || null; syncCard(c, s); save(); compose(); });
  c.sound.addEventListener('change', () => { const s = st(); if (!s) return; halt(); s.sound = c.sound.checked; save(); compose(); });
  c.grip.addEventListener('pointerdown', (ev) => startDrag(ev, c));
  c.grip.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') { ev.preventDefault(); moveStep(step.id, ev.key === 'ArrowUp' ? -1 : 1, 'grip'); }
  });
  cards.set(step.id, c);
  return c;
}
function setType(id, type) {
  const s = stepById(id), c = cards.get(id); if (!s || !c || s.type === type) return;
  halt(); closePop(false); closeTakes(false);
  s.type = type;
  if (s.type === 'dialogue' && !normalizeName(s.character)) s.character = defaultCharacter();
  if (s.type === 'pause' && !validDuration(s.duration)) s.duration = PAUSE_DEFAULT;
  syncCard(c, s); save(); compose();
  (type === 'dialogue' ? c.ta : type === 'pause' ? c.dur : c.actionVis).focus();
  if (type === 'dialogue') requestAnimationFrame(() => autoGrow(c.ta));
}
function renderSteps() {
  const list = steps(), ol = $('steps');
  const keep = new Set(list.map((s) => s.id));
  for (const [id, c] of cards) if (!keep.has(id)) { c.li.remove(); cards.delete(id); }
  list.forEach((st, i) => {
    const c = cards.get(st.id) || makeCard(st);
    if (ol.children[i] !== c.li) ol.insertBefore(c.li, ol.children[i] || null);
    const n = i + 1;
    c.li.setAttribute('aria-label', `Intervención ${n}`);
    c.grip.setAttribute('aria-label', `Mover intervención ${n}. Arrastrá o usá flechas arriba y abajo`);
    c.grip.title = 'Arrastrar para reordenar';
    c.select.setAttribute('aria-label', `Personaje de la intervención ${n}`);
    c.ta.setAttribute('aria-label', `Texto de la intervención ${n}`);
    c.dur.setAttribute('aria-label', `Duración de la pausa ${n} en segundos`);
    c.pauseVis.setAttribute('aria-label', `Imagen durante la pausa ${n}`);
    c.actionVis.setAttribute('aria-label', `Clip visual de la acción ${n}`);
    c.sound.setAttribute('aria-label', `Acción ${n} con sonido`);
    c.remove.setAttribute('aria-label', `Quitar intervención ${n}`);
    c.remove.title = 'Quitar';
    c.more.setAttribute('aria-label', `Más opciones de la intervención ${n}`);
    c.more.title = 'Más opciones';
    syncCard(c, st);
    c.li.classList.toggle('is-selected', st.id === S.sel);
  });
  $('stepsEmpty').hidden = list.length > 0;
  requestAnimationFrame(() => { for (const c of cards.values()) autoGrow(c.ta); });
}
const cleanWord = (raw) => raw.replace(/^[¡¿"'(]+|[.,;:!?"')]+$/g, '') || raw;
// Posición de cada token en el texto, con la misma regla que tokenize().
function tokenOffsets(text) {
  const out = [];
  for (const m of String(text).matchAll(/\S+/g)) if (tokenize(m[0]).length) out.push({ raw: m[0], from: m.index, to: m.index + m[0].length });
  return out;
}
const piece = (text, from, to, cls = '', attrs = '') => (to > from ? `<span${cls ? ` class="${cls}"` : ''} data-o="${from}"${attrs}>${esc(text.slice(from, to))}</span>` : '');
function renderView(c, r) {
  const st = stepById(r.id);
  const text = st?.text ?? '';
  if (!text.trim()) { c.view.innerHTML = '<span class="ph" data-o="0">Escribí lo que dice…</span>'; return; }
  const offs = tokenOffsets(text);
  const comp = S.comp;
  // Solo se marcan fuentes si la composición corresponde exactamente a este texto.
  const aligned = offs.length === r.tokens.length && offs.every((o, i) => o.raw === r.tokens[i].raw);
  if (!aligned || r.error) { c.view.innerHTML = piece(text, 0, text.length); return; }
  const byTok = new Map(r.clips.map((ci) => [comp.clips[ci].tokenFrom, ci]));
  let html = '', pos = 0, ti = 0;
  while (ti < offs.length) {
    const ci = byTok.get(ti);
    if (ci !== undefined) {
      const cl = comp.clips[ci], first = offs[cl.tokenFrom], last = offs[cl.tokenTo - 1];
      html += piece(text, pos, first.from);
      let inner = '', p = first.from;
      for (let k = cl.tokenFrom; k < cl.tokenTo; k++) {
        inner += piece(text, p, offs[k].from) + piece(text, offs[k].from, offs[k].to, 'w', ` data-w="${k - cl.tokenFrom}"`);
        p = offs[k].to;
      }
      const inf = cl.kind === 'youtube' && segAttribution(cl.sourceId);
      html += `<span class="src${cl.adjusted ? ' trimmed' : ''}${inf ? ' inferred' : ''}" data-clip="${ci}">${inner}</span>`;
      pos = last.to; ti = cl.tokenTo;
    } else {
      const o = offs[ti];
      html += piece(text, pos, o.from) + piece(text, o.from, o.to, 'miss', ` data-tok="${ti}"`);
      pos = o.to; ti++;
    }
  }
  html += piece(text, pos, text.length);
  c.view.innerHTML = html;
}
function renderCardStates() {
  const comp = S.comp;
  for (const r of comp.steps) {
    const c = cards.get(r.id); if (!c) continue;
    if (r.type === 'dialogue') { renderView(c, r); c.sum.hidden = true; c.sum.removeAttribute('data-clip'); }
    else {
      const ci = r.clips[0], cl = ci === undefined ? null : comp.clips[ci];
      let label = '';
      if (cl?.type === 'pause') label = cl.visual ? `${cl.visual.synthetic ? 'DEMO · ' : ''}${cl.visual.label} sin sonido` : cl.holdFrom || cl.holdIndex >= 0 ? 'mantener plano' : 'sin plano previo';
      else if (cl?.type === 'action') label = `${clipDuration(cl).toFixed(1)} s${cl.adjusted ? ' · recortado' : ''}`;
      c.sum.textContent = label; c.sum.hidden = !label;
      if (cl) c.sum.dataset.clip = String(ci); else c.sum.removeAttribute('data-clip');
    }
    let note = '', level = 'err';
    if (r.error === 'no-material') note = S.mode === 'demo'
      ? `La demo no tiene frases de ${r.character}.` : `No hay fragmentos de ${r.character}. Probá con otro personaje.`;
    else if (r.error === 'no-character') note = 'Elegí un personaje.';
    else if (r.error === 'bad-duration') note = `La pausa debe durar entre ${PAUSE_MIN} y ${PAUSE_MAX} s.`;
    else if (r.error === 'no-visual') note = r.type === 'action' && !visualsForMode().length ? 'No hay escenas disponibles.'
      : stepById(r.id)?.visualId ? 'El clip visual elegido no está en el catálogo.' : 'Elegí un clip visual.';
    else if (r.error === 'bad-range') note = 'El clip visual tiene tiempos inválidos.';
    else if (r.missing.length) {
      const n = r.missing.length;
      note = `${n === 1 ? 'Falta 1 palabra' : `Faltan ${n} palabras`} (subrayado rojo) en el material de ${r.character}.`;
    } else if (r.takeLost) { note = 'La toma elegida ya no está disponible; se usa otra propuesta.'; level = 'info'; }
    c.note.textContent = note; c.note.hidden = !note; c.note.dataset.level = level;
    c.li.classList.toggle('has-missing', !!note && level === 'err');
    c.li.classList.toggle('is-blank', r.blank);
  }
  S.activeClip = -1;
  highlight();
}

// ---------- Fuentes en el texto: tooltip ----------
const videoTitle = (id) => CANDIDATES.find((c) => c.id === id)?.title || '';
const tip = document.createElement('div');
tip.id = 'srcTip'; tip.className = 'src-tip'; tip.setAttribute('role', 'tooltip'); tip.hidden = true;
document.body.append(tip);
let tipState = null, tipTimer = 0; // { id, el, kind: 'clip'|'miss', ci|tok }
function tipHtml(st) {
  const r = resultById(st.id);
  if (st.kind === 'miss') {
    const tok = r?.tokens[st.tok];
    return `<p class="tip-title">“${esc(tok?.raw || '')}” · sin material</p>
      <p class="tip-line">No hay un fragmento de ${esc(r?.character || '')} con esta palabra${S.mode === 'real' ? ' en la biblioteca' : ' en la demo'}.</p>
      <div class="tip-acts"><button type="button" class="btn small" data-tip="edit">Editar palabra</button></div>`;
  }
  const c = S.comp.clips[st.ci];
  let where;
  if (c.kind === 'demo') where = `<p class="tip-line">Demo sintética · sin video ni audio</p><p class="tip-line tip-dim">Fuente ${esc(c.sourceId)}</p>`;
  else {
    const title = videoTitle(c.videoId);
    const org = c.origin === 'manual' ? 'Fragmento manual' : c.origin === 'curated' ? 'Fragmento curado' : `Transcripción${c.speaker ? ` · hablante ${esc(c.speaker)}` : ''}`;
    const a = segAttribution(c.sourceId);
    where = `<p class="tip-line">${title ? `${esc(title)} · ` : ''}video <span class="tip-mono">${esc(c.videoId)}</span></p><p class="tip-line tip-dim">${org}</p>`
      + (a ? `<p class="tip-line tip-inferred">${esc(attrLong(a))}</p>` : '');
  }
  const times = `<p class="tip-line">Fuente ${c.srcStart.toFixed(2)}–${c.srcEnd.toFixed(2)} s${c.adjusted || c.padded ? ` · reproducción ${c.start.toFixed(2)}–${c.end.toFixed(2)} s` : ''}</p>`;
  return `<p class="tip-title">“${esc(c.text)}”</p>${where}${times}
    <div class="tip-acts"><button type="button" class="btn small" data-tip="trim">Ajustar recorte</button><button type="button" class="btn ghost small" data-tip="edit">Editar texto</button></div>`;
}
function showTip(id, el) {
  if (!el?.isConnected || !S.comp) return;
  const kind = el.classList.contains('miss') ? 'miss' : 'clip';
  const st = { id, el, kind, ci: Number(el.dataset.clip), tok: Number(el.dataset.tok) };
  if (kind === 'clip' && !S.comp.clips[st.ci]) return;
  clearTimeout(tipTimer);
  tipState = st;
  tip.innerHTML = tipHtml(st);
  tip.hidden = false;
  place(tip, el);
}
function hideTip() { clearTimeout(tipTimer); tipState = null; tip.hidden = true; }
const hideTipSoon = () => { clearTimeout(tipTimer); tipTimer = setTimeout(hideTip, 220); };
tip.addEventListener('pointerenter', () => clearTimeout(tipTimer));
tip.addEventListener('pointerleave', (ev) => { if (ev.pointerType === 'mouse') hideTipSoon(); });
tip.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') { const s = tipState; hideTip(); cards.get(s?.id)?.more.focus(); } });
tip.addEventListener('click', (ev) => {
  const a = ev.target.closest('[data-tip]')?.dataset.tip, s = tipState;
  if (!a || !s) return;
  hideTip();
  const c = cards.get(s.id); if (!c) return;
  if (a === 'trim') return openClipTrim(s.id, s.ci, s.el, c.more);
  // editar: caret en la palabra (o la palabra seleccionada si falta)
  const offs = tokenOffsets(c.ta.value);
  const r = resultById(s.id);
  const o = s.kind === 'miss' ? offs[s.tok] : offs[S.comp.clips[s.ci]?.tokenFrom ?? -1];
  c.ta.focus();
  if (o && r) c.ta.setSelectionRange(o.from, s.kind === 'miss' ? o.to : o.from);
});
function openClipTrim(id, ci, anchor, ret) {
  const cl = S.comp.clips[ci]; if (!cl) return;
  select(id, { seekTo: false });
  seek(clipBase(S.comp.clips, ci));
  openPop(ci, anchor?.isConnected ? anchor : ret, ret);
}
function caretOffset(ev) {
  let node = null, off = 0;
  if (document.caretPositionFromPoint) { const p = document.caretPositionFromPoint(ev.clientX, ev.clientY); if (p) { node = p.offsetNode; off = p.offset; } }
  else if (document.caretRangeFromPoint) { const r = document.caretRangeFromPoint(ev.clientX, ev.clientY); if (r) { node = r.startContainer; off = r.startOffset; } }
  const host = (node?.nodeType === 3 ? node.parentElement : node)?.closest?.('[data-o]');
  if (!host || host.classList.contains('ph')) return null;
  return Number(host.dataset.o) + (node.nodeType === 3 ? off : 0);
}
function bindView(c, id) {
  const spanAt = (t) => t.closest?.('.src[data-clip], .miss');
  c.view.addEventListener('pointerover', (ev) => {
    if (ev.pointerType !== 'mouse') return;
    const sp = spanAt(ev.target); if (!sp) return;
    clearTimeout(tipTimer);
    if (tipState?.el === sp) return;
    tipTimer = setTimeout(() => showTip(id, sp), 260);
  });
  c.view.addEventListener('pointerout', (ev) => {
    if (ev.pointerType !== 'mouse') return;
    const sp = spanAt(ev.target);
    if (sp && !sp.contains(ev.relatedTarget)) hideTipSoon();
  });
  let downAt = null;
  c.view.addEventListener('pointerdown', (ev) => { downAt = { x: ev.clientX, y: ev.clientY, type: ev.pointerType }; if (ev.pointerType === 'mouse') ev.preventDefault(); });
  c.view.addEventListener('click', (ev) => {
    const sp = spanAt(ev.target), touch = downAt?.type && downAt.type !== 'mouse';
    // Tacto: el primer toque en una palabra con fuente muestra la fuente; el segundo edita.
    if (touch && sp && tipState?.el !== sp) { ev.preventDefault(); select(id, { seekTo: false }); showTip(id, sp); return; }
    const off = caretOffset(ev);
    hideTip();
    c.ta.focus({ preventScroll: true });
    const len = c.ta.value.length;
    let a = off ?? len, b = a;
    if (sp?.classList.contains('miss')) { a = Number(sp.dataset.o); b = a + sp.textContent.length; }
    c.ta.setSelectionRange(Math.min(a, len), Math.min(b, len));
  });
}

// ---------- Menú de opciones de cada fila ----------
const rowMenu = document.createElement('div');
rowMenu.id = 'rowMenu'; rowMenu.className = 'menu row-menu'; rowMenu.setAttribute('role', 'menu'); rowMenu.hidden = true;
document.body.append(rowMenu);
let rowMenuFor = null; // { id, btn }
const rmItem = (act, label, { sub = '', disabled = false, data = '' } = {}) =>
  `<button type="button" class="menu-item" role="menuitem" data-rm="${act}"${data}${disabled ? ' disabled aria-disabled="true"' : ''}>${esc(label)}${sub ? `<span class="menu-sub">${esc(sub)}</span>` : ''}</button>`;
const rmLabel = (t) => `<p class="menu-label" role="presentation">${esc(t)}</p>`;
function openRowMenu(id, btn) {
  flushCompose();
  const st = stepById(id), r = resultById(id); if (!st) return;
  closePop(false); closeTakes(false); hideTip();
  const list = steps(), i = list.indexOf(st);
  let h = rmItem('up', 'Subir', { disabled: i === 0 }) + rmItem('down', 'Bajar', { disabled: i === list.length - 1 });
  if (st.type === 'dialogue' && r) {
    if (r.complete) {
      const n = r.plans.length, k = r.plans.findIndex((p) => p.id === r.planId), alt = n > 1 || (n === 1 && k < 0);
      h += '<div class="menu-sep" role="separator"></div>' + rmLabel('Tomas');
      h += rmItem('takes', `Elegir toma${n ? ` (${k >= 0 ? k + 1 : '–'}/${n})` : ''}…`, { disabled: !alt, sub: alt ? `${n} propuestas` : 'No hay otras tomas para este texto' });
      h += rmItem('shuffle', 'Mezclar: otra toma al azar', { disabled: !alt });
      h += rmItem('undo-take', 'Volver a la toma anterior', { disabled: !st.prevTake });
    }
    if (r.clips.length) {
      h += '<div class="menu-sep" role="separator"></div>' + rmLabel('Fragmentos · fuente y recorte');
      for (const ci of r.clips) {
        const c = S.comp.clips[ci];
        const a = c.kind === 'youtube' ? segAttribution(c.sourceId) : null;
        const src = c.kind === 'demo' ? `DEMO ${c.sourceId}` : `${videoTitle(c.videoId) ? `${videoTitle(c.videoId)} · ` : ''}${c.videoId}${a ? ` · ${attrShort(a)}` : ''}`;
        h += rmItem('trim', `“${c.text}”`, { data: ` data-ci="${ci}"`, sub: `${src} · ${c.srcStart.toFixed(2)}–${c.srcEnd.toFixed(2)} s${c.adjusted || c.padded ? ` · reproducción ${c.start.toFixed(2)}–${c.end.toFixed(2)} s` : ''}` });
      }
    }
    if (r.missing.length) h += rmItem('edit-missing', `Editar palabra faltante “${r.tokens[r.missing[0].token]?.raw ?? r.missing[0].word}”`, { sub: S.mode === 'real' ? 'Probá otra palabra' : '' });
  }
  if (st.type === 'action') {
    const ci = r?.clips[0];
    h += '<div class="menu-sep" role="separator"></div>';
    if (ci !== undefined) h += rmItem('trim', 'Ajustar recorte del clip', { data: ` data-ci="${ci}"` });
  }
  h += '<div class="menu-sep" role="separator"></div>' + rmLabel('Tipo');
  for (const t of ['dialogue', 'pause', 'action']) if (t !== st.type) h += rmItem('type', `Convertir en ${TYPE_LABEL[t].toLowerCase()}`, { data: ` data-type="${t}"` });
  rowMenu.innerHTML = h;
  rowMenuFor = { id, btn };
  btn.setAttribute('aria-expanded', 'true');
  rowMenu.hidden = false;
  place(rowMenu, btn);
  rowMenu.querySelector('[role=menuitem]:not([disabled])')?.focus();
}
function closeRowMenu(returnFocus = true) {
  if (!rowMenuFor) return;
  const { id, btn } = rowMenuFor; rowMenuFor = null;
  rowMenu.hidden = true; btn.setAttribute('aria-expanded', 'false');
  if (returnFocus) (cards.get(id)?.more || btn).focus();
}
rowMenu.addEventListener('keydown', (ev) => {
  const items = [...rowMenu.querySelectorAll('[role=menuitem]:not([disabled])')], i = items.indexOf(document.activeElement);
  if (ev.key === 'Escape') { ev.preventDefault(); closeRowMenu(); }
  else if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') { ev.preventDefault(); items[(i + (ev.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus(); }
  else if (ev.key === 'Home') { ev.preventDefault(); items[0]?.focus(); }
  else if (ev.key === 'End') { ev.preventDefault(); items.at(-1)?.focus(); }
  else if (ev.key === 'Tab') { ev.preventDefault(); closeRowMenu(); }
});
rowMenu.addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-rm]'); if (!b || b.disabled || !rowMenuFor) return;
  const { id } = rowMenuFor, c = cards.get(id), act = b.dataset.rm;
  closeRowMenu(false);
  if (!c) return;
  if (act === 'up' || act === 'down') return moveStep(id, act === 'up' ? -1 : 1, 'more');
  if (act === 'takes') return openTakes(id, c.more);
  if (act === 'shuffle') return shuffleTake(id);
  if (act === 'undo-take') return undoTake(id);
  if (act === 'type') return setType(id, b.dataset.type);
  if (act === 'trim') {
    const ci = Number(b.dataset.ci);
    return openClipTrim(id, ci, c.view.querySelector(`[data-clip="${ci}"]`) || c.more, c.more);
  }
  if (act === 'edit-missing') {
    const r = resultById(id), o = r?.missing.length ? tokenOffsets(c.ta.value)[r.missing[0].token] : null;
    c.ta.focus(); if (o) c.ta.setSelectionRange(o.from, o.to);
  }
});

// ---------- Arrastrar para reordenar ----------
function startDrag(ev, c) {
  if (ev.button !== 0 || ev.isPrimary === false || dragging) return;
  ev.preventDefault(); // sin selección de texto ni foco robado durante el arrastre
  const ol = $('steps'), li = c.li, before = [...ol.children];
  const y0 = ev.clientY, pid = ev.pointerId;
  let active = false, done = false;
  dragging = true;
  closePop(false); closeTakes(false); closeRowMenu(false); hideTip();
  // Escucha en window (fase de captura) y no usa setPointerCapture: mover la fila en el DOM
  // con insertBefore suelta la captura del puntero y el pointerup se perdería.
  const move = (e) => {
    if (e.pointerId !== pid || done) return;
    if (e.pointerType === 'mouse' && !(e.buttons & 1)) { finish(true); return; } // botón soltado fuera de la ventana
    if (!active && Math.abs(e.clientY - y0) < 4) return;
    if (!active) { active = true; li.classList.add('is-dragging'); ol.classList.add('is-reordering'); }
    e.preventDefault();
    const y = e.clientY;
    let next = null;
    for (const s of ol.children) {
      if (s === li) continue;
      const r = s.getBoundingClientRect();
      if (y < r.top + r.height / 2) { next = s; break; }
    }
    if (li.nextElementSibling !== next) ol.insertBefore(li, next);
    const lr = ol.getBoundingClientRect();
    if (y < lr.top + 24) ol.scrollTop -= 8; else if (y > lr.bottom - 24) ol.scrollTop += 8;
  };
  const up = (e) => { if (e.pointerId === pid) finish(true); };
  const cancel = (e) => { if (e.pointerId === pid) finish(false); };
  const key = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); } };
  const blur = () => finish(false);
  const opts = { capture: true };
  function finish(commit) {
    if (done) return;
    done = true; dragging = false;
    window.removeEventListener('pointermove', move, { capture: true, passive: false });
    window.removeEventListener('pointerup', up, opts);
    window.removeEventListener('pointercancel', cancel, opts);
    window.removeEventListener('keydown', key, opts);
    window.removeEventListener('blur', blur);
    li.classList.remove('is-dragging'); ol.classList.remove('is-reordering');
    if (!active) return;
    const order = [...ol.children].map((x) => x.dataset.id);
    if (!commit || order.join() === before.map((x) => x.dataset.id).join()) {
      for (const x of before) if (x.isConnected && x.parentNode === ol) ol.appendChild(x); // volver al orden original
      if (!commit) notice('Reordenamiento cancelado.', 'info', 1400);
      return;
    }
    const list = steps(), byId = new Map(list.map((s) => [s.id, s]));
    const reordered = order.map((k) => byId.get(k)).filter(Boolean);
    if (reordered.length !== list.length) { renderSteps(); return; }
    list.splice(0, list.length, ...reordered);
    save(); renderSteps(); compose();
    c.grip.focus({ preventScroll: true });
    notice(`Intervención movida al lugar ${order.indexOf(li.dataset.id) + 1}.`, 'info', 1600);
  }
  window.addEventListener('pointermove', move, { capture: true, passive: false });
  window.addEventListener('pointerup', up, opts);
  window.addEventListener('pointercancel', cancel, opts);
  window.addEventListener('keydown', key, opts);
  window.addEventListener('blur', blur);
}
let dragging = false;

// ---------- Composición ----------
let composeTimer = 0;
function scheduleCompose() { ++urlRevision; clearTimeout(composeTimer); composeTimer = setTimeout(compose, COMPOSE_MS); }
function flushCompose() { if (composeTimer) compose(); }
function compose() {
  clearTimeout(composeTimer); composeTimer = 0;
  halt(); // nunca seguir reproduciendo texto viejo
  const kind = kindOf(S.mode), trims = S.trims[S.mode];
  const comp = composeScene(steps(), { segments: segsForMode(), visuals: visualsForMode(), kind, trims, planCache });
  // Mientras el catálogo se está cargando no se descartan recortes: sus fragmentos todavía no están en la biblioteca.
  const stale = catalogPending && S.mode === 'real' ? [] : staleTrimKeys(trims, steps(), comp.usedTrims, { segments: segsForMode(), kind });
  for (const k of stale) delete trims[k];
  if (stale.length) saveSoon();
  S.comp = comp; S.cuts = []; S.selection = null;
  S.t = Math.min(S.t, comp.duration);
  closePop(false); closeTakes(false); hideTip();
  renderCardStates(); renderTimelineMeta(); renderControls(); renderStage();
  advanced.render();
  scheduleURL();
}
function stepStart(id) {
  const r = resultById(id);
  if (!r || !r.clips.length) return null;
  return clipBase(S.comp.clips, r.clips[0]);
}
function renderTimelineMeta() {
  const n = S.comp.steps.filter((r) => !r.blank).length;
  $('tlMeta').textContent = n ? `${n} ${n === 1 ? 'intervención' : 'intervenciones'} · ${clock(S.comp.duration)}` : '';
  const total = S.comp.duration || 0;
  const starts = [];
  if (total > 0) for (const r of S.comp.steps) if (r.clips.length && r.clips[0] > 0) starts.push(clipBase(S.comp.clips, r.clips[0]) / total);
  $('ticks').innerHTML = starts.map((p) => `<i style="left:${(p * 100).toFixed(3)}%"></i>`).join('');
}
function firstProblem() { return S.comp.steps.find((s) => !s.blank && (s.error || s.missing.length)) || null; }
function renderControls() {
  const c = S.comp;
  $('scrub').max = String(c.duration || 0);
  $('playBtn').disabled = !c.playable;
  $('centerPlay').hidden = !c.playable || (S.playing && !S.loading);
  $('restartBtn').disabled = !c.clips.length;
  $('scrub').disabled = !c.clips.length;
  $('shareBtn').disabled = !steps().length;
  $('randomBtn').disabled = !c.steps.some(r => r.complete && r.plans?.length > 1);
  const p = firstProblem();
  const hint = $('hintBtn');
  hint.hidden = !p;
  if (p) { hint.textContent = `Revisar intervención ${p.index + 1}`; hint.dataset.step = p.id; }
  updatePlayhead();
}
function setPlayingUi(on) {
  const b = $('playBtn');
  b.innerHTML = icon(on ? 'pause' : 'play');
  b.setAttribute('aria-label', on ? 'Pausar' : 'Reproducir');
  document.body.classList.toggle('is-playing', on);
  $('centerPlay').hidden = (on && !S.loading) || !S.comp?.playable;
  $('centerPlay').setAttribute('aria-label', S.loading ? 'Cancelar carga' : 'Reproducir escena');
}

// ---------- Resaltado ----------
function currentItem() {
  const clips = S.comp?.clips || [];
  const loc = locate(clips, S.t);
  return loc ? { c: clips[loc.index], loc } : null;
}
function highlight() {
  const clips = S.comp?.clips || [];
  const loc = locate(clips, S.t);
  const idx = loc ? loc.index : -1;
  if (idx !== S.activeClip) {
    document.querySelectorAll('#steps [data-clip].on').forEach((e) => e.classList.remove('on'));
    document.querySelectorAll('.step.is-active').forEach((e) => e.classList.remove('is-active'));
    S.activeClip = idx;
    if (idx >= 0) {
      const c = clips[idx], card = cards.get(c.stepId);
      card?.li.classList.add('is-active');
      card?.li.querySelector(`[data-clip="${idx}"]`)?.classList.add('on');
      if (S.playing && card && !$('steps').contains(document.activeElement)) card.li.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }
  document.querySelectorAll('#steps .src .w.on').forEach((e) => e.classList.remove('on'));
  if (idx >= 0) {
    const c = clips[idx], src = c.start + loc.offset, chip = cards.get(c.stepId)?.view.querySelector(`[data-clip="${idx}"]`);
    if (chip && c.words && (S.playing || S.t > 0))
      c.words.forEach((w, k) => { if (src >= w.start && src < w.end) chip.querySelector(`[data-w="${k}"]`)?.classList.add('on'); });
    $('nowLabel').textContent = c.type === 'pause' ? `${c.step} · Pausa` : c.type === 'action' ? `${c.step} · ${c.label}` : `${c.step} · ${c.character}`;
  } else $('nowLabel').textContent = '';
}
function renderOverlay() {
  const cur = currentItem(), c = cur?.c;
  let tag = '';
  if (c?.type === 'pause') tag = c.visual ? 'Pausa · clip sin sonido' : (c.holdFrom || c.holdIndex >= 0) ? 'Pausa · plano congelado' : 'Pausa · silencio';
  else if (c?.type === 'action') tag = `Acción · ${c.sound ? 'con sonido' : 'sin sonido'}`;
  const t = $('stageTag');
  t.textContent = tag; t.hidden = !tag;
  $('holdView').hidden = !(S.mode === 'real' && c?.type === 'pause' && !c.visual && !c.holdFrom);
}
function updatePlayhead() {
  advanced.update();
  const total = S.comp?.duration || 0;
  const sc = $('scrub');
  sc.value = String(S.t);
  sc.style.setProperty('--p', total ? `${(S.t / total) * 100}%` : '0%');
  sc.setAttribute('aria-valuetext', `${clock(S.t)} de ${clock(total)}`);
  $('timeLabel').textContent = `${clock(S.t)} / ${clock(total)}`;
  highlight(); renderOverlay();
  if (S.mode === 'demo') renderDemo();
}

// ---------- Escenario demo ----------
let demoKey = '';
function demoPlaceholder(key, kicker, title, sub) {
  const el = $('demoView');
  if (demoKey === key) return;
  demoKey = key;
  el.innerHTML = `<div class="dv-card dv-visual"><p class="dv-kicker">${esc(kicker)}</p><p class="dv-title">${esc(title)}</p>${sub ? `<p class="dv-sub">${esc(sub)}</p>` : ''}</div>`;
}
function demoDialogue(idx, loc, frozen) {
  const el = $('demoView'), clips = S.comp.clips, c = clips[idx], r = resultById(c.stepId);
  const key = `d|${c.stepId}|${clips.length}|${c.character}|${frozen ? 'f' : ''}`;
  if (demoKey !== key) {
    demoKey = key;
    const words = r.tokens.map((t, i) => `<span data-t="${i}">${esc(t.raw)}</span>`).join(' ');
    el.innerHTML = `<div class="dv-card${frozen ? ' is-frozen' : ''}"><span class="dv-avatar" aria-hidden="true">${faceSvg(c.character)}</span>
      <p class="dv-name">${esc(c.character)}</p><p class="dv-line">${words}</p></div>`;
  }
  const src = loc ? c.start + loc.offset : c.end;
  el.querySelectorAll('.dv-line span').forEach((s) => {
    const i = Number(s.dataset.t);
    let state = '';
    const ci = r.clips.find((k) => clips[k].tokenFrom <= i && i < clips[k].tokenTo);
    if (ci !== undefined && ci < idx) state = 'said';
    else if (ci === idx) {
      const w = c.words?.[i - c.tokenFrom];
      if (!loc || (w && src >= w.end)) state = 'said';
      else if (w && src >= w.start) state = 'on';
    }
    s.className = state;
  });
}
function demoItem(idx, loc, frozen) {
  const c = S.comp.clips[idx];
  if (c.type === 'dialogue') return demoDialogue(idx, loc, frozen);
  if (c.type === 'action') return demoPlaceholder(`a|${idx}|${c.visualId}|${frozen}`, `${frozen ? 'Plano congelado · ' : ''}Acción · DEMO`, c.label, 'Clip visual sintético: sin imagen ni audio');
  if (c.visual) return demoPlaceholder(`pv|${idx}|${c.visual.id}|${frozen}`, `${frozen ? 'Plano congelado · ' : ''}Pausa · DEMO sin sonido`, c.visual.label, 'Clip visual sintético: sin imagen ni audio');
  if (c.holdIndex >= 0) return demoItem(c.holdIndex, null, true);
  return demoPlaceholder(`p0|${idx}`, 'Pausa · silencio', 'Sin plano previo', '');
}
function renderDemo() {
  const clips = S.comp?.clips || [];
  if (!clips.length) {
    if (demoKey !== 'empty') { demoKey = 'empty'; $('demoView').innerHTML = '<p class="dv-idle">Escribí una intervención para ver la escena.</p>'; }
    return;
  }
  const loc = locate(clips, S.t);
  const idx = loc ? loc.index : clips.length - 1;
  const c = clips[idx];
  demoItem(idx, loc, c.type === 'pause' && !c.visual);
}
function renderStage() {
  document.body.dataset.mode = S.mode;
  const real = S.mode === 'real';
  $('modeBadge').hidden = real;
  $('modeBadge').textContent = real ? '' : 'Demo · sin audio';
  $('modeBadge').classList.toggle('is-real', real);
  $('brandScene').textContent = S.titles[S.mode] || 'Escena 01';
  $('demoView').hidden = real;
  $('ytStack').hidden = !real;
  $('emptyView').hidden = !(real && !S.real.segments.length && !S.real.visuals.length);
  if (!S.playing) {
    playerMsg('');
    if (real) preparePausedPreview();
  }
  demoKey = '';
  if (!real) renderDemo();
  renderOverlay();
}

// ---------- YouTube ----------
function ytErrorText(code, vid) {
  const m = { 2: 'el enlace no es válido', 5: 'el reproductor falló', 100: 'el video no existe o es privado',
    101: 'el video no permite insertarse', 150: 'el video no permite insertarse',
    153: 'abrí la página desde http://localhost' };
  return `No se pudo usar el video ${vid}: ${m[code] || `error ${code}`}.`;
}
const yt = {
  api: null, players: new Map(),
  loadApi() {
    if (this.api) return this.api;
    this.api = new Promise((res, rej) => {
      if (window.YT?.Player) return res(window.YT);
      const fail = () => rej(new Error('No se pudo cargar YouTube. Revisá la conexión y probá de nuevo.'));
      const to = setTimeout(fail, 15000);
      const prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => { clearTimeout(to); prev?.(); res(window.YT); };
      const s = document.createElement('script');
      s.src = 'https://www.youtube.com/iframe_api';
      s.onerror = () => { clearTimeout(to); s.remove(); fail(); };
      document.head.append(s);
    });
    this.api.catch(() => { this.api = null; });
    return this.api;
  },
  async ensure(items, valid = () => true) { if (!items.length || !valid()) return; const YT = await this.loadApi(); if (!valid()) return; await Promise.all(items.map(({ key, videoId }) => this.create(YT, key, videoId))); },
  create(YT, id, videoId) {
    const ex = this.players.get(id);
    if (ex && !ex.error && ex.videoId === videoId) return ex.ready;
    if (ex) { try { ex.player.destroy(); } catch {} ex.wrap.remove(); this.players.delete(id); }
    const wrap = document.createElement('div');
    wrap.className = 'ytw'; wrap.dataset.vid = videoId; wrap.dataset.slot = id;
    const host = document.createElement('div');
    wrap.append(host); $('ytStack').append(wrap);
    const e = { wrap, videoId, player: null, error: null, timedOut: false, ticket: 0, warmed: null };
    const playerVars = { playsinline: 1, controls: 0, rel: 0, disablekb: 1, iv_load_policy: 3 };
    if (location.origin.startsWith('http')) playerVars.origin = location.origin;
    e.ready = new Promise((res, rej) => {
      const to = setTimeout(() => {
        e.timedOut = true;
        e.error = `El video ${id} tardó demasiado en cargar. Probá de nuevo.`;
        rej(new Error(e.error));
      }, 15000);
      e.player = new YT.Player(host, {
        videoId, width: '100%', height: '100%', playerVars,
        events: {
          onReady: () => { if (e.timedOut) return; clearTimeout(to); e.player.mute(); res(e); },
          onError: (ev) => { if (e.timedOut) return; clearTimeout(to); e.error = ytErrorText(ev.data, videoId); rej(new Error(e.error)); if (e.wrap.classList.contains('active')) onPlayerError(e.error); },
        },
      });
    });
    e.ready.catch(() => {});
    this.players.set(id, e);
    return e.ready;
  },
  anyActive() { for (const e of this.players.values()) if (e.wrap.classList.contains('active')) return true; return false; },
  show(id) { for (const [vid, e] of this.players) e.wrap.classList.toggle('active', vid === id); },
  haltAll() { for (const e of this.players.values()) { try { e.player.mute(); e.player.pauseVideo(); } catch {} } },
  destroyAll() { for (const e of this.players.values()) { try { e.player.destroy(); } catch {} e.wrap.remove(); } this.players.clear(); },
};
// Keep the current clip and two upcoming slots. Eight concurrent embeds stalled
// the real multi-source scene while the three-slot run completed.
const PRELOAD_SLOTS = 3;
let playbackIndex = -1;
const slotKey = index => `slot-${index % PRELOAD_SLOTS}`;
const visualFor = clip => clip?.type === 'pause' ? clip.visual : clip;
async function warmClip(index, offset, isCurrent) {
  if (!isCurrent()) return null;
  const clip = S.comp.clips[index], visual = visualFor(clip);
  if (!visual?.videoId) return null;
  const key = slotKey(index), target = visual.start + offset;
  await yt.ensure([{ key, videoId: visual.videoId }], isCurrent);
  if (!isCurrent()) return null;
  const e = playerFor(key), signature = `${clip.key}:${target}`;
  if (e.warmed === signature && e.player.getPlayerState() === 2 && Math.abs(e.player.getCurrentTime() - target) < .08) return e;
  if (e.warming?.signature === signature) {
    await e.warming.promise;
    if (!isCurrent()) return null;
    if (e.warmed === signature) return e;
  }
  const ticket = ++e.ticket;
  const valid = () => isCurrent() && e.ticket === ticket && yt.players.get(key) === e;
  e.warmed = null;
  const promise = (async () => {
    e.player.mute(); e.player.seekTo(target, true); e.player.playVideo();
    const deadline = now() + 8000;
    while (valid() && now() < deadline) {
      await sleep(40);
      if (!valid()) return;
      if (e.error) throw new Error(e.error);
      if (e.player.getPlayerState() === 1 && Math.abs(e.player.getCurrentTime() - target) < .4) {
        e.player.pauseVideo(); e.player.seekTo(target, true);
        // Wait for pause acknowledgement instead of treating an API command as readiness.
        while (valid() && now() < deadline) {
          await sleep(40);
          if (!valid()) return;
          if (e.player.getPlayerState() === 2 && Math.abs(e.player.getCurrentTime() - target) < .08) {
            e.warmed = signature; return;
          }
        }
        break;
      }
    }
    if (valid()) e.player.pauseVideo();
  })();
  e.warming = { signature, promise };
  try { await promise; } finally { if (e.warming?.promise === promise) e.warming = null; }
  return valid() ? e : null;
}
function warmAhead(index, isCurrent) {
  for (let next = index + 1; next < Math.min(index + PRELOAD_SLOTS, S.comp.clips.length); next++) {
    if (S.comp.clips[next].type === 'pause') continue;
    // A pending warmup loses ownership as soon as its clip becomes current.
    warmClip(next, 0, () => isCurrent() && (!S.playing || next > playbackIndex)).catch(() => {}); // Failure retries when this cut becomes current.
  }
}
let previewRequest = 0;
async function preparePausedPreview() {
  const request = ++previewRequest, gen = S.gen, item = currentItem();
  const visual = visualFor(item?.c);
  if (!visual?.videoId || S.mode !== 'real' || S.playing) { yt.show(null); return; }
  const current = () => request === previewRequest && gen === S.gen && !S.playing;
  yt.haltAll();
  try {
    const index = item.loc.index;
    warmAhead(index, current);
    const entry = await warmClip(index, item.c.type === 'pause' ? 0 : item.loc.offset, current);
    if (current() && entry) yt.show(slotKey(index));
  } catch (error) { if (current()) notice(error.message, 'err'); }
}
function onPlayerError(msg) {
  if (S.playing) halt();
  notice(msg, 'err');
}

// ---------- Transporte ----------
function halt() { // invalida todos los callbacks pendientes
  auditionRange = null;
  S.gen++;
  S.loading = false;
  if (S.playing) { S.playing = false; setPlayingUi(false); }
  yt.haltAll(); playerMsg('');
}
async function play() {
  flushCompose(); // un clic justo después de teclear usa el texto actual, no el de hace 200 ms
  const c = S.comp;
  if (!c?.playable) {
    const p = firstProblem();
    notice(p ? `Revisá la intervención ${p.index + 1} antes de reproducir.` : 'Escribí una intervención para reproducir.', 'warn');
    return;
  }
  if (c.kind !== kindOf(S.mode) || S.playing) return;
  const gen = ++S.gen;
  S.loading = S.mode === 'real';
  S.playing = true; setPlayingUi(true); notice('');
  if (S.selection && !auditionRange) S.t = S.selection.start;
  else if (S.t >= c.duration - 0.01) S.t = 0;
  try {
    if (S.mode === 'real') {
      const first = locate(c.clips, S.t);
      playbackIndex = first?.index ?? -1;
      if (first) await Promise.all(c.clips.slice(first.index, first.index + PRELOAD_SLOTS).map((clip, n) =>
        clip.type === 'pause' ? null : warmClip(first.index + n, n === 0 ? first.offset : 0, () => gen === S.gen && S.playing)));
      if (gen !== S.gen) return;
    }
    let r;
    do {
      r = S.mode === 'demo' ? await playDemo(gen) : await playReal(gen);
      if (gen !== S.gen || !auditionRange || S.mode !== 'real' || r !== 'end') break;
      S.t = clipBase(S.comp.clips, auditionRange.start);
    } while (true);
    if (gen === S.gen && r === 'end') { S.playing = false; S.loading = false; setPlayingUi(false); playerMsg(''); yt.haltAll(); }
  } catch (e) {
    if (gen !== S.gen) return;
    halt();
    if (e.code === 'AUTOPLAY_BLOCKED') notice('El navegador frenó la reproducción. Tocá reproducir otra vez.', 'warn', 6000);
    else notice(e.code === 'SEEK_TIMEOUT' || e.code === 'STALL' ? 'El video no respondió a tiempo. Tocá reproducir para reintentar.' : e.message, 'err');
  }
}
function playDemo(gen) {
  return new Promise((res) => {
    const t0 = now() - S.t * 1000; // demo sintética: reloj de pared, sin audio (incluye pausas y acciones)
    const step = () => {
      if (gen !== S.gen) return res('cancel');
      const total = S.selection?.end ?? S.comp.duration;
      S.t = Math.min(total, (now() - t0) / 1000);
      updatePlayhead();
      if (S.t >= total) return res('end');
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}
async function playReal(gen) {
  const clips = S.comp.clips;
  const loc = locate(clips, S.t);
  if (!loc) return 'end';
  for (let i = loc.index; i < clips.length; i++) {
    if (auditionRange && i > auditionRange.end) return 'end';
    playbackIndex = i;
    const base = clipBase(clips, i), off = i === loc.index ? loc.offset : 0;
    const c = clipToSelection(clips[i], base, auditionRange ? null : S.selection);
    if (!c) return 'end';
    const waitingAt = now();
    if (c.type !== 'pause') {
      await warmClip(i, off, () => gen === S.gen && S.playing);
      if (gen !== S.gen) return 'cancel';
    } else if (c.visual) {
      await yt.ensure([{ key: slotKey(i), videoId: c.visual.videoId }]);
      if (gen !== S.gen) return 'cancel';
    }
    S.lastWarmWaitMs = now() - waitingAt;
    const r = c.type === 'pause' ? await playPause(gen, c, i, base, off, i === loc.index) : await playVideoItem(gen, c, i, base, off, clips[i + 1]);
    if (r === 'cancel' || gen !== S.gen) return 'cancel';
    S.t = base + clipDuration(c); updatePlayhead();
  }
  return 'end';
}
function playerFor(vid) {
  const e = yt.players.get(vid);
  if (!e || e.error) throw Object.assign(new Error(e?.error || `El video ${vid} no está cargado.`), { code: 'EMBED' });
  return e;
}
async function playVideoItem(gen, c, i, base, off, next) {
  const key = slotKey(i), e = playerFor(key);
  ++e.ticket;
  for (const [slot, other] of yt.players) if (slot !== key) { try { other.player.mute(); } catch {} }
  const startAt = c.start + off;
  const commandAt = now();
  const audible = c.type === 'dialogue' || (c.type === 'action' && c.sound === true); // acción: sonido solo si se eligió
  const loadingTimer = setTimeout(() => { if (gen === S.gen) playerMsg('Cargando…'); }, 250);
  let info;
  try {
    info = await monitorClip({
      player: e.player, clip: c, startAt, pollMs: 16, prepared: !!e.warmed, isCurrent: () => gen === S.gen, sleep, now,
      onActivate: () => { if (gen !== S.gen) return; S.loading = false; setPlayingUi(true); clearTimeout(loadingTimer); playerMsg(''); yt.show(key); if (audible) e.player.unMute(); warmAhead(i, () => gen === S.gen && S.playing); },
      onTime: (ct) => { if (gen !== S.gen) return; S.t = Math.min(base + clipDuration(c), base + Math.max(0, ct - c.start)); updatePlayhead(); },
    });
  } finally { clearTimeout(loadingTimer); }
  if (info.cancelled || gen !== S.gen) return 'cancel';
  S.cuts.push(info.overshoot
    ? { clip: i + 1, type: c.type, videoId: c.videoId, target: startAt, overshoot: true }
    : { clip: i + 1, type: c.type, videoId: c.videoId, target: startAt, landedAt: info.landedAt, seekMs: info.seekMs, firstCt: info.firstCt, commandAt, finishedAt: now(), warmWaitMs: S.lastWarmWaitMs });
  e.player.mute();
  e.player.pauseVideo(); e.warmed = null;
  return 'done';
}
function showFrame(vid, t) {
  const entry = [...yt.players].find(([, e]) => e.videoId === vid && !e.error);
  if (!entry) return;
  const [key, e] = entry;
  try { e.player.mute(); e.player.seekTo(Math.max(0, t - 0.05), true); e.player.pauseVideo(); } catch {}
  yt.show(key);
}
// Pausa: siempre en silencio. Clip visual opcional (tiempo del video, sin sonido) y luego plano congelado por reloj.
async function playPause(gen, c, i, base, off, first) {
  S.loading = false; setPlayingUi(true);
  // The preceding cut is already paused. Keep future muted buffers running.
  warmAhead(i, () => gen === S.gen && S.playing);
  const dur = clipDuration(c);
  if (c.visual) {
    const vlen = c.visual.end - c.visual.start;
    if (off < vlen - 0.02) {
      const e = playerFor(slotKey(i));
      const startAt = c.visual.start + off;
      const info = await monitorClip({
        player: e.player, clip: { start: c.visual.start, end: c.visual.end }, startAt, isCurrent: () => gen === S.gen, sleep, now,
        onActivate: () => { if (gen !== S.gen) return; playerMsg(''); e.player.mute(); yt.show(slotKey(i)); }, // nunca desmutea
        onTime: (ct) => { if (gen !== S.gen) return; S.t = base + Math.min(vlen, Math.max(0, ct - c.visual.start)); updatePlayhead(); },
      });
      if (info.cancelled || gen !== S.gen) return 'cancel';
      S.cuts.push({ clip: i + 1, type: 'pause-visual', videoId: c.visual.videoId, target: startAt, landedAt: info.landedAt ?? null, muted: true });
      e.player.mute(); e.player.pauseVideo();
      off = vlen;
    } else if (first) showFrame(c.visual.videoId, c.visual.end);
  } else if (c.holdFrom) { if (first) showFrame(c.holdFrom.videoId, c.holdFrom.time); }
  else yt.show(null);
  return (await holdWall(gen, base, dur, off)) ? 'done' : 'cancel';
}
async function holdWall(gen, base, dur, from) {
  const t0 = now() - from * 1000;
  for (let k = 0; ; k++) {
    if (gen !== S.gen) return false;
    const el = (now() - t0) / 1000;
    S.t = base + Math.min(dur, el); updatePlayhead();
    if (el >= dur) return true;
    await sleep(Math.min(50, Math.max(5, (dur - el) * 1000)));
  }
}
function pause() { halt(); updatePlayhead(); }
function restart() { halt(); S.t = 0; updatePlayhead(); if (S.mode === 'real') preparePausedPreview(); }
function toggle() { if (S.playing) pause(); else play(); }
function seek(t) {
  if (S.playing) pause();
  S.t = Math.max(0, Math.min(S.comp?.duration || 0, t));
  updatePlayhead();
  if (S.mode === 'real') preparePausedPreview();
}

// ---------- Selección y pasos ----------
function select(id, { seekTo = true } = {}) {
  if (S.sel !== id) {
    S.sel = id;
    for (const [k, c] of cards) c.li.classList.toggle('is-selected', k === id);
  }
  if (seekTo && !S.playing) { const t = stepStart(id); if (t !== null) seek(t); }
}
function defaultCharacter() {
  const list = steps().filter((s) => s.type === 'dialogue' && normalizeName(s.character));
  if (list.length >= 2) return list.at(-2).character;
  if (list.length === 1) return BASE_CHARS.find((c) => normalizeName(c) !== normalizeName(list[0].character)) || BASE_CHARS[0];
  return characters()[0] || BASE_CHARS[0];
}
function addStep(type = 'dialogue', focus = true) {
  const st = mkStep({ type, character: type === 'dialogue' ? defaultCharacter() : '', text: '', duration: PAUSE_DEFAULT });
  steps().push(st); save();
  renderSteps(); compose();
  const c = cards.get(st.id);
  select(st.id, { seekTo: false });
  if (focus && c) { (type === 'dialogue' ? c.ta : type === 'pause' ? c.dur : c.actionVis).focus(); c.li.scrollIntoView({ block: 'nearest' }); }
  return st;
}
function moveStep(id, d, focus = 'more') {
  const list = steps(), i = list.findIndex((s) => s.id === id), j = i + d;
  if (i < 0 || j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
  save(); renderSteps(); compose();
  const c = cards.get(id);
  (focus === 'grip' ? c.grip : c.more).focus();
  c.li.scrollIntoView({ block: 'nearest' });
  notice(`Intervención movida al lugar ${j + 1}.`, 'info', 1600);
}
function removeStep(id) {
  const list = steps(), i = list.findIndex((s) => s.id === id);
  if (i < 0) return;
  list.splice(i, 1);
  if (S.sel === id) S.sel = null;
  save(); renderSteps(); compose();
  const next = list[i] || list[i - 1];
  const c = next && cards.get(next.id);
  if (c) (next.type === 'dialogue' ? c.ta : c.remove).focus(); else $('addStep').focus();
}
$('steps').addEventListener('click', (ev) => {
  const li = ev.target.closest('.step'); if (!li) return;
  const id = li.dataset.id;
  const act = ev.target.closest('[data-act]')?.dataset.act;
  if (act === 'remove') return removeStep(id);
  if (act === 'more') { const b = ev.target.closest('[data-act]'); return rowMenuFor?.btn === b ? closeRowMenu() : openRowMenu(id, b); }
  if (act === 'grip') return;
  if (ev.target.closest('.step-view')) return; // la vista de texto maneja sus clics (edición y fuentes)
  const sum = ev.target.closest('.step-sum[data-clip]');
  if (sum) { const ci = Number(sum.dataset.clip); if (S.comp.clips[ci]?.type === 'action') return openClipTrim(id, ci, sum, cards.get(id).more); }
  if (!ev.target.closest('textarea, select, button, input, label')) select(id);
});
$('steps').addEventListener('focusin', (ev) => {
  const li = ev.target.closest('.step');
  if (li && ev.target.matches('textarea, select, input')) select(li.dataset.id);
});
$('addStep').onclick = () => addStep('dialogue');
$('addPause').onclick = () => addStep('pause');
$('addAction').onclick = () => addStep('action');
$('hintBtn').onclick = () => {
  const id = $('hintBtn').dataset.step, c = cards.get(id), st = stepById(id);
  if (isPhone() && !navOpen) openNav();
  if (c && st) { c.li.scrollIntoView({ block: 'nearest' }); (st.type === 'dialogue' ? c.ta : st.type === 'pause' ? c.dur : c.actionVis).focus(); }
};

// ---------- Tomas ----------
function setTake(id, planId, msg) {
  const st = stepById(id), r = resultById(id);
  if (!st || !r || !planId || planId === r.planId) return;
  halt(); // cambiar de toma corta la reproducción
  st.prevTake = r.planId; st.take = planId;
  save(); compose();
  const c = cards.get(id);
  c?.more.focus();
  const n = resultById(id)?.plans.findIndex((p) => p.id === planId);
  notice(msg || `Toma ${n >= 0 ? n + 1 : ''} elegida.`, 'info', 1800);
}
function shuffleTake(id) {
  flushCompose();
  const r = resultById(id);
  if (!r?.complete) return;
  const p = chooseAlternative(r.plans, r.planId, S.random);
  if (!p || p.id === r.planId) { notice('No hay otra toma para este texto.', 'info', 1800); return; }
  setTake(id, p.id, `Mezclado: toma ${r.plans.indexOf(p) + 1} de ${r.plans.length} propuestas.`);
}
$('paceBtn').onclick = () => {
  flushCompose();
  const next = withBreathingRoom(steps(), mkStep);
  if (next.length === steps().length) return;
  S.steps[S.mode] = next;
  save(); renderSteps(); compose();
};
const stageSize = new ResizeObserver(entries => {
  const height = entries[0].contentRect.height;
  $('timeline').style.setProperty('--video-height', `${height}px`);
});
stageSize.observe(document.querySelector('.stage'));
$('randomBtn').onclick = () => {
  flushCompose();
  let changed = false;
  for (const r of S.comp.steps) {
    if (!r.complete || !r.plans?.length) continue;
    const alternative = chooseAlternative(r.plans, r.planId, S.random);
    if (!alternative || alternative.id === r.planId) continue;
    const st = stepById(r.id);
    st.prevTake = r.planId; st.take = alternative.id; changed = true;
  }
  if (changed) { save(); compose(); }
};
function undoTake(id) {
  flushCompose();
  const st = stepById(id), r = resultById(id);
  if (!st?.prevTake || !r) return;
  halt();
  const back = st.prevTake;
  st.prevTake = r.planId; st.take = back;
  save(); compose();
  cards.get(id)?.more.focus();
  notice('Volviste a la toma anterior.', 'info', 1600);
}
let takes = null; // { id, btn }
function srcName(c) { return c.kind === 'demo' ? `DEMO ${c.sourceId}` : (c.sourceLabel || `${c.sourceId}`); }
function openTakes(id, btn) {
  flushCompose();
  const r = resultById(id);
  if (!r?.complete || !r.plans.length) return;
  closePop(false);
  takes = { id, btn };
  $('takeTitle').textContent = `Tomas · ${r.character}`;
  $('takeNote').textContent = `${r.plans.length} ${r.plans.length === 1 ? 'propuesta' : 'propuestas'} con las mismas palabras y personaje. No son todas las combinaciones posibles.`;
  $('takeList').innerHTML = r.plans.map((p, i) => {
    const on = p.id === r.planId;
    const frags = p.clips.map((c) => `<li><span class="tk-text">“${esc(c.text)}”</span><span class="tk-src">${esc(srcName(c))} · ${secs(c.start).replace(' s', '')}–${secs(c.end)}${c.kind === 'youtube' && segAttribution(c.sourceId) ? ` · ${esc(attrShort(segAttribution(c.sourceId)))}` : ''}</span></li>`).join('');
    return `<button type="button" role="radio" aria-checked="${on}" tabindex="${on || (i === 0 && r.plans.every((x) => x.id !== r.planId)) ? 0 : -1}" class="take-opt${on ? ' on' : ''}" data-take="${i}">
      <span class="tk-head">Toma ${i + 1} · ${p.clips.length} ${p.clips.length === 1 ? 'fragmento' : 'fragmentos'} · ${p.duration.toFixed(2)} s${on ? ' · actual' : ''}</span><ul class="tk-frags">${frags}</ul></button>`;
  }).join('');
  $('takeUndo').disabled = !stepById(id)?.prevTake;
  const el = $('takePop');
  el.hidden = false;
  place(el, btn);
  ($('takeList').querySelector('[tabindex="0"]') || $('takeList').firstElementChild)?.focus();
}
function closeTakes(returnFocus = true) {
  if (!takes) return;
  const t = takes; takes = null;
  $('takePop').hidden = true;
  if (returnFocus) (cards.get(t.id)?.more || t.btn)?.focus();
}
$('takeList').addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-take]'); if (!b || !takes) return;
  const r = resultById(takes.id), p = r?.plans[Number(b.dataset.take)];
  const id = takes.id;
  closeTakes(false);
  if (p && p.id !== r.planId) setTake(id, p.id);
  else cards.get(id)?.more.focus();
});
$('takePop').addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape') { ev.preventDefault(); closeTakes(); return; }
  const opts = [...$('takeList').querySelectorAll('[data-take]')], i = opts.indexOf(document.activeElement);
  if (i >= 0 && (ev.key === 'ArrowDown' || ev.key === 'ArrowUp')) {
    ev.preventDefault();
    const j = (i + (ev.key === 'ArrowDown' ? 1 : -1) + opts.length) % opts.length;
    opts.forEach((o, k) => { o.tabIndex = k === j ? 0 : -1; }); opts[j].focus();
  }
});
$('takeClose').onclick = () => closeTakes();
$('takeUndo').onclick = () => { const id = takes?.id; closeTakes(false); if (id) undoTake(id); };

// ---------- Popover de recorte ----------
let pop = null; // { ci, key, chip }
function place(el, anchor) {
  const r = anchor.getBoundingClientRect(), w = el.offsetWidth, h = el.offsetHeight;
  const x = Math.min(window.innerWidth - w - 12, Math.max(12, r.left));
  let y = r.bottom + 8;
  if (y + h > window.innerHeight - 12) y = Math.max(12, r.top - h - 8);
  el.style.left = x + 'px'; el.style.top = y + 'px';
}
function openPop(ci, chip, ret = null) {
  const c = S.comp.clips[ci];
  closeTakes(false);
  closeRowMenu(false); hideTip();
  pop = { ci, key: c.key, chip, stepId: c.stepId, ret };
  $('popTitle').textContent = c.type === 'action' ? `Acción · ${c.label}` : `${c.character} · “${c.text}”`;
  const src = c.type === 'action'
    ? (c.kind === 'demo' ? 'Clip visual DEMO sintético' : `Clip visual · video ${c.videoId}`)
    : c.kind === 'demo' ? `Demo sintética · ${c.sourceId}`
      : `${c.origin === 'manual' ? 'Fragmento manual' : `Transcripción${c.speaker ? ` · ${c.speaker}` : ''}`} · video ${c.videoId}`;
  $('popSource').textContent = `${src} · original ${c.srcStart.toFixed(2)}–${c.srcEnd.toFixed(2)} s`;
  $('popStart').value = String(c.start); $('popEnd').value = String(c.end);
  $('popReset').disabled = !c.adjusted;
  $('popMsg').textContent = '';
  const el = $('clipPop');
  el.hidden = false;
  place(el, chip);
  $('popStart').focus();
}
function closePop(returnFocus = true) {
  if (!pop) return;
  const { stepId, ret } = pop;
  $('clipPop').hidden = true; pop = null;
  if (returnFocus) {
    (cards.get(stepId)?.more || ret)?.focus();
  }
}
function applyPop(reset) {
  if (!pop) return;
  const c = S.comp.clips.find((x) => x.key === pop.key);
  if (!c) return closePop();
  const trims = S.trims[S.mode];
  if (reset) delete trims[c.key];
  else {
    const s = toNum($('popStart').value), e = toNum($('popEnd').value);
    if (timeError(s, e)) { $('popMsg').textContent = 'Revisá los tiempos: el fin debe ser mayor que el inicio.'; return; }
    trims[c.key] = { start: s, end: e, srcStart: c.srcStart, srcEnd: c.srcEnd };
  }
  const key = c.key, stepId = c.stepId;
  save(); compose();
  const ci = S.comp.clips.findIndex((x) => x.key === key);
  if (ci >= 0) seek(clipBase(S.comp.clips, ci));
  cards.get(stepId)?.more.focus();
  notice(reset ? 'Recorte restablecido.' : 'Recorte aplicado.', 'info', 1600);
}
$('popClose').onclick = () => closePop();
$('popApply').onclick = () => applyPop(false);
$('popReset').onclick = () => applyPop(true);
$('clipPop').addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape') { ev.preventDefault(); closePop(); }
  if (ev.key === 'Enter' && ev.target.matches('input')) { ev.preventDefault(); applyPop(false); }
});
document.addEventListener('pointerdown', (ev) => {
  if (pop && !$('clipPop').contains(ev.target) && !tip.contains(ev.target) && !rowMenu.contains(ev.target)) closePop(false);
  if (rowMenuFor && !rowMenu.contains(ev.target) && !ev.target.closest('[data-act=more]')) closeRowMenu(false);
  if (tipState && !tip.contains(ev.target) && !ev.target.closest('.step-view')) hideTip();
  if (takes && !$('takePop').contains(ev.target) && !ev.target.closest('[data-act=takes]')) closeTakes(false);

});
let lastW = window.innerWidth;
window.addEventListener('resize', () => { // el teclado del teléfono cambia solo la altura: no cerrar por eso
  if (window.innerWidth !== lastW) { lastW = window.innerWidth; requestAnimationFrame(() => { for (const c of cards.values()) autoGrow(c.ta); }); closePop(false); closeTakes(false); closeRowMenu(false); hideTip(); }
});
$('steps').addEventListener('scroll', () => { closePop(false); closeTakes(false); closeRowMenu(false); hideTip(); }, { passive: true });
window.addEventListener('scroll', () => { hideTip(); if (!isPhone()) { closePop(false); closeTakes(false); closeRowMenu(false); } }, { passive: true });

// ---------- Controles ----------
$('playBtn').onclick = toggle;
$('centerPlay').onclick = toggle;
$('restartBtn').onclick = restart;
$('scrub').addEventListener('input', () => seek(Number($('scrub').value) || 0));
document.addEventListener('keydown', (ev) => {
  if (ev.code !== 'Space' && ev.key !== ' ') return;
  const t = ev.target;
  if (t.closest?.('input, select, textarea, button, [contenteditable], dialog, [role=dialog], [role=menu], [role=tooltip]') || !previewVisible()) return;
  ev.preventDefault();
  toggle();
});

// ---------- Historias: menú, abrir, compartir ----------
let menuOpen = false;
function selectSidebar(library, focus = false) {
  closePop(false); closeTakes(false); closeRowMenu(false); hideTip();
  menuOpen = library;
  $('editorPanel').hidden = library; $('storiesMenu').hidden = !library;
  for (const [id, selected] of [['editorTab', !library], ['storiesBtn', library]]) {
    $(id).setAttribute('aria-selected', String(selected)); $(id).tabIndex = selected ? 0 : -1;
  }
  if (!library) requestAnimationFrame(() => { for (const c of cards.values()) autoGrow(c.ta); });
  if (focus) $(library ? 'storiesBtn' : 'editorTab').focus();
}
function openMenu() { selectSidebar(true); }
function closeMenu(focusBtn = false) { if (menuOpen) selectSidebar(false, focusBtn); }
$('storiesBtn').onclick = openMenu;
$('editorTab').onclick = () => selectSidebar(false);
for (const id of ['editorTab', 'storiesBtn']) $(id).addEventListener('keydown', ev => {
  if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(ev.key)) {
    ev.preventDefault(); selectSidebar(ev.key === 'Home' ? false : ev.key === 'End' ? true : !menuOpen, true);
  }
});
$('storiesMenu').addEventListener('click', (ev) => {
  const ex = ev.target.closest('[data-example]');
  if (ex) { closeMenu(); const st = exampleStory(ex.dataset.example, new Date().toISOString()); if (st) applyStory(st); return; }
});
function rebuildMode(mode) {
  halt(); closePop(false); closeTakes(false); closeRowMenu(false); hideTip();
  S.mode = mode; S.sel = null; S.t = 0;
  for (const c of cards.values()) c.li.remove();
  cards.clear();
  planCache = new Map();
}
// Valida TODO antes de tocar el estado: un archivo inválido no cambia historia ni biblioteca.
function applyStory(input) {
  flushCompose();
  let res;
  try {
    const parsed = parseStory(input);
    const incoming = new Set(parsed.segments.map(s => s.id));
    const managed = new Set((S.catalog?.reference?.segments || []).map(s => s.id));
    const library = { ...S.real, segments: S.real.segments.filter(s => !(incoming.has(s.id) && managed.has(s.id))) };
    res = importStory(input, { library });
  }
  catch (e) { notice(`No se pudo abrir la historia: ${e.message}`, 'err'); return false; }
  S.prevStory = { mode: res.mode, steps: clone(S.steps[res.mode]), trims: clone(S.trims[res.mode]), title: S.titles[res.mode] };
  if (res.library) S.real = res.library;
  S.steps[res.mode] = res.steps.map((s) => mkStep(s));
  S.trims[res.mode] = { ...res.trims };
  S.titles[res.mode] = res.title || 'Historia importada';
  rebuildMode(res.mode);
  save(); renderSteps(); compose();
  if (steps().length) select(steps()[0].id, { seekTo: false });
  notice(`Historia abierta: ${S.titles[res.mode]}.`, 'info', 2500);
  return true;
}
function currentStory() {
  flushCompose(); // exportar justo después de teclear refleja el texto actual
  return buildStory({
    mode: S.mode, steps: steps(), segments: segsForMode(), visuals: visualsForMode(), trims: S.trims[S.mode],
    title: S.titles[S.mode], exportedAt: new Date().toISOString(), planCache,
  });
}
function download(name, data) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function exactStory() {
  const data = currentStory();
  for (const c of S.comp.clips) if (c.type !== 'pause') {
    data.trims[c.key] = { start: c.start, end: c.end, srcStart: c.srcStart, srcEnd: c.srcEnd };
  }
  return data;
}
function scheduleURL() {
  const revision = ++urlRevision;
  clearTimeout(urlTimer);
  if (!urlReady) return;
  urlTimer = setTimeout(async () => {
    try {
      const url = await storyURL(exactStory(), location.href, S.catalog?.reference);
      if (urlReady && revision === urlRevision) history.replaceState(null, '', url);
    } catch { notice('No se pudo actualizar el enlace del guion.', 'warn'); }
  }, 200);
}
$('shareBtn').onclick = async () => {
  try {
    const url = await storyURL(exactStory(), location.href, S.catalog?.reference);
    try {
      await navigator.clipboard.writeText(url);
      notice('Enlace copiado.', 'info', 2500);
    } catch { window.prompt('Copiá el enlace de tu escena:', url); }
  } catch (error) { notice(error.message, 'err'); }
};
window.__builderApi = { // para verificación headless
  playbackSnapshot: () => ({time: S.t, playing: S.playing, cuts: S.cuts, players: [...yt.players].map(([key,e]) => ({key, videoId:e.videoId, state:e.player?.getPlayerState?.(), time:e.player?.getCurrentTime?.(), warmed:!!e.warmed, warming:!!e.warming, error:e.error}))}),
  storyJSON: () => JSON.stringify(currentStory()),
  openStory: (text) => applyStory(text),
  setRandom: (fn) => { S.random = typeof fn === 'function' ? fn : Math.random; },
};

// ---------- Catálogo del dataset ----------
// Se carga una vez al iniciar y se fusiona con la biblioteca ACTUAL en el momento de llegar (no con una copia
// tomada antes), así una historia abierta mientras tanto no se pisa. No cambia el modo ni el guion.
const CATALOG_URL = './dataset/catalog.json';
let catalogPending = true, catalogState = { status: 'pending' }, catalogGen = 0;
function applyCatalog(cat) {
  flushCompose();
  const m = mergeCatalog(S.real, cat, S.catalog?.owned); // puro: si falla, nada cambió
  S.real = m.library;
  S.catalog = { owned: m.owned, summary: cat.summary, stats: m.stats, reference: cat };
  catalogState = { status: 'loaded' };
  catalogPending = false;
  planCache = new Map();
  save();
  if (S.mode === 'real') { renderSteps(); compose(); }
}
async function loadCatalog() {
  const gen = ++catalogGen;
  if (location.protocol === 'file:') { catalogState = { status: 'absent' }; return; }
  let text;
  try {
    const r = await fetch(CATALOG_URL, { cache: 'no-cache' });
    if (r.status === 404) { catalogState = { status: 'absent' }; return; }
    if (!r.ok) throw new Error(`el servidor respondió ${r.status}.`);
    text = await r.text();
  } catch (e) {
    catalogState = { status: 'error', message: `No se pudo leer: ${e.message}` };
    notice(`No se pudo cargar el catálogo del dataset: ${e.message}`, 'err');
    return;
  }
  if (gen !== catalogGen) return;
  let cat;
  try { cat = parseCatalog(text); } catch (e) {
    catalogState = { status: 'error', message: e.message };
    notice(`${e.message} No se cambió la biblioteca.`, 'err');
    return;
  }
  if (gen === catalogGen) applyCatalog(cat);
}

// ---------- Inicio ----------
load();
S.mode = 'real';
if (!S.steps.real.length) S.steps.real.push(mkStep({ character: 'Homero', text: '' }));
setPlayingUi(false);
renderSteps(); compose();
if (steps().length) select(steps()[0].id, { seekTo: false });
const catalogReady = loadCatalog().catch(() => {}).finally(() => { catalogPending = false; });

$('writeStoryBtn').onclick = async () => {
  await catalogReady;
  if (!S.real.segments.length) { notice('El catálogo todavía no está disponible.', 'warn'); return; }
  const opened = applyStory({ format: 'simpsons-story', version: 1, mode: 'real', synthetic: false, title: 'Mi escena', videos: [], segments: [], visuals: [], trims: {}, steps: [{ id: newId(), type: 'dialogue', character: 'Homero', text: '' }] });
  if (opened) { cards.get(steps()[0].id)?.ta.focus(); notice('Escribí una frase: los recortes aparecen automáticamente. Las palabras sin material quedan en rojo.', 'info', 6000); }
};

// The local pilot is explicitly selected, so existing drafts remain recoverable.
const localStories = {
  custom: ['El tesoro de Homero', 'Un plan que solo puede salir mal.'],
  pilot: ['El sol va a estallar', 'Bart tiene algo que decir. Homero, también.'],
  church: ['¿Cuánto vale un alma?', 'Bart y Milhouse hacen negocios.'],
  shop: ['Un auténtico Panaphonics', 'Homero sabe reconocer la calidad.'],
  negocio: ['El negocio del desayuno', 'Homero tiene un plan. Marge hace las cuentas. Bart se desentiende.'],
};
async function openLocalPilot(key = 'pilot') {
  if (!Object.hasOwn(localStories, key)) return;
  await catalogReady; // la muestra se abre contra la biblioteca ya fusionada con el catálogo
  try {
    const response = await fetch(key === 'negocio' ? './dataset/negocio.simpsons.json' : `./dataset/JCt2T4Tzlms/${key}.simpsons.json`);
    if (!response.ok) throw new Error('La muestra todavía no está disponible.');
    const story = await response.json();
    story.title = localStories[key][0];
    if (applyStory(story)) notice('');
  } catch (error) { notice(error.message, 'err'); }
}
for (const [key, [title, summary]] of Object.entries(localStories).reverse()) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'story-card';
  button.dataset.localStory = key;
  const characters = { negocio: ['Homero', 'Marge', 'Bart'], custom: ['Homero', 'Marge'], pilot: ['Bart', 'Homero'], church: ['Bart', 'Milhouse'], shop: ['Homero', 'Bart'] }[key];
  const art = document.createElement('span'); art.className = `story-art story-art-${key}`; art.setAttribute('aria-hidden', 'true');
  art.innerHTML = characters.map(ch => `<span>${faceSvg(ch)}</span>`).join('');
  const copy = document.createElement('span'); copy.className = 'story-copy';
  const name = document.createElement('strong'); name.textContent = title;
  const detail = document.createElement('span'); detail.className = 'menu-sub'; detail.textContent = summary;
  copy.append(name, detail); button.append(art, copy);
  button.onclick = () => { closeMenu(); openLocalPilot(key); };
  $('exampleItems').prepend(button);
}
async function openSharedStory() {
  const token = location.hash.startsWith('#s=') ? location.hash.slice(3) : null;
  urlReady = false; ++urlRevision; clearTimeout(urlTimer);
  await catalogReady;
  try {
    if (token) {
      let story;
      try { story = await decodeStory(token, S.catalog?.reference); }
      catch (error) {
        if (!token.startsWith('2.')) throw error;
        for (const archive of ['catalog-before-gy.json', 'catalog-original.json']) {
          try {
            const response = await fetch('./dataset/alignment-full/' + archive);
            if (response.ok) story = await decodeStory(token, await response.json());
            if (story) break;
          } catch { /* Try the next preserved catalog snapshot. */ }
        }
        if (!story) throw error;
      }
      if (location.hash.slice(3) !== token) return;
      if (!applyStory(story)) return;
    }
  } catch { notice('No se pudo abrir el enlace de esta historia.', 'err'); return; }
  urlReady = true; scheduleURL();
}
window.addEventListener('hashchange', openSharedStory);
(async () => {
  if (!location.hash.startsWith('#s=') && ['homero-moe', 'marge', 'negocio'].includes(new URLSearchParams(location.search).get('story'))) {
    await catalogReady;
    try { const response = await fetch('./dataset/' + new URLSearchParams(location.search).get('story') + '.simpsons.json'); if (!response.ok) throw new Error(); applyStory(await response.json()); }
    catch { notice('No se pudo abrir la historia.', 'err'); }
    urlReady = true; scheduleURL();
  } else if (!location.hash.startsWith('#s=') && new URLSearchParams(location.search).get('story') === 'pilot') {
    await openLocalPilot();
    urlReady = true; scheduleURL();
  } else await openSharedStory();
})();
