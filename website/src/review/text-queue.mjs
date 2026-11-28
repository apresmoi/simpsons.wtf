import {pairId} from './pairs.mjs';
import {REVIEW_CHARACTERS} from './coverage.mjs';
export const tokens = text => (text || '').toLowerCase().normalize('NFC').match(/[\p{L}\p{N}]+/gu) || [];

/** Match a target exactly using two intact source spans from the same labeled speaker. */
export function buildTextQueue(catalog, targets, {joinPolicy=null}={}) {
  const pairs=[], skipped=[], seen=new Set();
  for (const target of targets) {
    const wanted=tokens(target.text), spans=new Map();
    const sources=(catalog.segments||[]).filter(s=>s.character===target.character && REVIEW_CHARACTERS.has(s.character));
    for(const s of sources) for(let i=0;i<(s.words||[]).length;i++) {
      const words=[]; const normalized=[];
      for(let j=i;j<s.words.length && normalized.length<=wanted.length;j++) {
        const w=s.words[j];
        if(w.speaker_uncertain || !Number.isFinite(w.start) || !Number.isFinite(w.end) || w.start<0 || w.end<=w.start || (words.length && (w.start<words.at(-1).end-.03 || w.start-words.at(-1).end>.5)))break;
        words.push(w);normalized.push(...tokens(w.word));
        if(!normalized.length)continue;
        const key=normalized.join(' ');
        if(!spans.has(key))spans.set(key,[]);
        spans.get(key).push({type:'dialogue',videoId:s.videoId,sourceId:s.id,character:s.character,text:words.map(w=>w.word).join(' '),start:words[0].start,end:w.end,srcStart:words[0].start,srcEnd:w.end,tokenFrom:i,tokenTo:j+1,stepId:'text-review',key:`${s.id}:${i}:${j+1}`,quality:words.reduce((n,x)=>n+(x.alignmentScore??x.probability??.3),0)/words.length});
      }
    }
    if(spans.has(wanted.join(' '))) {skipped.push({...target,reason:'already-contiguous'});continue;}
    const candidates=[];
    for(let split=1;split<wanted.length;split++) {
      for(const left of spans.get(wanted.slice(0,split).join(' '))||[]) for(const right of spans.get(wanted.slice(split).join(' '))||[]) {
        if(left.sourceId===right.sourceId && left.tokenTo===right.tokenFrom)continue;
        const join=joinPolicy?.(left,right);
        if(join && !join.allowed)continue;
        candidates.push({left,right,split,score:Math.min(split,wanted.length-split)*10+left.quality+right.quality-(join?.penalty||0)});
      }
    }
    candidates.sort((a,b)=>b.score-a.score);
    const best=candidates[0];
    if(!best) {skipped.push({...target,reason:'not-buildable-with-two-clips',missingWords:wanted.filter(w=>!spans.has(w))});continue;}
    const {left,right,split}=best,id=pairId(left,right);
    if(seen.has(id))continue;seen.add(id);
    pairs.push({id,character:target.character,targetText:target.text,left,right,boundary:[wanted[split-1],wanted[split]],identityStatus:'unverified'});
  }
  return {pairs,skipped,coverage:{pairs:pairs.length,targets:targets.length,characters:new Set(pairs.map(p=>p.character)).size}};
}
