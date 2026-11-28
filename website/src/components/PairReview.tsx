import { useEffect, useState, type ReactNode } from 'react';
import '../review/review.css';
import { AudioCutTimeline } from './AudioCutTimeline';
type Mode = 'audio' | 'audiovisual';
type Part = 'pair' | 'left' | 'middle' | 'right';
const sides = ['left','right'] as const;
const trialSides = ['left','middle','right'] as const;
type Props = { characters?: string[]; wordTrials?: boolean; queueKey?: string; queue: any[]; reviews: any[]; preview: ReactNode; onPlay: (pair: any, part: Part, mode: Mode) => void; mode: Mode; onStop: () => void; onSave: (record: any) => void; onClose: () => void; playing: boolean; error?: string };
const words = (c: any) => c.text || c.word || 'Clip';
export function PairReview({characters=[],wordTrials,queueKey,queue,reviews,preview,onPlay,mode,onStop,onSave,onClose,playing,error}: Props) {
  const progressKey = `simpsons.wtf:review-progress:${mode}:${queueKey || queue.map(p=>p.id).join('|')}`;
  const [index,setIndex] = useState(() => {
    try { const saved = Number(localStorage.getItem(progressKey)); let n = Number.isInteger(saved) && saved >= 0 && saved <= queue.length ? saved : 0; const rated = new Set(reviews.filter(r=>r.mode===mode && ['good','bad'].includes(r.verdict)).map(r=>r.pairId)); while(n<queue.length && rated.has(queue[n].id))n++; return n; } catch { return 0; }
  });
  const [bounds,setBounds] = useState<Record<string,number>>({});
  const [texts,setTexts] = useState<Record<string,string>>({});
  const [wrongCharacter,setWrongCharacter] = useState({left:false,middle:false,right:false});
  const [actual,setActual] = useState<Record<string,string>>({});
  const [localError,setLocalError] = useState('');
  const pair = queue[index];
  const parts = pair?.middle ? trialSides : sides;
  useEffect(()=>{ setBounds({}); setTexts({}); setWrongCharacter({left:false,middle:false,right:false}); setActual({}); setLocalError(''); },[pair?.id,mode]);
  const move=(n:number)=>{onStop();setBounds({});setTexts({});setWrongCharacter({left:false,middle:false,right:false});setActual({});setLocalError('');setIndex(n);try {localStorage.setItem(progressKey,String(n));} catch { /* Reviews still report storage errors when saved. */ }};
  const adjusted=()=>({...pair,...Object.fromEntries(parts.map(part=>[part,{
    ...pair[part],start:bounds[part+'Start']??pair[part].start,end:bounds[part+'End']??pair[part].end,
  }]))});
  function play(part:Part='pair') {setLocalError('');onPlay(adjusted(),part,mode);}
  function save(value: 'good'|'bad') {
    try {
      const record:any={pairId:pair.id,targetText:pair.targetText,mode,verdict:value,problemSide:value==='good'?'none':'join',issues:[],heardBefore:'',heardAfter:'',notes:'',createdAt:new Date().toISOString()};
      for(const part of parts) {record[part]={...pair[part]}; if(texts[part]!=null) { if(!texts[part].trim()) throw Error('Clip text cannot be empty.'); record[part].proposedText=texts[part].trim(); } if(wrongCharacter[part]) { record[part].characterCorrect=false; if(actual[part]) record[part].actualCharacter=actual[part]; }for(const e of ['Start','End']) if(bounds[part+e]!=null) record[part]['proposed'+e]=bounds[part+e];}
      onSave(record);move(index+1);
    } catch(e) {setLocalError((e as Error).message);}
  }
  return <section className="pair-review" aria-label={mode==='audio'?'Label audio':'Label video and audio'}>
    <div className="pr-top"><button className="btn" onClick={onClose}>← Back to editor</button><span>{pair ? `${index+1} / ${queue.length}` : 'Finished'}</span></div>
    <h1>{wordTrials?'Build a word':mode==='audio'?'Audio review':'Video + audio review'}</h1><p className="pr-subtitle">{wordTrials?'Trim the donor words to the sounds you want, then play the full sequence.':mode==='audio'?'Listen, adjust the edges if needed, then rate the pair.':'Watch the two clips. Do the picture and voice match?'}</p>
    {!pair?<div className="pr-complete"><h2>{queue.length?'All done for now':'No clips to label yet'}</h2><p>{reviews.length} labels saved in this browser.</p></div>:<>
      <div className="pr-listen"><div className="pr-caption"><span>{pair.character}</span></div>
      <p className="pr-subtitle">{pair.targetText}</p>
      <h2>{parts.map((part,i)=><span key={part}>{i>0 && <span className="pr-join"> / </span>}{texts[part]??words(pair[part])}</span>)}</h2>
      {preview}

      </div>
      <div className="pr-timelines" role="group" aria-label="Audio timeline">{parts.map((part,i)=><AudioCutTimeline key={`${pair.id}:${part}`} clip={pair[part]} label={['First clip','Second clip','Third clip'][i]}
        start={bounds[part+'Start']??pair[part].start} end={bounds[part+'End']??pair[part].end}
        onChange={(edge,value)=>{onStop();setLocalError('');setBounds(old=>({...old,[part+(edge==='start'?'Start':'End')]:value}));}}
        />)}</div>
      {wordTrials && <div className="pr-nav">{parts.map((part,i)=><button className="btn" key={part} onClick={()=>play(part)}>Play clip {i+1}</button>)}</div>}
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
      <div className="pr-verdict">      <button className="btn accent pr-play" onClick={()=>playing?onStop():play()}>{playing?'Stop':mode==='audio'?'▶ Play audio':'▶ Play video + audio'}</button><button className="btn accent" onClick={()=>save('good')}>✓ Sounds good</button><button className="btn" onClick={()=>save('bad')}>Sounds bad</button><button className="btn" disabled={!Object.keys(bounds).length} onClick={()=>{onStop();setBounds({});}}>Reset cuts</button></div>
      {(localError||error)&&<p role="alert" className="pr-error">{localError||error}</p>}
      <div className="pr-nav"><button className="btn" disabled={!index} onClick={()=>move(index-1)}>Previous</button><button className="btn" onClick={()=>move(index+1)}>Skip →</button></div>
    </>}
  </section>;
}
