"""Merge explicitly inferred (unreviewed) character identities into an index built by build_index.py.

Pure standard-library Python. No network.

Usage:
  python3 merge_inferred_index.py INPUT_INDEX_JSON UI_CATALOG_JSON OUTPUT_JSON
  python3 merge_inferred_index.py --self-test

UI_CATALOG_JSON:
  {"segments": [{"id"?, "videoId", "character",
                 "words": [[word, start, end, norm], ...]   (or {"word","start","end","norm"} objects),
                 "attribution": {"method": "dialogue_inference", "confidence": "high"|"medium"|0..1, "reviewed": false}}]}

Policy:
  * Only index occurrences whose character_status is "unknown" may change.
  * A catalog word supports an occurrence only on an exact match: same source id, same normalized word,
    |start - start| <= 0.001 and |end - end| <= 0.001.
  * One distinct inferred character -> character_status "inferred" with the catalog attribution preserved
    (method, confidence, reviewed false). Never "attributed", never reviewed.
  * Two or more distinct inferred characters -> stays "unknown", with inference_candidates and
    inference_ambiguous true. No character field.
  * "attributed" (curated / reviewed mapping) and "ambiguous" occurrences are never modified, even when
    the inference disagrees; disagreements are reported under inference_merge.
  * Every occurrence is handled separately (repeated words are never collapsed).
  * Output is deterministic and written atomically (temp file + os.replace).
"""
import argparse
import copy
import hashlib
import json
import math
import os
import re
import sys
import tempfile
import unicodedata
from pathlib import Path

FORMAT_INDEX = 'simpsons-word-index'
SUPPORTED_VERSIONS = (1,)
TIME_EPS = 0.001
FLOAT_SLACK = 1e-9
METHOD = 'dialogue_inference'


class InputError(Exception):
    pass


# Same normalization as build_index.py (NFD, strip U+0300..U+036F, lowercase, keep [a-z0-9]).
def _strip_marks(s):
    return ''.join(c for c in unicodedata.normalize('NFD', str(s if s is not None else ''))
                   if not 0x300 <= ord(c) <= 0x36F)


def normalize_word(w):
    return re.sub(r'[^a-z0-9]+', '', _strip_marks(w).lower())


def normalize_name(n):
    return re.sub(r'[^a-z0-9]+', ' ', _strip_marks(n).lower()).strip()


def is_num(x):
    return isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x)


def same_time(a, b):
    return abs(a - b) <= TIME_EPS + FLOAT_SLACK


def read_json(path):
    raw = Path(path).read_bytes()
    try:
        return json.loads(raw.decode('utf-8')), hashlib.sha256(raw).hexdigest()
    except (UnicodeDecodeError, json.JSONDecodeError) as e:
        raise InputError(f'{path}: invalid JSON ({e})')


# ---------- validation ----------

def validate_index(index):
    if not isinstance(index, dict) or index.get('format') != FORMAT_INDEX:
        raise InputError(f'index: expected format {FORMAT_INDEX!r}')
    if index.get('version') not in SUPPORTED_VERSIONS:
        raise InputError(f'index: unsupported version {index.get("version")!r}')
    if 'inference_merge' in index:
        raise InputError('index: already contains inference_merge (refusing to merge twice; use the build_index.py output)')
    words = index.get('words')
    if not isinstance(words, dict):
        raise InputError('index: "words" must be an object')
    seen = set()
    for norm, occs in words.items():
        if not isinstance(occs, list):
            raise InputError(f'index: words[{norm!r}] must be a list')
        for e in occs:
            if not isinstance(e, dict):
                raise InputError(f'index: words[{norm!r}] has a non-object occurrence')
            oid = e.get('occurrence_id')
            if not isinstance(oid, str) or oid in seen:
                raise InputError(f'index: missing or duplicate occurrence_id {oid!r}')
            seen.add(oid)
            if not isinstance(e.get('source_id'), str) or not is_num(e.get('start')) or not is_num(e.get('end')):
                raise InputError(f'index: occurrence {oid} lacks source_id/start/end')
            if e.get('character_status') not in ('attributed', 'ambiguous', 'unknown'):
                raise InputError(f'index: occurrence {oid} has unexpected character_status {e.get("character_status")!r}')


