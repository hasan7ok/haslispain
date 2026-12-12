import JSZip from 'jszip';
import type { Block, ParsedDoc, Segment } from './types';
export const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
export const wordText = (p: Element) => Array.from(p.getElementsByTagNameNS(W, '*')).map(n => n.localName==='t' ? n.textContent ?? '' : n.localName==='tab' ? '\t' : ['br','cr'].includes(n.localName) ? '\n' : '').join('');
export const wordPaths = (zip: JSZip) => Object.keys(zip.files).filter(p => /^word\/(document|header\d+|footer\d+|footnotes|endnotes|comments)\.xml$/.test(p)).sort((a,b) => a==='word/document.xml' ? -1 : b==='word/document.xml' ? 1 : a.localeCompare(b));
export function safeXml(text: string): XMLDocument {
  if (text.length > 8 * 1024 * 1024 || /<!\s*(DOCTYPE|ENTITY)\b/i.test(text)) throw new Error('بنية XML غير آمنة أو كبيرة جداً.');
  const xml = new DOMParser().parseFromString(text, 'application/xml');
  if (xml.getElementsByTagName('parsererror').length) throw new Error('تعذر قراءة بنية المستند.');
  return xml;
}
export function resolveZipPath(base: string, relative: string) {
  const parts = (base.slice(0,base.lastIndexOf('/')+1)+relative).split('/');
  const resolved: string[]=[];
  for(const part of parts) { if(part==='..') resolved.pop(); else if(part!=='.') resolved.push(part); }
  return resolved.join('/');
}
export async function safeZip(data: ArrayBuffer) {
  const zip=await JSZip.loadAsync(data);
  const files=Object.values(zip.files);
  if(files.length>5000) throw new Error('عدد مكونات الملف كبير جداً.');
  // Preflight declared expansion size before any XML/image inflation.
  let total=0;
  for(const f of files) {
    const metadata=(f as unknown as { _data?: {uncompressedSize?:number;compressedSize?:number} })._data;
    const size=metadata?.uncompressedSize ?? 0;
    if (!Number.isSafeInteger(size) || size < 0 || size > 12 * 1024 * 1024 || (size > 1024 * 1024 && size / Math.max(1,metadata?.compressedSize ?? 0) > 200)) throw new Error('مكوّن مضغوط يتجاوز حد المعالجة الآمن.');
    if (/(^|\/)(vbaProject\.bin|embeddings|activeX)(\/|$)/i.test(f.name) || /\.(exe|dll|com|bat|cmd|js|vbs|ps1)$/i.test(f.name)) throw new Error('المستند يحتوي مكونات تنفيذية أو مرفقات غير آمنة.');
    total+=size;
    if(total>100*1024*1024) throw new Error('المستند المضغوط يتجاوز حد المعالجة الآمن.');
  }
  // Refuse active content before preserving the original Word package for download.
  for (const f of files.filter(f => /\.(xml|rels)$/i.test(f.name))) {
    const text=await f.async('text');
    const xml=safeXml(text);
    const instructions=Array.from(xml.getElementsByTagName('*')).filter(el=>['instrText','fldSimple'].includes(el.localName)).map(el=>(el.textContent ?? '')+(el.getAttributeNS(W,'instr') ?? '')).join('');
    if(/\b(DDE(?:AUTO)?|INCLUDETEXT|INCLUDEPICTURE|LINK|MACROBUTTON|HYPERLINK)\b/i.test(instructions))throw new Error('المستند يحتوي حقولاً خارجية غير آمنة.');
    if (/macroEnabled|vbaProject/i.test(text) || Array.from(xml.getElementsByTagName('*')).some(el => ['altChunk','oleObject','object','control'].includes(el.localName))) throw new Error('المستند يحتوي محتوى نشطاً غير مدعوم بأمان.');
    for (const el of Array.from(xml.getElementsByTagName('*'))) {
      if (el.localName === 'Relationship' && el.getAttribute('TargetMode') === 'External') {
        const type=el.getAttribute('Type') ?? '';
        const target=el.getAttribute('Target') ?? '';
        if (!type.endsWith('/hyperlink') || !/^(https?:\/\/|mailto:)/i.test(target)) throw new Error('المستند يحتوي موارد خارجية غير آمنة.');
      }
    }
    await new Promise(resolve => setTimeout(resolve,0));
  }
  return zip;
}
export async function imageBlock(data: Uint8Array, mime:string): Promise<Block> {
  if (!/^image\/(png|jpeg|gif|bmp)$/.test(mime) || data.byteLength > 12 * 1024 * 1024) throw new Error('نوع الصورة أو حجمها غير آمن.');
  const bytes=new Uint8Array(data);
  const blob=new Blob([bytes.buffer],{type:mime});
  const url=URL.createObjectURL(blob);
  let size:{width:number;height:number};
  try {size=await new Promise<{width:number;height:number}>((resolve,reject)=>{
    const img=new Image();
    const timer=setTimeout(()=>{img.src='';reject(new Error('تعذرت قراءة صورة المستند.'));},10000);
    img.onload=()=>{clearTimeout(timer);resolve({width:img.naturalWidth,height:img.naturalHeight});};
    img.onerror=()=>{clearTimeout(timer);reject(new Error('صورة المستند تالفة أو غير مدعومة.'));};
    img.src=url;
  });}finally{URL.revokeObjectURL(url);}
  if (!size.width || !size.height || size.width * size.height > 16000000) throw new Error('أبعاد الصورة تتجاوز حد المعالجة الآمن.');
  return {kind:'image',data:bytes,mime,...size};
}
export async function parseWord(data:ArrayBuffer,name:string):Promise<ParsedDoc> {
  const zip=await safeZip(data);
  if(!zip.file('word/document.xml')) throw new Error('هذا الملف ليس مستند Word صالحاً.');
  const blocks:Block[]=[];
  const sources:NonNullable<ParsedDoc['paragraphSources']>=[];
  const warnings=['تزيد الترجمة طول المستند وقد يتغير توزيع الصفحات. إخراج PDF يعيد تنسيق المحتوى، وليس نسخة مطابقة لتخطيط Word.'];
  let serial=0;
  for(const path of wordPaths(zip)) {
    const entry=zip.file(path); if(!entry) continue;
    const xml=safeXml(await entry.async('text'));
    const paragraphs=Array.from(xml.getElementsByTagNameNS(W,'p'));
    const ids=new Map<Element,string>();
    paragraphs.forEach((p,index)=>{if(wordText(p).trim()) {const id=`s${++serial}`; ids.set(p,id);sources.push({id,path,index});}});
    if(path!=='word/document.xml') blocks.push({kind:'pagebreak',label:path.split('/').pop()?.replace('.xml','') ?? ''});
    const rel=zip.file(path.replace('word/','word/_rels/')+'.rels');
    const relMap=new Map<string,string>();
    if(rel) {
      const rxml=safeXml(await rel.async('text'));
      for(const r of Array.from(rxml.getElementsByTagName('Relationship'))) {
        const id=r.getAttribute('Id'),target=r.getAttribute('Target');
        if(id && target && r.getAttribute('TargetMode')!=='External') relMap.set(id,resolveZipPath(path,target));
      }
    }
    const images=async(p:Element)=>{
      for(const el of Array.from(p.querySelectorAll('*'))) {
        const id=el.getAttributeNS(R,'embed') ?? el.getAttributeNS(R,'id');
        const target=id ? relMap.get(id) : null;
        if(!target || !/\.(png|jpe?g|gif|bmp)$/i.test(target)) continue;
        const f=zip.file(target);if(!f)continue;
        const ext=target.split('.').pop()?.toLowerCase() ?? 'png';
        blocks.push(await imageBlock(await f.async('uint8array'),`image/${ext==='jpg'?'jpeg':ext}`));
      }
    };
    // Visit in document order; table cells retain each original paragraph separately.
    const visit=async(el:Element):Promise<void>=>{
      if(el.namespaceURI===W && el.localName==='tbl') {
        const rows=Array.from(el.children).filter(c=>c.localName==='tr').map(tr=>Array.from(tr.children).filter(c=>c.localName==='tc').map(tc=>{
          const ps:Segment[]=Array.from(tc.getElementsByTagNameNS(W,'p')).flatMap(p=>{const id=ids.get(p);return id?[{id,text:wordText(p)}]:[];});
          return {id:ps[0]?.id ?? `empty${++serial}`,text:ps.map(p=>p.text).join('\n'),paragraphs:ps};
        }));
        blocks.push({kind:'table',rows});
        for(const p of Array.from(el.getElementsByTagNameNS(W,'p'))) await images(p);
        return;
      }
      if(el.namespaceURI===W && el.localName==='p') {
        const id=ids.get(el);const text=wordText(el);
        if(id) {
          const style=el.getElementsByTagNameNS(W,'pStyle')[0]?.getAttributeNS(W,'val') ?? '';
          const h=style.match(/heading\s*([1-6])/i);
          blocks.push(h?{kind:'heading',level:Number(h[1]),id,text}:{kind:'paragraph',id,text});
        }
        await images(el);return;
      }
      for(const child of Array.from(el.children)) await visit(child);
    };
    await visit(xml.documentElement);
    if(xml.getElementsByTagNameNS('http://schemas.openxmlformats.org/officeDocument/2006/math','oMath').length) warnings.push('معادلات Word محفوظة في DOCX الأصلي؛ معاينة PDF لا تعيد رسم معادلات Office المعقدة.');
  }
  return {name,blocks,warnings:[...new Set(warnings)],originalDocx:data,paragraphSources:sources};
}
