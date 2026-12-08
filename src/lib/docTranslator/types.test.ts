import { describe, expect, it } from 'vitest';
import { batchSegments, joinTranslations, segmentsOf, verifyCoverage, type ParsedDoc } from './types';
import { exportDocx } from './export';
import { parseWord } from './ooxml';
import JSZip from 'jszip';

describe('academic bilingual document integrity',()=>{
  it('keeps one original and translation for every heading, paragraph and table-cell paragraph',()=>{
    const doc:ParsedDoc={name:'medical',warnings:[],blocks:[{kind:'heading',level:1,id:'h',text:'Cardiac function'},{kind:'paragraph',id:'p',text:'The heart pumps blood.'},{kind:'table',rows:[[{id:'c',text:'Dose\n5 mg',paragraphs:[{id:'c1',text:'Dose'},{id:'c2',text:'5 mg'}]}]]}]};
    expect(segmentsOf(doc.blocks).map(s=>s.text)).toEqual(['Cardiac function','The heart pumps blood.','Dose','5 mg']);
    expect(()=>verifyCoverage(doc,new Map([['h','وظيفة القلب'],['p','يضخ القلب الدم.'],['c1','الجرعة']]))).toThrow();
    expect(verifyCoverage(doc,new Map([['h','وظيفة القلب'],['p','يضخ القلب الدم.'],['c1','الجرعة'],['c2','5 mg']]))).toEqual({originals:4,translations:4});
  });
  it('batches long documents without losing or reordering sentence text',()=>{
    const text='Myocardial infarction requires urgent care. Dose: 5 mg [2]. '.repeat(120);
    const b=batchSegments([{id:'long',text}],1000);
    expect(b.flat().map(s=>s.text).join('')).toBe(text);
    expect(b.length).toBeGreaterThan(5);
    const translations=new Map(b.flat().map((s,i)=>[s.id,`${i}`]));
    expect(joinTranslations(translations).get('long')).toBe(b.flat().map((_,i)=>String(i)).join(' '));
  });
  it('refuses an unbroken oversized sentence before sending it',()=>{
    expect(()=>batchSegments([{id:'x',text:'x'.repeat(9100)}])).toThrow();
  });
  it('preserves source XML, tables, media, notes and puts translation immediately below each paragraph',async()=>{
    const zip=new JSZip();
    zip.file('[Content_Types].xml','<Types/>');
    const ns='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
    zip.file('word/document.xml',`<w:document xmlns:w="${ns}"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Cardiology</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Dose 5 mg</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:sectPr/></w:body></w:document>`);
    zip.file('word/footnotes.xml',`<w:footnotes xmlns:w="${ns}"><w:footnote w:id="1"><w:p><w:r><w:t>Reference [2]</w:t></w:r></w:p></w:footnote></w:footnotes>`);
    zip.file('word/media/image1.png',new Uint8Array([1,2,3,4]));
    const bytes=await zip.generateAsync({type:'arraybuffer'});
    const doc=await parseWord(bytes,'medical');
    expect(segmentsOf(doc.blocks).map(s=>s.text)).toEqual(['Cardiology','Dose 5 mg','Reference [2]']);
    const originalDoc=doc.originalDocx;
    expect(originalDoc).toEqual(bytes);
    const map=new Map(segmentsOf(doc.blocks).map((s,i)=>[s.id,['طب القلب','الجرعة 5 mg','المرجع [2]'][i]]));
    const blob=await exportDocx(doc,map,'ar');
    const result=await JSZip.loadAsync(await new Promise<ArrayBuffer>((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result as ArrayBuffer);r.onerror=reject;r.readAsArrayBuffer(blob);}));
    const xml=new DOMParser().parseFromString(await result.file('word/document.xml')?.async('text') ?? '', 'application/xml');
    const texts=Array.from(xml.getElementsByTagNameNS(ns,'p')).map(p=>p.textContent);
    expect(texts).toEqual(['Cardiology','طب القلب','Dose 5 mg','الجرعة 5 mg']);
    expect(xml.getElementsByTagNameNS(ns,'tc')[0].getElementsByTagNameNS(ns,'p').length).toBe(2);
    expect(await result.file('word/media/image1.png')?.async('uint8array')).toEqual(new Uint8Array([1,2,3,4]));
    expect(await result.file('word/footnotes.xml')?.async('text')).toContain('المرجع [2]');
    expect(xml.getElementsByTagNameNS(ns,'bidi')[0].getAttributeNS(ns,'val')).toBe('1');
  });
});