def parse_catalog_word(w, where):
    if isinstance(w, (list, tuple)):
        if len(w) < 3:
            raise InputError(f'{where}: expected [word, start, end, norm]')
        word, start, end = w[0], w[1], w[2]
        norm = w[3] if len(w) > 3 else None
    elif isinstance(w, dict):
        word, start, end, norm = w.get('word'), w.get('start'), w.get('end'), w.get('norm')
    else:
        raise InputError(f'{where}: word must be a list or object')
    if not isinstance(word, str):
        raise InputError(f'{where}: missing word text')
    if not (is_num(start) and is_num(end) and start >= 0 and end > start):
        raise InputError(f'{where}: invalid times ({start!r}, {end!r})')
    computed = normalize_word(word)
    if norm is None:
        norm = computed
    elif not isinstance(norm, str) or normalize_word(norm) != norm or (computed and norm != computed):
        raise InputError(f'{where}: norm {norm!r} does not match normalized word {computed!r}')
    return {'word': word, 'start': start, 'end': end, 'norm': norm}


def confidence_rank(value):
    # Ordering only; qualitative labels are preserved, not converted to probabilities.
    return {'medium': 0.5, 'high': 1.0}.get(value, value)


def load_catalog(data):
    segs = data.get('segments') if isinstance(data, dict) else None
    if not isinstance(segs, list):
        raise InputError('catalog: expected {"segments": [...]}')
    out = []
    for i, s in enumerate(segs):
        where = f'catalog segment {i}'
        if not isinstance(s, dict):
            raise InputError(f'{where}: not an object')
        sid = s.get('videoId')
        if not isinstance(sid, str) or not sid.strip():
            raise InputError(f'{where}: missing videoId')
        ch = s.get('character')
        if not isinstance(ch, str) or not normalize_name(ch):
            raise InputError(f'{where}: missing character')
        attr = s.get('attribution')
        if not isinstance(attr, dict) or attr.get('method') != METHOD:
            raise InputError(f'{where}: attribution.method must be {METHOD!r}')
        if attr.get('reviewed') is not False:
            raise InputError(f'{where}: attribution.reviewed must be false (reviewed evidence belongs in build_index.py inputs)')
        conf = attr.get('confidence')
        if not ((is_num(conf) and 0 <= conf <= 1) or conf in ('high', 'medium')):
            raise InputError(f'{where}: attribution.confidence must be high, medium, or a number in [0, 1]')
        raw_words = s.get('words')
        if not isinstance(raw_words, list):
            raise InputError(f'{where}: "words" must be a list')
        words = [parse_catalog_word(w, f'{where} word {j}') for j, w in enumerate(raw_words)]
        seg_id = s.get('id')
        out.append({'id': str(seg_id) if seg_id is not None else None, 'index': i, 'videoId': sid.strip(),
                    'character': ch.strip(), 'attribution': copy.deepcopy(attr), 'words': words})
    return out


# ---------- merge ----------

def evidence_record(seg, j):
    return {'segment_id': seg['id'], 'segment_index': seg['index'], 'word_index': j,
            'character': seg['character'], 'attribution': copy.deepcopy(seg['attribution'])}


