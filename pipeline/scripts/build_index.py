"""Build a searchable word index and an importable catalog from transcribed sources.

Pure standard-library Python. No network.

Usage:
  python3 build_index.py DATASET_ROOT OUTPUT_DIR [--mapping APPROVED_MAPPING.json]

Inputs (under DATASET_ROOT):
  sources.json                                  list, or {"sources": [...]}; each item has "id" (or "source_id"),
                                                optional "title", "dir" (relative to DATASET_ROOT, default = id).
  <dir>/full-transcript/transcription.json      output of transcribe_source.py (optional per source).
  catalog/segments.json                         curated segments (optional): list, or {"segments": [...], "visuals": [...]}.
  catalog/visuals.json                          curated visuals (optional): list.

Outputs (in OUTPUT_DIR): index.json, catalog.json.

Attribution policy (no false attribution):
  * A word gets "character" ONLY from
      (a) curated evidence: a curated segment of the same source whose word with the same normalized
          form overlaps the transcript word in time (non-atomic segments), or an atomic curated segment
          whose normalized token sequence equals exactly the transcript words inside its time range; or
      (b) an explicit approved mapping file with "reviewed": true mapping (source_id, speaker) -> character,
          and only for words whose speaker assignment is certain (speaker_uncertain false, not UNASSIGNED).
  * Conflicting evidence (two different characters) marks the word "ambiguous" with no character.
  * Source titles, tags and speaker numbers are never used to infer characters.
"""
import argparse
import hashlib
import json
import math
import re
import sys
import unicodedata
from pathlib import Path

FORMAT_INDEX = 'simpsons-word-index'
FORMAT_CATALOG = 'simpsons-catalog'
VERSION = 1
EPS = 1e-6


class InputError(Exception):
    pass


# Mirrors compiler.mjs normalizeWord / normalizeName (NFD, strip U+0300..U+036F, lowercase, keep [a-z0-9]).
def _strip_marks(s):
    return ''.join(c for c in unicodedata.normalize('NFD', str(s if s is not None else ''))
                   if not 0x300 <= ord(c) <= 0x36F)


def normalize_word(w):
    return re.sub(r'[^a-z0-9]+', '', _strip_marks(w).lower())


def normalize_name(n):
    return re.sub(r'[^a-z0-9]+', ' ', _strip_marks(n).lower()).strip()


def tokenize(text):
    return [{'raw': raw, 'norm': normalize_word(raw)} for raw in str(text or '').split()
            if normalize_word(raw)]


def is_num(x):
    return isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x)


def time_error(start, end):
    if not (is_num(start) and start >= 0):
        return f'invalid start ({start!r})'
    if not is_num(end):
        return f'invalid end ({end!r})'
    if end <= start:
        return f'end ({end}) must be greater than start ({start})'
    return None


def overlaps(a0, a1, b0, b1):
    return min(a1, b1) - max(a0, b0) > EPS


def sha256_bytes(b):
    return hashlib.sha256(b).hexdigest()


def read_json(path):
    raw = path.read_bytes()
    try:
        return json.loads(raw.decode('utf-8')), sha256_bytes(raw)
    except (UnicodeDecodeError, json.JSONDecodeError) as e:
        raise InputError(f'{path}: invalid JSON ({e})')


# ---------- loading ----------

def load_sources(root):
    path = root / 'sources.json'
    if not path.is_file():
        raise InputError(f'{path}: not found')
    data, _ = read_json(path)
    items = data.get('sources') if isinstance(data, dict) else data
    if not isinstance(items, list):
        raise InputError(f'{path}: expected a list or {{"sources": [...]}}')
    out, seen = [], set()
    for i, s in enumerate(items):
        if not isinstance(s, dict):
            raise InputError(f'{path}: item {i} is not an object')
        sid = str(s.get('id') or s.get('source_id') or '').strip()
        if not sid:
            raise InputError(f'{path}: item {i} has no "id"/"source_id"')
        if sid in seen:
            raise InputError(f'{path}: duplicate source id {sid!r}')
        seen.add(sid)
        rel = s.get('dir', sid)
        d = (root / rel).resolve()
        if root.resolve() not in d.parents and d != root.resolve():
            raise InputError(f'{path}: source {sid!r} dir escapes dataset root')
        out.append({'id': sid, 'title': s.get('title'), 'dir': d, 'raw': s})
    return out


