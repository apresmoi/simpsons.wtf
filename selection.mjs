export function timeSelection(a, b, duration) {
  const start = Math.max(0, Math.min(duration, Math.min(a, b)));
  const end = Math.max(0, Math.min(duration, Math.max(a, b)));
  return Number.isFinite(start + end) && end - start >= .04 ? {start, end} : null;
}
export function clipToSelection(clip, base, selection) {
  if (!selection) return clip;
  const duration = Math.min(clip.end - clip.start, selection.end - base);
  if (duration <= 0 || base + duration <= selection.start) return null;
  return {...clip, end: clip.start + duration,
    ...(clip.visual ? {visual: {...clip.visual, end: Math.min(clip.visual.end, clip.visual.start + duration)}} : {})};
}