def merge(index, catalog_segments, index_sha=None, catalog_sha=None):
    validate_index(index)
    out = copy.deepcopy(index)

    # (source, norm) -> [(seg, word_index, word)]
    lookup = {}
    catalog_words = 0
    for seg in catalog_segments:
        for j, w in enumerate(seg['words']):
            if not w['norm']:
                continue
            catalog_words += 1
            lookup.setdefault((seg['videoId'], w['norm']), []).append((seg, j, w))

    used = set()  # (segment_index, word_index) that matched at least one occurrence
    report = {'inferred': 0, 'conflicting_inference': 0, 'verified_agreeing': 0, 'verified_conflicting': [],
              'ambiguous_skipped': 0}

    for norm in sorted(out['words']):
        for e in out['words'][norm]:
            hits = [(seg, j) for seg, j, w in lookup.get((e['source_id'], norm), ())
                    if same_time(w['start'], e['start']) and same_time(w['end'], e['end'])]
            if not hits:
                continue
            for seg, j in hits:
                used.add((seg['index'], j))
            by_char = {}
            for seg, j in hits:
                key = normalize_name(seg['character'])
                by_char.setdefault(key, []).append(evidence_record(seg, j))
            status = e['character_status']
            if status == 'attributed':
                verified = normalize_name(e.get('character'))
                if set(by_char) == {verified}:
                    report['verified_agreeing'] += 1
                else:
                    report['verified_conflicting'].append({
                        'occurrence_id': e['occurrence_id'], 'verified_character': e.get('character'),
                        'inferred_characters': sorted({ev['character'] for evs in by_char.values() for ev in evs})})
                continue
            if status == 'ambiguous':
                report['ambiguous_skipped'] += 1
                continue
            # status == 'unknown'
            if len(by_char) == 1:
                (key, evs), = by_char.items()
                evs.sort(key=lambda ev: (ev['segment_index'], ev['word_index']))
                display = sorted({ev['character'] for ev in evs})[0]
                e['character_status'] = 'inferred'
                e['character'] = display
                e['attribution'] = {'method': METHOD, 'reviewed': False,
                                    'confidence': min((ev['attribution']['confidence'] for ev in evs), key=confidence_rank),
                                    'evidence': evs}
                report['inferred'] += 1
            else:
                cands = []
                for key in sorted(by_char):
                    evs = sorted(by_char[key], key=lambda ev: (ev['segment_index'], ev['word_index']))
                    cands.append({'character': sorted({ev['character'] for ev in evs})[0],
                                  'confidence': max((ev['attribution']['confidence'] for ev in evs), key=confidence_rank),
                                  'evidence': evs})
                e['inference_candidates'] = cands
                e['inference_ambiguous'] = True
                report['conflicting_inference'] += 1

    recount(out)
    report['verified_conflicting'].sort(key=lambda r: r['occurrence_id'])
    out.setdefault('notes', [])
    out['notes'] = list(out['notes']) + [
        'character_status "inferred" = unreviewed dialogue_inference from a UI catalog, NOT curated or verified',
        'unknown occurrences with inference_ambiguous true had conflicting inferred candidates']
    out['inference_merge'] = {
        'method': METHOD, 'time_epsilon': TIME_EPS, 'input_index_sha256': index_sha,
        'catalog_sha256': catalog_sha, 'catalog_segments': len(catalog_segments),
        'catalog_words': catalog_words, 'catalog_words_matched': len(used),
        'catalog_words_unmatched': catalog_words - len(used),
        'occurrences_inferred': report['inferred'],
        'occurrences_conflicting_inference': report['conflicting_inference'],
        'verified_agreeing': report['verified_agreeing'],
        'verified_conflicting_count': len(report['verified_conflicting']),
        'verified_conflicting': report['verified_conflicting'],
        'ambiguous_skipped': report['ambiguous_skipped'],
    }
    return out


def recount(idx):
    old = idx.get('counts') or {}
    old_by_source = old.get('by_source') or {}
    by_source = {}
    chars = {}
    unknown_vocab = {}
    tot = {'occurrences': 0, 'attributed': 0, 'inferred': 0, 'known': 0, 'unknown': 0,
           'unknown_with_conflicting_inference': 0, 'ambiguous': 0}
    for norm, occs in idx['words'].items():
        for e in occs:
            c = by_source.setdefault(e['source_id'], {k: 0 for k in tot})
            st = e['character_status']
            for d in (c, tot):
                d['occurrences'] += 1
                d[st] += 1
                if st in ('attributed', 'inferred'):
                    d['known'] += 1
                if st == 'unknown' and e.get('inference_ambiguous'):
                    d['unknown_with_conflicting_inference'] += 1
            if st == 'unknown':
                unknown_vocab[norm] = unknown_vocab.get(norm, 0) + 1
            elif st in ('attributed', 'inferred'):
                key = normalize_name(e.get('character'))
                cv = chars.setdefault(key, {'names': set(), 'verified': {}, 'inferred': {}})
                cv['names'].add(e['character'])
                bucket = cv['verified' if st == 'attributed' else 'inferred']
                bucket[norm] = bucket.get(norm, 0) + 1

    for sid in set(old_by_source) | set(by_source):
        c = by_source.setdefault(sid, {k: 0 for k in tot})
        c['empty_normalized'] = (old_by_source.get(sid) or {}).get('empty_normalized', 0)
    characters = {}
    for key in sorted(chars):
        cv = chars[key]
        v, i = dict(sorted(cv['verified'].items())), dict(sorted(cv['inferred'].items()))
        known = {}
        for d in (v, i):
            for w, n in d.items():
                known[w] = known.get(w, 0) + n
        characters[key] = {
            'display_names': sorted(cv['names']),
            # occurrences/vocabulary keep build_index.py meaning: verified (curated/reviewed) only.
            'occurrences': sum(v.values()), 'vocabulary': v, 'vocabulary_size': len(v),
            'verified_occurrences': sum(v.values()), 'verified_vocabulary_size': len(v),
            'inferred_occurrences': sum(i.values()), 'inferred_vocabulary': i, 'inferred_vocabulary_size': len(i),
            'known_occurrences': sum(known.values()), 'known_vocabulary_size': len(known),
        }
    counts = {}
    for k in ('occurrences', 'attributed', 'inferred', 'known', 'unknown', 'unknown_with_conflicting_inference',
              'ambiguous'):
        counts[k] = tot[k]
    counts['verified'] = tot['attributed']
    for k in ('empty_normalized', 'speaker_unassigned', 'speaker_uncertain', 'invalid_skipped'):
        if k in old:
            counts[k] = old[k]
    counts['unique_words'] = len(idx['words'])
    counts['by_source'] = {sid: by_source[sid] for sid in sorted(by_source)}
    counts['unknown_vocabulary_size'] = len(unknown_vocab)
    idx['counts'] = counts
    idx['characters'] = characters
    idx['unknown'] = {'occurrences': tot['unknown'], 'vocabulary': dict(sorted(unknown_vocab.items()))}


