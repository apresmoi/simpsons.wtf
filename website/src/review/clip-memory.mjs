// Fixes follow the words, not the pair: a start fixed on "hola como andas" is the start of "hola como" too,
// because both begin on the same word of the same source. Matches how applyLabels corrects the catalog.
import { validateAnnotation } from './pairs.mjs';

const spanOf = (clip) => clip?.sourceId && Number.isInteger(clip.srcFrom) && Number.isInteger(clip.srcTo) && clip.srcTo > clip.srcFrom
  ? { source: clip.sourceId, from: clip.srcFrom, to: clip.srcTo } : null;
export const clipKey = (clip) => { const s = spanOf(clip); return s ? `${s.source}#${s.from}-${s.to}` : null; };

/** Latest fix per word edge, text per exact clip, and word ranges heard as another speaker. */
export function clipMemory(reviews) {
  const starts = new Map(), ends = new Map(), texts = new Map(), speakers = [], badStarts = new Set(), badEnds = new Set();
  const ordered = reviews.filter(validateAnnotation).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  for (const review of ordered) for (const clip of [review.left, review.middle, review.right, review.shot]) {
    const span = spanOf(clip);
    if (!span) continue;
    if (clip.proposedStart != null) starts.set(`${span.source}#${span.from}`, clip.proposedStart);
    if (clip.proposedEnd != null) ends.set(`${span.source}#${span.to - 1}`, clip.proposedEnd);
    if (clip.proposedText) texts.set(clipKey(clip), clip.proposedText);
    if (clip.cutBad === true) { badStarts.add(`${span.source}#${span.from}`); badEnds.add(`${span.source}#${span.to - 1}`); }
    if (clip.characterCorrect === false) speakers.push({ ...span, actual: clip.actualCharacter || null });
  }
  return {
    /** What is already known about a clip; null when nothing is. */
    get(clip) {
      const span = spanOf(clip);
      if (!span) return null;
      const fix = {};
      const start = starts.get(`${span.source}#${span.from}`), end = ends.get(`${span.source}#${span.to - 1}`), text = texts.get(clipKey(clip));
      if (start != null) fix.proposedStart = start;
      if (end != null) fix.proposedEnd = end;
      if (text) fix.proposedText = text;
      if (badStarts.has(`${span.source}#${span.from}`) || badEnds.has(`${span.source}#${span.to - 1}`)) fix.cutBad = true;
      // Latest flag touching these words. A flag on a longer clip covers this one, so its speaker carries over;
      // a flag on only part of this clip still makes it wrong, but the speaker of the rest is unknown.
      const flag = speakers.findLast((f) => f.source === span.source && f.from < span.to && f.to > span.from);
      if (flag) {
        fix.characterCorrect = false;
        if (flag.actual && flag.from <= span.from && flag.to >= span.to) fix.actualCharacter = flag.actual;
      }
      return Object.keys(fix).length ? fix : null;
    },
  };
}

/** True when a clip in this item was already ruled out: heard as someone else, or its cut marked bad everywhere. */
export function ruledOut(item, memory) {
  return [item.left, item.middle, item.right].some((clip) => {
    const fix = memory.get(clip);
    return fix?.cutBad === true || (fix?.characterCorrect === false && fix.actualCharacter !== item.character);
  });
}
