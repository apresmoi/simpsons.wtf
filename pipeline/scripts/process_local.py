"""Process new YouTube sources on a laptop, no Colab: audio, diarization, transcript, speaker embeddings.

Usage (repository root, in a venv with yt-dlp, pyannote.audio 4.x, faster-whisper; HF_TOKEN in the environment):
  python pipeline/scripts/process_local.py VIDEO_ID [VIDEO_ID ...]
  python pipeline/scripts/process_local.py --windows WINDOWS.json   # {"VIDEO_ID": [[start, end], ...]}

With --windows, everything outside the windows is silenced before processing: times stay those of the
full video, but only the windows cost diarization and transcription time (Whisper's VAD skips silence).

Writes data/ingestion/VIDEO_ID/{audio.wav, metadata.youtube.json, diarization/dump.json,
transcript/transcription.json, embeddings.json}, the layout add_voice_matches.py reads.
Same models as the Colab runs: pyannote/speaker-diarization-3.1, Whisper large-v3 (int8 on CPU),
wespeaker-voxceleb-resnet34-LM. Each finished step is kept, so a rerun resumes.
"""
import json, os, subprocess, sys, wave
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = Path(__file__).parent
PY = sys.executable


def run(*cmd, env=None):
    subprocess.run([str(c) for c in cmd], check=True, env={**os.environ, **(env or {})})


def silence_outside(wav, windows):
    import numpy as np
    with wave.open(str(wav)) as w:
        params, pcm = w.getparams(), np.frombuffer(w.readframes(w.getnframes()), dtype='<i2').copy()
    keep = np.zeros(len(pcm), dtype=bool)
    for a, b in windows:
        keep[max(0, int(a * 16000)):int(b * 16000)] = True
    pcm[~keep] = 0
    with wave.open(str(wav), 'wb') as w:
        w.setparams(params)
        w.writeframes(pcm.tobytes())


def audio(video, base, windows=None):
    wav = base / 'audio.wav'
    if wav.exists():
        return wav
    ytdlp = Path(PY).with_name('yt-dlp')
    run(ytdlp, '-q', '-f', 'bestaudio', '--write-info-json', '-o', base / 'source.%(ext)s', f'https://www.youtube.com/watch?v={video}')
    src = next(p for p in base.glob('source.*') if not p.name.endswith('.json'))
    run('ffmpeg', '-loglevel', 'error', '-y', '-i', src, '-ac', '1', '-ar', '16000', '-sample_fmt', 's16', base / 'audio.tmp.wav')
    if windows:
        silence_outside(base / 'audio.tmp.wav', windows)
        (base / 'windows.json').write_text(json.dumps(windows))
    (base / 'audio.tmp.wav').replace(wav)
    (base / 'source.info.json').replace(base / 'metadata.youtube.json')
    src.unlink()
    return wav


def diarize(wav, base):
    out = base / 'diarization/dump.json'
    if out.exists():
        return out
    import numpy as np, torch
    from pyannote.audio import Pipeline
    pipeline = Pipeline.from_pretrained('pyannote/speaker-diarization-3.1', token=os.environ['HF_TOKEN'])
    with wave.open(str(wav)) as w:
        pcm = np.frombuffer(w.readframes(w.getnframes()), dtype='<i2').astype(np.float32) / 32768
    # Only the kept windows hold sound; diarize each on its own (speaker labels are per window then).
    spans = json.loads((base / 'windows.json').read_text()) if (base / 'windows.json').exists() else [[0, len(pcm) / 16000]]
    turns = []
    for n, (a, b) in enumerate(spans):
        chunk = torch.from_numpy(pcm[int(a * 16000):int(b * 16000)]).unsqueeze(0)
        result = pipeline({'waveform': chunk, 'sample_rate': 16000})
        annotation = getattr(result, 'speaker_diarization', result)
        prefix = f'W{n}_' if len(spans) > 1 else ''
        turns += [{'speaker': prefix + s, 'start': round(a + t.start, 3), 'end': round(a + t.end, 3), 'track': k}
                  for t, k, s in annotation.itertracks(yield_label=True)]
    out.parent.mkdir(exist_ok=True)
    out.write_text(json.dumps({'diarization': turns, 'embeddings': {}}, indent=1))
    return out


def main(args):
    plan = json.loads(Path(args[1]).read_text()) if args[:1] == ['--windows'] else {v: None for v in args}
    for video, windows in plan.items():
        try:
            process(video, windows)
        except (subprocess.CalledProcessError, StopIteration, OSError) as error:
            # One unavailable video must not stop the batch; a rerun resumes it.
            print(json.dumps({'video': video, 'done': False, 'error': str(error)[:200]}), flush=True)


def process(video, windows):
        base = ROOT / 'data/ingestion' / video
        base.mkdir(parents=True, exist_ok=True)
        wav = audio(video, base, windows)
        dump = diarize(wav, base)
        transcript = base / 'transcript/transcription.json'
        if not transcript.exists():
            transcript.parent.mkdir(exist_ok=True)
            run(PY, SCRIPTS / 'transcribe_source.py', wav, dump, 0, video, transcript, env={'WHISPER_DEVICE': 'cpu', 'WHISPER_COMPUTE': 'int8'})
        if not (base / 'embeddings.json').exists():
            run(PY, SCRIPTS / 'extract_embeddings.py', wav, dump, 0, video, '--out', base / 'embeddings.json',
                '--model', 'pyannote/wespeaker-voxceleb-resnet34-LM', '--device', 'cpu', '--min-duration', '1.0')
        print(json.dumps({'video': video, 'done': True}), flush=True)


if __name__ == '__main__':
    main(sys.argv[1:])
