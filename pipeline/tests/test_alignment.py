import sys
import unittest
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'scripts'))
from align_pilot import normalize

class AlignmentInputTests(unittest.TestCase):
    def test_accents_and_punctuation_preserve_spoken_letters(self):
        self.assertEqual(normalize('¡Papá!', set('papá')), 'papá')
        self.assertEqual(normalize('papa\u0301', set('papá')), 'papá')

    def test_unsupported_words_cannot_silently_lose_sounds(self):
        for text in ['123', '1uno', '...', 'ñ']:
            with self.assertRaises(ValueError):
                normalize(text, set('abcdefghijklmnopqrstuvwxyz'))

if __name__ == '__main__':
    unittest.main()
