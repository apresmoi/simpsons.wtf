import {readFile,writeFile} from 'node:fs/promises';
import {tokens} from '../src/review/text-queue.mjs';
import {REVIEW_CHARACTERS} from '../src/review/coverage.mjs';
const [input,output]=process.argv.slice(2);
if(!input||!output)throw Error('Usage: node website/scripts/audit-text-coverage.mjs input.json output.json');
const target=JSON.parse(await readFile(input));
const catalog=JSON.parse(await readFile(new URL('../public/catalog/catalog.json',import.meta.url)));
const wanted=tokens(target.text);
function audit(segments) {
 const index=new Map();
 for(const s of segments) for(let i=0;i<(s.words||[]).length;i++) {
  const normalized=[];
  for(let j=i;j<s.words.length;j++) {
   const w=s.words[j],prev=s.words[j-1];
   if(w.speaker_uncertain||!Number.isFinite(w.start)||!Number.isFinite(w.end)||w.start<0||w.end<=w.start||(j>i&&(w.start<prev.end-.03||w.start-prev.end>.5)))break;
   normalized.push(...tokens(w.word));
   if(normalized.length>wanted.length)break;
   const key=normalized.join(' ');
   if(key&&!index.has(key))index.set(key,{sourceId:s.id,character:s.character,videoId:s.videoId,start:s.words[i].start,end:w.end,text:s.words.slice(i,j+1).map(w=>w.word).join(' ')});
  }
 }
 const dp=Array(wanted.length+1);dp[wanted.length]={missing:0,cuts:0,parts:[]};
 for(let i=wanted.length-1;i>=0;i--) {
  let best={missing:1+dp[i+1].missing,cuts:dp[i+1].cuts,parts:[{missingWord:wanted[i]},...dp[i+1].parts]};
  for(let end=i+1;end<=wanted.length;end++){
   const clip=index.get(wanted.slice(i,end).join(' '));if(!clip)continue;
   const next=dp[end],candidate={missing:next.missing,cuts:next.cuts+1,parts:[{...clip,wordFrom:i,wordTo:end},...next.parts]};
   if(candidate.missing<best.missing||(candidate.missing===best.missing&&candidate.cuts<best.cuts))best=candidate;
  }
  dp[i]=best;
 }
 const plan=dp[0];
 return {totalWords:wanted.length,matchedWords:wanted.length-plan.missing,missingWords:[...new Set(plan.parts.filter(p=>p.missingWord).map(p=>p.missingWord))],complete:plan.missing===0,clipCount:plan.cuts,parts:plan.parts};
}
const eligible=catalog.segments.filter(s=>REVIEW_CHARACTERS.has(s.character));
const result={...target,note:'Exact transcript coverage only. Speaker identities, acoustic boundaries and joins are unverified. Spoken rendering, not singing.',anyCatalogSpeaker:audit(catalog.segments),allowedCastMixed:audit(eligible),perCharacter:{}};
for(const character of new Set(eligible.map(s=>s.character)))result.perCharacter[character]=audit(eligible.filter(s=>s.character===character));
await writeFile(output,JSON.stringify(result,null,2));
console.log(JSON.stringify({anySpeaker:result.anyCatalogSpeaker,perCharacter:Object.fromEntries(Object.entries(result.perCharacter).map(([k,v])=>[k,{matched:v.matchedWords,total:v.totalWords,complete:v.complete}]))},(k,v)=>k==='parts'?undefined:v,2));