def load_transcript(src, root):
    path = src['dir'] / 'full-transcript' / 'transcription.json'
    if not path.is_file():
        return None, {'source_id': src['id'], 'status': 'missing_transcript',
                      'transcript_path': str(path.relative_to(root.resolve()))}
    data, digest = read_json(path)
    if not isinstance(data, dict) or not isinstance(data.get('turns'), list):
        raise InputError(f'{path}: missing "turns" list')
    if data.get('source_id') != src['id']:
        raise InputError(f'{path}: source_id {data.get("source_id")!r} does not match sources.json id {src["id"]!r}')
    meta = {'source_id': src['id'], 'status': 'indexed', 'title': src['title'],
            'transcript_path': str(path.relative_to(root.resolve())), 'transcript_sha256': digest,
            'model': data.get('model'), 'language': data.get('language'), 'offset': data.get('offset'),
            'duration': data.get('duration'), 'rejected_words': len(data.get('rejected_words') or []),
            'provenance': data.get('provenance')}
    return data, meta


def load_curated(root, source_ids):
    seg_path, vis_path = root / 'catalog' / 'segments.json', root / 'catalog' / 'visuals.json'
    segments, visuals, files = [], [], {}
    if seg_path.is_file():
        data, digest = read_json(seg_path)
        files['catalog/segments.json'] = digest
        if isinstance(data, list):
            raw_segs = data
        elif isinstance(data, dict):
            raw_segs = data.get('segments', [])
            visuals.extend(data.get('visuals', []) or [])
        else:
            raise InputError(f'{seg_path}: expected list or object')
        if not isinstance(raw_segs, list):
            raise InputError(f'{seg_path}: "segments" must be a list')
        errors = []
        for i, s in enumerate(raw_segs):
            try:
                segments.append(normalize_curated(s, i, source_ids))
            except InputError as e:
                errors.append(str(e))
        if errors:
            raise InputError(f'{seg_path}: {len(errors)} invalid curated segment(s):\n' + '\n'.join(errors[:20]))
        ids = [s['id'] for s in segments]
        dup = sorted({x for x in ids if ids.count(x) > 1})
        if dup:
            raise InputError(f'{seg_path}: duplicate segment ids {dup[:10]}')
    if vis_path.is_file():
        data, digest = read_json(vis_path)
        files['catalog/visuals.json'] = digest
        if not isinstance(data, list):
            raise InputError(f'{vis_path}: expected a list')
        visuals.extend(data)
    return segments, visuals, files


def normalize_curated(s, i, source_ids):
    where = f'segment {i}'
    if not isinstance(s, dict):
        raise InputError(f'{where}: not an object')
    sid = str(s.get('videoId') or s.get('source_id') or '').strip()
    if sid not in source_ids:
        raise InputError(f'{where}: source {sid!r} not in sources.json')
    ch = str(s.get('character') or '').strip()
    if not normalize_name(ch):
        raise InputError(f'{where}: missing character')
    err = time_error(s.get('start'), s.get('end'))
    if err:
        raise InputError(f'{where}: {err}')
    atomic = bool(s.get('atomic'))
    words = []
    if atomic:
        toks = tokenize(s.get('text')) if s.get('text') is not None else [
            {'raw': w.get('word'), 'norm': normalize_word(w.get('word'))} for w in s.get('words') or []
            if isinstance(w, dict) and normalize_word(w.get('word'))]
        if not toks:
            raise InputError(f'{where}: atomic segment without text')
        words = [{'word': t['raw'], 'norm': t['norm'], 'start': None, 'end': None} for t in toks]
    else:
        raw_words = s.get('words')
        if not isinstance(raw_words, list) or not raw_words:
            raise InputError(f'{where}: non-atomic segment needs "words" with times (no invented times)')
        prev = -math.inf
        for j, w in enumerate(raw_words):
            if not isinstance(w, dict) or not isinstance(w.get('word'), str):
                raise InputError(f'{where} word {j}: missing text')
            e = time_error(w.get('start'), w.get('end'))
            if e:
                raise InputError(f'{where} word {j}: {e}')
            if w['start'] < prev - EPS:
                raise InputError(f'{where} word {j}: non-increasing times')
            prev = w['start']
            n = normalize_word(w['word'])
            if n:
                words.append({'word': w['word'].strip(), 'norm': n, 'start': w['start'], 'end': w['end']})
        if not words:
            raise InputError(f'{where}: no usable words')
    sid_seg = str(s.get('id') or f'{sid}@{s["start"]:.2f}-{s["end"]:.2f}')
    return {'id': sid_seg, 'kind': 'youtube', 'origin': s.get('origin') or 'curated', 'videoId': sid,
            'character': ch, 'speaker': s.get('speaker'), 'label': s.get('label') or f'Curated {sid}',
            'atomic': atomic, 'start': s['start'], 'end': s['end'], 'words': words}


