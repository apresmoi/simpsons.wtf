"""Export lightweight peaks for the editor; playback stays on YouTube."""
import array
import json
import sys
import wave
from pathlib import Path


def peaks(path, hz=100):
    with wave.open(str(path), 'rb') as src:
        if src.getnchannels() != 1 or src.getsampwidth() != 2:
            raise ValueError('Expected mono PCM16')
        stride = src.getframerate() // hz
        result = bytearray()
        while raw := src.readframes(stride):
            values = array.array('h', raw)
            if sys.byteorder != 'little':
                values.byteswap()
            result.append(min(255, round(max(abs(v) for v in values) / 32768 * 255)))
        return result

if __name__ == '__main__':
    out = Path('website/public/waveforms')
    out.mkdir(exist_ok=True)
    for source in json.loads(Path('data/audio-inventory.json').read_text())['sources']:
        data = peaks(source['path'])
        (out / (source['video'] + '.bin')).write_bytes(data)
        print(source['video'], len(data))
