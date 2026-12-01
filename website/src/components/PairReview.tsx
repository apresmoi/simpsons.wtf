import { useEffect, useMemo, useState, type ReactNode } from 'react';
import '../review/review.css';
import { AudioCutTimeline } from './AudioCutTimeline';
import { clipMemory, ruledOut } from '../review/clip-memory.mjs';
import { BLEND_MAX, DEFAULT_BLEND, normalizeBlend } from '../playback/blend.mjs';

type Blend = {overlap: number; fade: number};
const NO_BLEND: Blend = {overlap: 0, fade: 0};
const PRESETS: [string, Blend][] = [['Hard cut', NO_BLEND], ['Soft edges', {overlap: 0, fade: .02}], ['Default', DEFAULT_BLEND], ['Crossfade', {overlap: .05, fade: .05}], ['Long blend', {overlap: .1, fade: .1}]];
const ms = (s: number) => Math.round(s * 1000);
type Mode = 'audio' | 'audiovisual';
type Part = 'pair' | 'left' | 'middle' | 'right';
const sides = ['left','right'] as const;
const trialSides = ['left','middle','right'] as const;
type Props = { allReviews?: any[]; characters?: string[]; wordTrials?: boolean; queueKey?: string; queue: any[]; reviews: any[]; preview: ReactNode; onPlay: (pair: any, part: Part, mode: Mode) => void; head?: (index: number) => number | null; mode: Mode; onStop: () => void; onSave: (record: any) => void; onClose: () => void; playing: boolean; error?: string };
const words = (c: any) => c.text || c.word || 'Clip';
export function PairReview({allReviews=[],characters=[],wordTrials,queueKey,queue,reviews,preview,onPlay,head,mode,onStop,onSave,onClose,playing,error}: Props) {
  const progressKey = `simpsons.wtf:review-progress:${mode}:${queueKey || queue.map(p=>p.id).join('|')}`;
  // Every review, both modes: a clip fixed anywhere is fixed everywhere.
  const memory = useMemo(() => clipMemory(allReviews), [allReviews]);
  const skipFrom = (n:number, known=memory) => { while (n < queue.length && ruledOut(queue[n], known)) n++; return n; };
  const [index,setIndex] = useState(() => {
    try { const saved = Number(localStorage.getItem(progressKey)); let n = Number.isInteger(saved) && saved >= 0 && saved <= queue.length ? saved : 0; const rated = new Set(reviews.filter(r=>r.mode===mode && ['good','bad'].includes(r.verdict)).map(r=>r.pairId)); while(n<queue.length && (rated.has(queue[n].id) || ruledOut(queue[n], memory)))n++; return n; } catch { return 0; }
  });
  const [bounds,setBounds] = useState<Record<string,number>>({});
  const [texts,setTexts] = useState<Record<string,string>>({});
  const [wrongCharacter,setWrongCharacter] = useState({left:false,middle:false,right:false});
  const [actual,setActual] = useState<Record<string,string>>({});
  const [localError,setLocalError] = useState('');
  const [blend,setBlendState] = useState<Blend>({...DEFAULT_BLEND});
  const [blendSource,setBlendSource] = useState<string>('');
  const [blendDirty,setBlendDirty] = useState(false);
  const [played,setPlayed] = useState<Part>('pair');
  const setBlend = (next: Blend) => { onStop(); setBlendDirty(true); setBlendSource(''); setBlendState(next); };
  const pair = queue[index];
  const parts = pair?.middle ? trialSides : sides;
  const remembered = (part:string) => (pair && memory.get(pair[part])) || null;
  // Start each pair from what was already decided about its clips; the reviewer only fine-tunes.
  useEffect(()=>{
    const b:Record<string,number>={}, t:Record<string,string>={}, w:any={left:false,middle:false,right:false}, a:Record<string,string>={};
    for (const part of parts) {
      const fix = remembered(part); if (!fix) continue;
      if (fix.proposedStart != null && fix.proposedStart !== pair[part].start) b[part+'Start'] = fix.proposedStart;
      if (fix.proposedEnd != null && fix.proposedEnd !== pair[part].end) b[part+'End'] = fix.proposedEnd;
      if (fix.proposedText) t[part] = fix.proposedText;
      if (fix.characterCorrect === false) { w[part] = true; if (fix.actualCharacter) a[part] = fix.actualCharacter; }
    }
    setBounds(b); setTexts(t); setWrongCharacter(w); setActual(a); setLocalError('');
    setBlendDirty(false);
    // Load exact/edge/cut-memory crossfade if known, otherwise clean default (never stuck on the previous pair).
    const known = pair && !pair.middle ? memory.blendFor(pair.left, pair.right) : null;
    setBlendState(known ? known.blend ?? NO_BLEND : {...DEFAULT_BLEND});
    setBlendSource(known ? known.source : '');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[pair?.id,mode]);
  // If labels finish syncing from the server after this pair mounts, load its saved crossfade unless edited.
  useEffect(()=>{
    if (!pair || pair.middle || blendDirty) return;
    const known = memory.blendFor(pair.left, pair.right);
    setBlendState(known ? known.blend ?? NO_BLEND : {...DEFAULT_BLEND});
    setBlendSource(known ? known.source : '');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[memory]);
  const move=(n:number,forward=true,known=memory)=>{onStop();if(forward)n=skipFrom(n,known);setIndex(n);try {localStorage.setItem(progressKey,String(n));} catch { /* Reviews still report storage errors when saved. */ }};
  const adjusted=()=>({...pair,blend:normalizeBlend(blend),...Object.fromEntries(parts.map(part=>[part,{
    ...pair[part],start:bounds[part+'Start']??pair[part].start,end:bounds[part+'End']??pair[part].end,
  }]))});
  function play(part:Part='pair') {setLocalError('');setPlayed(part);onPlay(adjusted(),part,mode);}
  const headFor=(part:string)=>()=>{const i=played==='pair'?parts.indexOf(part as any):played===part?0:-1;return i<0||!head?null:head(i);};
  function save(value: 'good'|'bad', badCut?: string) {
    try {
      const record:any={...(normalizeBlend(blend)&&{blend:normalizeBlend(blend)}),pairId:pair.id,targetText:pair.targetText,mode,verdict:value,problemSide:value==='good'?'none':'join',issues:[],heardBefore:'',heardAfter:'',notes:'',createdAt:new Date().toISOString()};
      for(const part of parts) {record[part]={...pair[part]}; if(texts[part]!=null) { if(!texts[part].trim()) throw Error('Clip text cannot be empty.'); record[part].proposedText=texts[part].trim(); } if(part===badCut) record[part].cutBad=true; if(wrongCharacter[part]) { record[part].characterCorrect=false; if(actual[part]) record[part].actualCharacter=actual[part]; }for(const e of ['Start','End']) if(bounds[part+e]!=null) record[part]['proposed'+e]=bounds[part+e];}
      onSave(record);move(index+1,true,clipMemory([...allReviews,record]));
    } catch(e) {setLocalError((e as Error).message);}
  }
  return <section className="pair-review" aria-label={mode==='audio'?'Label audio':'Label video and audio'}>
    <div className="pr-top"><button className="btn" onClick={onClose}>← Back to editor</button><span>{pair ? `${index+1} / ${queue.length}` : 'Finished'}</span></div>
    <h1>{wordTrials?'Build a word':mode==='audio'?'Audio review':'Video + audio review'}</h1><p className="pr-subtitle">{wordTrials?'Trim the donor words to the sounds you want, then play the full sequence.':mode==='audio'?'Listen, adjust the edges if needed, then rate the pair.':'Watch the two clips. Do the picture and voice match?'}</p>
    {!pair?<div className="pr-complete"><h2>{queue.length?'All done for now':'No clips to label yet'}</h2><p>{reviews.length} labels saved in this browser.</p></div>:<>
      <div className="pr-listen"><div className="pr-caption"><span>{pair.character}</span></div>
      <p className="pr-subtitle">{pair.targetText}</p>
      {pair.uses>0 && <p className="pr-impact">Used in {pair.uses} phrase{pair.uses===1?'':'s'}{pair.completes>0 && ` · finishes ${pair.completes}`}</p>}
      <h2>{parts.map((part,i)=><span key={part}>{i>0 && <span className="pr-join"> / </span>}{texts[part]??words(pair[part])}</span>)}</h2>
      {preview}

      </div>
      <div className="pr-timelines" role="group" aria-label="Audio timeline">{parts.map((part,i)=><AudioCutTimeline key={`${pair.id}:${part}`} clip={pair[part]} label={['First clip','Second clip','Third clip'][i]+(remembered(part)?' · fixed earlier':'')} head={headFor(part)}
        overlap={i<parts.length-1?Math.min(blend.overlap,(bounds[part+'End']??pair[part].end)-(bounds[part+'Start']??pair[part].start)):0}
        start={bounds[part+'Start']??pair[part].start} end={bounds[part+'End']??pair[part].end}
        onChange={(edge,value)=>{onStop();setLocalError('');setBounds(old=>({...old,[part+(edge==='start'?'Start':'End')]:value}));}}
        />)}</div>
      {mode==='audio' && <div className="pr-blend" role="group" aria-label="How the clips meet">
        <div className="pr-blend-presets"><span>How the clips meet{blendSource==='pair'||blendSource==='edge'?' · saved':blendSource==='cut'?' · from cut memory':''}</span>{PRESETS.map(([name,value])=><button key={name} className="btn" aria-pressed={blend.overlap===value.overlap&&blend.fade===value.fade} onClick={()=>setBlend(value)}>{name}</button>)}</div>
        {(['overlap','fade'] as const).map(key=><label key={key} className="pr-blend-slider">
          <span>{key==='overlap'?'Overlap':'Fade'}<small>{key==='overlap'?'next clip starts this early':'how long the volume hands over'}</small></span>
          <input type="range" min={0} max={ms(BLEND_MAX)} step={5} value={ms(blend[key])} onChange={e=>setBlend({...blend,[key]:Number(e.target.value)/1000})}/>
          <b>{ms(blend[key])} ms</b>
        </label>)}
      </div>}
      <div className="pr-nav pr-solo">{parts.map((part,i)=><button className="btn" key={part} onClick={()=>play(part)}>▶ {wordTrials?`Play clip ${i+1}`:`Play “${texts[part]??words(pair[part])}” alone`}</button>)}</div>
      <div className="pr-texts">{parts.map(part=><label key={part}>{part==='left'?'Left clip text':part==='middle'?'Middle clip text':'Right clip text'}<input value={texts[part]??words(pair[part])} onChange={e=>setTexts(old=>({...old,[part]:e.target.value}))}/></label>)}</div>
      <div className="pr-identity" role="group" aria-label="Wrong character">
        <span>Wrong character?</span>
        {parts.map(part=><button className="btn" key={part} aria-pressed={wrongCharacter[part]}
          onClick={()=>setWrongCharacter(old=>({...old,[part]:!old[part]}))}>
          {part==='left'?'Left clip':part==='middle'?'Middle clip':'Right clip'}
        </button>)}
        {!wordTrials && <button className="btn" aria-pressed={wrongCharacter.left&&wrongCharacter.right}
          onClick={()=>setWrongCharacter(old=>({...old,left:!(old.left&&old.right),right:!(old.left&&old.right)}))}>Both</button>}
      </div>
      {parts.some(part=>wrongCharacter[part]) && <div className="pr-actual" role="group" aria-label="Who is speaking">
        {parts.filter(part=>wrongCharacter[part]).map(part=><label key={part}>
          Who is it? <span className="pr-actual-side">{part==='left'?'Left':part==='middle'?'Middle':'Right'} clip</span>
          <select value={actual[part]??''} onChange={e=>setActual(old=>({...old,[part]:e.target.value}))}>
            <option value="">Don't know</option>
            {characters.filter(c=>c!==pair[part].character).map(c=><option key={c} value={c}>{c}</option>)}
          </select>
        </label>)}
      </div>}
      <div className="pr-verdict">      <button className="btn accent pr-play" onClick={()=>playing?onStop():play()}>{playing?'Stop':mode==='audio'?'▶ Play audio':'▶ Play video + audio'}</button><button className="btn accent" onClick={()=>save('good')}>✓ Sounds good</button><button className="btn" onClick={()=>save('bad')}>Sounds bad</button>{parts.map(part=><button key={part} className="btn pr-badcut" title="Never use this cut again, in any pair or scene" onClick={()=>save('bad',part)}>✗ “{texts[part]??words(pair[part])}” bad everywhere</button>)}<button className="btn" disabled={!Object.keys(bounds).length} onClick={()=>{onStop();setBounds({});}}>Reset cuts</button></div>
      {(localError||error)&&<p role="alert" className="pr-error">{localError||error}</p>}
      <div className="pr-nav"><button className="btn" disabled={!index} onClick={()=>move(index-1,false)}>Previous</button><button className="btn" onClick={()=>move(index+1)}>Skip →</button></div>
    </>}
  </section>;
}
