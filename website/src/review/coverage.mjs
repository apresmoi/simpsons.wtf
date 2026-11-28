import {pairId} from './pairs.mjs';
export const REVIEW_CHARACTERS = new Set([
  'Homero', 'Marge', 'Bart', 'Lisa', 'Maggie', 'Abuelo',
  'Krusty', 'Smithers', 'Burns', 'Ned Flanders', 'Apu',
  'Milhouse', 'Nelson', 'Martin', 'Ralph', 'Jimbo', 'Dolph', 'Kearney',
  'Rod', 'Todd', 'Jessica Lovejoy',
]);
const norm = w => (w.norm || w.word || '').toLowerCase().normalize('NFC').replace(/[^\p{L}\p{N}]/gu,'');
/** Assemble observed word transitions using different source takes, never synthetic timestamps. */
export function buildCoverageQueue(catalog, limit = 12000) {
  const characters = new Map(), joins = new Map();
  for (const segment of catalog.segments || []) {
    if (!REVIEW_CHARACTERS.has(segment.character) || !/^[\w-]{11}$/.test(segment.videoId)) continue;
    const words = segment.words || [];
    const valid = w => w && norm(w) && Number.isFinite(w.start) && Number.isFinite(w.end) && w.start>=0 && w.end-w.start>=.02 && !w.speaker_uncertain;
    let group=characters.get(segment.character);
    if(!group) characters.set(segment.character,group={starts:new Map(),ends:new Map()});
    for(let i=0;i<words.length;i++) {
      if(valid(words[i]) && valid(words[i+1])) {
        const a=norm(words[i]),b=norm(words[i+1]),key=`${a}\0${b}`;
        const join=joins.get(key); if(join) join.frequency++; else joins.set(key,{a,b,frequency:1});
      }
      for(let size=1;size<=3&&i+size<=words.length;size++) {
        const chunk=words.slice(i,i+size);
        if(!chunk.every(valid) || chunk.some((w,j)=>j && (w.start<chunk[j-1].end-.03 || w.start-chunk[j-1].end>.35))) break;
        const start=chunk[0].start,end=chunk.at(-1).end;
        if(end-start>2.5) break;
        const clip={type:'dialogue',videoId:segment.videoId,sourceId:segment.id,character:segment.character,text:chunk.map(w=>w.word).join(' '),start,end,srcStart:start,srcEnd:end,tokenFrom:i,tokenTo:i+size,stepId:'coverage',key:`${segment.id}:${i}:${size}`};
        const quality=chunk.reduce((n,w)=>n+(w.alignmentScore??w.probability??.3),0)/size;
        for(const [map,key] of [[group.starts,norm(chunk[0])],[group.ends,norm(chunk.at(-1))]]) {
          if(!map.has(key))map.set(key,[]);
          map.get(key).push({clip,quality});
        }
      }
    }
  }
  // Bound alternatives per boundary word and favor stronger existing alignment evidence.
  for(const group of characters.values()) for(const map of [group.starts,group.ends]) for(const [key,takes] of map) {
    takes.sort((a,b)=>b.quality-a.quality || a.clip.key.localeCompare(b.clip.key));map.set(key,takes.slice(0,18));
  }
  const buckets=[];
  for(const [character,group] of characters) {
    const candidates=[];
    for(const {a,b,frequency} of joins.values()) {
      const left=group.ends.get(a),right=group.starts.get(b);if(!left||!right)continue;
      const variants=[];
      for(const l of left) for(const r of right) {
        if(l.clip.sourceId===r.clip.sourceId)continue;
        variants.push({left:l.clip,right:r.clip,score:l.quality+r.quality});
      }
      variants.sort((x,y)=>y.score-x.score);
      if(variants.length)candidates.push({a,b,frequency,variants:variants.slice(0,3),rarity:left.length+right.length});
    }
    candidates.sort((a,b)=>b.frequency-a.frequency || a.rarity-b.rarity || `${a.a} ${a.b}`.localeCompare(`${b.a} ${b.b}`));
    // Cover distinct boundaries first, then alternative takes of the same boundary.
    const pairs=[];
    for(let round=0;round<3;round++)for(const c of candidates)if(c.variants[round]) {
      const {left,right}=c.variants[round];pairs.push({id:pairId(left,right),character,left,right,boundary:[c.a,c.b],frequency:c.frequency,identityStatus:'unverified'});
    }
    if(pairs.length)buckets.push(pairs);
  }
  const pairs=[],seen=new Set();
  for(let round=0;;round++) {
    let added=false;
    for(const bucket of buckets) {
      const p=bucket[round];if(!p||seen.has(p.id))continue;
      seen.add(p.id);pairs.push(p);added=true;
    }
    if(!added)break;
  }
  // Keep character round-robin as the tie breaker for equally frequent joins.
  pairs.sort((a,b)=>b.frequency-a.frequency);
  pairs.splice(Math.max(0,Math.floor(limit)));
  return {pairs,coverage:{pairs:pairs.length,characters:new Set(pairs.map(p=>p.character)).size,videos:new Set(pairs.flatMap(p=>[p.left.videoId,p.right.videoId])).size,boundaries:new Set(pairs.map(p=>`${p.character}:${p.boundary.join(' ')}`)).size,words:new Set(pairs.flatMap(p=>p.boundary)).size}};
}
