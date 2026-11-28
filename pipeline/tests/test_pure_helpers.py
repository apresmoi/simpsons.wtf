"""Pure-logic tests for transcribe_source.py and extract_embeddings.py (no numpy/torch/pyannote needed)."""
import math
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'scripts'))
import extract_embeddings as ee  # noqa: E402
import transcribe_source as ts  # noqa: E402


class TranscribeSourceTests(unittest.TestCase):
    def test_requires_source_id_after_offset(self):
        with self.assertRaises(SystemExit):
            ts.parse_args(['x', 'a.wav', 'd.json', '0'])
        src, dia, off, sid, out = ts.parse_args(['x', 'a.wav', 'd.json', '12.5', 'SRC_id-123'])
        self.assertEqual((off, sid, out.name), (12.5, 'SRC_id-123', 'transcription.json'))
        for bad in (['x', 'a', 'd', '-1', 'abc'], ['x', 'a', 'd', 'nan', 'abc'], ['x', 'a', 'd', '0', 'a/b']):
            with self.assertRaises(SystemExit):
                ts.parse_args(bad)

    def test_speaker_at_unchanged_semantics(self):
        turns = [{'speaker': 'A', 'start': 0, 'end': 1}, {'speaker': 'B', 'start': 0.9, 'end': 2}]
        self.assertEqual(ts.speaker_at(turns, 0.1, 0.5), ('A', 1.0, False))
        self.assertEqual(ts.speaker_at(turns, 5, 6), ('UNASSIGNED', 0.0, True))
        sp, cov, amb = ts.speaker_at(turns, 0.8, 1.2)
        self.assertTrue(amb)


class EmbeddingHelperTests(unittest.TestCase):
    def test_classify_turns_conservative(self):
        turns = [
            {'speaker': 'A', 'start': 0.0, 'end': 2.0},   # ok
            {'speaker': 'B', 'start': 3.0, 'end': 3.5},   # too short
            {'speaker': 'B', 'start': 5.0, 'end': 7.0},   # overlaps C
            {'speaker': 'C', 'start': 6.5, 'end': 9.0},   # overlaps B
            {'speaker': 'A', 'start': 9.5, 'end': 12.0},  # beyond duration
            {'speaker': 'A', 'start': 4.0, 'end': 3.0},   # inverted
            {'speaker': '', 'start': 0.0, 'end': 1.0},    # no speaker
        ]
        ok, ex = ee.classify_turns(turns, duration=10.0, min_duration=1.0, overlap_tolerance=0.0)
        self.assertEqual([t['turn_index'] for t in ok], [0])
        self.assertEqual({x['turn_index']: x['reason'] for x in ex},
                         {1: 'too_short', 2: 'overlap', 3: 'overlap', 4: 'invalid_range', 5: 'invalid_range',
                          6: 'invalid_range'})

    def test_aggregate_normalized_centroid_keeps_references(self):
        per = [{'speaker': 'A', 'ref': {'turn_index': 0, 'start': 0, 'end': 2}, 'embedding': [1.0, 0.0]},
               {'speaker': 'A', 'ref': {'turn_index': 3, 'start': 4, 'end': 6}, 'embedding': [0.0, 1.0]}]
        agg = ee.aggregate(per)['A']
        self.assertAlmostEqual(math.hypot(*agg['centroid']), 1.0, places=5)
        self.assertEqual([r['turn_index'] for r in agg['references']], [0, 3])
        self.assertTrue(agg['provisional'] and agg['low_support'])
        self.assertFalse(agg['is_character_identity'])

    def test_token_never_returned_as_name(self):
        import os
        old = {k: os.environ.pop(k, None) for k in ee.TOKEN_ENV_VARS}
        try:
            os.environ['HUGGINGFACE_TOKEN'] = 'secret-value'
            self.assertEqual(ee.read_token(), ('HUGGINGFACE_TOKEN', 'secret-value'))
        finally:
            os.environ.pop('HUGGINGFACE_TOKEN', None)
            for k, v in old.items():
                if v is not None:
                    os.environ[k] = v


if __name__ == '__main__':
    unittest.main()
