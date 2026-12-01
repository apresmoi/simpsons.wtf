/** Exact, directional cut reviews. Suggested trims never modify the originals. */
export const REVIEW_STORAGE_KEY = 'simpsons.wtf:pair-reviews:v1';
const MODES = ['audio', 'audiovisual', 'visual'];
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
  if (clip.cutBad != null && clip.cutBad !== true) return false;
  if (clip.actualCharacter != null && (!text(clip.actualCharacter) || !clip.actualCharacter.trim() || clip.characterCorrect !== false)) return false;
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

export function shotId(clip) {
  return `shot-v1:${JSON.stringify(cutIdentity(clip))}`;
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
  if (!record || !MODES.includes(record.mode) || !VERDICTS.includes(record.verdict)
    || !Array.isArray(record.issues) || !record.issues.every(text)
    || !text(record.notes) || !text(record.createdAt)
    || !/^\d{4}-\d{2}-\d{2}T/.test(record.createdAt) || !Number.isFinite(Date.parse(record.createdAt))) return false;
  if (record.mode === 'visual') {
    return Boolean(validClip(record.shot) && record.pairId === shotId(record.shot));
  }
  return Boolean(validClip(record.left) && validClip(record.right)
    && record.left.character === record.right.character
    && (record.middle
      ? validClip(record.middle) && record.middle.character === record.left.character
        && typeof record.targetText === 'string' && Boolean(record.targetText.trim())
        && record.pairId === wordTrialId(record)
      : record.pairId === pairId(record.left, record.right))
    && SIDES.includes(record.problemSide)
    && text(record.heardBefore) && text(record.heardAfter));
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

export function completedAudition(review) {
  const audition = review.audition;
  if (review.mode === 'visual') {
    const effective = effectiveCut(review.shot);
    if (!audition || audition.completed !== true || audition.failed !== false
      || audition.part !== 'shot' || audition.mode !== 'visual' || audition.pairId !== review.pairId
      || review.issues.includes('buffering')
      || !Array.isArray(audition.requested) || audition.requested.length !== 1) return false;
    if (audition.cuts != null && (!Array.isArray(audition.cuts) || audition.cuts.length !== 1
      || audition.cuts.some(cut => !cut || cut.overshoot))) return false;
    const requested = audition.requested[0];
    return requested?.videoId === effective.videoId && requested.start === effective.start && requested.end === effective.end;
  }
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
    if (review.middle || review.mode === 'visual' || !validateAnnotation(review) || pairId(effectiveCut(review.left), effectiveCut(review.right)) !== id) continue;
    const stamp = Date.parse(review.createdAt);
    if (latest[review.mode] == null || stamp >= latest[review.mode]) {
      latest[review.mode] = stamp;
      result[review.mode] = completedAudition(review) ? review.verdict : 'unknown';
    }
  }
  return result;
}

const reviewKey = (review) => JSON.stringify([review.pairId, review.mode, review.createdAt]);

/** Union of review lists, one copy per (pair, mode, time), oldest first. Invalid records are dropped. */
export function mergeReviews(...lists) {
  const byKey = new Map();
  for (const list of lists) for (const review of Array.isArray(list) ? list : [])
    if (validateAnnotation(review)) byKey.set(reviewKey(review), review);
  return [...byKey.values()].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)).map(clone);
}

const CLIP_FIELDS = ['type', 'videoId', 'sourceId', 'character', 'start', 'end', 'srcStart', 'srcEnd', 'srcFrom', 'srcTo', 'proposedStart', 'proposedEnd', 'proposedText', 'characterCorrect', 'actualCharacter', 'cutBad'];
const keep = (obj, fields) => Object.fromEntries(fields.filter((k) => obj[k] !== undefined).map((k) => [k, obj[k]]));

/** What the editor needs from a label; notes and playback telemetry stay in the committed file only. */
export function compactReview(review) {
  const clip = (c) => c && keep(c, CLIP_FIELDS);
  if (review.mode === 'visual') {
    return { ...keep(review, ['pairId', 'mode', 'verdict', 'createdAt']),
      shot: clip(review.shot), issues: review.issues, notes: '',
      audition: keep(review.audition || {}, ['pairId', 'mode', 'part', 'completed', 'failed', 'requested']) };
  }
  return { ...keep(review, ['pairId', 'targetText', 'mode', 'verdict', 'problemSide', 'createdAt', 'blend']),
    left: clip(review.left), ...(review.middle && { middle: clip(review.middle) }), right: clip(review.right),
    issues: review.issues, heardBefore: '', heardAfter: '', notes: '',
    audition: keep(review.audition || {}, ['pairId', 'mode', 'part', 'completed', 'failed', 'requested']) };
}
