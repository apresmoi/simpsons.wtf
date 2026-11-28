"""Generate a review-only short-word cut from a CTC peak and local energy onset.
Never promotes catalog timestamps: energy is not a phonetic boundary guarantee.
"""
import json,wave
from pathlib import Path
import numpy as np


def candidate(folder):
    folder=Path(folder);inp=json.loads((folder/'input.json').read_text())
    aligned=json.loads((folder/'mms-aligned.json').read_text())['words']
    i=next(i for i,w in enumerate(aligned) if abs(w['original_start']-inp['report']['start'])<.001)
    word=aligned[i];following=aligned[i+1]
    with wave.open(str(folder/'context.wav')) as wav:
        rate=wav.getframerate();pcm=np.frombuffer(wav.readframes(wav.getnframes()),dtype='<i2').astype(float)/32768
    window=round(rate*.008)
    rms=np.sqrt(np.convolve(pcm**2,np.ones(window)/window,mode='same'))
    lo=round((word['start']-inp['offset']-.15)*rate);hi=round((word['end']-inp['offset'])*rate)
    if not 0<=lo<hi<len(rms):raise ValueError('Missing context')
    region=rms[lo:hi];threshold=max(float(np.quantile(region,.2))*4,float(region.max())*.15,1e-4)
    active=np.flatnonzero(region>threshold)
    if not len(active):raise ValueError('No distinct onset')
    start=inp['offset']+(lo+int(active[0]))/rate-.005
    end=min(following['start']-.015,word['end']+.06)
    if not start<word['start']<word['end']<end:raise ValueError('Unsafe candidate')
    result={'word':word['word'],'start':round(start,4),'end':round(end,4),
            'token_start':word['start'],'token_end':word['end'],
            'method':'local_energy_onset_with_neighbor_guard','status':'review_only',
            'audio_verified':False,'threshold_rms':threshold}
    (folder/'short-word-candidate.json').write_text(json.dumps(result,indent=2)+'\n')
    return result
if __name__=='__main__':
    import sys
    print(json.dumps(candidate(sys.argv[1])))
