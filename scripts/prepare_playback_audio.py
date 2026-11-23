"""Make sample-preserving 30-second PCM chunks for static browser playback."""
import json
import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sources = {'JCt2T4Tzlms': ROOT/'dataset/JCt2T4Tzlms/full-mono-16k.wav'}
sources.update({p.parent.parent.name:p for p in (ROOT/'dataset').glob('*/audio/audio.wav')})
out = ROOT/'dataset/playback-audio'
out.mkdir(exist_ok=True)
manifest = {'chunkSeconds':30, 'sources':{}}
for video, path in sources.items():
    dest = out/video
    dest.mkdir(exist_ok=True)
    with wave.open(str(path),'rb') as src:
        rate = src.getframerate()
        assert src.getnchannels()==1 and src.getsampwidth()==2
        frames = src.getnframes()
        count=0
        while pcm := src.readframes(rate*30):
            with wave.open(str(dest/f'{count}.wav'),'wb') as chunk:
                chunk.setparams((1,2,rate,0,'NONE','not compressed'))
                chunk.writeframes(pcm)
            count += 1
        manifest['sources'][video]={'duration':frames/rate,'chunks':count,'sampleRate':rate}
(out/'manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
print(json.dumps(manifest))
