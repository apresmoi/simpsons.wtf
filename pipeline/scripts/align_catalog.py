"""Checkpointed MMS alignment of full transcripts and safe catalog timestamp promotion.
Originals stay intact. Missing audio and rejected spans are reported, never guessed.
"""
import argparse, collections, copy, hashlib, json, math, os, re, time, unicodedata, wave
from pathlib import Path
import numpy as np
import torch
import torchaudio
ROOT=Path(__file__).resolve().parents[2]
OUT=ROOT/'data/alignment-full'
def key(w):
    return (''.join(c for c in unicodedata.normalize('NFC',w['word'].lower()) if c.isalnum()),round(w['start'],3),round(w['end'],3))
def normalized(word, alphabet):
    if any(c.isdigit() for c in word):
        from num2words import num2words
        plain = word.strip('.,;:!?¡¿')
        if not re.fullmatch(r'[0-9]{1,6}', plain): raise ValueError('numeric transcription needs spoken form')
        word = num2words(int(plain), lang='es')
    result=''.join(c for c in unicodedata.normalize('NFD',word.lower()) if c.isalpha() and unicodedata.category(c)!='Mn')
    if not result or any(c not in alphabet for c in result): raise ValueError('unsupported transcription')
    return result

def groups(words):
    group=[]
    for w in words:
        if group and (w['end']-group[0]['start']>14 or w['start']-group[-1]['end']>1):
            yield group;group=[]
        group.append(w)
    if group:yield group

