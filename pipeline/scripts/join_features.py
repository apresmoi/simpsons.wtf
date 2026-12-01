"""Acoustic and text features at a join, from the source audio exactly as the labeler plays it. Used by score_joins.py."""
import json, math, re, sys, wave
import numpy as np, torch, torchaudio

from pathlib import Path
ROOT = str(Path(__file__).resolve().parents[2])
AUDIO = {'JCt2T4Tzlms': 'data/JCt2T4Tzlms/full-mono-16k.wav'}

def audio_path(v):
    for p in (AUDIO.get(v), f'data/{v}/audio/audio.wav', f'data/ingestion/{v}/audio.wav'):
        if p and Path(ROOT, p).exists(): return Path(ROOT, p)
    return None
RATE, cache = 16000, {}
mfcc = torchaudio.transforms.MFCC(sample_rate=RATE, n_mfcc=13, melkwargs={'n_fft': 400, 'hop_length': 160, 'n_mels': 40})

def pcm(v):
    if v not in cache:
        with wave.open(str(audio_path(v))) as w:
            cache[v] = np.frombuffer(w.readframes(w.getnframes()), dtype='<i2').astype(np.float32) / 32768
    return cache[v]

def seg(v, a, b):
    x = pcm(v); return x[max(0, int(a * RATE)):max(0, int(b * RATE))]

def db(x):
    return 10 * math.log10(float(np.mean(x ** 2)) + 1e-10) if len(x) else -100.0

def pitch(x):
    if len(x) < 1600: return float('nan')
    try: f = torchaudio.functional.detect_pitch_frequency(torch.from_numpy(x), RATE, freq_low=70, freq_high=500).numpy()
    except RuntimeError: return float('nan')
    f = f[(f > 70) & (f < 500)]
    return float(np.median(f)) if len(f) else float('nan')

def mf(x):
    return mfcc(torch.from_numpy(x)).mean(-1).numpy() if len(x) >= 400 else np.zeros(13)

def zcr(x):
    return float(np.mean(np.abs(np.diff(np.sign(x))) > 0)) if len(x) > 1 else 0.0

def features(r):
    """r: {left, right, audition: {requested: [left, right]}}. Nothing set while labeling (blend, trims) is used:
    the score has to exist before anyone hears the join."""
    L, R = r['left'], r['right']
    (lq, rq) = r['audition']['requested']
    lv, rv = lq['videoId'], rq['videoId']
    le, rs = lq['end'], rq['start']
    # Older labels carry no word list: fall back to the clip's word bounds (last/first word ~0.3 s).
    lw = (L.get('words') or [None])[-1] or {'start': max(L['srcStart'], L['srcEnd'] - .3), 'end': L['srcEnd']}
    rw = (R.get('words') or [None])[0] or {'start': R['srcStart'], 'end': min(R['srcEnd'], R['srcStart'] + .3)}
    lwe = L.get('proposedEnd', lw['end']) if L.get('proposedEnd') is not None else lw['end']
    rws = R.get('proposedStart') if R.get('proposedStart') is not None else rw['start']
    lword, rword = seg(lv, lw['start'], lwe), seg(rv, rws, rw['end'])
    f = {
        'tail_pad': le - lwe, 'head_pad': rws - rs,
        'left_end_db': db(seg(lv, le - .03, le)), 'right_start_db': db(seg(rv, rs, rs + .03)),
        'cut_off_after_db': db(seg(lv, le, le + .05)), 'cut_off_before_db': db(seg(rv, rs - .05, rs)),
        'left_word_db': db(lword), 'right_word_db': db(rword),
        'left_word_tail_db': db(seg(lv, lwe - .05, lwe)), 'right_word_head_db': db(seg(rv, rws, rws + .05)),
        'left_word_dur': lwe - lw['start'], 'right_word_dur': rw['end'] - rws,
        'left_zcr_end': zcr(seg(lv, le - .03, le)), 'right_zcr_start': zcr(seg(rv, rs, rs + .03)),
        'same_video': float(lv == rv), 'same_source': float(L.get('sourceId') == R.get('sourceId')),
        'left_words': len(L['text'].split()), 'right_words': len(R['text'].split()),
        'left_sentence_end': float(bool(re.search(r'[.?!…]$', L['text'].strip()))),
        'right_sentence_start': float(bool(re.match(r'^[¿¡A-ZÁÉÍÓÚÑ]', R['text'].strip()))),
    }
    f['loud_jump'] = f['right_word_db'] - f['left_word_db']
    f['edge_jump'] = f['right_start_db'] - f['left_end_db']
    lp, rp = pitch(lword), pitch(rword)
    f['pitch_jump'] = abs(12 * math.log2(rp / lp)) if lp == lp and rp == rp else -1
    f['timbre_dist'] = float(np.linalg.norm(mf(lword) - mf(rword)))
    f['src_gap'] = abs(rq['start'] - lq['end']) if lv == rv else 999
    return f
