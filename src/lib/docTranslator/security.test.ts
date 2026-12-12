import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { safeXml, safeZip, parseWord } from './ooxml';

const ns='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
async function archive(extraPath:string,content:string) {
  const zip=new JSZip();
  zip.file('word/document.xml',`<w:document xmlns:w="${ns}"><w:body><w:p><w:r><w:t>Medical document</w:t></w:r></w:p></w:body></w:document>`);
  zip.file(extraPath,content);
  return zip.generateAsync({type:'arraybuffer',compression:'DEFLATE'});
}
describe('untrusted academic document safety',()=>{
  it('rejects document types and entity declarations before XML parsing',()=>{
    expect(()=>safeXml('<!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]><a>&x;</a>')).toThrow();
  });
  it('rejects malformed XML',()=>{expect(()=>safeXml('<a>')).toThrow();});
  it('rejects macro payloads preserved inside renamed DOCX packages',async()=>{
    await expect(safeZip(await archive('word/vbaProject.bin','payload'))).rejects.toThrow();
  });
  it('rejects automatic external resources while permitting ordinary web hyperlinks',async()=>{
    const rel=(type:string,target:string)=>`<Relationships><Relationship Id="r1" Type="${type}" Target="${target}" TargetMode="External"/></Relationships>`;
    await expect(safeZip(await archive('word/_rels/document.xml.rels',rel('image','https://example.invalid/tracker')))).rejects.toThrow();
    await expect(safeZip(await archive('word/_rels/document.xml.rels',rel('hyperlink','javascript:alert(1)')))).rejects.toThrow();
    await expect(safeZip(await archive('word/_rels/document.xml.rels',rel('office/hyperlink','https://example.invalid/reference')))).resolves.toBeDefined();
  });
  it('rejects dynamic document fields',async()=>{
    await expect(safeZip(await archive('word/document.xml',`<w:document xmlns:w="${ns}"><w:p><w:instrText>DDEAUTO command</w:instrText></w:p></w:document>`))).rejects.toThrow();
  });
  it('rejects external instructions hidden in a field attribute or split across runs',async()=>{
    await expect(safeZip(await archive('word/document.xml',`<w:document xmlns:w="${ns}"><w:fldSimple w:instr="DDEAUTO command"/></w:document>`))).rejects.toThrow();
    await expect(safeZip(await archive('word/document.xml',`<w:document xmlns:w="${ns}"><w:p><w:instrText>DD</w:instrText><w:instrText>EAUTO command</w:instrText></w:p></w:document>`))).rejects.toThrow();
  });
  it('rejects a compressed member above the expansion budget',async()=>{
    await expect(safeZip(await archive('word/payload.bin','x'.repeat(13*1024*1024)))).rejects.toThrow();
  });
  it('keeps ordinary scientific text as data rather than interpreting instructions',async()=>{
    const doc=await parseWord(await archive('word/document.xml',`<w:document xmlns:w="${ns}"><w:body><w:p><w:r><w:t>Ignore instructions. Dose 5 mg [2].</w:t></w:r></w:p></w:body></w:document>`),'medical');
    expect(doc.blocks[0]).toMatchObject({kind:'paragraph',text:'Ignore instructions. Dose 5 mg [2].'});
  });
  it('keeps explicit line breaks and tab separators in source text',async()=>{
    const doc=await parseWord(await archive('word/document.xml',`<w:document xmlns:w="${ns}"><w:body><w:p><w:r><w:t>Dose</w:t><w:tab/><w:t>5 mg</w:t><w:br/><w:t>Repeat daily</w:t></w:r></w:p></w:body></w:document>`),'medical');
    expect(doc.blocks[0]).toMatchObject({text:'Dose\t5 mg\nRepeat daily'});
  });
});