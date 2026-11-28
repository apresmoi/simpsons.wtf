"""Measure numeric edge profiles for catalog segments and their word spans."""
import argparse
import json
import wave
from functools import lru_cache
from pathlib import Path

import numpy as np

from measure_acoustics import measure


def run(catalog, audio_root, output, pilot, extra_cuts=()):
    cuts = {}
    for segment in catalog['segments']:
        video = segment['videoId']
        if not video:
            continue
        ranges = cuts.setdefault(video, set())
        ranges.add((segment['start'], segment['end']))
        words = segment.get('words') or []
        for word in words:
            ranges.add((word['start'], word['end']))
        for i, first in enumerate(words):
            for last in words[i + 1:]:
                ranges.add((first['start'], last['end']))

    for video, start, end in extra_cuts:
        if video in cuts:
            cuts[video].add((start, end))

    output.mkdir(parents=True, exist_ok=True)
    results = {}
    for video, ranges in cuts.items():
        folder = audio_root / video
        wav_path = next((p for p in (folder/'audio/audio.wav', folder/'full-mono-16k.wav') if p.exists()), None)
        if not wav_path:
            results[video] = {'missingAudio': True, 'requested': len(ranges)}
            continue
        with wave.open(str(wav_path), 'rb') as wav:
            rate = wav.getframerate()
            if (wav.getnchannels(), wav.getsampwidth(), rate) != (1, 2, 16000):
                raise ValueError(f'{video} requires mono 16-bit PCM at 16 kHz')
            signal = np.frombuffer(wav.readframes(wav.getnframes()), dtype='<i2')

        @lru_cache(maxsize=None)
        def edge(start, end):
            return measure(signal[start:end].astype(float) / 32768, rate)

        profiles = {}
        invalid = 0
        for start, end in sorted(ranges)[:16 if pilot else None]:
            lo, hi = round(start * rate), round(end * rate)
            if not 0 <= lo < hi <= len(signal):
                invalid += 1
                continue
            width = min(round(.3 * rate), hi - lo)
            key = json.dumps([video, int(start) if start == int(start) else start,
                              int(end) if end == int(end) else end], separators=(',', ':'))
            profiles[key] = {'start': edge(lo, lo+width), 'end': edge(hi-width, hi)}
        target = output / f'{video}.json'
        temp = target.with_suffix('.tmp')
        temp.write_text(json.dumps({'profiles': profiles}, separators=(',', ':'), allow_nan=False))
        temp.replace(target)
        results[video] = {'profiles': len(profiles), 'requested': len(ranges), 'invalid': invalid}
        print(video, results[video], flush=True)
        if pilot:
            break
    (output/'summary.json').write_text(json.dumps(results, indent=2))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('catalog', type=Path)
    parser.add_argument('audio_root', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--pilot', action='store_true')
    parser.add_argument('--extra-cuts', type=Path)
    args = parser.parse_args()
    run(json.loads(args.catalog.read_text()), args.audio_root, args.output, args.pilot,
        json.loads(args.extra_cuts.read_text()) if args.extra_cuts else ())
