// Explicit editable pauses, never gaps between words in the same intervention.
export function withBreathingRoom(steps, makePause) {
  const out = [];
  for (const step of steps) {
    const previous = out.at(-1);
    if (previous?.type === 'dialogue' && previous.text?.trim() && step.type === 'dialogue' && step.text?.trim()) {
      out.push(makePause({ type: 'pause', duration: .25, visualId: null }));
    }
    out.push(step);
  }
  return out;
}
