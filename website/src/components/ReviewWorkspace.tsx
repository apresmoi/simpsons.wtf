import { useEffect, useMemo, useRef, useState } from 'react';
import { PairReview } from './PairReview';
import { createTransport } from '../playback/transport.mjs';
import { normalizeBlend } from '../playback/blend.mjs';
import { loadReviews, mergeReviews, REVIEW_STORAGE_KEY, saveReview } from '../review/pairs.mjs';

/** Sends this browser's labels to the dev server and takes back the merged, committed set. */
async function syncLabels(): Promise<any[]> {
  const response = await fetch('/__labels', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(loadReviews(localStorage))});
  if (!response.ok) throw new Error('Could not save labels to the project. They are still saved in this browser.');
  const merged = mergeReviews(await response.json());
  localStorage.setItem(REVIEW_STORAGE_KEY, JSON.stringify(merged));
  return merged;
}
import { clipMemory } from '../review/clip-memory.mjs';
import { LabelProgress } from './LabelProgress';
import { stories } from '../editor/store.mjs';
import fixedTargets from '../../review/targets.json';
import type { Clip } from '../types';
import '../review/workspace.css';

type Mode = 'audio' | 'audiovisual';
type Part = 'pair' | 'left' | 'middle' | 'right';
const sequence = (item:any) => item.middle ? [item.left,item.middle,item.right] : [item.left,item.right];

