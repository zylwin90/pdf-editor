import fs from 'node:fs';import ts from 'typescript';import * as m from 'mupdf';
const catalog=JSON.parse(fs.readFileSync('src/assets/font-catalog.json','utf8'));
for(const name of ['fonts','pdfContent']){let s=fs.readFileSync('src/composables/'+name+'.ts','utf8');s=s.replace("import catalog from '../assets/font-catalog.json';",'const catalog='+JSON.stringify(catalog)+';').replace(/from '\.\/fonts'/g,"from './fonts.mjs'");fs.writeFileSync('tmp/contract-check/'+name+'.mjs',ts.transpileModule(s,{compilerOptions:{target:ts.ScriptTarget.ESNext,module:ts.ModuleKind.ESNext}}).outputText)}
const {inspectPage,changeText}=await import('./pdfContent.mjs');
const data=fs.readFileSync('tmp/contract-check/source.pdf'),doc=new m.PDFDocument(data),page=doc.loadPage(0);console.log('PAGES',doc.countPages());
const regions=inspectPage(data,0);const headings=regions.filter(r=>r.text.includes('第一部分')||r.text.includes('第二部分'));console.log('HEADINGS',JSON.stringify(headings));
page.getObject().getInheritable('Resources').get('Font').forEach((f,k)=>console.log('FONT',k,f.resolve().toString().slice(0,500)));
const assets=Object.fromEntries(catalog.fonts.map(f=>[f.id,fs.readFileSync('public/fonts/'+f.file)]));
const selected=headings[0];
for(const [key,text]of [['same',selected.text],['edited',selected.text+'343']]){
 const result=changeText(data,0,{regionId:selected.id,text,x:selected.origin[0],y:selected.origin[1],size:selected.size,color:selected.color,fontId:'auto',weight:selected.weight,bold:selected.bold,italic:selected.italic},assets);fs.writeFileSync('tmp/contract-check/'+key+'.pdf',result.data);console.log('RESULT',key,result.usedFallback,result.renderedStyle);
}
function trace(file){const d=new m.PDFDocument(fs.readFileSync('tmp/contract-check/'+file+'.pdf')),p=d.loadPage(0);const out=[];const dev=new m.Device({fillText(t,c){record('fill',t,c)},strokeText(t,s,c){record('stroke',t,c,s.getLineWidth())}});function record(mode,t,c,width){const glyphs=[];t.walk({showGlyph(f,tr,g,u){const matrix=m.Matrix.concat(tr,c);if(headings.some(h=>Math.abs(h.origin[1]-matrix[5])<.01))glyphs.push({font:f.getName(),gid:g,u,x:matrix[4],y:matrix[5]})}});if(glyphs.length)out.push({mode,width,glyphs})}p.run(dev,m.Matrix.identity);dev.close();dev.destroy();console.log('TRACE',file,JSON.stringify(out));p.destroy();d.destroy();}
trace('source');trace('edited');
function crop(file,name,bounds){const d=new m.PDFDocument(fs.readFileSync('tmp/contract-check/'+file+'.pdf')),p=d.loadPage(0),pix=new m.Pixmap(m.ColorSpace.DeviceRGB,bounds.map(x=>Math.round(x*2)),false);pix.clear(255);const dev=new m.DrawDevice(m.Matrix.scale(2,2),pix);p.run(dev,m.Matrix.identity);dev.close();dev.destroy();fs.writeFileSync('tmp/contract-check/'+name+'.png',pix.asPNG());const bytes=Buffer.from(pix.getPixels());pix.destroy();p.destroy();d.destroy();return bytes}
const h=headings[1],bounds=[h.bounds[0]-3,h.bounds[1]-4,h.bounds[2]+5,h.bounds[3]+4];const a=crop('source','untouched-before',bounds),b=crop('edited','untouched-after',bounds);let changed=0;for(let i=0;i<a.length;i++)if(a[i]!==b[i])changed++;console.log('UNTOUCHED PIXELS',changed,'/',a.length);
page.destroy();doc.destroy();
