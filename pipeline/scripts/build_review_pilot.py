"""Build a bounded, unreviewed audit queue from saved story source selections.
No labels or timestamps are promoted. Run from any directory with Python 3.
"""
import argparse
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def build_pilot(catalog, story, limit=20):
    segments = {s['id']: s for s in catalog['segments']}
    samples = []
    for step in story['steps']:
        if step['type'] != 'dialogue':
            continue
        for selection in step.get('take', '').split('|')[2:]:
            source_id, bounds = selection.rsplit('@', 1)
            lo, hi = map(int, bounds.split('-'))
            source = segments[source_id]
            words = source['words'][lo:hi]
            if not words:
                continue
            previous = source['words'][lo-1] if lo else None
            following = source['words'][hi] if hi < len(source['words']) else None
            samples.append({
                'source_id': source_id, 'video_id': source['videoId'],
                'expected_character': step['character'],
                'text': ' '.join(w['word'] for w in words),
                'start': words[0]['start'], 'end': words[-1]['end'],
                'context_text': ' '.join(w['word'] for w in source['words']),
                'previous_word': previous, 'following_word': following,
                'left_gap_seconds': words[0]['start'] - previous['end'] if previous else None,
                'right_gap_seconds': following['start'] - words[-1]['end'] if following else None,
                'uncertain_speaker_words': sum(bool(w.get('speaker_uncertain', True)) for w in words),
                'missing_alignment_scores': sum('alignmentScore' not in w for w in words),
                'identity_evidence': source.get('attribution', source.get('review')),
                'review_status': 'pending', 'audio_reviewed': False,
                'verified_character': None, 'accepted_start_range': None,
                'accepted_end_range': None,
            })
            if len(samples) >= limit:
                return samples
    return samples


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--story', type=Path, default=ROOT/'website/public/stories/grease.simpsons.json')
    parser.add_argument('--output', type=Path, default=ROOT/'data/alignment-review/pilot.json')
    args = parser.parse_args()
    catalog_path = ROOT/'website/public/catalog/catalog.json'
    report = {'catalog_sha256': hashlib.sha256(catalog_path.read_bytes()).hexdigest(),
              'purpose': 'Review queue, not verified training data or an accuracy benchmark',
              'samples': build_pilot(json.loads(catalog_path.read_text()), json.loads(args.story.read_text()))}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2)+'\n')
    print(json.dumps({'samples': len(report['samples']), 'reviewed': 0}))