export function ReviewWorkspace({ mode = 'audio', onClose }: { mode?: Mode; onClose: () => void }) {
  const [dataset,setDataset] = useState<any>(null);
  const [error,setError] = useState('');
  useEffect(()=>{
    const controller = new AbortController();
    const json = (url: string) => fetch(url,{signal:controller.signal}).then(r=>{if(!r.ok)throw Error(`Could not load ${url}.`);return r.json();});
    Promise.all([json('/reviews/coverage.json'), json('/catalog/catalog.json'), syncLabels(),
      Promise.all(stories.map(st => json(`/stories/${st.id}.simpsons.json`).catch(() => null)))])
      .then(([coverage, catalog, reviews, storyFiles]) => {
        // Your own scene first, then the fixed targets, then the curated stories.
        let own: any[] = [];
        try { own = JSON.parse(localStorage.getItem('simpsons-builder-v2') || 'null')?.steps?.real || []; } catch {}
        const lines = (steps: any[]) => (steps || []).filter(st => (st.type ?? 'dialogue') === 'dialogue' && st.text);
        const targets = [...lines(own), ...fixedTargets, ...storyFiles.flatMap((f: any) => lines(f?.steps))];
        const words = new Map<string, number>();
        for (const seg of catalog.segments) words.set(seg.character, (words.get(seg.character) || 0) + (seg.words?.length || 0));
        const characters = [...words.keys()].sort((a, b) => words.get(b)! - words.get(a)! || a.localeCompare(b));
        setDataset({...coverage, id: `composer-${Date.now()}`, segments: catalog.segments, targets, reviews, characters, words});
      }).catch(e=>{if(e.name!=='AbortError')setError(e.message);});
    return()=>controller.abort();
  },[]);
  if(!dataset)return <main className="review-workspace"><p role="status">{error||'Loading review queue…'}</p><button className="btn" onClick={onClose}>Back to editor</button></main>;
  return <ReviewQueues dataset={dataset} mode={mode} onClose={onClose}/>;
}
const CHOSEN_KEY = 'simpsons.wtf:label-characters';
// "Everyone" ranks the voices with enough material to build phrases from.
const MAIN_VOICE_WORDS = 150;
/** Your own lines first, then every catalog line re-voiced for each chosen character. */
function targetsFor(dataset:any, chosen:string[]) {
  const voices = chosen.length ? chosen : dataset.characters.filter((c:string) => dataset.words.get(c) >= MAIN_VOICE_WORDS);
  const lines = [...new Set(dataset.segments.map((s:any) => (s.words || []).map((w:any) => w.word).join(' ')))]
    .filter((text:any) => text.split(/\s+/).length >= 3);
  return [...dataset.targets.filter((t:any) => voices.includes(t.character)), ...lines.flatMap((text:any) => voices.map((character:string) => ({character, text})))];
}
function ReviewQueues({dataset,mode,onClose}: {dataset:any;mode:Mode;onClose:()=>void}) {
  const [wordTrials,setWordTrials] = useState(false);
  const [chosen,setChosen] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem(CHOSEN_KEY) || '[]').filter((c:string) => dataset.characters.includes(c)); } catch { return []; } });
  const choose = (character:string) => setChosen(old => {
    const next = character === '' ? [] : old.includes(character) ? old.filter(c => c !== character) : [...old, character];
    try { localStorage.setItem(CHOSEN_KEY, JSON.stringify(next)); } catch {}
    return next;
  });
  // Labels that finish the most phrases come first; ranked in a worker since it plans thousands of phrases.
  const [ranked,setRanked] = useState<any>(null);
  useEffect(() => {
    setRanked(null);
    const worker = new Worker(new URL('../review/queue-worker.mjs', import.meta.url), {type: 'module'});
    worker.onmessage = (e) => setRanked(e.data);
    let reviews = dataset.reviews; try { reviews = loadReviews(localStorage); } catch {}
    worker.postMessage({segments: dataset.segments, targets: targetsFor(dataset, chosen), reviews});
    return () => worker.terminate();
  }, [dataset, chosen]);
  const active = mode === 'audio' && wordTrials;
  const [filter,setFilter] = useState('');
  const visible = dataset.characters.filter((c:string) => c.toLowerCase().includes(filter.trim().toLowerCase()));
  return <div className={active ? '' : 'label-layout'}>
    {!active && <aside className="label-sidebar" aria-label="Characters to label">
      <h2>Characters</h2>
      <input type="search" placeholder="Search" value={filter} onChange={e => setFilter(e.target.value)} />
      <button className="label-char" aria-pressed={!chosen.length} onClick={() => choose('')}>Everyone</button>
      <div className="label-char-list">
        {visible.map((c:string) => <button key={c} className="label-char" aria-pressed={chosen.includes(c)} onClick={() => choose(c)}>
          <span>{c}</span><span className="label-char-count">{dataset.words.get(c)}</span>
        </button>)}
      </div>
    </aside>}
    {ranked || active ? <LoadedReview key={`${dataset.id}:${mode}:${active}:${chosen.join(',')}`} dataset={{...dataset, id: `${dataset.id}:${chosen.join(',')}`, pairs: ranked?.queue ?? [], phrases: ranked?.phrases, chosen}} mode={mode} onClose={onClose}
      wordTrials={active} onToggle={() => setWordTrials(value=>!value)}/>
      : <main className="review-workspace"><p className="review-status" role="status">Finding the labels that unlock the most phrases…</p></main>}
  </div>;
}
function LoadedReview({dataset,mode,onClose,wordTrials,onToggle}: {dataset:any;mode:Mode;onClose:()=>void;wordTrials:boolean;onToggle:()=>void}) {
  const queue = useMemo(() => wordTrials ? dataset.wordTrials ?? [] : dataset.pairs, [dataset,wordTrials]);
  const host = useRef<HTMLDivElement>(null);
  const transport = useRef<ReturnType<typeof createTransport> | null>(null);
  const state = useMemo(() => ({ mode: 'real', gen: 0, playing: false, loading: false,
    t: 0, cuts: [], selection: null, heads: {} as Record<number, {ct: number; at: number}>, real: { segments: [] },
    comp: { clips: [] as Clip[], duration: 0, playable: false, kind: 'youtube', steps: [] } }), []);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('Ready when you are.');
  const [reviews, setReviews] = useState<any[]>(() => {try {return loadReviews(localStorage);} catch {return [];}});
  const audition = useRef<any>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    try { setReviews(loadReviews(localStorage)); } catch (e) { setError((e as Error).message); }
    syncLabels().then(list => { if (mounted.current) setReviews(list); }).catch(e => mounted.current && setError(e.message));
    transport.current = createTransport({host: host.current, state,
      changed: () => {
        if (!mounted.current) return;
        setPlaying(state.playing);
        if (state.playing && !state.loading) setStatus('Playing…');
        if (audition.current && !state.playing && state.t >= state.comp.duration - .02) {
          audition.current.completed = true;
          audition.current.cuts = structuredClone(state.cuts);
          setStatus('Ready to label.');
        }
      },
      message: (text: string, level?: string) => {
        if (!mounted.current) return;
        if (level === 'err' || level === 'warn') {
          setError(text);
          if (audition.current) audition.current.failed = true;
        } else if (text) setStatus(text);
      }, flush: () => {} });
    return () => { mounted.current = false; transport.current?.destroy(); transport.current = null; };
  }, [state]);

  function play(pair: any, part: Part, nextMode: Mode) {
    transport.current?.pause();
    setError(''); setStatus('Preparing YouTube clips…');
    const selected = part === 'pair' ? sequence(pair) : [pair[part]];
    const blend = part === 'pair' ? normalizeBlend(pair.blend) : null;
    const cuts = selected.map((clip: any, i: number) => {
      const start = clip.proposedStart ?? clip.start, end = clip.proposedEnd ?? clip.end;
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start)
        throw new Error('Each proposed cut needs a valid start and end.');
      return {...clip, start, end, key: `review-${i}`, stepId: 'review', type: 'dialogue', ...(i > 0 && blend && {blend})};
    });
    state.t = 0; state.cuts = []; state.heads = {};
    state.comp = {clips: cuts, duration: cuts.reduce((n: number, c: Clip) => n+c.end-c.start, 0),
      playable: true, kind: 'youtube', steps: []};
    audition.current = {pairId: pair.id, mode: nextMode, part, completed: false, failed: false,
      requested: cuts.map((c: Clip) => ({videoId:c.videoId,start:c.start,end:c.end})), blend,
      startedAt: new Date().toISOString()};
    void transport.current?.play();
  }
  function save(record: any) {
    const heard = audition.current;
    const requested = sequence(record).map(c => ({videoId:c.videoId,
      start:c.proposedStart ?? c.start,end:c.proposedEnd ?? c.end}));
    // Ruling a cut out needs no full audition; without one the join itself is not learned as bad.
    const cutOnly = sequence(record).some((c: any) => c.cutBad);
    if (!cutOnly && (!heard || heard.pairId !== record.pairId || heard.mode !== record.mode ||
        heard.part !== 'pair' ||
        ((!heard.completed || heard.failed) && !(record.verdict === 'unsure' && record.issues.includes('buffering'))) ||
        JSON.stringify(heard.requested) !== JSON.stringify(requested) ||
        JSON.stringify(heard.blend) !== JSON.stringify(normalizeBlend(record.blend)))
      ) throw new Error('Play the audio to the end before saving.');
    if (record.issues.includes('buffering') && record.verdict !== 'unsure')
      throw new Error('Use Not sure for buffering so a playback problem is not learned as a bad join.');
    saveReview(localStorage, {...record, ...(heard && {audition: structuredClone(heard)})});
    setReviews(loadReviews(localStorage));
    syncLabels().catch(e => setError(e.message));
    transport.current?.pause(); audition.current = null;
  }
  function download() {
    const blob = new Blob([JSON.stringify({format:'simpsons-pair-reviews',version:1,reviews},null,2)],{type:'application/json'});
    const url = URL.createObjectURL(blob), link = document.createElement('a');
    link.href = url; link.download = 'simpsons-pair-reviews.json'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
  const memory = useMemo(() => clipMemory(reviews), [reviews]);
  // Where clip `index` of the last audition is now, read straight from the transport (no rerenders).
  const head = (index: number) => {
    const h = state.heads[index], clip = state.comp.clips[index];
    if (!h || !clip || !state.playing) return null;
    return Math.min(clip.end, h.ct + (performance.now() - h.at) / 1000);
  };
  return <><main className="review-workspace">
    <div className="review-workspace-inner">
      {mode === 'audio' && <button className="btn" onClick={onToggle}>{wordTrials?'Back to audio pairs':'Build a word'}</button>}
      <PairReview allReviews={reviews} characters={dataset.characters} wordTrials={wordTrials} queueKey={wordTrials ? 'word-trials-v1' : dataset.id} queue={queue} reviews={reviews.filter(r => r.mode === mode)} playing={playing} error={error} mode={mode} head={head}
        preview={<><div className="review-preview" data-mode={mode}>
          <div className="yt-stack" ref={host} />
          {mode === 'audio' && <div className="review-audio-cover" aria-hidden="true">♪</div>}
        </div><p className="review-status" role="status">{status}</p></>}
        onPlay={(pair,part,m) => { try { play(pair,part,m); } catch(e) {setError((e as Error).message);} }}
        onStop={() => {transport.current?.pause();setError('');setStatus('Ready when you are.');}} onSave={save} onClose={onClose} />
      <footer><span>Saved to the project (labels/reviews.json).</span>
        <button className="btn" disabled={!reviews.length} onClick={download}>Export labels ({reviews.length})</button>
      </footer>
    </div>
  </main>
  {!wordTrials && <LabelProgress segments={dataset.segments} reviews={reviews} queue={queue} memory={memory} mode={mode} phrases={dataset.phrases}
    characters={dataset.chosen?.length ? dataset.chosen : dataset.characters.slice(0, 8)} />}
  </>;
}
