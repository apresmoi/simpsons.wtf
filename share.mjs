import { parseStory, LIMITS } from './story.mjs';

const MAX_TOKEN = 180000;
async function transform(bytes, stream, max) {
  const reader = new Blob([bytes]).stream().pipeThrough(stream).getReader();
  const chunks = []; let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > max) throw new Error('Esta historia es demasiado grande para un enlace.');
      chunks.push(value);
    }
  } finally { await reader.cancel(); }
  const out = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length; }
  return out;
}
const segmentIdentity = s => [s.id,s.kind,s.videoId,s.character,!!s.atomic,s.words.map(w=>[w.word,w.start,w.end])];
const visualIdentity = v => [v.id,v.kind,v.videoId,v.start,v.end];
async function digest(segments, visuals) {
  const bytes = new TextEncoder().encode(JSON.stringify([segments.map(segmentIdentity),visuals.map(visualIdentity)]));
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).map(x=>x.toString(16).padStart(2,'0')).join('').slice(0,32);
}
export async function encodeStory(story, catalog = null) {
  parseStory(story);
  const { exportedAt, note, duration, playable, ...full } = story;
  let data=full, version='1';
  if(catalog && story.mode === 'real') {
    const segments=story.segments.map(s=>catalog.segments.find(x=>x.id===s.id));
    const visuals=story.visuals.map(v=>catalog.visuals.find(x=>x.id===v.id));
    if(segments.every(Boolean)&&visuals.every(Boolean) && await digest(segments,visuals)===await digest(story.segments,story.visuals)) {
      data={t:story.title,s:story.steps,r:story.trims,g:segments.map(s=>s.id),v:visuals.map(v=>v.id),h:await digest(segments,visuals)};
      version='2';
    }
  }
  const bytes = await transform(new TextEncoder().encode(JSON.stringify(data)), new CompressionStream('gzip'), MAX_TOKEN * .75);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return version + '.' + btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}
export async function decodeStory(token, catalog = null) {
  if (typeof token !== 'string' || token.length > MAX_TOKEN || !/^[12]\.[A-Za-z0-9_-]+$/.test(token)) throw new Error('Enlace de historia inválido.');
  const binary = atob(token.slice(2).replaceAll('-', '+').replaceAll('_', '/'));
  const bytes = Uint8Array.from(binary, c => c.charCodeAt(0));
  const raw = await transform(bytes, new DecompressionStream('gzip'), LIMITS.bytes);
  let data = JSON.parse(new TextDecoder().decode(raw));
  if(token.startsWith('2.')) {
    if(!catalog || !Array.isArray(data.g) || !Array.isArray(data.v)) throw new Error('Falta el catálogo de esta historia.');
    const segments=data.g.map(id=>catalog.segments.find(s=>s.id===id));
    const visuals=data.v.map(id=>catalog.visuals.find(v=>v.id===id));
    if(!segments.every(Boolean)||!visuals.every(Boolean)||await digest(segments,visuals)!==data.h) throw new Error('El catálogo de esta historia cambió.');
    data={format:'simpsons-story',version:1,mode:'real',synthetic:false,title:data.t,steps:data.s,trims:data.r,segments,visuals,videos:[...new Set([...segments,...visuals].map(x=>x.videoId))]};
  }
  parseStory(data);
  return data;
}
export async function storyURL(story, base, catalog = null) {
  const url = new URL(base); url.search = ''; url.hash = 's=' + await encodeStory(story, catalog);
  return url.href;
}
