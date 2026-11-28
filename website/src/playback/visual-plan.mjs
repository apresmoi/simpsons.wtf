import { clipDuration, normalizeName } from '../editor/compiler.mjs';

// Separate picture edits from the word-level sound edits. Catalog speaker labels
// are candidates, not proof that the character is visible or correctly named.
export function buildVisualPlan(clips, segments) {
  const shots = [];
  let time = 0;
  for (let i = 0; i < clips.length;) {
    const clip = clips[i];
    if (clip.type !== 'dialogue') { time += clipDuration(clip); i++; continue; }
    const start = time;
    do { time += clipDuration(clips[i++]); }
    while (i < clips.length && clips[i].type === 'dialogue' && clips[i].stepId === clip.stepId);
    const candidates = segments.filter(s => s.kind === 'youtube' && s.videoId &&
      normalizeName(s.character) === normalizeName(clip.character) &&
      s.visualReview?.status === 'verified' &&
      normalizeName(s.visualReview.speakingCharacter) === normalizeName(clip.character) &&
      Number.isFinite(s.visualReview.start) && Number.isFinite(s.visualReview.end) &&
      Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start &&
      !s.words?.some((w, n, words) => w.speaker_uncertain || (n && w.start - words[n - 1].end > .65)))
      .map(s => ({...s, start: Math.max(s.start, s.visualReview.start),
        end: Math.min(s.end, s.visualReview.end)})).filter(s => s.end > s.start);
    let cursor = start;
    while (cursor < time - .001) {
      const remaining = time - cursor;
      const sorted = candidates.filter(s => s.end - s.start >= remaining).sort((a, b) => {
        const da = a.end - a.start, db = b.end - b.start;
        const fit = Number(db >= remaining) - Number(da >= remaining);
        return fit || (da >= remaining && db >= remaining ? da - db : db - da) || a.id.localeCompare(b.id);
      });
      // An empty plan leaves the sounding source visible. Never invent visual
      // speaker evidence from dialogue labels or repeat the first sound cut.
      const source = sorted[0];
      if (!source) break;
      const duration = Math.min(remaining, source.end - source.start);
      shots.push({ key: `picture-${shots.length}`, stepId: clip.stepId,
        character: clip.character, videoId: source.videoId, sourceId: source.id || source.sourceId,
        start: source.start, end: source.start + duration, sourceEnd: source.end,
        timelineStart: cursor, timelineEnd: cursor + duration });
      cursor += duration;
    }
  }
  return shots;
}
