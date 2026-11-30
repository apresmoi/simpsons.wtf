// variants.mjs: pure module (no DOM, no network). Enumerates a bounded, diverse set of complete clip plans
// for ONE turn (character + text) and picks a random alternative without changing the words.
import { tokenize, normalizeName, normalizeWord, kindOf, timeError, totalDuration } from './compiler.mjs';

export const MAX_LIMIT = 50;        // hard cap on returned plans
export const EDGES_PER_SPAN = 4;    // max alternative takes kept per (token offset, end offset)

const enc = encodeURIComponent; // escapes '|' and '@', so joined keys are unambiguous
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// Validated, normalized view of a segment, or null when it must be skipped.
function prepare(seg, kind, key) {
  if (!seg || typeof seg !== 'object' || seg.kind !== kind) return null;
  if (typeof seg.id !== 'string' || !seg.id) return null;
  if (normalizeName(seg.character) !== key || !Array.isArray(seg.words) || !seg.words.length) return null;
  const atomic = !!seg.atomic;
  const words = [];
  let prev = -Infinity;
  for (const w of seg.words) {
    if (!w || typeof w.word !== 'string') return null;
    const norm = normalizeWord(w.word);
    if (!norm) return null;
    if (!atomic) {
      if (timeError(w.start, w.end)) return null;
      if (w.start < prev - 1e-6) return null;
      prev = w.start;
    }
    // A word labeled as another voice keeps its place (so spans cannot bridge it) but never matches.
    words.push({ word: w.word, norm: w.ruledOut ? null : norm, start: w.start, end: w.end, alignmentScore: w.alignmentScore });
  }
  if (atomic && timeError(seg.start, seg.end)) return null;
  return { seg, id: seg.id, atomic, words };
}

function buildPool(segments, kind, key) {
  const byId = new Map();
  for (const s of segments || []) {
    const p = prepare(s, kind, key);
    if (!p) continue;
    // Duplicate ids are ambiguous identities: drop every copy (order-independent rule).
    byId.set(p.id, byId.has(p.id) ? null : p);
  }
  return [...byId.values()].filter(Boolean).sort((a, b) => cmp(a.id, b.id));
}

// edges[i] = Map(end -> sorted edge list). Edge = { src, j, L, key }.
function buildEdges(tokens, pool, joinPolicy = null) {
  const n = tokens.length;
  const occIndex = new Map(); // norm -> [{p, j}] for non-atomic, pool order (= id order, then j)
  const atomIndex = new Map(); // first norm -> [p]
  for (const p of pool) {
    if (p.atomic) {
      const f = p.words[0].norm;
      if (!atomIndex.has(f)) atomIndex.set(f, []);
      atomIndex.get(f).push(p);
    } else {
      p.words.forEach((w, j) => {
        if (!occIndex.has(w.norm)) occIndex.set(w.norm, []);
        occIndex.get(w.norm).push({ p, j });
      });
    }
  }
  const edges = Array.from({ length: n }, () => new Map());
  const add = (i, e) => {
    if (joinPolicy?.clipAllowed && !joinPolicy.clipAllowed(toPlan({ edge: e, next: null }, '').clips[0])) return;
    const end = i + e.L;
    if (!edges[i].has(end)) edges[i].set(end, []);
    const span = e.src.words.slice(e.j, e.j + e.L);
    const quality = w => Number.isFinite(w.alignmentScore) && w.alignmentScore >= 0 && w.alignmentScore <= 1 ? w.alignmentScore : 0;
    // Only the exposed boundaries matter when a continuous phrase is retained.
    const first = span[0], last = span.at(-1);
    const previous = e.src.words[e.j - 1], next = e.src.words[e.j + e.L];
    // Conservative proxy for isolation, not VAD: require aligned neighbors.
    // Missing context and segment edges provide no evidence of silence.
    const gap = (a, b) => a && b && quality(a) >= .5 && quality(b) >= .5
      ? Math.min(.15, Math.max(0, b.start - a.end)) / .15 : 0;
    const isolation = Math.min(gap(previous, first), gap(last, next));
    e.risk = .75 * (1 - Math.min(quality(first), quality(last))) + .25 * (1 - isolation);
    const list = edges[i].get(end);
    list.push(e);
    list.sort((a, b) => a.risk - b.risk || cmp(a.key, b.key));
    if (list.length > EDGES_PER_SPAN) list.pop();
  };
  // Match lengths computed backward: run(i, p, j) = 1 + run(i+1, p, j+1). O(total occurrences).
  let nextRun = new Map();
  for (let i = n - 1; i >= 0; i--) {
    const run = new Map();
    const occ = (occIndex.get(tokens[i].norm) || []);
    for (const { p, j } of occ) {
      const L = 1 + (nextRun.get(p.id + '\u0000' + (j + 1)) || 0);
      run.set(p.id + '\u0000' + j, L);
    }
    // For each end, keep the best EDGES_PER_SPAN occurrences by boundary evidence long enough to reach it.

    for (const { p, j } of occ) {
      const Lmax = run.get(p.id + '\u0000' + j);
      for (let L = 1; L <= Lmax; L++) {
        add(i, { src: p, j, L, key: `${enc(p.id)}@${j}-${j + L}` });
      }
    }
    for (const p of atomIndex.get(tokens[i].norm) || []) {
      const L = p.words.length;
      if (i + L > n || !p.words.every((w, k) => w.norm === tokens[i + k].norm)) continue;
      add(i, { src: p, j: 0, L, key: `${enc(p.id)}@0-${L}` });
    }
    nextRun = run;
  }
  for (const m of edges) for (const [end, list] of m) {
    list.sort((a, b) => a.risk - b.risk || (a.src.atomic === b.src.atomic ? cmp(a.key, b.key) : a.src.atomic ? -1 : 1));
    m.set(end, list.slice(0, EDGES_PER_SPAN)); // atomic takes first; >= 1 edge kept per reachable span
  }
  return edges;
}

