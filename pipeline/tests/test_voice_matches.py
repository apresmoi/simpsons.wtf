"""Voice matching keeps only turns whose closest voice is the wanted character, and splits lines at unaligned words."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'scripts'))
import add_voice_matches as vm  # noqa: E402

PRINTS = {'Homero': vm.unit([1, 0, 0]), 'Bart': vm.unit([0, 1, 0])}


def turn(i, emb):
    return {'ref': {'turn_index': i, 'abs_start': i, 'abs_end': i + 1}, 'embedding': emb}


class VoiceMatchTests(unittest.TestCase):
    def test_keeps_closest_voice_above_threshold(self):
        turns = [turn(0, [1, .1, 0]), turn(1, [.1, 1, 0]), turn(2, [.3, 0, 1])]
        kept = vm.matching_turns(turns, PRINTS, ['Homero'], .4)
        self.assertEqual([ref['turn_index'] for ref, _, _ in kept], [0])

    def test_margin_drops_turns_between_two_voices(self):
        turns = [turn(0, [1, .9, 0]), turn(1, [1, .1, 0])]
        kept = vm.matching_turns(turns, PRINTS, ['Homero', 'Bart'], .4, margin=.1)
        self.assertEqual([(ref['turn_index'], ch) for ref, _, ch in kept], [(1, 'Homero')])

    def test_unaligned_word_splits_the_line(self):
        words = [{'word': w, 'start': i, 'end': i + .5} for i, w in enumerate('a b c d'.split())]
        accepted = {(w['word'], w['start'], w['end']): w for w in words if w['word'] != 'c'}
        self.assertEqual([[w['word'] for w in r] for r in vm.runs(words, accepted)], [['a', 'b'], ['d']])


if __name__ == '__main__':
    unittest.main()
