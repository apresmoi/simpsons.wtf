/** Exact, directional cut reviews. Suggested trims never modify the originals. */
export const REVIEW_STORAGE_KEY = 'simpsons.wtf:pair-reviews:v1';
const MODES = ['audio', 'audiovisual'];
const VERDICTS = ['good', 'bad', 'unsure'];
const SIDES = ['left', 'right', 'both', 'join', 'none'];
const clone = (value) => JSON.parse(JSON.stringify(value));
const text = (value) => typeof value === 'string';
const time = (value) => Number.isFinite(value) && value >= 0;

function validClip(clip) {
  if (!clip || !text(clip.videoId) || !clip.videoId.trim() || !text(clip.character) || !clip.character.trim()
    || !time(clip.start) || !time(clip.end) || clip.end <= clip.start) return false;
  if (clip.proposedText != null && (!text(clip.proposedText) || !clip.proposedText.trim())) return false;
  if (clip.characterCorrect != null && typeof clip.characterCorrect !== 'boolean') return false;
  if (clip.sourceId != null && !text(clip.sourceId)) return false;
  if (clip.proposedStart != null && !time(clip.proposedStart)) return false;
  if (clip.proposedEnd != null && !time(clip.proposedEnd)) return false;
  return (clip.proposedEnd ?? clip.end) > (clip.proposedStart ?? clip.start);
}

function cutIdentity(clip) {
  return [clip.videoId, clip.sourceId ?? null, clip.character, clip.start, clip.end];
}

export function pairId(left, right) {
  return `pair-v1:${JSON.stringify([cutIdentity(left), cutIdentity(right)])}`;
}

export function wordTrialId({targetText, left, middle, right}) {
  return `word-trial-v1:${JSON.stringify([targetText, ...[left, middle, right].map(cutIdentity)])}`;
}

export function buildPairQueue(clips, limit = 20) {
  if (!Array.isArray(clips) || !Number.isFinite(limit) || limit <= 0) return [];
  const queue = [], seen = new Set();
  for (let index = 1; index < clips.length && queue.length < Math.floor(limit); index++) {
    const left = clips[index - 1], right = clips[index];
    if (left?.type !== 'dialogue' || right?.type !== 'dialogue'
      || left.stepId == null || left.stepId !== right.stepId
      || !validClip(left) || !validClip(right) || left.character !== right.character) continue;
    const id = pairId(left, right);
    if (seen.has(id)) continue;
    seen.add(id);
    queue.push({ id, character: left.character, left: clone(left), right: clone(right) });
  }
  return queue;
}

export function validateAnnotation(record) {
  return Boolean(record && validClip(record.left) && validClip(record.right)
    && record.left.character === record.right.character
    && (record.middle
      ? validClip(record.middle) && record.middle.character === record.left.character
        && typeof record.targetText === 'string' && Boolean(record.targetText.trim())
        && record.pairId === wordTrialId(record)
      : record.pairId === pairId(record.left, record.right))
    && MODES.includes(record.mode) && VERDICTS.includes(record.verdict)
    && SIDES.includes(record.problemSide)
    && Array.isArray(record.issues) && record.issues.every(text)
    && text(record.heardBefore) && text(record.heardAfter) && text(record.notes)
    && text(record.createdAt) && /^\d{4}-\d{2}-\d{2}T/.test(record.createdAt)
    && Number.isFinite(Date.parse(record.createdAt)));
}

function readRecords(storage) {
  let raw;
  try { raw = storage.getItem(REVIEW_STORAGE_KEY); }
  catch (error) { throw new Error(`Cannot read pair reviews: ${error.message}`, { cause: error }); }
  if (raw == null) return [];
  let records;
  try { records = JSON.parse(raw); }
  catch (error) { throw new Error('Saved pair reviews contain invalid JSON. Export or repair the saved data before adding reviews.', { cause: error }); }
  if (!Array.isArray(records)) throw new Error('Saved pair reviews must be an array. Existing data was not changed.');
  return records;
}

export function loadReviews(storage) {
  return readRecords(storage).filter(validateAnnotation).map(clone);
}

export function saveReview(storage, record) {
  if (!validateAnnotation(record)) throw new Error('Invalid pair review. Check the original cuts, verdict, and timestamp.');
  const saved = clone(record);
  const reviews = readRecords(storage);
  reviews.push(saved);
  try { storage.setItem(REVIEW_STORAGE_KEY, JSON.stringify(reviews)); }
  catch (error) { throw new Error(`Cannot save pair review: ${error.message}`, { cause: error }); }
  return saved;
}

function effectiveCut(clip) {
  return {...clip, start: clip.proposedStart ?? clip.start, end: clip.proposedEnd ?? clip.end};
}

function completedAudition(review) {
  const audition = review.audition;
  const effective = [effectiveCut(review.left), effectiveCut(review.right)];
  if (!audition || audition.completed !== true || audition.failed !== false
    || audition.part !== 'pair' || audition.mode !== review.mode || audition.pairId !== review.pairId
    || review.issues.includes('buffering')
    || !Array.isArray(audition.requested) || audition.requested.length !== 2) return false;
  // Telemetry is optional; when present, a skipped cut cannot qualify as a complete audition.
  if (audition.cuts != null && (!Array.isArray(audition.cuts) || audition.cuts.length !== 2
    || audition.cuts.some(cut => !cut || cut.overshoot))) return false;
  return effective.every((clip, index) => {
    const requested = audition.requested[index];
    return requested?.videoId === clip.videoId && requested.start === clip.start && requested.end === clip.end;
  });
}

/** Unknown is deliberately distinct from a positive review. Modes never override each other. */
export function pairPreference(left, right, reviews) {
  const result = { audio: 'unknown', audiovisual: 'unknown' };
  if (!validClip(left) || !validClip(right) || !Array.isArray(reviews)) return result;
  const id = pairId(effectiveCut(left), effectiveCut(right)), latest = {};
  for (const review of reviews) {
    if (review.middle || !validateAnnotation(review) || pairId(effectiveCut(review.left), effectiveCut(review.right)) !== id) continue;
    const stamp = Date.parse(review.createdAt);
    if (latest[review.mode] == null || stamp >= latest[review.mode]) {
      latest[review.mode] = stamp;
      result[review.mode] = completedAudition(review) ? review.verdict : 'unknown';
    }
  }
  return result;
}
