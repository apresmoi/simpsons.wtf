# Pair annotation and dialogue quality

## Status

Research checked 2026-11-26. This is an implementation and evaluation recommendation, not a report of completed listening, training, or measured model accuracy. No model downloads, GPU jobs, or publication were performed.

The proposed queue is a good fit for **human-in-the-loop unit selection**. Concatenative speech systems distinguish target suitability from the quality of a particular join. Two individually correct words can make an unnatural sentence because of pitch, stress, speed, background sound, or phonetic context. Perceptual judgments can inform join costs. [Original unit-selection research](https://www.isca-archive.org/eurospeech_1999/beutnagel99_eurospeech.html), [perceptually based join costs](https://www.isca-archive.org/ssw_2004/syrdal04_ssw.html).

Repository evidence: `docs/alignment-research.md` records that most served identities are inferred, not verified. `pipeline/scripts/build_review_pilot.py` already exports a bounded queue with neighboring words and pending boundary/identity fields. Extend that evidence model rather than interpreting catalog names or alignment scores as ground truth.

## Annotation design

### Separate five questions

1. **Source correctness:** Does A or B contain the intended words, with intact beginnings and endings? Record extra speech at either edge and clipped speech separately. A note such as “I hear no before quiero” identifies a defect, but does not itself locate its exact time.
2. **Identity:** Who is audibly speaking in each source? Allow unknown, multiple voices, and wrong expected character. An isolated 80 ms word is poor identity evidence; replay its original contextual turn.
3. **Join quality:** Does this exact A followed by B sound natural? Rate acceptable, unacceptable, or unsure. Attribute the problem to A, B, the transition, both, or unknown. Do not force a source blame for a pitch mismatch between otherwise valid clips.
4. **Visual quality:** Which characters are visible, which is speaking, and does the displayed picture suit the sound? Presence, speaking, and semantic suitability are distinct labels. Audio-only review must leave these unset.
5. **Playback validity:** Did both excerpts actually play fully without a stall, missing sound, or seek error? Save transport failures separately. A broken audition must not silently become a negative linguistic example.

### First queue

Start with one character and two cuts per item. Offer separate playback of A, B, original context around either cut, and A then B. Default to judging sound with attention focused on the pair; use the official YouTube player for runtime playback. Audio-only means a review task, not extraction of a separate hosted audio track. Offer a second video-plus-audio review pass for the same pair.

Keep the initial screen small: intended text, Play pair, Good, Bad, Unsure, Playback failed, and Skip. After Bad, reveal side, edge, reason, and optional “What did you actually hear?” fields. Keep the original spontaneous judgment before revealing neighboring transcript text, which could bias hearing. Provide replay and undo. Detailed timing controls are optional, never required to give useful feedback.

For boundary repair, store a proposed start/end and an acceptance interval if the listener cannot identify a single boundary. Preview original versus proposed cuts with identical playback settings. Do not overwrite the source transcript or promote a proposed correction merely because it was saved. A connected word with inseparable neighboring speech can be rejected rather than trimmed harder.

### Data to retain

Each cut needs stable source/video identity, source revision or content hash when available, token indices/text, exact selected start/end, character candidate, and a cut revision. Source-turn IDs are required for later leakage-free evaluation. Keep original token timestamps separate from playback trim boundaries.

Each immutable review event should retain:

- Schema version, review ID, timestamp, local reviewer ID, queue item ID, and review mode.
- Ordered cut revisions A and B, desired text/context, inter-cut pause, playback rate, and transition settings.
- Overall preference and confidence; source-specific defects with edge, heard extra/missing text, and optional proposed bounds.
- Audible identity and visual presence/speaking labels, with unknown available independently.
- Audition ID, completion/failure state, player errors and buffering observations, and implementation version. Telemetry is evidence of player behavior, not proof of what was heard.
- Superseded review ID for undo/correction, preserving audit history.

Use a **sparse directional compatibility graph**, not a dense all-pairs matrix: A then B differs from B then A. A useful key is `(A revision, B revision, transition configuration, context, review mode)`. A different cut boundary invalidates its old join approval. Unrated means unknown, never bad or good. Store conflicting judgments and confidence rather than silently replacing them. No transitive inference: A→B and B→C do not certify A→B→C.

At first use reviewed decisions directly: exclude rejected exact joins and prefer approved exact joins among text-correct candidates. Do not train a large model from a handful of thumbs-up labels. Later fit a small calibrated join-ranking model using acoustic/phonetic features if data warrants it. Pair labels supervise preference; corrected transcript, identity, and boundary intervals supervise different tasks. Neither should be converted into the other.

### Model and runtime constraints

- **Alignment:** Benchmark existing MMS against Qwen3-ForcedAligner-0.6B with identical corrected transcripts and contextual audio. Qwen supports Spanish; the publisher documentation does not establish accuracy on this dubbed cartoon corpus. [Qwen model card](https://huggingface.co/Qwen/Qwen3-ForcedAligner-0.6B).
- **Voice identity:** Compare reviewed multi-second reference turns with a pretrained speaker embedding model before fine-tuning. ECAPA-TDNN is a candidate, but its publisher explicitly does not guarantee other-dataset performance. Calibrate by dub and actor era, and abstain on ambiguous short clips. [SpeechBrain model card](https://huggingface.co/speechbrain/spkrec-ecapa-voxceleb).
- **Speaker turns:** Community-1 supplies diarization, including exclusive assignment, not character names. Keep overlapping-voice evidence even if using exclusive assignment to reconcile words. [pyannote model card](https://huggingface.co/pyannote/speaker-diarization-community-1).
- **Visible speaker:** TalkNet is a research baseline for audiovisual active-speaker detection. Human-face training and animation/dubbing differ; test detection and synchronization on reviewed Simpsons shots before adopting it. A character classifier on sampled frames can cheaply propose presence, but cannot certify who spoke. [TalkNet repository](https://github.com/TaoRuijie/TalkNet-ASD).

The YouTube API supports seek, playback state, and media time, but `seekTo` may go to the preceding keyframe unless the target portion was downloaded. Seeking also cancels a previously supplied `endSeconds`. Player-ready does not mean a requested excerpt was heard correctly. These semantics require real-player tests and prevent a promise of sample-accurate cuts based on stored millisecond values. [YouTube IFrame API](https://developers.google.com/youtube/iframe_api_reference).

Human labels also have uncertainty. Speech is coarticulated, and multiple cuts may be perceptually acceptable. Visual resolution follows source frame intervals, for example about 33 ms at 30 fps. More decimal places or agreement between models does not establish millisecond correctness.

## Next steps

1. **Pilot the queue:** Use 12 distinct same-character pairs spanning clean examples, neighboring-word leakage, clipped endings, and mismatched delivery. Add four blind repeats to measure consistency. Keep durations short and retain original context. Include an explicit playback-failed route. Verify reload, undo, export/import, cut-revision invalidation, and that an unrated pair stays unknown. This is a proposed bounded pilot, not a full corpus labeling run.
2. **Establish a reference:** Have the user judge the pilot. Manually inspect rejected edges before proposing trims. If repeats disagree, inspect playback stability and clarify labels before training. Report counts, disagreements, unknowns, and review time; do not report a population accuracy estimate from this small sample.
3. **Test repairs:** Compare original and proposed joins blind and order-balanced. Gate promotion on intact intended words, no new audible leakage, and identity verification where required. Report boundary error against accepted ranges, leakage/truncation rates, accepted coverage, and pair preference separately. Log transport startup/buffering separately so an apparent alignment gain is not a faster network trial.
4. **Hold out real sources:** Reserve complete source turns or passages before tuning. No word, alternate trim, speaker reference, or overlapping excerpt from those turns may enter training. Bootstrap or summarize at turn level, not by treating adjacent words as independent examples. If too few independent turns exist, collect more before claiming generalization.
5. **Only then try triples:** Build three-cut candidates from approved pairs and have the user judge the full utterance. Measure sentence rhythm and accumulated pauses independently. If pair quality does not predict triple quality, add context/sequence scoring instead of assuming a compatibility matrix solved composition.
6. **Training gate:** After a measurable baseline and enough reliable labels, compare a cheap ranking model with simple approved-join lookup and existing heuristics. Require improvement on untouched source turns without worsening identity errors or leakage. Report uncertainty and rejected coverage. Ask before any full corpus run or training expansion.

Parallel work is useful for queue/data implementation, boundary/identity research, and real-player telemetry. They should share versioned cut definitions but keep separate acceptance criteria. The first actionable experiment is the 12-pair queue with four repeats, not another full realignment of unverified source labels.
