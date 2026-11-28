"""Generate the Colab refinement notebook from the same local pipeline code."""
import base64
import io
import json
import zipfile
from pathlib import Path
ROOT=Path(__file__).resolve().parents[2]
VIDEO='GyHdttZ_rIQ'
files=['pipeline/scripts/align_catalog.py','pipeline/scripts/audio_receipt.py',
       'website/public/catalog/catalog.json','website/public/catalog/catalog-original.json',
       f'data/{VIDEO}/full-transcript/transcription.json',
       'data/alignment-full/user-reported-cuts.json']
buffer=io.BytesIO()
with zipfile.ZipFile(buffer,'w',zipfile.ZIP_DEFLATED) as archive:
    for name in files:archive.write(ROOT/name,name)
payload=base64.b64encode(buffer.getvalue()).decode()
cells=[]
def cell(kind,source):
    c={'cell_type':kind,'metadata':{},'source':source.splitlines(keepends=True)}
    if kind=='code':c.update(execution_count=None,outputs=[])
    cells.append(c)
cell('markdown','''# Simpsons: reproducible audio alignment
Uses the existing Spanish transcript and speaker/character catalog. This is the refinement stage, not a claim that all words are correct.

1. Preserve full audio and its SHA256 receipt before alignment.
2. Run the bounded pilot, inspect reported failures and listen to boundaries.
3. Run the full selected source after pilot validation. Candidates do not overwrite the live catalog.
4. Download the complete archive and verify its audio receipt locally before closing Colab.

Playback in the website remains YouTube-only. This notebook contains no credentials and no audio. Raw audio is retained in the output archive. Low-confidence words remain flagged for review.
''')
cell('code',"%pip install -q torch==2.8.0 torchaudio==2.8.0 numpy num2words==0.5.14 yt-dlp\n")
cell('code',f'''import base64, io, json, pathlib, subprocess, sys, zipfile
root=pathlib.Path('/content/simpsons-alignment')
root.mkdir(exist_ok=True)
with zipfile.ZipFile(io.BytesIO(base64.b64decode({payload!r}))) as z:
    z.extractall(root)
video={VIDEO!r}
audio=root/'data'/video/'audio/audio.wav'
audio.parent.mkdir(parents=True,exist_ok=True)
''')
cell('code','''if not audio.exists():
    subprocess.run([sys.executable,'-m','yt_dlp','--no-playlist','-f','bestaudio/best','-x','--audio-format','wav',
        '--postprocessor-args','ffmpeg:-ar 16000 -ac 1','-o',str(audio.parent/'audio.%(ext)s'),
        'https://www.youtube.com/watch?v='+video],check=True)
subprocess.run([sys.executable,str(root/'pipeline/scripts/audio_receipt.py'),str(audio),'--write',str(audio.parent/'receipt.json')],check=True)
# Save the raw source first, so later model failures cannot prevent recovery.
with zipfile.ZipFile('/content/simpsons-source-audio.zip','w',zipfile.ZIP_DEFLATED) as z:
    z.write(audio,'audio.wav');z.write(audio.parent/'receipt.json','receipt.json')
from google.colab import files
files.download('/content/simpsons-source-audio.zip')
''')
cell('code','''import torch
command=[sys.executable,str(root/'pipeline/scripts/align_catalog.py'),'--root',str(root),'--video',video,
         '--device','cuda' if torch.cuda.is_available() else 'cpu','--context-seconds','.75']
subprocess.run(command+['--limit','1'],check=True)
print((root/'data/alignment-full/report.json').read_text())
''')
cell('markdown','''## Full source
Run the next cell only after checking the pilot. Accepted means passed automatic checks, not human verified. Rejected bounds are retained and reported. Other sources are preserved.
''')
cell('code','''RUN_FULL=False
if RUN_FULL:
    subprocess.run(command+['--retry-numbers'],check=True)
''')
cell('code','''archive=pathlib.Path('/content/simpsons-alignment-results.zip')
with zipfile.ZipFile(archive,'w',zipfile.ZIP_DEFLATED) as z:
    for p in root.rglob('*'):
        if p.is_file():z.write(p,p.relative_to(root))
files.download(str(archive))
print('Verify the downloaded audio receipt on the Mac before closing this runtime.')
''')
nb={'nbformat':4,'nbformat_minor':5,'metadata':{'accelerator':'GPU','kernelspec':{'display_name':'Python 3','language':'python','name':'python3'},'colab':{'name':'Simpsons_Alignment.ipynb'}},'cells':cells}
path=ROOT/'pipeline/notebooks/Simpsons_Alignment.ipynb';path.parent.mkdir(exist_ok=True);path.write_text(json.dumps(nb,ensure_ascii=False,indent=1)+'\n');print(path)
