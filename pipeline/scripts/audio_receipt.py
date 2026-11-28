"""Verify a retained PCM WAV against a durable receipt before discarding its source."""
import argparse
import hashlib
import json
import wave
from pathlib import Path


def receipt(path):
    path = Path(path)
    digest = hashlib.sha256()
    with path.open('rb') as f:
        for block in iter(lambda: f.read(1024 * 1024), b''):
            digest.update(block)
    with wave.open(str(path)) as f:
        frames, rate = f.getnframes(), f.getframerate()
        if (f.getnchannels(), f.getsampwidth(), rate) != (1, 2, 16000):
            raise ValueError('Expected mono PCM16 at 16000 Hz')
        if frames <= 0:
            raise ValueError('Empty audio')
        actual = 0
        for block in iter(lambda: f.readframes(16000 * 30), b''):
            actual += len(block)
        if actual != frames * 2:
            raise ValueError('Truncated PCM data')
    return {'schema': 1, 'sha256': digest.hexdigest(), 'bytes': path.stat().st_size,
            'frames': frames, 'sample_rate': rate, 'duration_seconds': frames / rate}


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('audio', type=Path)
    p.add_argument('--write', type=Path)
    p.add_argument('--verify', type=Path)
    args = p.parse_args()
    result = receipt(args.audio)
    if args.verify and json.loads(args.verify.read_text()) != result:
        raise SystemExit('Audio receipt mismatch; retain remote copy')
    if args.write:
        args.write.write_text(json.dumps(result, indent=2) + '\n')
    print(json.dumps(result))
