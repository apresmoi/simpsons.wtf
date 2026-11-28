import importlib.util
import tempfile
import unittest
import wave
from pathlib import Path
spec = importlib.util.spec_from_file_location('audio_receipt', Path(__file__).parents[1] / 'scripts' / 'audio_receipt.py')
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)

class AudioReceiptTest(unittest.TestCase):
    def test_retained_audio_and_truncation(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / 'audio.wav'
            with wave.open(str(p), 'wb') as w:
                w.setparams((1,2,16000,0,'NONE','not compressed')); w.writeframes(bytes(32000))
            r=m.receipt(p)
            self.assertEqual(r['duration_seconds'],1)
            self.assertEqual(r,m.receipt(p))
            p.write_bytes(p.read_bytes()[:-2])
            with self.assertRaises(ValueError): m.receipt(p)

if __name__ == '__main__': unittest.main()