def load_mapping(path, source_ids):
    data, digest = read_json(path)
    if not isinstance(data, dict) or data.get('reviewed') is not True:
        raise InputError(f'{path}: mapping must be an object with "reviewed": true (refusing unreviewed mapping)')
    entries = data.get('mappings')
    if not isinstance(entries, list):
        raise InputError(f'{path}: "mappings" must be a list of {{source_id, speaker, character}}')
    out = {}
    for i, m in enumerate(entries):
        if not isinstance(m, dict):
            raise InputError(f'{path}: mapping {i} not an object')
        sid, sp, ch = (str(m.get(k) or '').strip() for k in ('source_id', 'speaker', 'character'))
        if sid not in source_ids:
            raise InputError(f'{path}: mapping {i} source_id {sid!r} not in sources.json (mappings are per source)')
        if not sp or sp == 'UNASSIGNED':
            raise InputError(f'{path}: mapping {i} has invalid speaker {sp!r}')
        if not normalize_name(ch):
            raise InputError(f'{path}: mapping {i} missing character')
        key = (sid, sp)
        if key in out and normalize_name(out[key]) != normalize_name(ch):
            raise InputError(f'{path}: speaker {sp} of {sid} mapped to two characters')
        out[key] = ch
    return out, digest


# ---------- attribution ----------

def atomic_matches(curated, flat):
    """Map occurrence_id -> [(character, segment_id)] for atomic curated segments whose normalized token
    sequence equals exactly the transcript words fully inside the segment range."""
    out = {}
    for seg in curated:
        if not seg['atomic']:
            continue
        inside = [w for w in flat.get(seg['videoId'], []) if w['norm']
                  and w['start'] >= seg['start'] - EPS and w['end'] <= seg['end'] + EPS]
        if inside and [w['norm'] for w in inside] == [t['norm'] for t in seg['words']]:
            for w in inside:
                out.setdefault(w['occurrence_id'], []).append((seg['character'], seg['id']))
    return out


def curated_evidence(word, sid, curated, atomic_hits):
    """Return list of (character, segment_id) that support this exact transcript word."""
    hits = list(atomic_hits.get(word['occurrence_id'], []))
    for seg in curated:
        if seg['atomic'] or seg['videoId'] != sid:
            continue
        if not overlaps(word['start'], word['end'], seg['start'], seg['end']):
            continue
        for cw in seg['words']:
            if cw['norm'] == word['norm'] and overlaps(word['start'], word['end'], cw['start'], cw['end']):
                hits.append((seg['character'], seg['id']))
                break
    return hits


