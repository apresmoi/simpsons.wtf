"""Inspect local signal around candidate CTC boundaries. Proposals only, never edits timestamps.
RMS minima are acoustic clues, not proof of a word boundary or silence.
"""
import argparse
import json
import math
import wave
from pathlib import Path


def audit(folder):
    import numpy as np
    folder = Path(folder)
    data = json.loads((folder / 'aligned.json').read_text())
    with wave.open(str(folder / 'context.wav'), 'rb') as wav:
        rate = wav.getframerate()
        assert (wav.getnchannels(), wav.getsampwidth()) == (1, 2)
        samples = np.frombuffer(wav.readframes(wav.getnframes()), dtype='<i2').astype(float) / 32768
    # Eight-millisecond RMS window, one-millisecond analysis steps.
    window = max(1, round(rate * .008)); hop = max(1, round(rate * .001))
    energy = np.convolve(samples ** 2, np.ones(window) / window, mode='same')[::hop] ** .5
    times = np.arange(len(energy)) * hop / rate + data['offset']
    rows = []
    words = data['words']
    for i, word in enumerate(words):
        row = {'word': word['word'], 'start': word['start'], 'end': word['end'],
               'duration_ms': round((word['end'] - word['start']) * 1000), 'ctc_score': word['alignment_score'],
               'review_reasons': [], 'signal_candidates': {}}
        if word['needs_review']: row['review_reasons'].append('low_ctc_score')
        if word['end'] - word['start'] < .04: row['review_reasons'].append('very_short_interval')
        for edge in ('start', 'end'):
            center = word[edge]
            lower, upper = center - .04, center + .04
            if edge == 'start':
                lower = max(lower, words[i - 1]['end'] if i else data['offset'])
                upper = min(upper, word['end'] - .01)
            else:
                lower = max(lower, word['start'] + .01)
                upper = min(upper, words[i + 1]['start'] if i + 1 < len(words) else data['offset'] + len(samples) / rate)
            indices = np.flatnonzero((times >= lower) & (times <= upper))
            if not len(indices): continue
            best = indices[np.argmin(energy[indices])]
            median = float(np.median(energy[indices]))
            row['signal_candidates'][edge] = {
                'time': round(float(times[best]), 4), 'shift_ms': round((float(times[best]) - center) * 1000, 2),
                'rms': float(energy[best]), 'valley_ratio': float(energy[best]) / max(median, 1e-12),
                'applied': False,
            }
            if abs(center - word['original_' + edge]) > .15:
                row['review_reasons'].append(edge + '_shift_over_150ms')
        rows.append(row)
    report = {'method': 'CTC boundary audit with local RMS candidates', 'hop_ms': hop / rate * 1000,
              'rms_window_ms': window / rate * 1000, 'search_radius_ms': 40,
              'warning': 'Analysis step is not accuracy. Energy valleys can be within phonemes; no timestamp edits.',
              'applied_to_catalog': False, 'words': rows}
    (folder / 'boundary-audit.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
    print(json.dumps({'words': len(rows), 'flagged': sum(bool(r['review_reasons']) for r in rows), 'applied': False}))


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__); p.add_argument('folder'); audit(p.parse_args().folder)
