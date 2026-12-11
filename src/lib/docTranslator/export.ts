import { AlignmentType, Document, HeadingLevel, ImageRun, Packer, Paragraph, Table, TableCell, TableRow, TextRun } from 'docx';
import { W, wordPaths, safeZip, safeXml } from './ooxml';
import { verifyCoverage, type Block, type ParsedDoc } from './types';

const rtl=(t:string)=>/^[^a-zA-Z]*[\u0600-\u06ff]/.test(t);
function paragraph(text:string,isRtl=false,heading?:number) {
  return new Paragraph({
    bidirectional:isRtl, alignment:isRtl?AlignmentType.RIGHT:AlignmentType.LEFT,
    spacing:{after:140}, heading:heading===1?HeadingLevel.HEADING_1:heading?HeadingLevel.HEADING_2:undefined,
    children:[new TextRun({text,font:'Arial',size:24,rightToLeft:isRtl})],
  });
}
function pair(id:string,text:string,t:Map<string,string>,target:string) {
  return [paragraph(text,rtl(text)),paragraph(t.get(id) ?? '',target==='ar')];
}
async function preserveWord(doc:ParsedDoc,t:Map<string,string>,target:string):Promise<Blob> {
  if(!doc.originalDocx)throw new Error('المستند الأصلي غير متاح.');
  const zip=await safeZip(doc.originalDocx);
  const sources=doc.paragraphSources ?? [];
  for(const path of wordPaths(zip)) {
    const entry=zip.file(path);if(!entry)continue;
    const xml=safeXml(await entry.async('text'));
    const original=Array.from(xml.getElementsByTagNameNS(W,'p'));
    for(const source of sources.filter(s=>s.path===path)) {
      const p=original[source.index];if(!p?.parentNode)throw new Error('تعذر مطابقة الفقرة الأصلية.');
      const added=xml.createElementNS(W,'w:p');
      const props=xml.createElementNS(W,'w:pPr');
      // Clone only heading style; copying numbering or section breaks changes original structure.
      const style=p.getElementsByTagNameNS(W,'pStyle')[0];if(style)props.appendChild(style.cloneNode(true));
      const bidi=xml.createElementNS(W,'w:bidi');bidi.setAttributeNS(W,'w:val',target==='ar'?'1':'0');props.appendChild(bidi);
      const jc=xml.createElementNS(W,'w:jc');jc.setAttributeNS(W,'w:val',target==='ar'?'right':'left');props.appendChild(jc);
      added.appendChild(props);
      const run=xml.createElementNS(W,'w:r');
      const rpr=xml.createElementNS(W,'w:rPr');
      const fonts=xml.createElementNS(W,'w:rFonts');for(const attr of ['ascii','hAnsi','cs'])fonts.setAttributeNS(W,`w:${attr}`,'Arial');rpr.appendChild(fonts);
      const dir=xml.createElementNS(W,'w:rtl');dir.setAttributeNS(W,'w:val',target==='ar'?'1':'0');rpr.appendChild(dir);
      run.appendChild(rpr);
      const txt=xml.createElementNS(W,'w:t');txt.setAttributeNS('http://www.w3.org/XML/1998/namespace','xml:space','preserve');txt.textContent=t.get(source.id) ?? '';run.appendChild(txt);added.appendChild(run);
      p.parentNode.insertBefore(added,p.nextSibling);
    }
    // Verify every original paragraph is still present, with its source text untouched.
    const all=Array.from(xml.getElementsByTagNameNS(W,'p'));
    for(const p of original)if(!all.includes(p))throw new Error('فُقد جزء من المصدر أثناء التجميع.');
    zip.file(path,new XMLSerializer().serializeToString(xml));
  }
  return zip.generateAsync({type:'blob',mimeType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'});
}
export async function exportDocx(doc:ParsedDoc,t:Map<string,string>,target='ar') {
  verifyCoverage(doc,t);
  if(doc.originalDocx)return preserveWord(doc,t,target);
  const children:(Paragraph|Table)[]=[];
  for(const b of doc.blocks) {
    if(b.kind==='paragraph'||b.kind==='heading') {
      children.push(paragraph(b.text,rtl(b.text),b.kind==='heading'?b.level:undefined),paragraph(t.get(b.id)??'',target==='ar',b.kind==='heading'?b.level:undefined));
    } else if(b.kind==='table') {
      children.push(new Table({rows:b.rows.map(row=>new TableRow({children:row.map(c=>new TableCell({children:(c.paragraphs??[c]).flatMap(p=>pair(p.id,p.text,t,target))}))}))}));
    } else if(b.kind==='list')b.items.forEach((p,i)=>children.push(...pair(p.id,`${b.ordered?`${i+1}.`:'•'} ${p.text}`,t,target)));
    else if(b.kind==='pagebreak')children.push(new Paragraph({pageBreakBefore:children.length>0,children:[new TextRun({text:b.label,bold:true})]}));
    else if(b.kind==='image') {
      const scale=Math.min(1,600/b.width,800/b.height);
      children.push(new Paragraph({children:[new ImageRun({type:b.mime.includes('jpeg')?'jpg':b.mime.includes('gif')?'gif':b.mime.includes('bmp')?'bmp':'png',data:b.data,transformation:{width:Math.round(b.width*scale),height:Math.round(b.height*scale)}})]}));
    }
  }
  return Packer.toBlob(new Document({sections:[{children}]}));
}
const escapeHtml=(s:string)=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]??c));
function base64(bytes:Uint8Array) {
  let raw='';for(let i=0;i<bytes.length;i+=8192)raw+=String.fromCharCode(...bytes.subarray(i,i+8192));return btoa(raw);
}
export function blockHtml(b:Block,t:Map<string,string>,target:string) {
  const p=(id:string,text:string)=>`<p dir="auto">${escapeHtml(text)}</p><p class="translation" dir="${target==='ar'?'rtl':'ltr'}">${escapeHtml(t.get(id)??'')}</p>`;
  if(b.kind==='paragraph')return `<section>${p(b.id,b.text)}</section>`;
  if(b.kind==='heading')return `<section class="document-heading">${p(b.id,b.text)}</section>`;
  if(b.kind==='table')return `<table>${b.rows.map(row=>`<tr>${row.map(c=>`<td>${(c.paragraphs??[c]).map(s=>p(s.id,s.text)).join('')}</td>`).join('')}</tr>`).join('')}</table>`;
  if(b.kind==='list')return `<${b.ordered?'ol':'ul'}>${b.items.map(s=>`<li>${p(s.id,s.text)}</li>`).join('')}</${b.ordered?'ol':'ul'}>`;
  if(b.kind==='image') {
    if(!/^image\/(png|jpeg|gif|bmp)$/.test(b.mime))throw new Error('نوع صورة غير آمن.');
    return `<section><img alt="" src="data:${b.mime};base64,${base64(b.data)}"></section>`;
  }
  return `<section class="document-heading">${escapeHtml(b.label)}</section>`;
}
export async function exportPdf(doc:ParsedDoc,t:Map<string,string>,target='ar',progress?:(n:number)=>void) {
  verifyCoverage(doc,t);
  const [{jsPDF},{default:html2canvas}]=await Promise.all([import('jspdf'),import('html2canvas')]);
  const host=document.createElement('div');host.className='academic-print-sheet';host.setAttribute('aria-hidden','true');document.body.appendChild(host);
  const pdf=new jsPDF({unit:'mm',format:'a4',compress:true});
  let y=12;let first=true;
  const newPage=()=>{if(!first)pdf.addPage();first=false;y=12;};newPage();
  try {
    await document.fonts.ready;
    for(const [i,b] of doc.blocks.entries()) {
      if(b.kind==='pagebreak'&&y>12)newPage();
      host.innerHTML=blockHtml(b,t,target);
      await Promise.all(Array.from(host.querySelectorAll('img')).map(img=>img.decode().catch(()=>undefined)));
      const canvas=await html2canvas(host,{scale:2,logging:false});
      const width=186;const h=canvas.height*width/canvas.width;
      if(h<=273) {
        if(y+h>285)newPage();
        pdf.addImage(canvas,'PNG',12,y,width,h);y+=h+3;
      } else {
        // Long paragraphs/tables span pages without dropping any pixel of the source.
        if(y>12)newPage();
        const maxPixels=Math.floor(273*canvas.width/width);
        for(let offset=0;offset<canvas.height;offset+=maxPixels) {
          if(offset)newPage();
          const part=document.createElement('canvas');part.width=canvas.width;part.height=Math.min(maxPixels,canvas.height-offset);
          const ctx=part.getContext('2d');if(!ctx)throw new Error('تعذر إنشاء صفحة PDF.');
          ctx.drawImage(canvas,0,offset,canvas.width,part.height,0,0,part.width,part.height);
          const height=part.height*width/part.width;
          pdf.addImage(part,'PNG',12,12,width,height);y=12+height+3;
          part.width=0;part.height=0;
        }
      }
      canvas.width=0;canvas.height=0;
      progress?.((i+1)/doc.blocks.length);
      await new Promise(r=>setTimeout(r,0));
    }
    return pdf.output('blob');
  } finally {host.remove();}
}
export function downloadBlob(blob:Blob,name:string) {
  const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
