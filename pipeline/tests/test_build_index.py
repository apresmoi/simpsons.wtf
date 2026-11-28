"""Synthetic fixtures only. No real Simpsons data. Run: python3 -m unittest discover -s tests -v"""
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'scripts'))
import build_index as bi  # noqa: E402


def w(word, start, end, speaker='SPEAKER_00', uncertain=False):
    return {'word': word, 'start': start, 'end': end, 'probability': 0.9, 'speaker': speaker,
            'speaker_overlap': 1.0, 'speaker_uncertain': uncertain}


def make_dataset(tmp, sources, transcripts, segments=None):
    root = Path(tmp) / 'ds'
    root.mkdir()
    (root / 'sources.json').write_text(json.dumps(sources))
    for sid, turns in transcripts.items():
        d = root / sid / 'full-transcript'
        d.mkdir(parents=True)
        (d / 'transcription.json').write_text(json.dumps({'source_id': sid, 'model': 'synthetic', 'offset': 0.0,
                                                          'language': 'es', 'turns': turns,
                                                          'rejected_words': []}))
    if segments is not None:
        (root / 'catalog').mkdir()
        (root / 'catalog' / 'segments.json').write_text(json.dumps(segments))
    return root


SRC_A = 'AAAAAAAAAAA'
SRC_B = 'BBBBBBBBBBB'


class BuildIndexTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)

    def test_unknown_words_not_attributed_even_with_suggestive_title(self):
        root = make_dataset(self.tmp.name,
                            [{'id': SRC_A, 'title': 'Mr Burns compilation', 'tags': ['burns']}],
                            {SRC_A: [{'speaker': 'SPEAKER_00', 'words': [w('Excelente', 1.0, 1.5)]}]})
        index, catalog = bi.build(root)
        occ = index['words']['excelente'][0]
        self.assertEqual(occ['character_status'], 'unknown')
        self.assertNotIn('character', occ)
        self.assertEqual(index['counts']['unknown'], 1)
        self.assertEqual(index['counts']['attributed'], 0)
        self.assertEqual(index['characters'], {})
        self.assertEqual(index['unknown']['vocabulary'], {'excelente': 1})
        self.assertEqual(catalog['segments'], [])

    def test_duplicate_words_indexed_separately(self):
        root = make_dataset(self.tmp.name, [{'id': SRC_A}, {'id': SRC_B}], {
            SRC_A: [{'speaker': 'SPEAKER_00', 'words': [w('hola', 1.0, 1.2), w('¡Hola!', 2.0, 2.3)]}],
            SRC_B: [{'speaker': 'SPEAKER_00', 'words': [w('HOLA', 5.0, 5.4)]}],
        })
        index, _ = bi.build(root)
        occs = index['words']['hola']
        self.assertEqual(len(occs), 3)
        self.assertEqual(len({o['occurrence_id'] for o in occs}), 3)
        self.assertEqual([(o['source_id'], o['start']) for o in occs],
                         [(SRC_A, 1.0), (SRC_A, 2.0), (SRC_B, 5.0)])
        self.assertEqual(index['counts']['occurrences'], 3)
        self.assertEqual(index['counts']['unique_words'], 1)

    def test_curated_overlap_attributes_only_matching_overlapping_word(self):
        seg = {'id': 'cur1', 'videoId': SRC_A, 'character': 'Homero', 'start': 1.0, 'end': 1.6,
               'words': [{'word': 'hola', 'start': 1.0, 'end': 1.3}, {'word': 'marge', 'start': 1.3, 'end': 1.6}]}
        root = make_dataset(self.tmp.name, [{'id': SRC_A}], {SRC_A: [
            {'speaker': 'SPEAKER_00', 'words': [w('hola', 1.0, 1.3), w('Marta', 1.3, 1.6), w('hola', 9.0, 9.3)]}]},
            [seg])
        index, catalog = bi.build(root)
        hola = index['words']['hola']
        self.assertEqual(hola[0]['character'], 'Homero')
        self.assertEqual(hola[0]['attribution']['curated_segments'], ['cur1'])
        self.assertEqual(hola[1]['character_status'], 'unknown')  # same word, same speaker, no overlap
        self.assertEqual(index['words']['marta'][0]['character_status'], 'unknown')  # overlap, different word
        self.assertEqual(index['characters']['homero']['vocabulary'], {'hola': 1})
        self.assertEqual(len(catalog['segments']), 1)
        self.assertEqual(set(catalog), {'format', 'version', 'videos', 'segments', 'visuals', 'counts'})

    def test_conflicting_curated_evidence_is_ambiguous(self):
        segs = [{'id': c, 'videoId': SRC_A, 'character': c, 'start': 1.0, 'end': 1.3,
                 'words': [{'word': 'no', 'start': 1.0, 'end': 1.3}]} for c in ('Bart', 'Lisa')]
        root = make_dataset(self.tmp.name, [{'id': SRC_A}],
                            {SRC_A: [{'speaker': 'SPEAKER_01', 'words': [w('no', 1.0, 1.3)]}]}, segs)
        index, _ = bi.build(root)
        occ = index['words']['no'][0]
        self.assertEqual(occ['character_status'], 'ambiguous')
        self.assertNotIn('character', occ)
        self.assertEqual(index['counts']['ambiguous'], 1)

    def test_atomic_segment_requires_exact_token_sequence(self):
        seg = {'id': 'at1', 'videoId': SRC_A, 'character': 'Bart', 'atomic': True, 'start': 1.0, 'end': 2.0,
               'text': 'ay caramba'}
        turns = [{'speaker': 'SPEAKER_00', 'words': [w('ay', 1.0, 1.3), w('caramba', 1.3, 1.9)]}]
        index, _ = bi.build(make_dataset(self.tmp.name, [{'id': SRC_A}], {SRC_A: turns}, [seg]))
        self.assertEqual(index['words']['caramba'][0]['character'], 'Bart')
        # mismatching transcript inside the atomic range: no attribution
        tmp2 = tempfile.TemporaryDirectory()
        self.addCleanup(tmp2.cleanup)
        turns2 = [{'speaker': 'SPEAKER_00', 'words': [w('ay', 1.0, 1.3), w('carajo', 1.3, 1.9)]}]
        index2, _ = bi.build(make_dataset(tmp2.name, [{'id': SRC_A}], {SRC_A: turns2}, [seg]))
        self.assertEqual(index2['words']['ay'][0]['character_status'], 'unknown')

    def _mapping(self, reviewed):
        p = Path(self.tmp.name) / 'mapping.json'
        p.write_text(json.dumps({'reviewed': reviewed,
                                 'mappings': [{'source_id': SRC_A, 'speaker': 'SPEAKER_00', 'character': 'Burns'}]}))
        return p

    def test_unreviewed_mapping_rejected(self):
        root = make_dataset(self.tmp.name, [{'id': SRC_A}],
                            {SRC_A: [{'speaker': 'SPEAKER_00', 'words': [w('excelente', 1.0, 1.5)]}]})
        with self.assertRaises(bi.InputError):
            bi.build(root, self._mapping('yes'))

    def test_reviewed_mapping_expands_but_excludes_uncertain_and_other_sources(self):
        root = make_dataset(self.tmp.name, [{'id': SRC_A}, {'id': SRC_B}], {
            SRC_A: [{'speaker': 'SPEAKER_00', 'words': [w('excelente', 1.0, 1.5), w('Smithers', 1.5, 2.0),
                                                        w('suelta', 2.0, 2.4, uncertain=True),
                                                        w('los', 2.4, 2.6), w('perros', 2.6, 3.0)]},
                    {'speaker': 'UNASSIGNED', 'words': [w('ruido', 5.0, 5.5, 'UNASSIGNED', True)]}],
            SRC_B: [{'speaker': 'SPEAKER_00', 'words': [w('excelente', 1.0, 1.5)]}],
        })
        index, catalog = bi.build(root, self._mapping(True))
        ex = index['words']['excelente']
        self.assertEqual(ex[0]['character'], 'Burns')
        self.assertEqual(ex[0]['attribution']['basis'], ['reviewed_speaker_mapping'])
        self.assertEqual(ex[1]['source_id'], SRC_B)
        self.assertEqual(ex[1]['character_status'], 'unknown')  # mapping is per source only
        self.assertEqual(index['words']['suelta'][0]['character_status'], 'unknown')
        self.assertEqual(index['words']['ruido'][0]['character_status'], 'unknown')
        segs = catalog['segments']
        self.assertEqual([[x['norm'] for x in s['words']] for s in segs], [['excelente', 'smithers'], ['los', 'perros']])
        self.assertTrue(all(s['origin'] == 'reviewed_mapping' and s['kind'] == 'youtube' for s in segs))

    def test_mapping_conflicting_with_curated_is_ambiguous(self):
        seg = {'id': 'c1', 'videoId': SRC_A, 'character': 'Smithers', 'start': 1.0, 'end': 1.5,
               'words': [{'word': 'excelente', 'start': 1.0, 'end': 1.5}]}
        root = make_dataset(self.tmp.name, [{'id': SRC_A}],
                            {SRC_A: [{'speaker': 'SPEAKER_00', 'words': [w('excelente', 1.0, 1.5)]}]}, [seg])
        index, catalog = bi.build(root, self._mapping(True))
        self.assertEqual(index['words']['excelente'][0]['character_status'], 'ambiguous')
        self.assertEqual(catalog['counts']['mapping_segments'], 0)

    def test_transcript_source_id_mismatch_rejected(self):
        root = make_dataset(self.tmp.name, [{'id': SRC_A}], {SRC_A: []})
        p = root / SRC_A / 'full-transcript' / 'transcription.json'
        d = json.loads(p.read_text()); d['source_id'] = SRC_B; p.write_text(json.dumps(d))
        with self.assertRaises(bi.InputError):
            bi.build(root)

    def test_missing_transcript_reported_and_cli_writes_outputs(self):
        root = make_dataset(self.tmp.name, [{'id': SRC_A}, {'id': SRC_B}],
                            {SRC_A: [{'speaker': 'SPEAKER_00', 'words': [w('hola', 1.0, 1.2)]}]})
        out = Path(self.tmp.name) / 'out'
        self.assertEqual(bi.main([str(root), str(out)]), 0)
        index = json.loads((out / 'index.json').read_text())
        catalog = json.loads((out / 'catalog.json').read_text())
        self.assertEqual([s['status'] for s in index['sources']], ['indexed', 'missing_transcript'])
        self.assertEqual([v['transcribed'] for v in catalog['videos']], [True, False])

    def test_normalization_matches_compiler(self):
        self.assertEqual(bi.normalize_word('¿Qué?'), 'que')
        self.assertEqual(bi.normalize_word('Año'), 'ano')
        self.assertEqual(bi.normalize_name('  Sr. Burns '), 'sr burns')


if __name__ == '__main__':
    unittest.main()
