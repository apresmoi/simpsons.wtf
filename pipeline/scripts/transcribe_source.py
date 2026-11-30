"""Transcribe validated mono 16k PCM directly, avoiding the PyAV 19 decoder mismatch.
Speaker IDs are provisional clusters, never verified character identities.

Usage:
  python transcribe_source.py SRC_WAV DIARIZATION_JSON OFFSET SOURCE_ID [OUT_JSON]

SRC_WAV           mono, 16 kHz, 16-bit PCM WAV (validated, else exit).
DIARIZATION_JSON  {"diarization": [{"speaker", "start", "end"}, ...]} with times
                  relative to SRC_WAV (same convention as the pilot).
OFFSET            seconds added to every WAV-relative time to get absolute source time.
SOURCE_ID         identifier of the source video, stored verbatim as result["source_id"].
OUT_JSON          default: transcription.json in the current directory (pilot behaviour).

Generalized from transcribe_pilot.py. Output keys and timing semantics are unchanged;
only source_id is now taken from the command line and a "provenance" block is added.
"""
import hashlib
import json
import math
import os
import re
import sys
import time
import wave
from pathlib import Path

SOURCE_ID_RE = re.compile(r'^[A-Za-z0-9_-]{1,64}$')


def parse_args(argv):
    if len(argv) not in (5, 6):
        raise SystemExit('usage: transcribe_source.py SRC_WAV DIARIZATION_JSON OFFSET SOURCE_ID [OUT_JSON]')
    src, diarization = Path(argv[1]), Path(argv[2])
    try:
        offset = float(argv[3])
    except ValueError:
        raise SystemExit(f'OFFSET must be a number, got {argv[3]!r}')
    if not math.isfinite(offset) or offset < 0:
        raise SystemExit(f'OFFSET must be finite and >= 0, got {offset}')
    source_id = argv[4].strip()
    if not SOURCE_ID_RE.match(source_id):
        raise SystemExit(f'SOURCE_ID must match {SOURCE_ID_RE.pattern}, got {argv[4]!r}')
    out = Path(argv[5]) if len(argv) == 6 else Path('transcription.json')
    return src, diarization, offset, source_id, out


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


def speaker_at(raw_turns, start, end):
    """Unchanged pilot logic: WAV-relative word times against WAV-relative diarization turns."""
    scores = {}
    for turn in raw_turns:
        overlap = max(0, min(end, turn['end']) - max(start, turn['start']))
        if overlap:
            scores[turn['speaker']] = scores.get(turn['speaker'], 0) + overlap
    ranking = sorted(scores.items(), key=lambda x: -x[1])
    if not ranking:
        return 'UNASSIGNED', 0.0, True
    coverage = min(1.0, ranking[0][1] / max(end - start, .001))
    ambiguous = coverage < .5 or (len(ranking) > 1 and ranking[1][1] > ranking[0][1] * .5)
    return ranking[0][0], round(coverage, 3), ambiguous


def main(argv):
    src, diarization, offset, source_id, out = parse_args(argv)
    import numpy as np
    from faster_whisper import WhisperModel

    with wave.open(str(src), 'rb') as wav:
        # Same validation as the pilot, as an explicit check so `python -O` cannot strip it.
        if not (wav.getframerate() == 16000 and wav.getnchannels() == 1 and wav.getsampwidth() == 2):
            raise SystemExit(f'{src}: expected mono 16 kHz 16-bit PCM, got '
                             f'{wav.getnchannels()} ch {wav.getframerate()} Hz {8 * wav.getsampwidth()} bit')
        audio = np.frombuffer(wav.readframes(wav.getnframes()), dtype='<i2').astype(np.float32) / 32768
    raw_turns = json.loads(diarization.read_text())['diarization']

    started = time.monotonic()
    # GPU by default; WHISPER_DEVICE=cpu WHISPER_COMPUTE=int8 runs the same model on a laptop.
    model = WhisperModel('large-v3', device=os.environ.get('WHISPER_DEVICE', 'cuda'), compute_type=os.environ.get('WHISPER_COMPUTE', 'float16'))
    segments, info = model.transcribe(audio, language='es', beam_size=5, vad_filter=True, word_timestamps=True)
    turns, asr_segments, rejected = [], [], []
    for seg in segments:
        out_words = []
        for word in seg.words or []:
            if not word.word.strip() or word.end <= word.start:
                rejected.append({'word': word.word, 'start': word.start + offset, 'end': word.end + offset})
                continue
            speaker, coverage, ambiguous = speaker_at(raw_turns, word.start, word.end)
            item = {'word': word.word.strip(), 'start': round(word.start + offset, 3), 'end': round(word.end + offset, 3),
                    'probability': round(word.probability, 4), 'speaker': speaker, 'speaker_overlap': coverage,
                    'speaker_uncertain': bool(ambiguous)}
            out_words.append(item)
            if not turns or turns[-1]['speaker'] != speaker or item['start'] - turns[-1]['end'] > 1.0:
                turns.append({'speaker': speaker, 'start': item['start'], 'end': item['end'], 'text': '', 'words': []})
            turn = turns[-1]
            turn['words'].append(item)
            turn['end'] = item['end']
            turn['text'] = ' '.join(w['word'] for w in turn['words'])
        asr_segments.append({'start': seg.start + offset, 'end': seg.end + offset, 'text': seg.text, 'words': out_words})
        print(f'Transcribed {seg.end:.1f}/{len(audio)/16000:.1f}s', flush=True)
    result = {'source_id': source_id, 'language': info.language, 'duration': len(audio) / 16000, 'offset': offset,
              'model': 'large-v3', 'word_timestamps': True,
              'speaker_labels': 'provisional, not character identities', 'turns': turns, 'segments': asr_segments,
              'rejected_words': rejected, 'elapsed_seconds': round(time.monotonic() - started, 2),
              'provenance': {'script': 'transcribe_source.py', 'audio_file': src.name, 'audio_sha256': sha256_file(src),
                             'diarization_file': diarization.name, 'diarization_sha256': sha256_file(diarization),
                             'time_base': 'absolute source seconds = WAV-relative seconds + offset; '
                                          'speaker assignment uses WAV-relative times'}}
    out.write_text(json.dumps(result, ensure_ascii=False, indent=2, default=lambda value: value.item()))
    print(json.dumps({'source_id': source_id, 'out': str(out), 'turns': len(turns),
                      'words': sum(len(t['words']) for t in turns), 'rejected': len(rejected),
                      'elapsed': result['elapsed_seconds']}))


if __name__ == '__main__':
    main(sys.argv)
