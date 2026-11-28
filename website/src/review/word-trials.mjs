import { wordTrialId } from './pairs.mjs';
import { REVIEW_CHARACTERS } from './coverage.mjs';

// Seed a manual audition with whole donor words. Their inner boundaries are unlabeled.
export function buildWordTrials(catalog) {
  const groups = new Map();
  for (const segment of catalog.segments ?? []) {
    if (!REVIEW_CHARACTERS.has(segment.character)) continue;
    const key = JSON.stringify([segment.videoId, segment.character]);
    if (!groups.has(key)) groups.set(key, { left: [], middle: [], right: [] });
    const group = groups.get(key);
    for (const word of segment.words ?? []) {
      if (word.speaker_uncertain || !(word.end - word.start >= .12) || word.end - word.start > 1.5) continue;
      const text = word.word.toLowerCase().normalize('NFC').replace(/[^\p{L}]/gu, '');
      const part = /^la/.test(text) ? 'left'
        : /^les|les$/.test(text) ? 'right'
        : /^re|r[eé]$/.test(text) ? 'middle' : null;
      if (!part) continue;
      const quality = (word.alignmentScore ?? word.probability ?? .3)
        + (['lau','la','re','les'].includes(text) ? .5 : 0)
        + (['laura','puré','lesión'].includes(text) ? .7 : 0);
      group[part].push({ videoId: segment.videoId, character: segment.character,
        sourceId: segment.id, start: word.start, end: word.end, text: word.word, quality });
    }
  }
  const pairs = [];
  for (const group of groups.values()) {
    if (!Object.values(group).every(list => list.length)) continue;
    const [left, middle, right] = Object.values(group).map(list =>
      list.sort((a,b) => b.quality-a.quality || a.start-b.start)[0]);
    const trial = { targetText: 'laureles', character: left.character, left, middle, right };
    pairs.push({ ...trial, id: wordTrialId(trial) });
  }
  return pairs.sort((a,b) => (b.left.quality+b.middle.quality+b.right.quality)
    - (a.left.quality+a.middle.quality+a.right.quality)).slice(0, 12);
}
