// One audio clock for every cut. Static PCM chunks preserve source sample offsets.
export function audioSlices(clips, position, manifest) {
  let base = 0; const slices = [];
  for (const clip of clips) {
    const duration = clip.end - clip.start;
    const skip = Math.max(0, position - base);
    const audible = clip.type === 'dialogue' || (clip.type === 'action' && clip.sound);
    if (audible && skip < duration) {
      const source = manifest.sources[clip.videoId];
      if (!source || clip.start < 0 || clip.end > source.duration + .001) throw new Error('Audio local no disponible para esta escena.');
      let cursor = clip.start + skip;
      while (cursor < clip.end - .000001) {
        const chunk = Math.floor(cursor / manifest.chunkSeconds);
        const end = Math.min(clip.end, (chunk + 1) * manifest.chunkSeconds);
        slices.push({key:`${clip.videoId}/${chunk}`, offset:cursor-chunk*manifest.chunkSeconds,
          at:base+cursor-clip.start-position, duration:end-cursor,
          fadeIn:cursor === clip.start + skip, fadeOut:end === clip.end});
        cursor = end;
      }
    }
    base += duration;
  }
  return {slices, duration:Math.max(0, base-position)};
}
export function scheduleAudio(context, plan, buffers, at = context.currentTime + .1) {
  const nodes = [];
  for (const slice of plan.slices) {
    const buffer = buffers.get(slice.key);
    if (!buffer || slice.offset + slice.duration > buffer.duration + .002) throw new Error('Recorte de audio fuera de rango.');
  }
  for (const slice of plan.slices) {
    const source = context.createBufferSource(), gain = context.createGain();
    source.buffer = buffers.get(slice.key); source.connect(gain); gain.connect(context.destination);
    const start = at + slice.at, end = start + slice.duration;
    // Tiny edge ramps suppress clicks without overlapping adjacent spoken sounds.
    const ramp = Math.min(.003, slice.duration / 4);
    gain.gain.setValueAtTime(slice.fadeIn ? 0 : 1, start);
    if (slice.fadeIn) gain.gain.linearRampToValueAtTime(1, start+ramp);
    if (slice.fadeOut) { gain.gain.setValueAtTime(1, end-ramp); gain.gain.linearRampToValueAtTime(0, end); }
    source.start(start, slice.offset, slice.duration);
    source.onended = () => { source.disconnect(); gain.disconnect(); };
    nodes.push(source);
  }
  return { at, duration:plan.duration, stop() { for (const node of nodes) { try { node.stop(); } catch {} } } };
}
export class ContinuousAudio {
  constructor() { this.context = null; this.cache = new Map(); this.run = null; }
  async unlock() {
    this.context ||= new AudioContext();
    await this.context.resume();
  }
  async prepare(clips, position) {
    this.manifest ||= await fetch('./dataset/playback-audio/manifest.json', {signal:AbortSignal.timeout(12000)}).then(r=>{if(!r.ok)throw new Error('No se pudo cargar el audio.');return r.json();});
    const plan = audioSlices(clips, position, this.manifest);
    const keys = [...new Set(plan.slices.map(s=>s.key))];
    if(keys.length>60) throw new Error('La escena necesita demasiado audio para precargarlo completo.');
    // Bound retained memory between stories; never evict buffers needed by this plan.
    for (const key of this.cache.keys()) if (!keys.includes(key)) this.cache.delete(key);
    const buffers = new Map();
    let cursor=0;
    await Promise.all(Array.from({length:Math.min(4, keys.length)}, async()=>{
      while(cursor<keys.length) {
        const key=keys[cursor++];
        let buffer=this.cache.get(key);
        if(!buffer) {
          const response=await fetch(`./dataset/playback-audio/${key}.wav`, {signal:AbortSignal.timeout(12000)});
          if(!response.ok) throw new Error('No se pudo precargar el audio.');
          buffer=await this.context.decodeAudioData(await response.arrayBuffer());
          this.cache.set(key,buffer);
        }
        buffers.set(key,buffer);
      }
    }));
    return {plan,buffers};
  }
  start(prepared) { this.stop(); this.run=scheduleAudio(this.context, prepared.plan, prepared.buffers); return this.run; }
  stop() { this.run?.stop(); this.run=null; }
}
