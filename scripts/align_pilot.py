"""Bounded local Spanish CTC alignment pilot. Never edits the live catalog.

Requires torch==2.8.0, torchaudio==2.8.0 and numpy. Input JSON contains
source_id, offset and words; context.wav must be mono PCM16 at 16 kHz.
Outputs candidates with confidence, original times and listenable comparisons.
"""
import argparse
import json
import math
import time
import unicodedata
import wave
from pathlib import Path


def normalize(word, alphabet):
    text = unicodedata.normalize('NFC', word.lower())
    if any(c.isdigit() for c in text):
        raise ValueError(f'Numbers need explicit spoken transcription: {word!r}')
    letters = ''.join(c for c in text if c.isalpha())
    if not letters or any(c not in alphabet for c in letters):
        raise ValueError(f'Unsupported word for alignment: {word!r}')
    return letters


def run(folder, engine="spanish"):
    import numpy as np
    import torch
    import torchaudio

    torch.set_num_threads(4)
    folder = Path(folder)
    data = json.loads((folder / 'input.json').read_text())
    with wave.open(str(folder / 'context.wav'), 'rb') as wav:
        assert (wav.getnchannels(), wav.getsampwidth(), wav.getframerate()) == (1, 2, 16000)
        pcm = wav.readframes(wav.getnframes())
    waveform = torch.from_numpy(np.frombuffer(pcm, dtype='<i2').copy()).float().unsqueeze(0) / 32768
    duration = waveform.shape[1] / 16000
    if not 0 < duration <= 20:
        raise ValueError("Pilot limit: audio must be positive and at most 20 seconds")
    bundle = torchaudio.pipelines.VOXPOPULI_ASR_BASE_10K_ES if engine == 'spanish' else torchaudio.pipelines.MMS_FA
    prefix = '' if engine == 'spanish' else 'mms-'
    labels = bundle.get_labels() if engine == 'spanish' else bundle.get_labels(star=None)
    alphabet = {c: i for i, c in enumerate(labels)}
    def input_word(word):
        if engine == 'spanish': return word
        return ''.join(c for c in unicodedata.normalize('NFD', word) if unicodedata.category(c) != 'Mn')
    normalized = [normalize(input_word(w['word']), alphabet) for w in data['words']]
    separator = '|' if '|' in alphabet else ''
    transcript = separator.join(normalized)
    targets = torch.tensor([[alphabet[c] for c in transcript]], dtype=torch.int32)
    print('Loading ' + engine + ' alignment model', flush=True)
    model = (bundle.get_model() if engine == 'spanish' else bundle.get_model(with_star=False)).eval()
    started = time.monotonic()
    with torch.inference_mode():
        emission, _ = model(waveform)
        if engine == 'spanish':
            emission = emission.log_softmax(-1)
        paths, scores = torchaudio.functional.forced_align(emission, targets, blank=0)
        spans = torchaudio.functional.merge_tokens(paths[0], scores[0].exp())
    assert len(spans) == len(transcript), 'Incomplete alignment'
    ratio = duration / emission.shape[1]
    words = []
    cursor = 0
    for original, text in zip(data['words'], normalized):
        tokens = spans[cursor:cursor + len(text)]
        score = sum(float(t.score) * (t.end - t.start) for t in tokens) / sum(t.end - t.start for t in tokens)
        start = data['offset'] + tokens[0].start * ratio
        end = data['offset'] + tokens[-1].end * ratio
        assert all(math.isfinite(v) for v in (start, end, score))
        assert data['offset'] <= start < end <= data['offset'] + duration + 1e-6
        words.append({**original, 'start': round(start, 4), 'end': round(end, 4),
                      'original_start': original['start'], 'original_end': original['end'],
                      'alignment_score': round(score, 4), 'needs_review': score < .5})
        cursor += len(text) + len(separator)
    assert all(a['end'] <= b['start'] for a, b in zip(words, words[1:]))
    report = {'source_id': data['source_id'], 'model': 'VOXPOPULI_ASR_BASE_10K_ES' if engine == 'spanish' else 'MMS_FA',
              'status': 'candidate_not_audio_reviewed', 'offset': data['offset'],
              'audio_seconds': duration, 'cpu_seconds': round(time.monotonic() - started, 3),
              'frame_seconds': ratio, 'words': words}
    (folder / (prefix + 'aligned.json')).write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
    # Each word is separated by silence, allowing comparison without seeking YouTube.
    for variant in ('original', 'aligned'):
        output = bytearray()
        for w in words:
            start = w['original_start'] if variant == 'original' else w['start']
            end = w['original_end'] if variant == 'original' else w['end']
            lo = max(0, round((start - data['offset']) * 16000))
            hi = min(len(pcm) // 2, round((end - data['offset']) * 16000))
            output.extend(pcm[lo * 2:hi * 2])
            output.extend(bytes(8000))  # 250 ms silence
        with wave.open(str(folder / f'{prefix}{variant}-words.wav'), 'wb') as wav:
            wav.setparams((1, 2, 16000, 0, 'NONE', 'not compressed'))
            wav.writeframes(output)
    print(json.dumps({k: v for k, v in report.items() if k != 'words'}), flush=True)
    print('Words:', len(words), 'low confidence:', sum(w['needs_review'] for w in words), flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder', type=Path)
    parser.add_argument('--engine', choices=['spanish', 'mms'], default='spanish')
    args = parser.parse_args(); run(args.folder, args.engine)
