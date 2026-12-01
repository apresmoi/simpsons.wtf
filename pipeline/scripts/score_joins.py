"""Predict how likely each queued join is to be heard as good, so the labeler asks about likely-good joins first.

Usage (repository root, venv with numpy, torch, torchaudio, scikit-learn):
  node pipeline/scripts/export_join_candidates.mjs > data/join-candidates.json
  python pipeline/scripts/score_joins.py data/join-candidates.json

Trains on every audio join label (good, or bad at the join), latest label per pair, and writes
website/review/join-scores.json: {average, scores: {edgeKey: chance of good}}. Measured on labels it never saw
(Dec 2026, 809 labels): AUC 0.68; the safest 20% were 73-81% good against 70% for the newest labels. A weak signal,
so it only reorders the queue; it never labels anything.
"""
import json, sys
from pathlib import Path
import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier
from join_features import ROOT, audio_path, features

def labeled():
    latest = {}
    for r in sorted(json.load(open(f'{ROOT}/website/labels/reviews.json')), key=lambda r: r['createdAt']):
        if r.get('middle') or r['mode'] != 'audio' or len(r.get('audition', {}).get('requested', [])) != 2: continue
        if r['verdict'] == 'good' or (r['verdict'] == 'bad' and r['problemSide'] == 'join'): latest[r['pairId']] = r
        else: latest.pop(r['pairId'], None)
    return list(latest.values())

def main():
    train = [r for r in labeled() if all(audio_path(q['videoId']) for q in r['audition']['requested'])]
    rows = [features(r) for r in train]
    keys = sorted(rows[0])
    matrix = lambda fs: np.array([[f[k] if f[k] == f[k] else -1 for k in keys] for f in fs], float)
    y = np.array([int(r['verdict'] == 'good') for r in train])
    model = HistGradientBoostingClassifier(max_depth=3, learning_rate=.05, max_iter=200, l2_regularization=1.0).fit(matrix(rows), y)
    candidates = [c for c in json.load(open(sys.argv[1])) if audio_path(c['left']['videoId']) and audio_path(c['right']['videoId'])]
    as_review = lambda c: {'left': c['left'], 'right': c['right'], 'audition': {'requested': [c['left'], c['right']]}}
    chances = model.predict_proba(matrix([features(as_review(c)) for c in candidates]))[:, 1] if candidates else []
    out = {'trainedOn': len(train), 'average': round(float(y.mean()), 3),
           'scores': {c['key']: round(float(p), 3) for c, p in zip(candidates, chances)}}
    Path(ROOT, 'website/review/join-scores.json').write_text(json.dumps(out, separators=(',', ':')) + '\n')
    print(json.dumps({'trained_on': len(train), 'scored': len(candidates), 'average_good': out['average']}))

if __name__ == '__main__':
    main()
