# Audio and alignment pipeline

The website plays YouTube. Local audio is retained for processing and boundary evaluation.

## Retention

Keep the full mono PCM16 16 kHz WAV, original transcript, diarization, embeddings, candidate alignments, model/runtime versions, and SHA256 receipt. Never release Colab until the local WAV matches its remote receipt. `audio_receipt.py` rejects truncation. `fetch_colab_audio.mjs` resumes verified-size ranges and checks the full hash before replacing the destination; failed verification preserves the previous good file.

## Refinement

`align_catalog.py` runs the same code on Mac CPU or Colab CUDA, supports a selected video, checkpoints each group, and writes a candidate catalog. It preserves other sources. Unsupported text, low scores, short intervals, large shifts, and conflicts with retained neighbors require review. They are not silently relabeled as correct.

`build_alignment_notebook.py` generates `pipeline/notebooks/Simpsons_Alignment.ipynb` from this code and the existing catalog/transcript. This notebook is the refinement stage for the already-transcribed source. It does not yet replace the full download/diarization/transcription/embedding harness for new videos. The generated notebook defaults to a bounded pilot; full processing is explicit. It exports the raw audio before modeling and all artifacts afterward.

## Evaluation and promotion

The five user-reported cuts live in `data/alignment-full/user-reported-cuts.json`. Context audio, two model candidates, and fresh ASR live in `data/alignment-regression`. `compare_regression.py` reports agreement, never accuracy: there is no manually labeled gold reference yet.

Check original and candidate cuts for preceding-word leakage, missing final sounds, exact text, speaker identity, and player timing separately. CTC confidence and gaps between timestamps do not prove acoustic isolation. Short words can have a narrow token peak without being suitable for short YouTube cuts.

`promote_alignment.mjs` validates identity and rebuilds bundled stories. Preserve old catalog snapshots before promotion so existing fixed share links remain reproducible. New compositions rank fewer cuts first, then alignment evidence and conservative boundary separation. Never fabricate missing-word or phoneme timestamps.

## Known limitations

Automatic character attribution is provisional. Closely joined speech may not have a clean cut. YouTube buffering and delayed state updates remain independent of word alignment. Model agreement is not a guarantee of perfect sound. Training and broad algorithm changes require a reviewed baseline first.

Run processing scripts from the repository root. Inputs and checkpoints belong in ignored `data/`; only validated catalogs, stories and peaks are promoted into `website/public/`. Run `npm run test:pipeline` for Python tests. Tests requiring retained alignment artifacts skip on fresh clones. The root `npm test` also runs the Node transfer and experiment tests.
