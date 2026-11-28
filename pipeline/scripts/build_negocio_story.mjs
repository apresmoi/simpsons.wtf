import fs from 'node:fs';
import assert from 'node:assert/strict';
import {parseCatalog,buildStory,importStory} from '../../website/src/sharing/story.mjs';
import {composeScene} from '../../website/src/editor/scene.mjs';
const cat=parseCatalog(JSON.parse(fs.readFileSync('website/public/catalog/catalog.json')));
const lines=[
 ['Homero','Mi trabajo es hacer un millón de dólares. ¡Con ahorro y buenas inversiones!',[
 ['inferred-JCt2T4Tzlms-99-0-19',0,4],['GyHdttZ_rIQ-inferred-263-0-7',0,4],['Rza5kk9RuLk-inferred-35-0-11',1,6]]],
 ['Marge','¿Tenemos 5200 dólares para pagar las deudas?',[
 ['inferred-JUnc7onjqYI-34-0-5',1,2],['inferred-GyHdttZ_rIQ-93-0-5',1,3],['inferred-GyHdttZ_rIQ-86-0-16',12,16]]],
 ['Bart','Cuando crezca, quiero ser un buen hombre. Y no distingo entre el bien y el mal.',[
 ['inferred-JCt2T4Tzlms-89-0-14',4,8],['inferred-9H84VjihqSQ-0-7-20',4,7],['inferred-JCt2T4Tzlms-156-0-23',14,23]]],
 ['Marge','No estoy de acuerdo. Estás totalmente paranoico.',[
 ['inferred-JCt2T4Tzlms-124-1-10',0,4],['inferred-GyHdttZ_rIQ-196-6-16',7,10]]],
 ['Homero','¿Paranoico? Necesito un taladro más grande.',[
 ['inferred-GyHdttZ_rIQ-197-0-4',0,1],['inferred-GyHdttZ_rIQ-179-0-5',0,5]]],
 ['Homero','Y voy a hacer el mejor desayuno que haya probado en su vida. ¡Por supuesto que con grasa!',[
 ['inferred-JCt2T4Tzlms-99-0-19',6,19],['Rza5kk9RuLk-inferred-35-0-11',6,11]]],
 ['Bart','No es correcto, pero esto no es culpa de nadie. ¿Verdad?',[
 ['inferred-GyHdttZ_rIQ-97-0-7',0,4],['inferred-JCt2T4Tzlms-152-0-12',5,12]]],
];
const steps=[];
for(const [i,[character,text,parts]] of lines.entries()){
 for(const [id] of parts)assert.equal(cat.segments.find(s=>s.id===id)?.character,character);
 steps.push({id:`negocio${i}`,type:'dialogue',character,text,take:`youtube|${character.toLowerCase()}|`+parts.map(([id,a,b])=>`${id}@${a}-${b}`).join('|')});
 if(i<lines.length-1)steps.push({id:`negociop${i}`,type:'pause',duration:i===3?.5:.35,visualId:null});
}
const story=buildStory({mode:'real',title:'El negocio del desayuno',steps,segments:cat.segments,visuals:cat.visuals});
assert.ok(story.playable);
assert.ok(story.duration >= 28 && story.duration <= 32, 'Scene must run approximately 30 seconds');
const parsed=importStory(story);
const comp=composeScene(parsed.steps,{kind:'youtube',segments:parsed.library.segments,visuals:parsed.library.visuals,trims:parsed.trims});
assert.ok(comp.playable);
for(const step of comp.steps.filter(s=>s.type==='dialogue'))assert.ok(step.clips.length>=2,'Each line must combine multiple original excerpts');
console.log(JSON.stringify({duration:story.duration,clips:comp.clips.filter(c=>c.type!=='pause').length,lines:comp.steps.map(s=>({character:s.character,clips:s.clips.length}))}));
fs.writeFileSync('website/public/stories/negocio.simpsons.json',JSON.stringify(story,null,2)+'\n');
