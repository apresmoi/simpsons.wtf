"""Add a character's lines from newly processed videos to the catalog by voice matching.

Usage (repository root, in a venv with torch, torchaudio and num2words):
  python pipeline/scripts/add_voice_matches.py VIDEO_ID [VIDEO_ID ...] [--character Homero] [--write]

Inputs per new video, under data/ingestion/VIDEO_ID/: audio.wav, embeddings.json (extract_embeddings.py,
same wespeaker model as the catalog sources) and transcript/transcription.json.

Voice prints come from the catalog's own sources: every embedded turn whose catalog words are at least
70% one character. A new turn is kept when that character's average voice is its closest match and
the similarity is at least --min-similarity. Leave-one-video-out on the catalog sources gave Homero
0.87 precision and 0.75 recall at 0.4, measured against labels that are themselves inferred.
Words are force-aligned (MMS_FA, the catalog's aligner); a rejected word splits the line.
New segments are appended, so share links keep resolving. Every attribution stays unreviewed.
Without --write, only the counts are printed.
"""
import argparse, json, math, sys, wave
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CATALOG = ROOT / 'website/public/catalog/catalog.json'
PURITY = .7


def unit(v):
    n = math.sqrt(sum(x * x for x in v))
    return [x / n for x in v]


def dot(a, b):
    return sum(x * y for x, y in zip(a, b))


def voice_prints(catalog, root=ROOT, min_turns=3):
    """Average unit embedding per character, from catalog sources' embedded turns."""
    words = defaultdict(list)
    for s in catalog['segments']:
        for w in s['words']:
            words[s['videoId']].append(((w['start'] + w['end']) / 2, w['end'] - w['start'], s['character']))
    groups = defaultdict(list)
    for f in sorted(root.glob('data/*/embeddings/embeddings.json')):
        e = json.loads(f.read_text())
        for t in e['turns']:
            share = Counter()
            for mid, length, ch in words[e['source_id']]:
                if t['ref']['abs_start'] <= mid <= t['ref']['abs_end']:
                    share[ch] += length
            if share:
                ch, d = share.most_common(1)[0]
                if d / sum(share.values()) >= PURITY:
                    groups[ch].append(unit(t['embedding']))
    return {ch: unit([sum(x) for x in zip(*vs)]) for ch, vs in groups.items() if len(vs) >= min_turns}


def matching_turns(turns, prints, character, min_similarity):
    """Embedded turns whose closest voice is `character`, with their similarity."""
    kept = []
    for t in turns:
        emb = unit(t['embedding'])
        best, score = max(((ch, dot(emb, p)) for ch, p in prints.items()), key=lambda x: x[1])
        if best == character and score >= min_similarity:
            kept.append((t['ref'], round(score, 3)))
    return kept


def runs(words, accepted):
    """Split a turn's words into runs of consecutive accepted (aligned) words."""
    run = []
    for w in words:
        a = accepted.get((w['word'], w['start'], w['end']))
        if a:
            run.append(a)
        elif run:
            yield run
            run = []
    if run:
        yield run


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('videos', nargs='+')
    ap.add_argument('--character', default='Homero')
    ap.add_argument('--min-similarity', type=float, default=.4)
    ap.add_argument('--write', action='store_true')
    args = ap.parse_args()
    sys.path.insert(0, str(Path(__file__).parent))
    import numpy as np, torch, torchaudio
    from align_catalog import align_group
    catalog = json.loads(CATALOG.read_text())
    prints = voice_prints(catalog)
    if args.character not in prints:
        sys.exit(f'No voice print for {args.character}')
    bundle = torchaudio.pipelines.MMS_FA
    alphabet = {c: i for i, c in enumerate(bundle.get_labels(star=None))}
    model = bundle.get_model(with_star=False).eval()
    known = {s['id'] for s in catalog['segments']}
    added, report = [], []
    for video in args.videos:
        base = ROOT / 'data/ingestion' / video
        emb = json.loads((base / 'embeddings.json').read_text())
        transcript = json.loads((base / 'transcript/transcription.json').read_text())
        with wave.open(str(base / 'audio.wav')) as wav:
            rate = wav.getframerate()
            assert (rate, wav.getnchannels(), wav.getsampwidth()) == (16000, 1, 2)
            pcm = np.frombuffer(wav.readframes(wav.getnframes()), dtype='<i2').copy()
        duration = len(pcm) / rate
        words = sorted((w for t in transcript['turns'] for w in t['words']
                        if not w.get('speaker_uncertain') and math.isfinite(w['start']) and w['end'] > w['start']),
                       key=lambda w: w['start'])
        turns = matching_turns(emb['turns'], prints, args.character, args.min_similarity)
        count = before = 0
        for ref, score in turns:
            inside = [w for w in words if ref['abs_start'] <= (w['start'] + w['end']) / 2 <= ref['abs_end']]
            if not inside:
                continue
            before += len(inside)
            result = align_group(model, alphabet, pcm, rate, duration, inside)
            accepted = {(a['word'], a['original_start'], a['original_end']): a for a in result['words']}
            for run in runs(inside, accepted):
                seg_id = f"voice-{video}-{ref['turn_index']}-{run[0]['start']:.2f}"
                if seg_id in known:
                    continue
                known.add(seg_id)
                count += len(run)
                added.append({
                    'id': seg_id, 'kind': 'youtube', 'origin': 'jianglens', 'videoId': video,
                    'character': args.character, 'atomic': False,
                    'label': 'Voz reconocida automáticamente · tiempos alineados',
                    'start': run[0]['start'], 'end': run[-1]['end'],
                    'words': [{'word': a['word'].strip(), 'start': a['start'], 'end': a['end'], 'alignmentScore': a['score']} for a in run],
                    'attribution': {'method': 'voice_match', 'confidence': 'high' if score >= .6 else 'medium', 'similarity': score, 'reviewed': False,
                                    'reason': 'Closest catalog voice print; no human review.', 'turn_index': ref['turn_index']},
                })
        report.append({'video': video, 'matched_turns': len(turns), 'words_in_turns': before, 'aligned_words_added': count})
    print(json.dumps({'character': args.character, 'sources': report, 'segments_added': len(added)}))
    if not args.write:
        return
    catalog['segments'].extend(added)
    catalog['videos'] = list(dict.fromkeys([*catalog['videos'], *args.videos]))
    summary = catalog['summary']
    summary['segments'] = len(catalog['segments'])
    summary['sources'] = len(catalog['videos'])
    summary['words'] = sum(len(s['words']) for s in catalog['segments'])
    summary['inferredWords'] = summary['words'] - summary.get('curatedWords', 0)
    tmp = CATALOG.with_suffix('.tmp')
    tmp.write_text(json.dumps(catalog, ensure_ascii=False, indent=2) + '\n')
    tmp.replace(CATALOG)


if __name__ == '__main__':
    main()
