import * as pdfjs from 'pdfjs-dist';
import workerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { Block, ParsedDoc } from './types';
import { imageBlock, parseWord, resolveZipPath, safeZip, safeXml } from './ooxml';
pdfjs.GlobalWorkerOptions.workerSrc=workerSrc;
export const MAX_FILE_BYTES=20*1024*1024;
export type DocKind='pdf'|'docx'|'pptx';
export function detectKind(file: Pick<File,'name'>):DocKind|null {
  const ext=file.name.toLowerCase().split('.').pop();
  return ext==='pdf'||ext==='docx'||ext==='pptx'?ext:null;
}
export async function checkSignature(file:File,kind:DocKind) {
  if(!file.size || file.size>MAX_FILE_BYTES) throw new Error('الملف فارغ أو حجمه يتجاوز 20 ميغابايت.');
  const head=new Uint8Array(await file.slice(0,4).arrayBuffer());
  const ok=kind==='pdf'?head[0]===37&&head[1]===80&&head[2]===68&&head[3]===70:head[0]===80&&head[1]===75&&head[2]===3&&head[3]===4;
  if(!ok)throw new Error('محتوى الملف لا يطابق امتداده.');
}
async function fromPptx(file:File):Promise<ParsedDoc> {
  const zip=await safeZip(await file.arrayBuffer());
  const slides=Object.keys(zip.files).filter(p=>/^ppt\/slides\/slide\d+\.xml$/.test(p)).sort((a,b)=>Number(a.match(/\d+/)?.[0])-Number(b.match(/\d+/)?.[0]));
  if(!slides.length)throw new Error('لا توجد شرائح قابلة للقراءة.');
  if(slides.length>80)throw new Error('العرض يتجاوز 80 شريحة؛ قسّمه إلى ملفات أصغر.');
  const blocks:Block[]=[];
  const warnings=['يُحوّل العرض إلى مستند ثنائي اللغة، وليس إلى شرائح مطابقة. مواضع الأشكال والمخططات غير مدعومة بالكامل.'];
  const A='http://schemas.openxmlformats.org/drawingml/2006/main';
  const P='http://schemas.openxmlformats.org/presentationml/2006/main';
  const R='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  let serial=0;
  const nid=()=>`s${++serial}`;
  for(const [i,path] of slides.entries()) {
    blocks.push({kind:'pagebreak',label:`Slide ${i+1}`});
    const f=zip.file(path);if(!f)continue;
    const xml=safeXml(await f.async('text'));
    const rel=zip.file(path.replace('slides/','slides/_rels/')+'.rels');
    const rels=new Map<string,string>();
    if(rel) {
      const rxml=safeXml(await rel.async('text'));
      for(const r of Array.from(rxml.getElementsByTagName('Relationship'))) {
        const id=r.getAttribute('Id'),target=r.getAttribute('Target');
        if(id&&target&&r.getAttribute('TargetMode')!=='External')rels.set(id,resolveZipPath(path,target));
      }
    }
    const tree=xml.getElementsByTagNameNS(P,'spTree')[0];
    const visit=async(el:Element):Promise<void>=>{
      const tables=el.getElementsByTagNameNS(A,'tbl');
      if(el.localName==='graphicFrame' && tables.length) {
        for(const tbl of Array.from(tables)) {
          const rows=Array.from(tbl.getElementsByTagNameNS(A,'tr')).map(tr=>Array.from(tr.getElementsByTagNameNS(A,'tc')).map(tc=>{
            const paragraphs=Array.from(tc.getElementsByTagNameNS(A,'p')).map(p=>({id:nid(),text:Array.from(p.getElementsByTagNameNS(A,'t')).map(t=>t.textContent ?? '').join('')})).filter(p=>p.text.trim());
            return {id:paragraphs[0]?.id??nid(),text:paragraphs.map(p=>p.text).join('\n'),paragraphs};
          }));blocks.push({kind:'table',rows});
        }return;
      }
      if(el.localName==='sp') {
        const ph=el.getElementsByTagNameNS(P,'ph')[0]?.getAttribute('type');
        for(const p of Array.from(el.getElementsByTagNameNS(A,'p'))) {
          const text=Array.from(p.getElementsByTagNameNS(A,'t')).map(t=>t.textContent ?? '').join('');
          if(text.trim())blocks.push(ph==='title'||ph==='ctrTitle'?{kind:'heading',level:2,id:nid(),text}:{kind:'paragraph',id:nid(),text});
        }return;
      }
      if(el.localName==='pic') {
        const id=el.getElementsByTagNameNS(A,'blip')[0]?.getAttributeNS(R,'embed');
        const target=id?rels.get(id):null;
        if(target) {
          const image=zip.file(target);const ext=target.split('.').pop()?.toLowerCase();
          if(image&&ext&&/^(png|jpe?g|gif|bmp)$/.test(ext))blocks.push(await imageBlock(await image.async('uint8array'),`image/${ext==='jpg'?'jpeg':ext}`));
          else warnings.push('بعض الصور المتجهة غير مدعومة في تحويل الشرائح؛ احتفظ بالعرض الأصلي.');
        }return;
      }
      if(el.localName==='graphicFrame')warnings.push('يوجد مخطط أو رسم غير قابل لإعادة البناء؛ احتفظ بالعرض الأصلي.');
      for(const c of Array.from(el.children))await visit(c);
    };
    if(tree)await visit(tree);
    for(const target of rels.values()) {
      if(!target.includes('/notesSlides/'))continue;
      const note=zip.file(target);if(!note)continue;
      const nx=safeXml(await note.async('text'));
      for(const sp of Array.from(nx.getElementsByTagNameNS(P,'sp'))) {
        if(sp.getElementsByTagNameNS(P,'ph')[0]?.getAttribute('type')!=='body')continue;
        for(const p of Array.from(sp.getElementsByTagNameNS(A,'p'))) {
          const text=Array.from(p.getElementsByTagNameNS(A,'t')).map(t=>t.textContent??'').join('');
          if(text.trim())blocks.push({kind:'paragraph',id:nid(),text});
        }
      }
    }
  }
  return {name:file.name.replace(/\.[^.]+$/,''),blocks,warnings:[...new Set(warnings)]};
}
async function fromPdf(file:File,onProgress?:(p:number)=>void):Promise<ParsedDoc> {
  // PDF.js 6 no longer exposes the legacy eval toggle; only render/text APIs are used.
  const loading=pdfjs.getDocument({data:new Uint8Array(await file.arrayBuffer())});
  const blocks:Block[]=[];
  const warnings=['تُحفظ صورة كل صفحة أصلية كاملة، ثم يأتي النص المستخرج وتحته ترجمته. الجداول والأعمدة لا تُعاد كخلايا قابلة للتعديل. PDF الممسوح ضوئياً يحتاج OCR غير متوفر حالياً.'];
  let serial=0;
  let textChars=0;
  try {
    const pdf=await loading.promise;
    if(pdf.numPages>80)throw new Error('الملف يتجاوز 80 صفحة؛ قسّمه إلى ملفات أصغر لتجنب استهلاك ذاكرة الهاتف.');
    for(let n=1;n<=pdf.numPages;n++) {
      const page=await pdf.getPage(n);
      const content=await page.getTextContent();
      blocks.push({kind:'pagebreak',label:`Page ${n}`});
      const original=page.getViewport({scale:1});
      if(!Number.isFinite(original.width)||!Number.isFinite(original.height)||original.width<=0||original.height<=0)throw new Error('أبعاد صفحة PDF غير صالحة.');
      const viewport=page.getViewport({scale:Math.min(1.5,1000/original.width,1500/original.height)});
      const canvas=document.createElement('canvas');canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
      const ctx=canvas.getContext('2d');if(!ctx)throw new Error('تعذر عرض صفحة PDF.');
      await page.render({canvasContext:ctx,viewport,canvas}).promise;
      const blob=await new Promise<Blob|null>(r=>canvas.toBlob(r,'image/png'));if(!blob)throw new Error('تعذر حفظ صورة الصفحة.');
      blocks.push({kind:'image',data:new Uint8Array(await blob.arrayBuffer()),mime:'image/png',width:canvas.width,height:canvas.height});
      canvas.width=0;canvas.height=0;
      let text='';let y:number|undefined;
      const flush=()=>{if(text.trim()){blocks.push({kind:'paragraph',id:`s${++serial}`,text:text.trim()});textChars+=text.length;}text='';};
      let pageChars=0;
      for(const item of content.items) {
        if(!('str' in item))continue;
        const nextY=item.transform[5];
        if(y!==undefined && Math.abs(nextY-y)>Math.max(item.height*1.7,20))flush();
        text+= (text && !text.endsWith(' ') ? ' ' : '')+item.str;
        if(item.hasEOL)text+='\n';
        pageChars+=item.str.length;y=nextY;
      }
      flush();
      if(pageChars<5)warnings.push(`الصفحة ${n} لا تحتوي نصاً مقروءاً؛ صورتها محفوظة لكن لم تتم ترجمة نصها.`);
      page.cleanup();onProgress?.(n/pdf.numPages);
      await new Promise(r=>setTimeout(r,0));
    }
  } finally {await loading.destroy();}
  if(textChars<5)throw new Error('ملف PDF عبارة عن صور فقط؛ يلزم OCR لترجمته، وهو غير متوفر حالياً.');
  return {name:file.name.replace(/\.[^.]+$/,''),blocks,warnings:[...new Set(warnings)]};
}
export async function parseDocument(file:File,onProgress?:(p:number)=>void):Promise<ParsedDoc> {
  const kind=detectKind(file);if(!kind)throw new Error('اختر PDF أو DOCX أو PPTX.');
  await checkSignature(file,kind);
  const doc=kind==='docx'?await parseWord(await file.arrayBuffer(),file.name.replace(/\.[^.]+$/,'')):kind==='pdf'?await fromPdf(file,onProgress):await fromPptx(file);
  if(doc.blocks.length>20000)throw new Error('المستند يتجاوز عدد الأجزاء الآمن؛ قسّمه إلى ملفات أصغر.');
  return doc;
}
