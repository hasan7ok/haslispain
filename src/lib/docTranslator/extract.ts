import JSZip from 'jszip';
import mammoth from 'mammoth';
import * as pdfjs from 'pdfjs-dist';
import workerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { Block, ParsedDoc } from './types';

pdfjs.GlobalWorkerOptions.workerSrc = workerSrc;

export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export type DocKind = 'pdf' | 'docx' | 'pptx';

export function detectKind(file: File): DocKind | null {
  const n = file.name.toLowerCase();
  if (n.endsWith('.pdf')) return 'pdf';
  if (n.endsWith('.docx')) return 'docx';
  if (n.endsWith('.pptx')) return 'pptx';
  return null;
}

/** Checks magic bytes so a renamed file is rejected. */
async function checkSignature(file: File, kind: DocKind) {
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  const ok = kind === 'pdf'
    ? head[0] === 0x25 && head[1] === 0x50 && head[2] === 0x44 && head[3] === 0x46
    : head[0] === 0x50 && head[1] === 0x4b;
  if (!ok) throw new Error('محتوى الملف لا يطابق امتداده');
}

let counter = 0;
const nid = () => `s${++counter}`;
const clean = (t: string) => t.replace(/\s+/g, ' ').trim();

function imgSize(data: Uint8Array, mime: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(new Blob([data], { type: mime }));
    const img = new Image();
    img.onload = () => { resolve({ width: img.naturalWidth, height: img.naturalHeight }); URL.revokeObjectURL(url); };
    img.onerror = () => { resolve({ width: 400, height: 300 }); URL.revokeObjectURL(url); };
    img.src = url;
  });
}

const SUPPORTED_IMG = /image\/(png|jpe?g|gif|bmp)/;

async function fromDocx(file: File): Promise<Block[]> {
  const { value: html } = await mammoth.convertToHtml({ arrayBuffer: await file.arrayBuffer() });
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html');
  const blocks: Block[] = [];
  const pushImages = async (el: Element) => {
    for (const img of Array.from(el.querySelectorAll('img'))) {
      const m = img.getAttribute('src')?.match(/^data:(image\/[^;]+);base64,(.*)$/);
      if (!m || !SUPPORTED_IMG.test(m[1])) continue;
      const data = Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0));
      blocks.push({ kind: 'image', data, mime: m[1], ...(await imgSize(data, m[1])) });
    }
  };
  for (const el of Array.from(doc.body.firstElementChild!.children)) {
    const tag = el.tagName.toLowerCase();
    if (/^h[1-6]$/.test(tag)) { const t = clean(el.textContent ?? ''); if (t) blocks.push({ kind: 'heading', level: Number(tag[1]), id: nid(), text: t }); }
    else if (tag === 'ul' || tag === 'ol') {
      const items = Array.from(el.querySelectorAll(':scope > li')).map((li) => ({ id: nid(), text: clean(li.textContent ?? '') })).filter((i) => i.text);
      if (items.length) blocks.push({ kind: 'list', ordered: tag === 'ol', items });
    } else if (tag === 'table') {
      const rows = Array.from(el.querySelectorAll('tr')).map((tr) => Array.from(tr.querySelectorAll('td,th')).map((c) => ({ id: nid(), text: clean(c.textContent ?? '') })));
      if (rows.length) blocks.push({ kind: 'table', rows });
    } else {
      const t = clean(el.textContent ?? '');
      if (t) blocks.push({ kind: 'paragraph', id: nid(), text: t });
    }
    await pushImages(el);
  }
  return blocks;
}

