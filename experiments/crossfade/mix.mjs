// Two preloaded buffers, scheduled on one sample clock. Linear fades avoid gain overshoot.
export function crossfadePlan(durations, milliseconds) {
  if (durations.length !== 2 || durations.some(d => !Number.isFinite(d) || d <= 0)) throw new Error('Se necesitan dos clips válidos.');
  if (!Number.isFinite(milliseconds) || milliseconds < 0 || milliseconds > 80) throw new Error('Mezcla fuera de rango.');
  const overlap = Math.min(milliseconds / 1000, ...durations.map(d => d / 2));
  return { overlap, starts: [0, durations[0] - overlap], duration: durations[0] + durations[1] - overlap };
}
export function scheduleMix(context, buffers, milliseconds, start = context.currentTime + .05) {
  const plan = crossfadePlan(buffers.map(b => b.duration), milliseconds);
  const sources = buffers.map((buffer, i) => {
    const source = context.createBufferSource(), gain = context.createGain();
    source.buffer = buffer;
    source.connect(gain); gain.connect(context.destination);
    const at = start + plan.starts[i];
    gain.gain.setValueAtTime(i === 1 && plan.overlap ? 0 : 1, at);
    if (plan.overlap) {
      if (i === 0) {
        gain.gain.setValueAtTime(1, at + buffer.duration - plan.overlap);
        gain.gain.linearRampToValueAtTime(0, at + buffer.duration);
      } else gain.gain.linearRampToValueAtTime(1, at + plan.overlap);
    }
    source.start(at);
    source.onended = () => { source.disconnect(); gain.disconnect(); };
    return source;
  });
  return { ...plan, sources, stop() { sources.forEach(s => { try { s.stop(); } catch {} }); } };
}
