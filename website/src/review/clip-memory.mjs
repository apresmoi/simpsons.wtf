// Clip-level fixes (edges, text, real speaker) follow the clip: the same words of the same source
// carry the same audio and text, so a fix made in one pair is reused in every other pair that contains them.
import { validateAnnotation } from './pairs.mjs';

export const clipKey = (clip) => clip?.sourceId && Number.isInteger(clip.srcFrom) && Number.isInteger(clip.srcTo)
  ? `${clip.sourceId}#${clip.srcFrom}-${clip.srcTo}` : null;
const FIELDS = ['proposedStart', 'proposedEnd', 'proposedText', 'characterCorrect', 'actualCharacter'];

/** Latest judgement of each clip, as the fields the reviewer set (empty when they accepted it as is). */
export function clipMemory(reviews) {
  const memory = new Map();
  const ordered = reviews.filter(validateAnnotation).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  for (const review of ordered) for (const clip of [review.left, review.middle, review.right]) {
    const key = clipKey(clip);
    if (key) memory.set(key, Object.fromEntries(FIELDS.filter((f) => clip[f] != null).map((f) => [f, clip[f]])));
  }
  return memory;
}

/** True when a clip in this item was already heard as someone other than the item's character. */
export function heardAsSomeoneElse(item, memory) {
  return [item.left, item.middle, item.right].some((clip) => {
    const fix = memory.get(clipKey(clip));
    return fix?.characterCorrect === false && fix.actualCharacter !== item.character;
  });
}