# ---------- io ----------

def atomic_write_json(path, obj):
    path = Path(path)
    data = (json.dumps(obj, ensure_ascii=False, indent=1) + '\n').encode('utf-8')
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=f'.{path.name}.', suffix='.tmp', dir=str(path.parent))
    try:
        with os.fdopen(fd, 'wb') as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except FileNotFoundError:
            pass
        raise


def run(input_index, catalog_path, output_path):
    index, isha = read_json(input_index)
    cat, csha = read_json(catalog_path)
    merged = merge(index, load_catalog(cat), isha, csha)
    atomic_write_json(output_path, merged)
    return merged


# ---------- self test ----------

def self_test():
    import shutil
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import build_index as bi

    for s in ('Ação!', "D'oh", 'hello  world', ''):
        assert normalize_word(s) == bi.normalize_word(s) and normalize_name(s) == bi.normalize_name(s)

    tmp = Path(tempfile.mkdtemp(prefix='merge-inferred-test-'))
    try:
        root = tmp / 'ds'
        (root / 'ep1' / 'full-transcript').mkdir(parents=True)
        (root / 'catalog').mkdir()
        (root / 'sources.json').write_text(json.dumps([{'id': 'ep1', 'title': 'Synthetic'}]))
        words = [('Hello', 1.0, 1.4), ('there', 1.4, 1.8),          # unknown -> inferred
                 ('no', 2.0, 2.2), ('no', 2.3, 2.5), ('no', 2.6, 2.8),  # repeated words
                 ('doh', 3.0, 3.5),                                    # curated (verified)
                 ('time', 4.0, 4.5),                                   # exact-time check
                 ('fight', 5.0, 5.5)]                                  # conflicting inference
        turn = {'speaker': 'SPEAKER_00', 'words': [
            {'word': w, 'start': s, 'end': e, 'speaker_uncertain': True} for w, s, e in words]}
        (root / 'ep1' / 'full-transcript' / 'transcription.json').write_text(
            json.dumps({'source_id': 'ep1', 'turns': [turn]}))
        (root / 'catalog' / 'segments.json').write_text(json.dumps([
            {'id': 'cur1', 'videoId': 'ep1', 'character': 'Homer', 'start': 3.0, 'end': 3.5,
             'words': [{'word': 'doh', 'start': 3.0, 'end': 3.5}]}]))
        index, _ = bi.build(root)
        assert index['counts']['unknown'] == 8 - 1 and index['counts']['attributed'] == 1

        def seg(sid, ch, ws, conf=0.7):
            return {'id': sid, 'videoId': 'ep1', 'character': ch, 'words': ws,
                    'attribution': {'method': METHOD, 'confidence': conf, 'reviewed': False}}
        catalog = {'segments': [
            seg('s1', 'Marge', [['Hello', 1.0005, 1.4, 'hello'], ['there', 1.4, 1.8, 'there']]),
            seg('s2', 'Bart', [['no', 2.0, 2.2, 'no'], ['no', 2.3, 2.5, 'no']]),
            seg('s3', 'Lisa', [['doh', 3.0, 3.5, 'doh']]),                       # curated conflict
            seg('s4', 'Lisa', [['time', 4.002, 4.5, 'time']]),                   # off by 0.002 -> no match
            seg('s5', 'Bart', [['fight', 5.0, 5.5, 'fight']], 0.6),
            seg('s6', 'Lisa', [['fight', 5.0, 5.5, 'fight']], 0.9),
        ]}
        ipath, cpath, opath = tmp / 'index.json', tmp / 'cat.json', tmp / 'out' / 'merged.json'
        ipath.write_text(json.dumps(index))
        cpath.write_text(json.dumps(catalog))
        before = ipath.read_bytes()
        m = run(ipath, cpath, opath)
        first = opath.read_bytes()
        run(ipath, cpath, opath)
        assert opath.read_bytes() == first, 'output not deterministic'
        assert ipath.read_bytes() == before, 'input mutated'
        assert not [p for p in opath.parent.iterdir() if p.name != 'merged.json'], 'temp file left behind'
        W = m['words']

        # synthetic unknown -> inferred, attribution preserved, never reviewed/attributed
        h = W['hello'][0]
        assert h['character_status'] == 'inferred' and h['character'] == 'Marge'
        assert h['attribution']['method'] == METHOD and h['attribution']['reviewed'] is False
        assert h['attribution']['confidence'] == 0.7
        assert h['attribution']['evidence'][0]['attribution'] == catalog['segments'][0]['attribution']
        # repeated words kept separately, third stays unknown
        assert [e['character_status'] for e in W['no']] == ['inferred', 'inferred', 'unknown']
        assert len({e['occurrence_id'] for e in W['no']}) == 3
        assert [e['attribution']['evidence'][0]['word_index'] for e in W['no'][:2]] == [0, 1]
        # curated conflict: preserved untouched and reported
        assert W['doh'][0] == index['words']['doh'][0]
        assert m['inference_merge']['verified_conflicting'][0]['inferred_characters'] == ['Lisa']
        # exact times requirement
        assert W['time'][0]['character_status'] == 'unknown' and 'inference_candidates' not in W['time'][0]
        # conflicting inference: unknown with candidates
        f = W['fight'][0]
        assert f['character_status'] == 'unknown' and 'character' not in f and f['inference_ambiguous'] is True
        assert [c['character'] for c in f['inference_candidates']] == ['Bart', 'Lisa']
        # counts
        c = m['counts']
        assert (c['occurrences'], c['attributed'], c['verified'], c['inferred'], c['known'], c['unknown'],
                c['unknown_with_conflicting_inference'], c['ambiguous']) == (8, 1, 1, 4, 5, 3, 1, 0), c
        assert c['by_source']['ep1']['inferred'] == 4
        assert m['unknown']['vocabulary'] == {'fight': 1, 'no': 1, 'time': 1}
        ch = m['characters']
        assert ch['homer']['verified_occurrences'] == 1 and ch['homer']['inferred_occurrences'] == 0
        assert ch['bart']['occurrences'] == 0 and ch['bart']['inferred_vocabulary'] == {'no': 2}
        assert ch['marge']['inferred_vocabulary_size'] == 2 and 'lisa' not in ch
        assert m['inference_merge']['catalog_words_unmatched'] == 1  # the 4.002 'time'
        # no inferred entry ever claims verified/curated status
        for occs in W.values():
            for e in occs:
                if e['character_status'] == 'inferred':
                    assert e['attribution']['reviewed'] is False and 'basis' not in e['attribution']

        # guard rails
        for bad in ({'method': METHOD, 'confidence': 0.5, 'reviewed': True},
                    {'method': 'curated', 'confidence': 0.5, 'reviewed': False},
                    {'method': METHOD, 'reviewed': False}):
            try:
                load_catalog({'segments': [{'videoId': 'ep1', 'character': 'X', 'words': [], 'attribution': bad}]})
            except InputError:
                pass
            else:
                raise AssertionError(f'accepted bad attribution {bad}')
        try:
            merge(m, [])
        except InputError:
            pass
        else:
            raise AssertionError('accepted already-merged index')
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    print('self-test ok')
    return 0


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    if argv == ['--self-test']:
        return self_test()
    ap = argparse.ArgumentParser(description='Merge unreviewed dialogue_inference identities into index.json.')
    ap.add_argument('input_index', type=Path)
    ap.add_argument('ui_catalog', type=Path)
    ap.add_argument('output', type=Path)
    args = ap.parse_args(argv)
    try:
        merged = run(args.input_index, args.ui_catalog, args.output)
    except (InputError, OSError) as e:
        print(f'error: {e}', file=sys.stderr)
        return 2
    c, r = merged['counts'], merged['inference_merge']
    print(json.dumps({k: c[k] for k in ('occurrences', 'verified', 'inferred', 'known', 'unknown',
                                        'unknown_with_conflicting_inference', 'ambiguous')}
                     | {'verified_conflicting': r['verified_conflicting_count'],
                        'catalog_words_unmatched': r['catalog_words_unmatched']}))
    return 0


if __name__ == '__main__':
    sys.exit(main())
