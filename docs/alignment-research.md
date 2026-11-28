# Alignment and character attribution research

## Status

Inspected local code and published model documentation on 2026-11-25. No models downloaded or GPU jobs launched. Recommendation: establish reviewed examples, benchmark alignment and identity separately, and promote only measured improvements. A new aligner alone cannot repair incorrect text or character labels.

Measured from `website/public/catalog/catalog.json`:

- 1,114 segments and 8,982 word occurrences.
- 1,096 segments (98.4%) have `dialogue_inference`, `reviewed: false`. The remaining 18 carry visual-review notes, not word-timing verification. These counts describe provenance, not an estimated error rate.
- 4,943 words have `alignmentScore`; 4,039 (45.0%) do not.
- 624 words retain `speaker_uncertain: true`; 616 have durations below 80 ms. Short duration is a review signal, not proof of error.
- The five user-reported leakage/truncation cases are retained in `data/alignment-full/user-reported-cuts.json`. Existing reports explicitly say `audio_reviewed: false`. No manually labeled gold timing reference exists in the documented evaluation workflow.

Current processing uses Whisper large-v3 word timestamps, overlap-based assignment to diarization turns, MMS forced alignment and local RMS boundary proposals. `compare_aligners.py` already implements a bounded Qwen comparison. `build_index.py` has a useful reviewed-mapping policy, but the served catalog overwhelmingly uses inferred character identities. The runtime compiler filters by the supplied character field; that field does not prove identity.

Two concrete consistency problems deserve attention:

1. `align_catalog.py` changes word times but preserves their old speaker, overlap and uncertainty fields. Reassign diarization overlap after alignment before trusting those fields.
2. Accepted MMS words and retained original words coexist. Neighbor conflict rejection prevents some overlaps, but does not establish correct phonetic boundaries or acoustic isolation.

## Candidate improvements

**Alignment.** Keep existing MMS as a baseline and compare Qwen3-ForcedAligner-0.6B using exactly the same corrected transcript and context. Qwen supports Spanish and audio up to five minutes, but the publisher's benchmark does not establish superiority on dubbed cartoons. Use short contextual turns in this pilot. [Qwen model card](https://huggingface.co/Qwen/Qwen3-ForcedAligner-0.6B).

WhisperX offers VAD plus language-specific alignment; its authors explicitly identify overlapping speech and diarization as limitations. Test a Spanish alignment model as an alternative if MMS/Qwen leave systematic failures, not as an automatic upgrade. [WhisperX](https://github.com/m-bain/whisperX).

Montreal Forced Aligner is a useful third candidate when phoneme-level inspection is needed. It uses transcript and pronunciation resources with acoustic alignment and speaker adaptation. Dictionary mismatch and cartoon delivery still need evaluation. [MFA alignment workflow](https://montreal-forced-aligner.readthedocs.io/en/latest/user_guide/workflows/alignment.html).

Retain context on both sides, flag transcript disagreement before forcing alignment, and keep token spans distinct from selected playback cuts. RMS minima, zero crossings and VAD are supporting features: connected speech often has no silence between words. Do not move cuts to an energy minimum automatically. Prefer clean original multiword spans where available; score both exposed edges for leakage and truncation.

**Reproducibility.** The current code calls `torchaudio.functional.forced_align`. Current TorchAudio documentation says this API was removed in 2.9. Preserve and smoke-test the known working environment instead of installing latest dependencies blindly; historical local reports name newer versions, so verify the actual runtime rather than trusting the manifest alone. [TorchAudio migration warning](https://docs.pytorch.org/audio/stable/tutorials/ctc_forced_alignment_api_tutorial.html).

**Character identity.** Diarization answers which voice speaks when. Identification maps that voice to a character. Active-speaker detection asks whether an on-screen face is speaking. They are three separate tasks.

- Benchmark pyannote Community-1 against the retained diarization. It offers regular and exclusive outputs; exclusive assignment simplifies transcript reconciliation but must not erase evidence of overlapping voices. It does not identify Simpsons characters. [Community-1](https://huggingface.co/pyannote/speaker-diarization-community-1).
- Build reviewed voice references for each character, dub and voice-actor era from clean multi-second turns. Existing `extract_embeddings.py` provides an extraction starting point. Compare each turn against multiple references, require a calibrated best-match score and margin, and abstain when uncertain. Do not infer identity from the sentence's meaning or assume speaker cluster numbers are stable across videos.
- Preserve `speakerCluster`, `characterCandidate`, `identityConfidence`, `reviewStatus`, reference IDs and source/model hashes. Reject ambiguous material from the trusted pool, while exposing remaining coverage honestly.
- Visual presence alone is weak evidence: reaction shots and off-screen speech are common. TalkNet is an active-speaker research baseline, not a proven cartoon solution. Evaluate any visual model on this animation style before using it to approve character labels. [TalkNet](https://github.com/TaoRuijie/TalkNet-ASD).

## Next steps

1. Freeze the current catalog and create a small gold pilot: the five known failures plus 25 contextual turns across available sources, characters and conditions. Include short function words, speaker changes, music and overlapping speech. Manually confirm exact text and character and mark start/end acceptance ranges using listening plus waveform/spectrogram. Keep uncertain boundaries explicitly uncertain.
2. Reserve complete turns or source passages as held-out evaluation. Compare current timestamps, MMS and Qwen against the same labels. Report onset/offset median and p95 absolute error, percentages within 20/50/100 ms, preceding/following word leakage rate, clipped-phoneme rate, and rejected coverage. Never treat model agreement or confidence as measured accuracy.
3. Measure character assignment separately: per-character precision/recall, confusion matrix, wrong-character rate on accepted clips, abstention coverage, and diarization error rate with documented collar/overlap settings. Review the suspect character turns before broadening the library. Keep reference and test audio disjoint.
4. Run the smallest exact-config pilot first; retain audio hashes, model revisions, dependencies, runtime and peak VRAM. Proposed acceptance gate: reduce leakage/truncation by at least 30% against baseline without worse held-out p95 boundary error, and no wrong-character acceptances in the pilot. The latter is a pilot gate, not a general guarantee. Request authorization before a full corpus run.
5. Evaluate browser playback independently with the same approved cuts. Log requested versus actual activation/cut times and audible gaps. Correct offline boundaries cannot make iframe scheduling sample-accurate. Decoupled video can hide visual cuts but does not solve the audio player's timing limits.

Do not fine-tune yet. First determine whether remaining failures come from text, boundaries, identity, inseparable speech, or playback. Each requires different evidence and a different fix.

2026-11-25 bounded audit: `build_review_pilot.py` builds 20 exact selected excerpts
from The Grease Business. Nine have a neighboring word less than 50 ms away;
five contain words without alignment scores. These are timestamp-derived flags,
not proof of acoustic errors. All 20 remain pending listening and visual review;
none are gold labels or approved training examples. The runtime now requires
`visualReview.status = verified`, `speakingCharacter`, and reviewed `start/end`
before using an alternate speaking shot. A mere presence note is insufficient.
The complete line must fit the reviewed interval; otherwise the actual sounding
YouTube source remains visible. This cannot verify the original catalog identity.
