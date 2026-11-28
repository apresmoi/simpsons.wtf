"""Compare baseline and two aligners on user-reported cuts, without auto-promotion."""
import json
from pathlib import Path

def compare(root):
    cases=[]
    for folder in sorted(Path(root).glob('case-*')):
        inp=json.loads((folder/'input.json').read_text());reported=inp['report']
        engines=[]
        for file in ('mms-aligned.json','aligned.json'):
            words=json.loads((folder/file).read_text())['words']
            selected=[w for w in words if w['original_start']>=reported['start']-.001 and w['original_end']<=reported['end']+.001]
            if not selected:raise ValueError('Missing reported words')
            engines.append({'start':selected[0]['start'],'end':selected[-1]['end'],
                            'min_score':min(w['alignment_score'] for w in selected),
                            'min_duration':min(w['end']-w['start'] for w in selected),
                            'words':[w['word'] for w in selected]})
        a,b=engines
        if a['words']!=b['words']:raise ValueError('Model word mismatch')
        disagreement=max(abs(a[k]-b[k]) for k in ('start','end'))
        stable=disagreement<=.08 and min(a['min_score'],b['min_score'])>=.5 and min(a['min_duration'],b['min_duration'])>=.035
        cases.append({'case':folder.name,'reported':reported,'mms':a,'spanish':b,
                      'boundary_disagreement_ms':round(disagreement*1000,2),
                      'status':'consistent_candidate' if stable else 'requires_review',
                      'audio_verified':False})
    report={'cases':cases,'human_reference':False,'accuracy_claim':False,
            'consistent':sum(c['status']=='consistent_candidate' for c in cases)}
    (Path(root)/'comparison.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n')
    return report
if __name__=='__main__':
    import argparse
    p=argparse.ArgumentParser();p.add_argument('root',type=Path)
    r=compare(p.parse_args().root)
    print(json.dumps({'consistent':r['consistent'],'total':len(r['cases']),'human_reference':False}))
