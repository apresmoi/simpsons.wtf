import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPairQueue, pairId, validateAnnotation, saveReview, loadReviews, pairPreference, REVIEW_STORAGE_KEY } from '../src/review/pairs.mjs';
const cut = (videoId, start = 1, end = 2, overrides = {}) => ({ type:'dialogue', stepId:'s1', character:'Homer', videoId, sourceId:`${videoId}-source`, start, end, ...overrides });
const left = cut('a'), right = cut('b');
const annotation = (overrides = {}) => {
  const record = { pairId:pairId(left,right), left, right, mode:'audio', verdict:'good', problemSide:'none', issues:[], heardBefore:'', heardAfter:'', notes:'', createdAt:'2026-11-26T12:00:00.000Z', ...overrides };
  const requested = [record.left,record.right].map(c => ({videoId:c.videoId,start:c.proposedStart ?? c.start,end:c.proposedEnd ?? c.end}));
  return { ...record, audition: {pairId:record.pairId,mode:record.mode,part:'pair',completed:true,failed:false,requested,
    cuts:requested.map((c,i) => ({videoId:c.videoId,target:c.start,clip:i+1,type:'dialogue',finishedAt:100+i}))} };
};
const storage = () => { const data = new Map(); return {getItem:key => data.get(key) ?? null, setItem:(key,value) => data.set(key,value)}; };

test('queue respects real adjacency, character and story step boundaries', () => {
  const clips = [left,right,{type:'pause'},cut('c'),cut('d',1,2,{character:'Marge'}),cut('e',1,2,{stepId:'s2'})];
  assert.equal(buildPairQueue(clips).length,1);
  assert.deepEqual(buildPairQueue(clips)[0],{id:pairId(left,right),character:'Homer',left,right});
  assert.equal(buildPairQueue([left,right],0).length,0);
  assert.equal(buildPairQueue([left,right,cut('c')],1).length,1);
});

test('queue snapshots cuts and identifiers distinguish direction and millisecond edits', () => {
  const clips = [cut('a'),cut('b')], queue = buildPairQueue(clips);
  clips[0].start = .5;
  assert.equal(queue[0].left.start,1);
  assert.notEqual(pairId(left,right),pairId(right,left));
  assert.notEqual(pairId(left,right),pairId({...left,end:2.001},right));
  assert.equal(buildPairQueue([left,right,{type:'pause'},left,right]).length,1);
});

test('validation rejects malformed records and preserves proposed boundaries separately', () => {
  assert.equal(validateAnnotation(annotation()),true);
  for (const change of [{pairId:'forged'},{mode:'video'},{verdict:'yes'},{issues:'noise'},{createdAt:'yesterday'},{left:{...left,end:0}},{left:{...left,proposedStart:3}}]) {
    assert.equal(validateAnnotation(annotation(change)),false);
  }
  const proposal = annotation({left:{...left,proposedStart:1.05,proposedEnd:1.95}});
  assert.equal(validateAnnotation(proposal),true);
  assert.equal(proposal.left.start,1);
  assert.equal(pairPreference(left,right,[proposal]).audio,'unknown');
  assert.equal(pairPreference({...left,start:1.05,end:1.95},right,[proposal]).audio,'good');
});

test('storage appends history and returns independent snapshots', () => {
  const local = storage();
  const first = saveReview(local,annotation());
  first.notes = 'mutated';
  saveReview(local,annotation({verdict:'bad',problemSide:'join',createdAt:'2026-11-26T12:01:00.000Z'}));
  const records = loadReviews(local);
  assert.equal(records.length,2);
  assert.equal(records[0].notes,'');
  assert.equal(pairPreference(left,right,records).audio,'bad');
  assert.equal(pairPreference(right,left,records).audio,'unknown');
});

test('latest verdict is per exact pair and review mode, independent of array order', () => {
  const records = [annotation({mode:'audiovisual',verdict:'bad'}),annotation({verdict:'unsure',createdAt:'2026-11-26T12:01:00.000Z'}),annotation()];
  assert.deepEqual(pairPreference(left,right,records),{audio:'unsure',audiovisual:'bad'});
  assert.deepEqual(pairPreference(left,{...right,start:1.001},records),{audio:'unknown',audiovisual:'unknown'});
});

test('corrupt storage and quota failures are explicit and do not erase history', () => {
  const local = storage();
  local.setItem(REVIEW_STORAGE_KEY,'broken');
  assert.throws(() => loadReviews(local),/invalid JSON/);
  assert.throws(() => saveReview(local,annotation()),/invalid JSON/);
  assert.equal(local.getItem(REVIEW_STORAGE_KEY),'broken');
  local.setItem(REVIEW_STORAGE_KEY,JSON.stringify([null,annotation(),{verdict:'good'}]));
  assert.equal(loadReviews(local).length,1);
  saveReview(local,annotation());
  assert.equal(JSON.parse(local.getItem(REVIEW_STORAGE_KEY)).length,4,'Invalid history entries must not be silently deleted');
  assert.throws(() => saveReview({getItem:()=>null,setItem:()=>{throw new Error('quota');}},annotation()),/Cannot save.*quota/);
  assert.throws(() => loadReviews({getItem:()=>{throw new Error('blocked');}}),/Cannot read.*blocked/);
});


test('incomplete, failed, missing, or buffering auditions cannot teach compatibility', () => {
  for (const verdict of ['good','bad']) {
    const record = annotation({verdict});
    for (const audition of [undefined, {...record.audition,completed:false}, {...record.audition,failed:true},
      {...record.audition,part:'left'}, {...record.audition,mode:'audiovisual'},
      {...record.audition,requested:[{...record.audition.requested[0],start:0},record.audition.requested[1]]},
      {...record.audition,cuts:record.audition.cuts.slice(0,1)},
      {...record.audition,cuts:[{...record.audition.cuts[0],overshoot:true},record.audition.cuts[1]]}]) {
      assert.equal(pairPreference(left,right,[{...record,audition}]).audio,'unknown');
    }
    assert.equal(pairPreference(left,right,[{...record,issues:['buffering']}]).audio,'unknown');
  }
});

test('audition metadata survives storage and later uncertain evidence replaces old confidence', () => {
  const local = storage(), record = annotation();
  saveReview(local,record);
  assert.deepEqual(loadReviews(local)[0].audition,record.audition);
  const later = annotation({createdAt:'2026-11-26T12:02:00.000Z',issues:['buffering'],verdict:'unsure'});
  assert.equal(pairPreference(left,right,[later,record]).audio,'unknown');
});

test('text and identity corrections survive independently of join verdict and trims', () => {
  const local=storage();
  for(const verdict of ['good','bad']) {
    const record=annotation({verdict,problemSide:verdict==='bad'?'join':'none',left:{...left,text:'Original',proposedText:'Corrected words',proposedStart:1.1,characterCorrect:false}});
    saveReview(local,record);
    const saved=loadReviews(local).at(-1);
    assert.equal(saved.left.text,'Original');
    assert.equal(saved.left.proposedText,'Corrected words');
    assert.equal(saved.left.characterCorrect,false);
    assert.equal(saved.left.proposedStart,1.1);
    assert.equal(pairPreference({...left,start:1.1},right,[saved]).audio,verdict);
  }
  for(const extra of [{proposedText:''},{proposedText:42},{characterCorrect:'no'}])
    assert.equal(validateAnnotation(annotation({left:{...left,...extra}})),false);
});
