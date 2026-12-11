// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { readBoundedJson, verifyAcademicNumbers } from '../../supabase/functions/_shared/requestSafety';

describe('server request and numeric integrity boundaries',()=>{
  it('rejects an oversized body even without a content-length header',async()=>{
    await expect(readBoundedJson(new Request('https://example.invalid',{method:'POST',body:JSON.stringify({text:'x'.repeat(100000)})}))).rejects.toThrow('body_too_large');
  });
  it('accepts a legitimate body exactly at the byte boundary',async()=>{
    expect(await readBoundedJson(new Request('https://example.invalid',{method:'POST',body:'{"n":1}'}),7)).toEqual({n:1});
  });
  it('preserves repeated doses and citations rather than accepting one occurrence',()=>{
    expect(()=>verifyAcademicNumbers('5 mg twice: 5 mg [2]','5 mg [2]')).toThrow();
    expect(()=>verifyAcademicNumbers('5 mg twice: 5 mg [2]','الجرعة 5 mg ثم 5 mg [2]')).not.toThrow();
  });
  it('rejects a changed decimal dose',()=>{
    expect(()=>verifyAcademicNumbers('Dose 0.5 mg','الجرعة 5 mg')).toThrow();
  });
});