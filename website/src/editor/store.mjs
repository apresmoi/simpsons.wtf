import {createJoinPolicy} from './acoustics.mjs';
import {loadReviews, mergeReviews} from '../review/pairs.mjs';
import {applyLabels} from '../review/labels.mjs';
import shippedReviews from '../../labels/reviews.json' with { type: 'json' };

// Committed labels apply everywhere; labels saved in this browser since the last commit are added on top.
function currentReviews() {
  let local = [];
  try { if (globalThis.localStorage) local = loadReviews(globalThis.localStorage); } catch {}
  return mergeReviews(shippedReviews, local);
}
import {
  composeScene,
  normalizeStep,
  PAUSE_DEFAULT,
  staleTrimKeys,
} from "./scene.mjs";
import {
  buildStory,
  parseStory,
  importStory,
  parseCatalog,
  mergeCatalog,
  libraryForStorage,
} from "../sharing/story.mjs";
import { decodeStory, storyURL } from "../sharing/share.mjs";
import { chooseAlternative } from "./variants.mjs";
import { withBreathingRoom } from "./pacing.mjs";

export const stories = [
  {
    id: "negocio",
    title: "The breakfast business",
    description:
      "Homer has a plan. Marge does the math. Bart wants no part of it.",
    characters: ["Homero", "Marge", "Bart"],
  },
  {
    id: "custom",
    title: "Homer’s treasure",
    description: "A plan that can only go wrong.",
    characters: ["Homero", "Marge"],
  },
  {
    id: "pilot",
    title: "The sun is going to explode",
    description: "Bart has something to say. So does Homer.",
    characters: ["Bart", "Homero"],
  },
  {
    id: "church",
    title: "How much is a soul worth?",
    description: "Bart and Milhouse make a deal.",
    characters: ["Bart", "Milhouse"],
  },
  {
    id: "shop",
    title: "A genuine Panaphonics",
    description: "Homer knows quality when he sees it.",
    characters: ["Homero"],
  },
];
const STORAGE = "simpsons-builder-v2";
export const newStep = (fields = {}) => ({
  ...normalizeStep({
    id: crypto.randomUUID(),
    type: "dialogue",
    character: "Homero",
    text: "",
    duration: PAUSE_DEFAULT,
    ...fields,
  }),
  prevTake: null,
});

