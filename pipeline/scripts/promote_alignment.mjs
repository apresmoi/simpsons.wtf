// Publish a validated local catalog, preserving old catalog and bundled stories.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {parseCatalog,buildStory,importStory} from '../../website/src/sharing/story.mjs';
import {composeScene} from '../../website/src/editor/scene.mjs';
const root=path.resolve(import.meta.dirname,'../..');
const read=p=>JSON.parse(fs.readFileSync(path.join(root,p)));
const raw=read('data/alignment-full/catalog-candidate.json'), before=read('website/public/catalog/catalog-original.json');
const catalog=parseCatalog(raw);
assert.equal(raw.segments.length,before.segments.length);
for(let i=0;i<raw.segments.length;i++) {
 const a=raw.segments[i],b=before.segments[i];assert.equal(a.id,b.id);assert.equal(a.character,b.character);
 assert.deepEqual(a.words.map(w=>w.word),b.words.map(w=>w.word));
}
const stories=['website/public/stories/homero-moe.simpsons.json',...['pilot','custom','church','shop'].map(k=>`website/public/stories/${k}.simpsons.json`)];
const replacements=[];
for(const file of stories) {
 const original=read(file);
 const previous=importStory(original);
 const story=buildStory({mode:original.mode,steps:original.steps,segments:catalog.segments,visuals:catalog.visuals,trims:{},title:original.title});
 const old=composeScene(previous.steps,{kind:'youtube',segments:previous.library.segments,visuals:previous.library.visuals,trims:previous.trims});
 const next=composeScene(story.steps,{kind:'youtube',segments:catalog.segments,visuals:catalog.visuals});
 assert.equal(next.playable,old.playable,`Playability changed: ${file}`);
 assert.deepEqual(story.steps.map(s=>s.text),original.steps.map(s=>s.text));
 const backup=path.join(root,'data/alignment-full/stories',file.replaceAll('/','_'));
 fs.mkdirSync(path.dirname(backup),{recursive:true});if(!fs.existsSync(backup))fs.copyFileSync(path.join(root,file),backup);
 replacements.push([file,story]);
}
const write=(file,data)=>{const dest=path.join(root,file);fs.writeFileSync(dest+'.tmp',JSON.stringify(data,null,2)+'\n');fs.renameSync(dest+'.tmp',dest)};
for(const [file,story] of replacements)write(file,story);
write('website/public/catalog/catalog.json',raw);
console.log(JSON.stringify({segments:raw.segments.length,stories:replacements.length,report:read('data/alignment-full/report.json')}));