def build(root, mapping_path=None):
    root = Path(root)
    sources = load_sources(root)
    source_ids = {s['id'] for s in sources}
    curated, visuals, curated_files = load_curated(root, source_ids)
    mapping, mapping_digest = ({}, None)
    if mapping_path:
        mapping, mapping_digest = load_mapping(Path(mapping_path), source_ids)

    source_meta, transcripts = [], {}
    for s in sources:
        data, meta = load_transcript(s, root)
        source_meta.append(meta)
        if data is not None:
            transcripts[s['id']] = data

    # Flatten transcript words (turns are canonical; segments[].words duplicate the same items).
    flat = {}
    invalid = []
    for sid, data in transcripts.items():
        rows = []
        for ti, turn in enumerate(data['turns']):
            for wi, w in enumerate(turn.get('words') or []):
                occ = f'{sid}:t{ti}:w{wi}'
                if not isinstance(w, dict) or not isinstance(w.get('word'), str):
                    invalid.append({'occurrence_id': occ, 'reason': 'missing word text'})
                    continue
                err = time_error(w.get('start'), w.get('end'))
                if err:
                    invalid.append({'occurrence_id': occ, 'reason': err})
                    continue
                rows.append({'occurrence_id': occ, 'source_id': sid, 'turn': ti, 'index_in_turn': wi,
                             'word': w['word'], 'norm': normalize_word(w['word']), 'start': w['start'],
                             'end': w['end'], 'probability': w.get('probability'),
                             'speaker': str(w.get('speaker') or turn.get('speaker') or 'UNASSIGNED'),
                             'speaker_uncertain': bool(w.get('speaker_uncertain', True)),
                             'speaker_overlap': w.get('speaker_overlap')})
        flat[sid] = rows

    words_index, characters, counts_by_source = {}, {}, {}
    totals = {'occurrences': 0, 'attributed': 0, 'unknown': 0, 'ambiguous': 0, 'empty_normalized': 0,
              'speaker_unassigned': 0, 'speaker_uncertain': 0, 'invalid_skipped': len(invalid)}
    unknown_vocab = {}
    attributed_rows = {}
    atomic_hits = atomic_matches(curated, flat)
    for sid in sorted(flat):
        c = {k: 0 for k in ('occurrences', 'attributed', 'unknown', 'ambiguous', 'empty_normalized')}
        for r in flat[sid]:
            if not r['norm']:
                c['empty_normalized'] += 1
                continue
            c['occurrences'] += 1
            if r['speaker'] == 'UNASSIGNED':
                totals['speaker_unassigned'] += 1
            if r['speaker_uncertain']:
                totals['speaker_uncertain'] += 1
            evidence = curated_evidence(r, sid, curated, atomic_hits)
            basis = ['curated_word_overlap'] if evidence else []
            cands = {normalize_name(ch): ch for ch, _ in evidence}
            mapped = mapping.get((sid, r['speaker']))
            if mapped:
                if r['speaker_uncertain'] or r['speaker'] == 'UNASSIGNED':
                    pass  # ambiguous speaker assignment: mapping never applies
                else:
                    cands.setdefault(normalize_name(mapped), mapped)
                    basis.append('reviewed_speaker_mapping')
            entry = {k: r[k] for k in ('occurrence_id', 'source_id', 'word', 'start', 'end', 'probability',
                                       'speaker', 'speaker_uncertain', 'speaker_overlap')}
            if len(cands) == 1:
                key, ch = next(iter(cands.items()))
                entry['character_status'] = 'attributed'
                entry['character'] = ch
                entry['attribution'] = {'basis': basis, 'curated_segments': [sg for _, sg in evidence]}
                c['attributed'] += 1
                cv = characters.setdefault(key, {'display_names': [], 'occurrences': 0, 'vocabulary': {}})
                if ch not in cv['display_names']:
                    cv['display_names'].append(ch)
                cv['occurrences'] += 1
                cv['vocabulary'][r['norm']] = cv['vocabulary'].get(r['norm'], 0) + 1
                attributed_rows[r['occurrence_id']] = key
            elif len(cands) > 1:
                entry['character_status'] = 'ambiguous'
                entry['conflicting_characters'] = sorted(cands.values())
                c['ambiguous'] += 1
            else:
                entry['character_status'] = 'unknown'
                c['unknown'] += 1
                unknown_vocab[r['norm']] = unknown_vocab.get(r['norm'], 0) + 1
            words_index.setdefault(r['norm'], []).append(entry)
        counts_by_source[sid] = c
        for k in c:
            totals[k] += c[k]

    for occs in words_index.values():
        occs.sort(key=lambda e: (e['source_id'], e['start'], e['occurrence_id']))
    for cv in characters.values():
        cv['vocabulary'] = dict(sorted(cv['vocabulary'].items()))
        cv['vocabulary_size'] = len(cv['vocabulary'])

    index = {
        'format': FORMAT_INDEX, 'version': VERSION,
        'notes': ['speaker labels are provisional diarization clusters, not character identities',
                  'character present only with curated word-overlap evidence or a reviewed speaker mapping',
                  'absolute time = transcript time (WAV time + offset) in source seconds'],
        'normalization': 'NFD, strip U+0300-U+036F, lowercase, keep [a-z0-9] (same as compiler.mjs normalizeWord)',
        'inputs': {'curated_files': curated_files, 'mapping_sha256': mapping_digest,
                   'mapping_entries': len(mapping)},
        'sources': source_meta,
        'counts': {**totals, 'unique_words': len(words_index), 'by_source': counts_by_source,
                   'unknown_vocabulary_size': len(unknown_vocab)},
        'characters': dict(sorted(characters.items())),
        'unknown': {'occurrences': totals['unknown'], 'vocabulary': dict(sorted(unknown_vocab.items()))},
        'invalid_words': invalid,
        'words': dict(sorted(words_index.items())),
    }

    # Catalog: curated segments plus mapping expansions (runs of consecutive attributed words in a turn).
    expanded = []
    if mapping:
        for sid in sorted(flat):
            by_turn = {}
            for r in flat[sid]:
                by_turn.setdefault(r['turn'], []).append(r)
            for ti, rows in sorted(by_turn.items()):
                ch = mapping.get((sid, rows[0]['speaker']))
                if not ch:
                    continue
                key = normalize_name(ch)
                run = []
                for r in rows + [None]:
                    ok = (r is not None and r['norm'] and attributed_rows.get(r['occurrence_id']) == key
                          and mapping.get((sid, r['speaker'])) == ch)
                    if ok:
                        run.append(r)
                        continue
                    if run:
                        expanded.append({
                            'id': f'{sid}#t{ti}w{run[0]["index_in_turn"]}-{run[-1]["index_in_turn"]}',
                            'kind': 'youtube', 'origin': 'reviewed_mapping', 'videoId': sid, 'character': ch,
                            'speaker': run[0]['speaker'], 'label': f'Mapped {sid} turn {ti}', 'atomic': False,
                            'start': run[0]['start'], 'end': run[-1]['end'], 'provisional_speaker': True,
                            'words': [{'word': x['word'], 'norm': x['norm'], 'start': x['start'], 'end': x['end']}
                                      for x in run]})
                    run = []
    catalog = {
        'format': FORMAT_CATALOG, 'version': VERSION,
        'videos': [{'videoId': s['id'], 'title': s['title'],
                    'transcribed': s['id'] in transcripts} for s in sources],
        'segments': curated + expanded,
        'visuals': visuals,
        'counts': {'curated_segments': len(curated), 'mapping_segments': len(expanded), 'visuals': len(visuals)},
    }
    return index, catalog


def main(argv=None):
    ap = argparse.ArgumentParser(description='Build index.json and catalog.json from a dataset root.')
    ap.add_argument('dataset_root', type=Path)
    ap.add_argument('output_dir', type=Path)
    ap.add_argument('--mapping', type=Path, help='approved speaker mapping JSON with "reviewed": true')
    args = ap.parse_args(argv)
    try:
        index, catalog = build(args.dataset_root, args.mapping)
    except InputError as e:
        print(f'error: {e}', file=sys.stderr)
        return 2
    args.output_dir.mkdir(parents=True, exist_ok=True)
    (args.output_dir / 'index.json').write_text(json.dumps(index, ensure_ascii=False, indent=1))
    (args.output_dir / 'catalog.json').write_text(json.dumps(catalog, ensure_ascii=False, indent=1))
    c = index['counts']
    print(json.dumps({k: c[k] for k in ('occurrences', 'attributed', 'unknown', 'ambiguous', 'unique_words',
                                        'invalid_skipped')} | {'segments': len(catalog['segments'])}))
    return 0


if __name__ == '__main__':
    sys.exit(main())
