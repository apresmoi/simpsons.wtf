import { normalizeWord, normalizeName } from '../editor/compiler.mjs';
const letters = /[\p{L}\p{M}\p{N}]+/gu;
const bump = (map, key) => map.set(key, (map.get(key) || 0) + 1);
export function buildPredictor(segments) {
  const characters = new Map(), seen = new Set();
  for (const segment of segments) {
    const name = normalizeName(segment.character);
    if (!characters.has(name)) characters.set(name, { words: new Map(), pairs: new Map(), triples: new Map() });
    const model = characters.get(name); let previous = [];
    for (const [i, word] of segment.words.entries()) {
      const text = (word.word.match(letters) || []).join('').toLocaleLowerCase('es');
      const norm = normalizeWord(text);
      if (!norm) { previous = []; continue; }
      if (i && word.start - segment.words[i - 1].end > 1) previous = [];
      const key = JSON.stringify([name, segment.videoId || segment.id, ...(segment.atomic ? [segment.id, i] : [word.start, word.end]), norm]);
      // Overlapping catalog excerpts must not inflate frequency.
      if (!seen.has(key)) {
        seen.add(key);
        const entry = model.words.get(norm) || { norm, count: 0, forms: new Map() };
        entry.count++; bump(entry.forms, text); model.words.set(norm, entry);
        if (previous.length) bump(model.pairs, previous.at(-1) + '|' + norm);
        if (previous.length > 1) bump(model.triples, previous.slice(-2).join('|') + '|' + norm);
      }
      previous.push(norm);
      if (/[.!?…]/u.test(word.word)) previous = [];
    }
  }
  return characters;
}
export function wordContext(text, cursor = text.length) {
  const left = text.slice(0, cursor), prefix = left.match(/[\p{L}\p{M}\p{N}]*$/u)[0];
  const from = cursor - prefix.length;
  const tail = text.slice(cursor).match(/^[\p{L}\p{M}\p{N}]*/u)[0];
  const sentence = text.slice(0, from).split(/[.!?…\n]/u).at(-1);
  return { from, to: cursor + tail.length, prefix, previous: (sentence.match(letters) || []).map(normalizeWord).slice(-2) };
}
export function predictWords(model, character, text, cursor = text.length, limit = 5) {
  const context = wordContext(text, cursor), person = model.get(normalizeName(character));
  if (!person) return { ...context, suggestions: [] };
  const prefix = normalizeWord(context.prefix), prev = context.previous;
  const suggestions = [...person.words.values()].filter(w => w.norm.startsWith(prefix)).map(w => ({
    word: [...w.forms].sort((a,b) => b[1]-a[1] || a[0].localeCompare(b[0], 'es'))[0][0],
    count: w.count,
    pair: prev.length ? person.pairs.get(prev.at(-1) + '|' + w.norm) || 0 : 0,
    triple: prev.length > 1 ? person.triples.get(prev.join('|') + '|' + w.norm) || 0 : 0,
  })).sort((a,b) => b.triple-a.triple || b.pair-a.pair || b.count-a.count || a.word.localeCompare(b.word,'es')).slice(0,limit);
  return { ...context, suggestions };
}
export function completeWord(text, context, word) {
  if (/^\p{Lu}/u.test(context.prefix)) word = word[0].toLocaleUpperCase('es') + word.slice(1);
  const after = text.slice(context.to), space = !after || /^[\p{L}\p{N}]/u.test(after) ? ' ' : '';
  const inserted = word + space;
  return { text: text.slice(0, context.from) + inserted + after, cursor: context.from + inserted.length };
}
