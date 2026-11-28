import sys
import unittest
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'scripts'))
from compare_aligners import validate

class AlignerValidationTests(unittest.TestCase):
    def test_valid_word_identity_and_times(self):
        validate([{'word':'Sí','start':.1,'end':.2}], [{'word':'¡Sí!'}], 1)

    def test_rejects_unsafe_results_instead_of_repairing_them(self):
        for words in [[], [{'word':'no','start':.1,'end':.2}],
                      [{'word':'sí','start':.1,'end':.1}], [{'word':'sí','start':-.1,'end':.2}],
                      [{'word':'sí','start':.1,'end':float('nan')}], [{'word':'sí','start':.1,'end':3}]]:
            with self.assertRaises(ValueError): validate(words,[{'word':'sí'}],1)
        with self.assertRaises(ValueError):
            validate([{'word':'a','start':.1,'end':.5},{'word':'b','start':.4,'end':.8}],[{'word':'a'},{'word':'b'}],1)

if __name__ == '__main__': unittest.main()
