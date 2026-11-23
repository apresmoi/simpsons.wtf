"""Extract provisional speaker embeddings per diarization turn (extraction only, no training).

Runs inside the Colab pyannote venv (pyannote.audio >= 3.3; 4.x supported via signature inspection).

Usage:
  python extract_embeddings.py SRC_WAV DIARIZATION_JSON OFFSET SOURCE_ID [--out embeddings.json]
         [--model pyannote/embedding] [--device cuda] [--min-duration 1.0] [--overlap-tolerance 0.0]

Same positional convention as transcribe_source.py: diarization times are relative to SRC_WAV,
absolute source time = WAV time + OFFSET.

Hugging Face token is read from the environment only (HF_TOKEN, then HUGGINGFACE_TOKEN,
then HUGGING_FACE_HUB_TOKEN). Its value is never printed or written; only the variable name is recorded.

No silent fallback: if the requested model cannot be loaded, or the requested device is not
available, the script exits with an error. Choose another model explicitly with --model
(for example pyannote/wespeaker-voxceleb-resnet34-LM).

Speaker labels are diarization clusters, NOT character identities. Every output is provisional.
"""
import argparse
import datetime
import hashlib
import json
import math
import os
import re
import sys
import wave
from pathlib import Path

SOURCE_ID_RE = re.compile(r'^[A-Za-z0-9_-]{1,64}$')
TOKEN_ENV_VARS = ('HF_TOKEN', 'HUGGINGFACE_TOKEN', 'HUGGING_FACE_HUB_TOKEN')
SAMPLE_RATE = 16000


# ---------- pure helpers (no torch / pyannote; unit-testable) ----------

def sha256_file(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


def is_num(x):
    return isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x)


def classify_turns(raw_turns, duration, min_duration, overlap_tolerance):
    """Return (eligible, excluded). Each item keeps its original diarization index.

    Conservative rules, in order:
      invalid_range   start/end missing, non-finite, start < 0, end <= start, or end > duration
      too_short       end - start < min_duration
      overlap         overlaps any turn of a DIFFERENT speaker by more than overlap_tolerance seconds
    """
    eligible, excluded = [], []
    parsed = []
    for i, t in enumerate(raw_turns):
        sp = str(t.get('speaker', '')).strip() if isinstance(t, dict) else ''
        s = t.get('start') if isinstance(t, dict) else None
        e = t.get('end') if isinstance(t, dict) else None
        parsed.append((i, sp, s, e))
    valid = [(i, sp, s, e) for i, sp, s, e in parsed
             if sp and is_num(s) and is_num(e) and s >= 0 and e > s and e <= duration + 1e-6]
    valid_idx = {v[0] for v in valid}
    for i, sp, s, e in parsed:
        base = {'turn_index': i, 'speaker': sp or None, 'start': s, 'end': e}
        if i not in valid_idx:
            excluded.append({**base, 'reason': 'invalid_range'})
            continue
        if e - s < min_duration:
            excluded.append({**base, 'reason': 'too_short'})
            continue
        overlap = 0.0
        for j, sp2, s2, e2 in valid:
            if j == i or sp2 == sp:
                continue
            overlap += max(0.0, min(e, e2) - max(s, s2))
        if overlap > overlap_tolerance:
            excluded.append({**base, 'reason': 'overlap', 'overlap_seconds': round(overlap, 3)})
            continue
        eligible.append(base)
    return eligible, excluded


def l2_normalize(vec):
    n = math.sqrt(sum(x * x for x in vec))
    if not math.isfinite(n) or n == 0:
        return None
    return [x / n for x in vec]


