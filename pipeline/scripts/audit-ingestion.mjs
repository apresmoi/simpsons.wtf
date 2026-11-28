// Compare unreviewed ingestion transcripts with the current catalog, without promoting them.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {tokens} from '../../website/src/review/text-queue.mjs';
const ids=process.argv.slice(2);
if(!ids.length || ids.some(id=>!/^[-\w]{11}$/.test(id)))throw Error('Provide YouTube source IDs');
const read=async file=>JSON.parse(await fs.readFile(file,'utf8'));
const catalog=await read('website/public/catalog/catalog.json');
const target=await read('data/review-audits/anthem-target.json');
const baseline=new Set(catalog.segments.flatMap(s=>(s.words||[]).flatMap(w=>tokens(w.word))));
const wanted=tokens(target.text),missing=new Set(wanted.filter(w=>!baseline.has(w)));
const union=new Set(),sources=[],evidence=[];
for(const id of ids){
 const dir=path.join('data/ingestion',id),t=await read(path.join(dir,'transcript/transcription.json'));
 const receipt=await read(path.join(dir,'receipt/receipt.json'));
 const audio=await fs.readFile(path.join(dir,'audio.wav'));
 if(audio.length!==receipt.bytes || crypto.createHash('sha256').update(audio).digest('hex')!==receipt.sha256 || t.provenance.audio_sha256!==receipt.sha256)throw Error(`Audio provenance mismatch: ${id}`);
 const diar=await fs.readFile(path.join(dir,'diarization/dump.json'));
 if(crypto.createHash('sha256').update(diar).digest('hex')!==t.provenance.diarization_sha256)throw Error(`Diarization provenance mismatch: ${id}`);
 const words=t.turns.flatMap(turn=>turn.words);
 if(t.source_id!==id || !words.length || words.some(w=>!Number.isFinite(w.start)||!Number.isFinite(w.end)||w.start<0||w.end<=w.start||w.end>t.duration+.1))throw Error(`Invalid transcript: ${id}`);
 const vocab=new Set(words.flatMap(w=>tokens(w.word)));for(const word of vocab)union.add(word);
 const hits=words.filter(w=>tokens(w.word).some(token=>missing.has(token))).map(w=>({sourceId:id,word:w.word,start:w.start,end:w.end,speaker:w.speaker,uncertain:w.speaker_uncertain}));evidence.push(...hits);
 const report={sourceId:id,duration:t.duration,wordOccurrences:words.length,uniqueWords:vocab.size,newUniqueWords:[...vocab].filter(w=>!baseline.has(w)).length,addedVocabulary:[...vocab].filter(w=>!baseline.has(w)).sort(),uncertainSpeakerWords:words.filter(w=>w.speaker_uncertain).length,rejectedWords:t.rejected_words.length,anthemEvidence:hits,note:'ASR candidates only. Dialect, character identities, and acoustic boundaries require review; no catalog promotion.'};
 await fs.writeFile(path.join(dir,'coverage.json'),JSON.stringify(report,null,2)+'\n');
 sources.push({...report,addedVocabulary:undefined,anthemEvidence:undefined});
}
const covered=w=>baseline.has(w)||union.has(w);
const result={sources,totalDuration:sources.reduce((n,s)=>n+s.duration,0),wordOccurrences:sources.reduce((n,s)=>n+s.wordOccurrences,0),uniqueWords:union.size,newUniqueWords:[...union].filter(w=>!baseline.has(w)).length,anthem:{totalWords:wanted.length,baselineLexicalMatches:wanted.filter(w=>baseline.has(w)).length,candidateLexicalMatches:wanted.filter(covered).length,newWords:[...missing].filter(w=>union.has(w)),stillMissing:[...new Set(wanted.filter(w=>!covered(w)))],evidence},note:'Lexical upper bound across all voices, not playable or same-character coverage. ASR evidence remains unreviewed. No production catalog changes.'};
await fs.writeFile('data/ingestion/coverage-summary.json',JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify({...result,anthem:{...result.anthem,evidence:undefined}},null,2));