export function createEditor() {
  const listeners = new Set(),
    clockListeners = new Set();
  let revision = 0,
    clockRevision = 0,
    composeTimer,
    urlTimer,
    urlRevision = 0,
    ready = false,
    stopped = false,
    loadingRequest = 0;
  let cache = new Map();
  const state = {
    mode: "real",
    real: { videos: [], segments: [], visuals: [] },
    steps: { real: [newStep()] },
    trims: { real: {} },
    titles: { real: "My scene" },
    selection: null,
    comp: /** @type {import("../types").Composition | null} */ (null),
    t: 0,
    playing: false,
    loading: false,
    gen: 0,
    cuts: [],
    random: Math.random,
    catalog: null,
    message: "",
    selected: null,
  };
  const emit = () => {
    revision++;
    listeners.forEach((fn) => fn());
  };
  const tick = () => {
    clockRevision++;
    clockListeners.forEach((fn) => fn());
  };
  const editor = {
    state,
    transport:
      /** @type {ReturnType<typeof import("../playback/transport.mjs").createTransport> | null} */ (
        null
      ),
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    snapshot: () => revision,
    subscribeClock: (fn) => {
      clockListeners.add(fn);
      return () => clockListeners.delete(fn);
    },
    clockSnapshot: () => clockRevision,
    tick,
    message(text) {
      state.message = text;
      tick();
    },
    compose() {
      clearTimeout(composeTimer);
      composeTimer = null;
      editor.transport?.pause();
      const labels = applyLabels(state.real.segments, currentReviews()), segments = labels.segments;
      state.labeledSegments = segments;
      state.comp = composeScene(state.steps.real, {
        kind: "youtube",
        segments,
        visuals: state.real.visuals,
        trims: state.trims.real,
        planCache: cache,
        joinPolicy: createJoinPolicy({labels, profiles: state.catalog?.reference?.acoustics?.profiles || {}, thresholds: state.catalog?.reference?.acoustics?.thresholds || null}),
      });
      if (ready)
        for (const key of staleTrimKeys(
          state.trims.real,
          state.steps.real,
          state.comp.usedTrims,
          { segments, kind: "youtube" },
        ))
          delete state.trims.real[key];
      state.cuts = [];
      state.selection = null;
      state.t = Math.min(state.t, state.comp.duration);
      emit();
      tick();
      editor.save();
      editor.transport?.prepare();
    },
    flush() {
      if (composeTimer) editor.compose();
    },
    save() {
      if (!ready) return;
      try {
        localStorage.setItem(
          STORAGE,
          JSON.stringify({
            v: 3,
            mode: "real",
            real: libraryForStorage(state.real, state.catalog?.owned),
            steps: state.steps,
            trims: state.trims,
            titles: state.titles,
          }),
        );
      } catch {}
      const rev = ++urlRevision;
      clearTimeout(urlTimer);
      urlTimer = setTimeout(async () => {
        try {
          const url = await editor.url();
          if (!stopped && rev === urlRevision)
            history.replaceState(null, "", url);
        } catch (error) {
          editor.message(error.message);
        }
      }, 200);
    },
    exactStory() {
      editor.flush();
      const data = buildStory({
        mode: "real",
        steps: state.steps.real,
        segments: state.real.segments,
        visuals: state.real.visuals,
        trims: state.trims.real,
        title: state.titles.real,
        planCache: cache,
      });
      for (const c of state.comp.clips)
        if (c.type !== "pause")
          data.trims[c.key] = {
            start: c.start,
            end: c.end,
            srcStart: c.srcStart,
            srcEnd: c.srcEnd,
          };
      return data;
    },
    url() {
      return storyURL(
        editor.exactStory(),
        location.href,
        state.catalog?.reference,
      );
    },
    patch(id, patch, debounce = false) {
      editor.transport?.pause();
      state.steps.real = state.steps.real.map((s) =>
        s.id === id ? { ...s, ...patch } : s,
      );
      state.message = "";
      ++urlRevision;
      clearTimeout(urlTimer);
      emit();
      if (debounce) {
        clearTimeout(composeTimer);
        composeTimer = setTimeout(() => editor.compose(), 200);
      } else editor.compose();
    },
    add(type) {
      state.steps.real = [...state.steps.real, newStep({ type })];
      editor.compose();
    },
    remove(id) {
      state.steps.real = state.steps.real.filter((s) => s.id !== id);
      editor.compose();
    },
    move(id, index) {
      const list = [...state.steps.real],
        from = list.findIndex((s) => s.id === id);
      if (from < 0) return;
      const [item] = list.splice(from, 1);
      list.splice(Math.max(0, Math.min(index, list.length)), 0, item);
      state.steps.real = list;
      editor.compose();
    },
    trim(clip, value) {
      state.trims.real = { ...state.trims.real, [clip.key]: value };
      editor.compose();
    },
    resetTrim(clip) {
      delete state.trims.real[clip.key];
      editor.compose();
    },
    selectRange(range) {
      editor.transport?.pause();
      state.selection = range;
      if (range) editor.transport?.seek(range.start);
      emit();
    },
    take(id, take) {
      const row = state.comp.steps.find((s) => s.id === id);
      editor.patch(id, { take, prevTake: row?.planId });
    },
    shuffle(id) {
      editor.flush();
      let changed = false;
      state.steps.real = state.steps.real.map((step) => {
        if (id && step.id !== id) return step;
        const row = state.comp.steps.find((s) => s.id === step.id);
        if (!row?.complete) return step;
        const next = chooseAlternative(row.plans, row.planId, state.random);
        if (!next || next.id === row.planId) return step;
        changed = true;
        return { ...step, take: next.id, prevTake: row.planId };
      });
      if (changed) editor.compose();
    },
    pace() {
      state.steps.real = withBreathingRoom(state.steps.real, newStep);
      editor.compose();
    },
    blank() {
      state.steps.real = [newStep()];
      state.trims.real = {};
      state.titles.real = "My scene";
      state.t = 0;
      editor.compose();
    },
    open(input) {
      const parsed = parseStory(input);
      if (parsed.mode !== "real")
        throw new Error("Only YouTube stories are supported.");
      const incoming = new Set(parsed.segments.map((s) => s.id)),
        managed = new Set(
          (state.catalog?.reference?.segments || []).map((s) => s.id),
        );
      const library = {
        ...state.real,
        segments: state.real.segments.filter(
          (s) => !(incoming.has(s.id) && managed.has(s.id)),
        ),
      };
      const result = importStory(input, { library });
      editor.transport?.pause();
      state.real = result.library || state.real;
      state.steps.real = result.steps.map((s) => newStep(s));
      state.trims.real = { ...result.trims };
      state.titles.real = result.title || "My scene";
      state.t = 0;
      cache = new Map();
      editor.compose();
      return true;
    },
    async openNamed(id) {
      const known = stories.find((s) => s.id === id);
      const path = `./stories/${id}.simpsons.json`;
      if (!known && !["homero-moe", "marge", "grease"].includes(id)) return;
      const response = await fetch(path);
      if (!response.ok) throw new Error("This story is not available.");
      const data = await response.json();
      if (known) data.title = known.title;
      editor.open(data);
    },
    async loadURL() {
      const request = ++loadingRequest;
      const token = location.hash.startsWith("#s=")
        ? location.hash.slice(3)
        : null;
      ready = false;
      ++urlRevision;
      clearTimeout(urlTimer);
      try {
        if (token) {
          let data;
          try {
            data = await decodeStory(token, state.catalog.reference);
          } catch (error) {
            if (!token.startsWith("2.")) throw error;
            for (const name of ["catalog-before-gy", "catalog-original"]) {
              try {
                const r = await fetch(`./catalog/${name}.json`);
                if (r.ok) data = await decodeStory(token, await r.json());
                if (data) break;
              } catch {}
            }
            if (!data) throw error;
          }
          if (request !== loadingRequest || stopped) return;
          editor.open(data);
        } else {
          const id = new URLSearchParams(location.search).get("story");
          if (id) await editor.openNamed(id);
        }
        if (request !== loadingRequest || stopped) return;
        ready = true;
        editor.save();
      } catch (error) {
        editor.message(`Could not open story: ${error.message}`);
      }
    },
    async init() {
      try {
        const saved = JSON.parse(localStorage.getItem(STORAGE) || "null");
        if (saved?.steps?.real?.length) {
          state.steps.real = saved.steps.real.map(newStep);
          state.trims.real = saved.trims?.real || {};
          state.titles.real = saved.titles?.real || "My scene";
          state.real = saved.real || state.real;
        }
      } catch {}
      editor.compose();
      try {
        const r = await fetch("./catalog/catalog.json");
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const reference = await r.json();
        if (stopped) return;
        const cat = parseCatalog(reference),
          merged = mergeCatalog(state.real, cat);
        state.real = merged.library;
        state.catalog = { owned: merged.owned, reference };
        editor.compose();
        await editor.loadURL();
      } catch (error) {
        editor.message(`Could not load catalog: ${error.message}`);
      }
    },
    destroy() {
      stopped = true;
      ++loadingRequest;
      ++urlRevision;
      clearTimeout(composeTimer);
      clearTimeout(urlTimer);
      editor.transport?.destroy();
      listeners.clear();
      clockListeners.clear();
    },
  };
  return editor;
}