def main():
    ap=argparse.ArgumentParser();ap.add_argument('--limit',type=int);ap.add_argument('--retry-numbers',action='store_true')
    ap.add_argument('--root', type=Path, default=ROOT)
    ap.add_argument('--video', action='append', help='Only these sources; retain all other catalog entries')
    ap.add_argument('--device', choices=['cpu','cuda'], default='cpu')
    ap.add_argument('--context-seconds',type=float,default=.15)
    ap.add_argument('--output-dir',type=Path)
    args=ap.parse_args()
    if not .15 <= args.context_seconds <= 2:ap.error('context must be between .15 and 2 seconds')
    root=args.root.resolve(); out=args.output_dir.resolve() if args.output_dir else root/'data/alignment-full'
    out.mkdir(parents=True,exist_ok=True)
    source=root/'website/public/catalog/catalog.json'; backup=out/'catalog-original.json'
    if not backup.exists():backup.write_bytes(source.read_bytes())
    catalog=json.loads(backup.read_text()); current={s['id']:s for s in json.loads(source.read_text())['segments']}; torch.set_num_threads(4)
    bundle=torchaudio.pipelines.MMS_FA; labels=bundle.get_labels(star=None);alphabet={c:i for i,c in enumerate(labels)}
    model=bundle.get_model(with_star=False).to(args.device).eval()
    reports=[];mapping={};started=time.monotonic()
    for video in catalog['videos']:
        if args.video and video not in args.video:continue
        path=root/'data'/video/('full-mono-16k.wav' if video=='JCt2T4Tzlms' else 'audio/audio.wav')
        if not path.exists():
            reports.append({'video':video,'status':'missing_local_audio','applied':0});print(json.dumps(reports[-1]),flush=True);continue
        transcript=json.loads((root/'data'/video/'full-transcript/transcription.json').read_text())
        words=[w for t in transcript['turns'] for w in t['words'] if math.isfinite(w['start']) and math.isfinite(w['end']) and w['end']>w['start']]
        words.sort(key=lambda w:(w['start'],w['end']))
        with wave.open(str(path)) as wav:
            rate=wav.getframerate();assert (rate,wav.getnchannels(),wav.getsampwidth())==(16000,1,2)
            pcm=np.frombuffer(wav.readframes(wav.getnframes()),dtype='<i2').copy()
        duration=len(pcm)/rate
        manifest={'audio_sha256':hashlib.sha256(path.read_bytes()).hexdigest(),'words_sha256':hashlib.sha256(json.dumps(words,sort_keys=True).encode()).hexdigest(),'model':'MMS_FA','schema':1}
        dest=out/video;dest.mkdir(exist_ok=True)
        saved=dest/'manifest.json'
        if args.context_seconds!=.15:manifest['context_seconds']=args.context_seconds
        if saved.exists() and json.loads(saved.read_text())!=manifest:raise ValueError('Checkpoint inputs changed')
        saved.write_text(json.dumps(manifest,indent=2)+'\n')
        aligned=[];rejects=[]; batches=list(groups(words))
        if args.limit:batches=batches[:args.limit]
        for i,group in enumerate(batches):
            checkpoint=dest/f'{i:05}.json'
            cached=json.loads(checkpoint.read_text()) if checkpoint.exists() else None
            retry = args.retry_numbers and cached and any(x.get('reason')=='numeric transcription needs spoken form' for x in cached['rejected'])
            if cached is not None and not retry: result=cached
            else:
                lo=max(0,group[0]['start']-args.context_seconds); hi=min(duration,group[-1]['end']+args.context_seconds)
                result={'words':[],'rejected':[]}
                try:
                    texts=[normalized(w['word'],alphabet) for w in group];target=''.join(texts)
                    waveform=torch.from_numpy(pcm[round(lo*rate):round(hi*rate)]).float().unsqueeze(0)/32768
                    with torch.inference_mode():
                        emission,_=model(waveform.to(args.device))
                        emission=emission.cpu()
                        paths,scores=torchaudio.functional.forced_align(emission,torch.tensor([[alphabet[c] for c in target]],dtype=torch.int32),blank=0)
                        spans=torchaudio.functional.merge_tokens(paths[0],scores[0].exp())
                    if len(spans)!=len(target):raise ValueError('incomplete alignment')
                    ratio=waveform.shape[1]/rate/emission.shape[1];cursor=0
                    for original,text in zip(group,texts):
                        ts=spans[cursor:cursor+len(text)];cursor+=len(text)
                        a=lo+ts[0].start*ratio;b=lo+ts[-1].end*ratio
                        score=sum(float(t.score)*(t.end-t.start) for t in ts)/sum(t.end-t.start for t in ts)
                        reason=None
                        if not (math.isfinite(a) and math.isfinite(b) and 0<=a<b<=duration):reason='invalid_bounds'
                        elif score<.5:reason='low_acoustic_score'
                        elif b-a<.035:reason='very_short'
                        elif max(abs(a-original['start']),abs(b-original['end']))>.75:reason='large_shift'
                        item={'word':original['word'],'original_start':original['start'],'original_end':original['end'],'start':round(a,4),'end':round(b,4),'score':round(score,4)}
                        if reason:result['rejected'].append({**item,'reason':reason})
                        else:result['words'].append(item)
                except (ValueError,RuntimeError) as e:
                    result['rejected']=[{'word':w['word'],'original_start':w['start'],'original_end':w['end'],'reason':str(e)} for w in group]
                tmp=checkpoint.with_suffix('.tmp');tmp.write_text(json.dumps(result,ensure_ascii=False));tmp.replace(checkpoint)
            aligned.extend(result['words']);rejects.extend(result['rejected'])
            if i%10==0 or i==len(batches)-1:print(json.dumps({'video':video,'batches':f'{i+1}/{len(batches)}','accepted':len(aligned),'rejected':len(rejects)}),flush=True)
        mapping[video]={key({'word':w['word'],'start':w['original_start'],'end':w['original_end']}):w for w in aligned}
        (dest/'aligned.json').write_text(json.dumps({'model':'MMS_FA','words':aligned,'rejected':rejects},ensure_ascii=False,indent=2)+'\n')
        reports.append({'video':video,'status':'pilot' if args.limit else 'aligned','accepted_transcript_words':len(aligned),'rejected_transcript_words':len(rejects)})
    applied=0;pending=collections.Counter()
    for segment in catalog['segments']:
        if segment['videoId'] not in mapping:
            segment.update(copy.deepcopy(current.get(segment['id'],segment)))
            pending[segment['videoId']]+=len(segment['words'])
            continue
        candidates=[]
        for w in segment['words']:
            match=mapping.get(segment['videoId'],{}).get(key(w));candidates.append(match)
        # Reject conflicting individual changes against retained neighbors.
        while True:
            conflict=False
            for i in range(len(candidates)-1):
                a=candidates[i] or segment['words'][i];b=candidates[i+1] or segment['words'][i+1]
                if a['end']>b['start']+.001 and (candidates[i] or candidates[i+1]):
                    candidates[i]=None;candidates[i+1]=None;conflict=True
            if not conflict:break
        for w,match in zip(segment['words'],candidates):
            if match:
                w.update(start=match['start'],end=match['end'],alignmentScore=match['score']);applied+=1
            else:pending[segment['videoId']]+=1
        if segment['words'] and not segment.get('atomic'):
            segment['start']=segment['words'][0]['start'];segment['end']=segment['words'][-1]['end']
    report={'model':'MMS_FA','provenance':{'torch':torch.__version__,'torchaudio':torchaudio.__version__,'device':args.device,'script_sha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),'selected_sources':args.video,'pilot_limit':args.limit},'elapsed_seconds':round(time.monotonic()-started,2),'applied_catalog_words':applied,'pending_catalog_words':dict(pending),'sources':reports,'audio_reviewed':False,'original_catalog_sha256':hashlib.sha256(backup.read_bytes()).hexdigest()}
    (out/'report.json').write_text(json.dumps(report,indent=2)+'\n')
    (out/'catalog-candidate.json').write_text(json.dumps(catalog,ensure_ascii=False,indent=2)+'\n')
    print(json.dumps(report),flush=True)
if __name__=='__main__':main()