const score = (a, b) => a.cuts - b.cuts || a.risk - b.risk || a.srcs.length - b.srcs.length || cmp(a.id, b.id);

// Suffix DP with a bounded, diversity-aware beam per token offset.
function search(tokens, pool, beam, joinPolicy) {
  const n = tokens.length;
  const edges = buildEdges(tokens, pool, joinPolicy);
  const best = new Array(n + 1);
  best[n] = [null]; // empty suffix
  for (let i = n - 1; i >= 0; i--) {
    const cands = [];
    for (const [end, list] of edges[i]) {
      const tails = best[end];
      if (!tails || !tails.length) continue;
      for (const e of list) {
        let rank = 0;
        for (const t of tails) {
          // Skip a cut between two contiguous spans of one non-atomic source: the merged span is its own edge.
          if (t && !e.src.atomic && t.edge.src === e.src && t.edge.j === e.j + e.L) continue;
          const join = t && joinPolicy ? joinPolicy(toPlan({edge:e,next:null}, '').clips[0], toPlan({edge:t.edge,next:null}, '').clips[0]) : null;
          if (join && !join.allowed) continue;
          const srcs = t ? (t.srcs.includes(e.src.id) ? t.srcs : [...t.srcs, e.src.id].sort()) : [e.src.id];
          cands.push({ edge: e, next: t, cuts: 1 + (t ? t.cuts : 0), risk: e.risk + (t?.risk || 0) + (join?.penalty || 0), srcs, id: t ? e.key + '|' + t.id : e.key, rank: rank++ });
        }
      }
    }
    // Round-robin over first edges so alternative takes at this offset all get represented.
    cands.sort((a, b) => a.rank - b.rank || score(a, b));
    best[i] = cands.slice(0, beam).sort(score);
  }
  return best[0] || [];
}

function toPlan(node, prefix) {
  const clips = [];
  let tok = 0;
  for (let t = node; t; t = t.next) {
    const { src, j, L } = t.edge;
    const s = src.seg, span = src.words.slice(j, j + L);
    clips.push({
      id: `c${clips.length + 1}`, character: s.character, kind: s.kind, sourceId: s.id,
      sourceLabel: s.label ?? null, videoId: s.videoId ?? null, text: span.map((w) => w.word).join(' '),
      start: src.atomic ? s.start : span[0].start, end: src.atomic ? s.end : span.at(-1).end,
      words: src.atomic ? null : span.map(({ word, start, end }) => ({ word, start, end })),
      atomic: src.atomic, srcFrom: j, srcTo: j + L, tokenFrom: tok, tokenTo: tok + L,
    });
    tok += L;
  }
  return { id: prefix + node.id, clips, duration: totalDuration(clips) };
}

/**
 * findPlans(text, character, segments, kind, { limit }) -> [{ id, clips, duration }]
 * Every plan covers the normalized tokens of `text` exactly, using only valid segments of `kind`
 * whose normalized character equals `character`. Plans are ordered best first (fewer cuts, stronger boundary alignment, fewer sources,
 * then id), with source-set diversity preferred. Empty when any word is unavailable.
 */
export function findPlans(text, character, segments, kind, { limit = 12, joinPolicy = null } = {}) {
  const tokens = tokenize(text);
  const key = normalizeName(character);
  const max = Math.min(MAX_LIMIT, Math.max(0, Math.floor(Number(limit)) || 0));
  if (!tokens.length || !key || !max) return [];
  const k = kindOf(kind);
  const pool = buildPool(segments, k, key);
  if (!pool.length) return [];
  const beam = Math.max(16, max * 3);
  const finals = search(tokens, pool, beam, joinPolicy);
  // Diversity: first one plan per distinct source set, then the rest in score order.
  const seen = new Set(), picked = [], rest = [];
  for (const f of finals) {
    const sig = f.srcs.join('\u0000');
    if (!seen.has(sig)) { seen.add(sig); picked.push(f); } else rest.push(f);
  }
  const chosen = [...picked, ...rest].slice(0, max).sort(score);
  const prefix = `${enc(k)}|${enc(key)}|`;
  return chosen.map((f) => toPlan(f, prefix));
}

// Uniformly picks a plan whose id differs from currentId; the single plan if only one; null if none.
export function chooseAlternative(plans, currentId, random = Math.random) {
  const uniq = [];
  const ids = new Set();
  for (const p of plans || []) if (p && !ids.has(p.id)) { ids.add(p.id); uniq.push(p); }
  if (!uniq.length) return null;
  const others = uniq.filter((p) => p.id !== currentId);
  if (!others.length) return uniq[0];
  const r = Number(random());
  const idx = Number.isFinite(r) ? Math.min(others.length - 1, Math.max(0, Math.floor(r * others.length))) : 0;
  return others[idx];
}
