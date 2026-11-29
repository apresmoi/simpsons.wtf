import { useEffect, useRef, useState } from 'react';

const waves = new Map<string, Promise<Uint8Array | null>>();
export function AudioCutTimeline({clip, label, start, end, onChange, head, overlap=0}: {
  clip: any; label: string; start: number; end: number; overlap?: number;
  head?: () => number | null;
  onChange: (edge: 'start'|'end', value: number) => void;
}) {
  const track = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{edge:'start'|'end'; x:number; value:number; width:number} | null>(null);
  const [available,setAvailable] = useState(true);
  const playhead = useRef<HTMLDivElement>(null);
  // Keep the waveform and seconds fixed while the selection edges move.
  const min = Math.max(0,clip.start-.5), max = clip.end+.5, span = max-min;
  const percent = (value:number) => (value-min)/span*100;
  function change(edge:'start'|'end', value:number) {
    const bounded = Math.max(edge==='start'?min:start+.02,Math.min(edge==='end'?max:end-.02,value));
    onChange(edge,Math.round(bounded*1000)/1000);
  }
  useEffect(()=>{
    let active = true;
    if(!waves.has(clip.videoId)) waves.set(clip.videoId,fetch(`/waveforms/${clip.videoId}.bin`).then(r=>{if(!r.ok)throw Error();return r.arrayBuffer();}).then(b=>new Uint8Array(b)).catch(()=>null));
    const draw = async () => {
      const data = await waves.get(clip.videoId);
      if(!active || !canvas.current) return;
      setAvailable(!!data);
      const c=canvas.current, width=Math.max(1,Math.round(c.getBoundingClientRect().width));
      const tall=Math.max(1,Math.round(c.getBoundingClientRect().height));
      c.width=width*2;c.height=tall*2;
      const ctx=c.getContext('2d');if(!ctx)return;
      ctx.clearRect(0,0,c.width,c.height);if(!data)return;
      ctx.fillStyle='#f2c230';
      for(let x=0;x<c.width;x+=2){
        const a=Math.floor((min+x/c.width*span)*100),b=Math.ceil((min+(x+2)/c.width*span)*100);
        let peak=0;for(let i=a;i<b&&i<data.length;i++)peak=Math.max(peak,data[i]||0);
        const height=Math.max(1,peak/255*c.height*.9);ctx.fillRect(x,(c.height-height)/2,1,height);
      }
    };
    const observer=new ResizeObserver(draw);if(canvas.current)observer.observe(canvas.current);void draw();
    return()=>{active=false;observer.disconnect();};
  },[clip.videoId,min,span]);
  // Move the playhead every frame from the transport clock, without rerendering.
  useEffect(()=>{
    if(!head) return;
    let frame=0;
    const tick=()=>{
      const el=playhead.current, t=head();
      if(el){el.hidden=t==null;if(t!=null)el.style.left=`${Math.max(0,Math.min(100,(t-min)/span*100))}%`;}
      frame=requestAnimationFrame(tick);
    };
    frame=requestAnimationFrame(tick);
    return()=>cancelAnimationFrame(frame);
  },[head,min,span]);
  return <div className="cut-timeline" style={{flex:span}}>
    <div className="cut-heading"><strong>{label} · {clip.text || clip.word}</strong></div>
    <div className="cut-track" ref={track}>
      <canvas ref={canvas} aria-hidden="true" />
      {!available&&<span className="cut-unavailable">Waveform unavailable</span>}
      <div className="cut-mask" style={{left:0,width:`${percent(start)}%`}} />
      <div className="cut-mask" style={{left:`${percent(end)}%`,right:0}} />
      {overlap>0&&<div className="cut-overlap" title="The next clip starts here" style={{left:`${percent(end-overlap)}%`,width:`${percent(end)-percent(end-overlap)}%`}} />}
      <div className="cut-playhead" ref={playhead} hidden />
      <div className="cut-window" style={{left:`${percent(start)}%`,width:`${percent(end)-percent(start)}%`}} />
      {(['start','end'] as const).map(edge=><button key={edge} className="cut-handle" role="slider" aria-label={`${label} ${edge}`} aria-valuemin={edge==='start'?min:start+.02} aria-valuemax={edge==='end'?max:end-.02} aria-valuenow={edge==='start'?start:end} aria-valuetext={`${(edge==='start'?start:end).toFixed(3)} seconds`} style={{left:`${percent(edge==='start'?start:end)}%`}}
        onPointerDown={e=>{e.preventDefault();e.currentTarget.setPointerCapture(e.pointerId);drag.current={edge,x:e.clientX,value:edge==='start'?start:end,width:track.current!.getBoundingClientRect().width};}}
        onPointerMove={e=>{const d=drag.current;if(d)change(d.edge,d.value+(e.clientX-d.x)/d.width*span);}}
        onPointerUp={()=>{drag.current=null;}} onPointerCancel={()=>{drag.current=null;}}
        onKeyDown={e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();change(edge,(edge==='start'?start:end)+(e.key==='ArrowLeft'?-1:1)*(e.shiftKey?.1:.01));}}}>Ⅱ</button>)}
    </div>
    <div className="cut-times"><span>{start.toFixed(3)}s</span><span>{(end-start).toFixed(3)}s selected</span><span>{end.toFixed(3)}s</span></div>
  </div>;
}