def aggregate(per_turn):
    """Per speaker: mean of L2-normalized turn vectors, re-normalized. Keeps turn references."""
    groups = {}
    for item in per_turn:
        groups.setdefault(item['speaker'], []).append(item)
    out = {}
    for sp, items in sorted(groups.items()):
        dim = len(items[0]['embedding'])
        mean = [sum(it['embedding'][k] for it in items) / len(items) for k in range(dim)]
        centroid = l2_normalize(mean)
        if centroid is None:
            out[sp] = {'status': 'degenerate_centroid', 'turn_count': len(items),
                       'references': [it['ref'] for it in items], 'provisional': True}
            continue
        sims = [sum(a * b for a, b in zip(centroid, it['embedding'])) for it in items]
        out[sp] = {
            'provisional': True,
            'is_character_identity': False,
            'turn_count': len(items),
            'speech_seconds': round(sum(it['ref']['end'] - it['ref']['start'] for it in items), 3),
            'centroid': [round(x, 6) for x in centroid],
            'cosine_to_centroid': {'min': round(min(sims), 4), 'mean': round(sum(sims) / len(sims), 4),
                                   'max': round(max(sims), 4)},
            'low_support': len(items) < 3,
            'references': [it['ref'] for it in items],
        }
    return out


def read_token():
    for name in TOKEN_ENV_VARS:
        value = os.environ.get(name)
        if value and value.strip():
            return name, value.strip()
    return None, None


# ---------- pyannote / torch section ----------

