// How two dialogue clips meet: the next clip starts `overlap` seconds early, and
// volume hands over with an equal-power curve over `fade` seconds, so loudness holds steady.
export const BLEND_MAX = 0.25;
// The setting heard most often on good labels; used for joins nobody has labeled yet.
export const DEFAULT_BLEND = Object.freeze({ overlap: 0.04, fade: 0.105 });
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : 0));

/** Seconds for one clip: `into` is the join before it, `out` the join after it. */
export function blendTimes(into, out, length) {
  const cap = Math.max(0, length / 2);
  return { overlap: clamp(out?.overlap, 0, cap), fadeIn: clamp(into?.fade, 0, cap), fadeOut: clamp(out?.fade, 0, cap) };
}

/** Volume 0..1: fades in over the first `fadeIn` seconds played, out over the last `fadeOut` seconds before `end`. */
export function joinGain(ct, end, played, fadeIn, fadeOut) {
  const rise = fadeIn > 0 ? Math.sin(Math.PI / 2 * clamp(played / fadeIn, 0, 1)) : 1;
  const fall = fadeOut > 0 ? Math.cos(Math.PI / 2 * clamp((ct - (end - fadeOut)) / fadeOut, 0, 1)) : 1;
  return rise * fall;
}

/** A saved join shape, or null for a plain cut. */
export function normalizeBlend(blend) {
  const overlap = Math.round(clamp(blend?.overlap, 0, BLEND_MAX) * 1000) / 1000;
  const fade = Math.round(clamp(blend?.fade, 0, BLEND_MAX) * 1000) / 1000;
  return overlap || fade ? { overlap, fade } : null;
}

/** Smooths YouTube's media time, which updates in jumps: extrapolates from the last change at 1x speed. */
export function mediaClock(now) {
  let last = null;
  return (ct) => {
    const t = now();
    if (!last || Math.abs(ct - last.ct) > 0.001) last = { ct, at: t };
    return last.ct + (t - last.at) / 1000;
  };
}
