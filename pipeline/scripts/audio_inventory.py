"""Verify that every supported video has retained, complete, normalized audio."""
import json
from pathlib import Path
from audio_receipt import receipt

def inventory(root):
    root=Path(root);catalog=json.loads((root/'website/public/catalog/catalog.json').read_text());rows=[]
    for video in catalog['videos']:
        relative=Path('data')/video/('full-mono-16k.wav' if video=='JCt2T4Tzlms' else 'audio/audio.wav')
        row={'video':video,'path':str(relative)}
        try:
            row.update(receipt(root/relative))
            transcript=json.loads((root/'data'/video/'full-transcript/transcription.json').read_text())
            last=max(w['end'] for t in transcript['turns'] for w in t['words'])
            if last>row['duration_seconds']+.1:raise ValueError('Transcript extends beyond retained audio')
            row['status']='verified'
        except (OSError,ValueError) as error:row.update(status='missing_or_invalid',error=str(error))
        rows.append(row)
    out={'all_audio_retained':all(r['status']=='verified' for r in rows),'sources':rows}
    (root/'data/audio-inventory.json').write_text(json.dumps(out,indent=2)+'\n')
    return out
if __name__=='__main__':
    import argparse
    p=argparse.ArgumentParser();p.add_argument('--root',type=Path,default=Path(__file__).resolve().parents[2]);args=p.parse_args()
    result=inventory(args.root)
    print(json.dumps({'all_audio_retained':result['all_audio_retained'],'verified':sum(r['status']=='verified' for r in result['sources']),'sources':len(result['sources'])}))
    raise SystemExit(0 if result['all_audio_retained'] else 1)