def load_model(model_id, token):
    import inspect
    from pyannote.audio import Model
    params = inspect.signature(Model.from_pretrained).parameters
    kwargs = {}
    if token is not None:
        if 'token' in params:
            kwargs['token'] = token
        elif 'use_auth_token' in params:
            kwargs['use_auth_token'] = token
        else:
            raise SystemExit('Model.from_pretrained accepts neither "token" nor "use_auth_token"; '
                             'refusing to guess how to authenticate.')
    try:
        model = Model.from_pretrained(model_id, **kwargs)
    except Exception as exc:  # message from hub/pyannote; token is not part of kwargs repr here
        raise SystemExit(f'Could not load model {model_id!r}: {type(exc).__name__}: {exc}. '
                         f'No fallback model is tried; pass --model explicitly.')
    if model is None:
        raise SystemExit(f'Model.from_pretrained({model_id!r}) returned None (gated model without accepted '
                         f'conditions or missing token?). No fallback model is tried.')
    auth_kw = next(iter(kwargs), None)
    return model, auth_kw


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('src', type=Path)
    ap.add_argument('diarization', type=Path)
    ap.add_argument('offset', type=float)
    ap.add_argument('source_id')
    ap.add_argument('--out', type=Path, default=Path('embeddings.json'))
    ap.add_argument('--model', default='pyannote/embedding')
    ap.add_argument('--device', default='cuda', help='cuda (default, required available) or cpu (explicit only)')
    ap.add_argument('--min-duration', type=float, default=1.0)
    ap.add_argument('--overlap-tolerance', type=float, default=0.0)
    args = ap.parse_args(argv)
    if not math.isfinite(args.offset) or args.offset < 0:
        raise SystemExit('OFFSET must be finite and >= 0')
    if not SOURCE_ID_RE.match(args.source_id):
        raise SystemExit(f'SOURCE_ID must match {SOURCE_ID_RE.pattern}')
    if args.min_duration <= 0 or args.overlap_tolerance < 0:
        raise SystemExit('--min-duration must be > 0 and --overlap-tolerance >= 0')

    with wave.open(str(args.src), 'rb') as wav:
        if not (wav.getframerate() == SAMPLE_RATE and wav.getnchannels() == 1 and wav.getsampwidth() == 2):
            raise SystemExit(f'{args.src}: expected mono 16 kHz 16-bit PCM')
        frames = wav.readframes(wav.getnframes())
    dump = json.loads(args.diarization.read_text())
    raw_turns = dump.get('diarization') if isinstance(dump, dict) else None
    if not isinstance(raw_turns, list):
        raise SystemExit(f'{args.diarization}: missing "diarization" list')

    import numpy as np
    import torch
    import pyannote.audio
    from pyannote.audio import Inference
    from pyannote.core import Segment

    if args.device == 'cuda':
        if not torch.cuda.is_available():
            raise SystemExit('CUDA requested but torch.cuda.is_available() is False; pass --device cpu explicitly.')
    elif args.device != 'cpu':
        raise SystemExit('--device must be cuda or cpu')
    device = torch.device(args.device)

    audio = np.frombuffer(frames, dtype='<i2').astype(np.float32) / 32768
    duration = len(audio) / SAMPLE_RATE
    # In-memory waveform dict is a documented pyannote input; avoids file decoders entirely.
    audio_file = {'waveform': torch.from_numpy(audio.copy()).unsqueeze(0), 'sample_rate': SAMPLE_RATE}

    token_var, token = read_token()
    model, auth_kw = load_model(args.model, token)
    del token
    inference = Inference(model, window='whole')
    inference.to(device)

    eligible, excluded = classify_turns(raw_turns, duration, args.min_duration, args.overlap_tolerance)
    per_turn, dims = [], set()
    for n, t in enumerate(eligible):
        raw = inference.crop(audio_file, Segment(t['start'], t['end']))
        vec = np.asarray(raw, dtype=np.float64).squeeze()
        if vec.ndim != 1 or vec.size == 0:
            raise SystemExit(f'Unexpected embedding shape {np.shape(raw)} for turn {t["turn_index"]}')
        if not np.all(np.isfinite(vec)):
            excluded.append({**t, 'reason': 'non_finite_embedding'})
            continue
        unit = l2_normalize(vec.tolist())
        if unit is None:
            excluded.append({**t, 'reason': 'zero_norm_embedding'})
            continue
        dims.add(len(unit))
        ref = {'turn_index': t['turn_index'], 'start': round(t['start'], 3), 'end': round(t['end'], 3),
               'abs_start': round(t['start'] + args.offset, 3), 'abs_end': round(t['end'] + args.offset, 3)}
        per_turn.append({'speaker': t['speaker'], 'ref': ref, 'embedding': [round(x, 6) for x in unit]})
        if (n + 1) % 50 == 0:
            print(f'Embedded {n + 1}/{len(eligible)} turns', flush=True)
    if len(dims) > 1:
        raise SystemExit(f'Inconsistent embedding dimensions {sorted(dims)}')

    excluded.sort(key=lambda x: x['turn_index'])
    reasons = {}
    for x in excluded:
        reasons[x['reason']] = reasons.get(x['reason'], 0) + 1
    result = {
        'format': 'simpsons-speaker-embeddings', 'version': 1,
        'source_id': args.source_id, 'provisional': True,
        'speaker_labels': 'provisional diarization clusters, not character identities',
        'purpose': 'extraction only; no model training or fine-tuning',
        'model': {'id': args.model, 'class': f'{type(model).__module__}.{type(model).__qualname__}',
                  'inference': 'pyannote.audio.Inference(window="whole")', 'auth_kwarg': auth_kw,
                  'token_env_var': token_var, 'dimension': dims.pop() if dims else None},
        'runtime': {'pyannote_audio': getattr(pyannote.audio, '__version__', None), 'torch': torch.__version__,
                    'device': str(device),
                    'cuda_device': torch.cuda.get_device_name(0) if device.type == 'cuda' else None},
        'params': {'min_duration': args.min_duration, 'overlap_tolerance': args.overlap_tolerance,
                   'sample_rate': SAMPLE_RATE, 'offset': args.offset,
                   'time_base': 'start/end WAV-relative; abs_start/abs_end = WAV time + offset'},
        'provenance': {'script': 'extract_embeddings.py', 'audio_file': args.src.name,
                       'audio_sha256': sha256_file(args.src), 'audio_duration': duration,
                       'diarization_file': args.diarization.name,
                       'diarization_sha256': sha256_file(args.diarization),
                       'created_at': datetime.datetime.now(datetime.timezone.utc).isoformat()},
        'counts': {'diarization_turns': len(raw_turns), 'embedded_turns': len(per_turn),
                   'excluded_turns': len(excluded), 'excluded_by_reason': reasons},
        'speakers': aggregate(per_turn),
        'turns': per_turn,
        'excluded': excluded,
    }
    args.out.write_text(json.dumps(result, ensure_ascii=False, indent=1))
    print(json.dumps({'source_id': args.source_id, 'out': str(args.out), 'model': args.model,
                      **result['counts'], 'speakers': len(result['speakers'])}))


if __name__ == '__main__':
    main(sys.argv[1:])
