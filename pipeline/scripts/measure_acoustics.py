"""Numeric-only PCM analysis. Does not load transcripts, images or remote media."""
import argparse
import hashlib
import json
import wave
from pathlib import Path
import numpy as np


def measure(samples, rate):
    size = int(rate * .04)
    frames = [samples[i:i+size] for i in range(0, len(samples)-size+1, size//2)]
    if not frames:
        return None
    pitches, levels, spectra = [], [], []
    edges = [0, 250, 500, 1000, 2000, 4000, rate/2+1]
    for frame in frames:
        levels.append(float(np.sqrt(np.mean(frame**2))))
        x = frame - np.mean(frame)
        spec = abs(np.fft.rfft(x*np.hanning(size)))**2
        freq = np.fft.rfftfreq(size, 1/rate)
        bands = np.array([spec[(freq>=a)&(freq<b)].sum() for a,b in zip(edges,edges[1:])])
        spectra.append(bands / max(float(bands.sum()), 1e-12))
        ac = np.correlate(x, x, mode='full')[size-1:]
        low, high = int(rate/450), min(int(rate/70), size-1)
        lag = low + int(np.argmax(ac[low:high]))
        if levels[-1] > .003 and ac[0] > 0 and ac[lag]/ac[0] > .6:
            pitches.append(rate/lag)
    return {'dbfs': float(20*np.log10(max(float(np.median(levels)), 1e-9))),
            'pitchHz': float(np.median(pitches)) if pitches else None,
            'voicedFraction': len(pitches)/len(frames),
            'bands': np.median(spectra, axis=0).tolist(), 'frames': len(frames)}


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('wav'); p.add_argument('--video-id', required=True)
    p.add_argument('--start', type=float, required=True); p.add_argument('--end', type=float, required=True)
    p.add_argument('--output', required=True)
    args=p.parse_args()
    with wave.open(args.wav) as f:
        rate=f.getframerate()
        if f.getsampwidth()!=2 or f.getnchannels()!=1:
            raise ValueError('Expected mono 16-bit PCM')
        if not 0<=args.start<args.end<=f.getnframes()/rate:
            raise ValueError('Invalid cut bounds')
        f.setpos(round(args.start*rate)); raw=f.readframes(round((args.end-args.start)*rate))
    x=np.frombuffer(raw,dtype='<i2').astype(float)/32768
    width=min(len(x),round(rate*.3))
    key=json.dumps([args.video_id,int(args.start) if args.start.is_integer() else args.start,int(args.end) if args.end.is_integer() else args.end],separators=(',',':'))
    report={'version':1,'method':'rms-autocorrelation-spectral-bands-v1',
            'validated':False,'pcmSliceSha256':hashlib.sha256(raw).hexdigest(),
            'profiles':{key:{'start':measure(x[:width],rate),'end':measure(x[-width:],rate),
                             'whole':measure(x,rate)}}}
    Path(args.output).parent.mkdir(parents=True,exist_ok=True)
    Path(args.output).write_text(json.dumps(report,indent=2)+'\n')
    print(json.dumps({'seconds':len(x)/rate,'profiles':1,'validated':False}))

if __name__=='__main__': main()
