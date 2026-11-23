"""Run a bounded Qwen alignment comparison on local pilot folders only.

Does not change the catalog. Word identity, count, order and time bounds are validated.
Disagreement with CTC/Whisper is not treated as an accuracy measurement.
"""
import argparse
import hashlib
import importlib.metadata
import json
import math
import time
import unicodedata
import wave
from pathlib import Path


def normalized(text):
    return ''.join(c for c in unicodedata.normalize('NFD', text.lower()) if c.isalnum())


def validate(words, original, duration):
    if len(words) != len(original):
        raise ValueError(f'Word count changed: {len(original)} -> {len(words)}')
    previous = 0
    for word, source in zip(words, original):
        if normalized(word['word']) != normalized(source['word']):
            raise ValueError(f"Word identity changed: {source['word']} -> {word['word']}")
        start, end = word['start'], word['end']
        if not all(math.isfinite(t) for t in (start, end)) or not (0 <= start < end <= duration + .01) or start < previous - .001:
            raise ValueError(f'Invalid word interval: {word}')
        previous = end


def run(folders, model_path):
    import torch
    from qwen_asr import Qwen3ForcedAligner
    torch.set_num_threads(4)
    model_id = 'Qwen/Qwen3-ForcedAligner-0.6B'
    print('Loading Qwen forced aligner on CPU', flush=True)
    model = Qwen3ForcedAligner.from_pretrained(model_path, dtype=torch.float32, device_map='cpu')
    for folder in folders:
        folder = Path(folder)
        data = json.loads((folder / 'input.json').read_text())
        with wave.open(str(folder / 'context.wav'), 'rb') as wav:
            rate = wav.getframerate(); pcm = wav.readframes(wav.getnframes()); duration = len(pcm) / 2 / rate
        assert duration <= 20, 'Pilot limit: at most20seconds per fixture'
        started = time.monotonic()
        result = model.align(audio=str(folder / 'context.wav'), text=' '.join(w['word'] for w in data['words']), language='Spanish')[0]
        elapsed = time.monotonic() - started
        words = [{'word': w.text, 'start': float(w.start_time), 'end': float(w.end_time)} for w in result]
        raw = {'model': model_id, 'runtime_seconds': elapsed, 'words': words}
        (folder / 'qwen-raw.json').write_text(json.dumps(raw, ensure_ascii=False, indent=2) + '\n')
        try:
            validate(words, data['words'], duration)
        except ValueError as error:
            failure = {**raw, 'status': 'rejected', 'reason': str(error), 'applied_to_catalog': False}
            (folder / 'qwen-validation.json').write_text(json.dumps(failure, ensure_ascii=False, indent=2) + '\n')
            print(json.dumps({'folder': str(folder), 'status': 'rejected', 'reason': str(error)}), flush=True)
            continue
        baseline = json.loads((folder / 'aligned.json').read_text())['words']
        aligned = []
        for word, source, ctc in zip(words, data['words'], baseline):
            start, end = word['start'] + data['offset'], word['end'] + data['offset']
            aligned.append({**source, 'start': start, 'end': end,
                            'original_start': source['start'], 'original_end': source['end'],
                            'ctc_start': ctc['start'], 'ctc_end': ctc['end'],
                            'boundary_disagreement_ms': round(max(abs(start - ctc['start']), abs(end - ctc['end'])) * 1000, 1)})
        report = {**raw, 'words': aligned, 'offset': data['offset'], 'audio_seconds': duration,
                  'audio_sha256': hashlib.sha256((folder / 'context.wav').read_bytes()).hexdigest(),
                  'input_sha256': hashlib.sha256((folder / 'input.json').read_bytes()).hexdigest(),
                  'qwen_asr_version': importlib.metadata.version('qwen-asr'),
                  'model_revision': (Path(model_path) / 'revision.txt').read_text().strip() if (Path(model_path) / 'revision.txt').exists() else getattr(model.model.config, '_commit_hash', None),
                  'timestamp_grid_seconds': model.timestamp_segment_time / 1000,
                  'status': 'candidate_not_audio_reviewed', 'applied_to_catalog': False}
        (folder / 'qwen-aligned.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
        output = bytearray()
        for w in words:
            lo, hi = round(w['start'] * rate), round(w['end'] * rate)
            output.extend(pcm[lo * 2:hi * 2]); output.extend(bytes(round(rate * .25) * 2))
        with wave.open(str(folder / 'qwen-words.wav'), 'wb') as wav:
            wav.setparams((1, 2, rate, 0, 'NONE', 'not compressed')); wav.writeframes(output)
        print(json.dumps({'folder': str(folder), 'words': len(words), 'runtime_seconds': round(elapsed, 2),
                          'disagreements_over_80ms': sum(w['boundary_disagreement_ms'] > 80 for w in aligned)}), flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__); parser.add_argument('folders', nargs='+', type=Path)
    parser.add_argument('--model', default='Qwen/Qwen3-ForcedAligner-0.6B')
    args = parser.parse_args(); run(args.folders, args.model)