async function fromPptx(file: File): Promise<Block[]> {
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const slides = Object.keys(zip.files).filter((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p))
    .sort((a, b) => Number(a.match(/(\d+)\.xml/)![1]) - Number(b.match(/(\d+)\.xml/)![1]));
  const blocks: Block[] = [];
  const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
  const P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
  for (const [i, path] of slides.entries()) {
    blocks.push({ kind: 'pagebreak', label: `Slide ${i + 1}` });
    const xml = new DOMParser().parseFromString(await zip.file(path)!.async('text'), 'application/xml');
    for (const sp of Array.from(xml.getElementsByTagNameNS(P, 'sp'))) {
      const ph = sp.getElementsByTagNameNS(P, 'ph')[0]?.getAttribute('type') ?? '';
      const isTitle = ph === 'title' || ph === 'ctrTitle';
      for (const para of Array.from(sp.getElementsByTagNameNS(A, 'p'))) {
        const t = clean(Array.from(para.getElementsByTagNameNS(A, 't')).map((n) => n.textContent).join(''));
        if (!t) continue;
        blocks.push(isTitle ? { kind: 'heading', level: 2, id: nid(), text: t } : { kind: 'paragraph', id: nid(), text: t });
      }
    }
    for (const tbl of Array.from(xml.getElementsByTagNameNS(A, 'tbl'))) {
      const rows = Array.from(tbl.getElementsByTagNameNS(A, 'tr')).map((tr) => Array.from(tr.getElementsByTagNameNS(A, 'tc')).map((tc) => ({ id: nid(), text: clean(Array.from(tc.getElementsByTagNameNS(A, 't')).map((n) => n.textContent).join(' ')) })));
      if (rows.length) blocks.push({ kind: 'table', rows });
    }
    const rels = zip.file(path.replace('slides/', 'slides/_rels/') + '.rels');
    if (rels) {
      const relXml = new DOMParser().parseFromString(await rels.async('text'), 'application/xml');
      for (const r of Array.from(relXml.getElementsByTagName('Relationship'))) {
        if (!r.getAttribute('Type')?.endsWith('/image')) continue;
        const target = 'ppt/' + r.getAttribute('Target')!.replace('../', '');
        const ext = target.split('.').pop()!.toLowerCase();
        const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : `image/${ext}`;
        const f = zip.file(target);
        if (!f || !SUPPORTED_IMG.test(mime)) continue;
        const data = await f.async('uint8array');
        blocks.push({ kind: 'image', data, mime, ...(await imgSize(data, mime)) });
      }
    }
  }
  return blocks;
}

async function fromPdf(file: File, onProgress?: (p: number) => void): Promise<Block[]> {
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const blocks: Block[] = [];
  let textChars = 0;
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const content = await page.getTextContent();
    blocks.push({ kind: 'pagebreak', label: `Page ${n}` });
    type Line = { y: number; size: number; text: string };
    const lines: Line[] = [];
    for (const it of content.items as any[]) {
      if (!it.str) { if (it.hasEOL && lines.length) lines[lines.length - 1].text += ' '; continue; }
      const y = Math.round(it.transform[5]);
      const size = Math.abs(it.transform[3]);
      const last = lines[lines.length - 1];
      if (last && Math.abs(last.y - y) < size * 0.5) last.text += it.str;
      else lines.push({ y, size, text: it.str });
    }
    const sizes = lines.map((l) => l.size).sort((a, b) => a - b);
    const body = sizes[Math.floor(sizes.length / 2)] ?? 10;
    let para: Line[] = [];
    const flush = () => {
      const t = clean(para.map((l) => l.text).join(' '));
      if (t) {
        textChars += t.length;
        const big = para[0].size > body * 1.25 && t.length < 160;
        blocks.push(big ? { kind: 'heading', level: para[0].size > body * 1.6 ? 1 : 2, id: nid(), text: t } : { kind: 'paragraph', id: nid(), text: t });
      }
      para = [];
    };
    for (const l of lines) {
      const prev = para[para.length - 1];
      const gap = prev ? prev.y - l.y : 0;
      const startsItem = /^\s*([•\-–▪●]|\d+[.)]|[a-zA-Z][.)])\s/.test(l.text);
      if (prev && (gap > prev.size * 1.6 || Math.abs(prev.size - l.size) > 1.5 || startsItem)) flush();
      para.push(l);
    }
    flush();
    onProgress?.(n / pdf.numPages);
  }
  if (textChars < 20) throw new Error('هذا الملف PDF ممسوح ضوئيا (صور فقط) ولا يحتوي نصا قابلا للاستخراج');
  return blocks;
}

export async function parseDocument(file: File, onProgress?: (p: number) => void): Promise<ParsedDoc> {
  const kind = detectKind(file);
  if (!kind) throw new Error('نوع الملف غير مدعوم. استخدم PDF أو DOCX أو PPTX');
  if (file.size > MAX_FILE_BYTES) throw new Error('حجم الملف أكبر من 20 ميغابايت');
  await checkSignature(file, kind);
  counter = 0;
  const blocks = kind === 'pdf' ? await fromPdf(file, onProgress) : kind === 'docx' ? await fromDocx(file) : await fromPptx(file);
  return { name: file.name.replace(/\.[^.]+$/, ''), blocks };
}
