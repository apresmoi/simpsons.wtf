import unittest
from pathlib import Path
import importlib.util

class FullAlignmentTests(unittest.TestCase):
    def test_checkpoints_and_candidate_preserve_catalog_identity(self):
        import json
        root=Path(__file__).resolve().parents[2]/'data/alignment-full'
        if not (root/'catalog-candidate.json').exists():
            self.skipTest('Local alignment artifacts are not available')
        before=json.loads((root/'catalog-original.json').read_text())
        after=json.loads((root/'catalog-candidate.json').read_text())
        self.assertEqual(before['videos'],after['videos'])
        for old,new in zip(before['segments'],after['segments']):
            self.assertEqual(old['id'],new['id'])
            self.assertEqual(old['character'],new['character'])
            self.assertEqual([w['word'] for w in old['words']],[w['word'] for w in new['words']])
            for w in new['words']: self.assertLess(w['start'],w['end'])
if __name__=='__main__':unittest.main()
