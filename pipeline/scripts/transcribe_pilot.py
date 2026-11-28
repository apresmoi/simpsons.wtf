"""Transcribe validated mono 16k PCM directly, avoiding the PyAV 19 decoder mismatch.
Speaker IDs are provisional clusters, never verified character identities.
"""
import json
import sys
import time
import wave
from pathlib import Path
import numpy as np
from faster_whisper import WhisperModel

src = Path(sys.argv[1])
diarization = Path(sys.argv[2])
offset = float(sys.argv[3]) if len(sys.argv) > 3 else 0.0
with wave.open(str(src), 'rb') as wav:
    assert wav.getframerate() == 16000 and wav.getnchannels() == 1 and wav.getsampwidth() == 2
    audio = np.frombuffer(wav.readframes(wav.getnframes()), dtype='<i2').astype(np.float32) / 32768
raw_turns = json.loads(diarization.read_text())['diarization']
def speaker_at(start, end):
    scores = {}
    for turn in raw_turns:
        overlap = max(0, min(end, turn['end']) - max(start, turn['start']))
        if overlap:
            scores[turn['speaker']] = scores.get(turn['speaker'], 0) + overlap
    ranking = sorted(scores.items(), key=lambda x: -x[1])
    if not ranking:
        return 'UNASSIGNED', 0.0, True
    coverage = min(1.0, ranking[0][1] / max(end-start, .001))
    ambiguous = coverage < .5 or (len(ranking)>1 and ranking[1][1] > ranking[0][1]*.5)
    return ranking[0][0], round(coverage, 3), ambiguous

started = time.monotonic()
model = WhisperModel('large-v3', device='cuda', compute_type='float16')
segments, info = model.transcribe(audio, language='es', beam_size=5, vad_filter=True, word_timestamps=True)
turns, asr_segments, rejected = [], [], []
for seg in segments:
    out_words = []
    for word in seg.words or []:
        if not word.word.strip() or word.end <= word.start:
            rejected.append({'word':word.word, 'start':word.start+offset, 'end':word.end+offset})
            continue
        speaker, coverage, ambiguous = speaker_at(word.start, word.end)
        item = {'word':word.word.strip(), 'start':round(word.start+offset,3), 'end':round(word.end+offset,3), 'probability':round(word.probability,4), 'speaker':speaker, 'speaker_overlap':coverage, 'speaker_uncertain':bool(ambiguous)}
        out_words.append(item)
        if not turns or turns[-1]['speaker'] != speaker or item['start']-turns[-1]['end'] > 1.0:
            turns.append({'speaker':speaker,'start':item['start'],'end':item['end'],'text':'','words':[]})
        turn=turns[-1];turn['words'].append(item);turn['end']=item['end'];turn['text']=' '.join(w['word'] for w in turn['words'])
    asr_segments.append({'start':seg.start+offset,'end':seg.end+offset,'text':seg.text,'words':out_words})
    print(f'Transcribed {seg.end:.1f}/{len(audio)/16000:.1f}s', flush=True)
result={'source_id':'JCt2T4Tzlms','language':info.language,'duration':len(audio)/16000,'offset':offset,'model':'large-v3','word_timestamps':True,'speaker_labels':'provisional, not character identities','turns':turns,'segments':asr_segments,'rejected_words':rejected,'elapsed_seconds':round(time.monotonic()-started,2)}
Path('transcription.json').write_text(json.dumps(result,ensure_ascii=False,indent=2,default=lambda value: value.item()))
print(json.dumps({'turns':len(turns),'words':sum(len(t['words']) for t in turns),'rejected':len(rejected),'elapsed':result['elapsed_seconds']}))
