export type Block =
  | { kind: 'heading'; level: number; id: string; text: string }
  | { kind: 'paragraph'; id: string; text: string }
  | { kind: 'list'; ordered: boolean; items: { id: string; text: string }[] }
  | { kind: 'table'; rows: { id: string; text: string }[][] }
  | { kind: 'image'; data: Uint8Array; mime: string; width: number; height: number }
  | { kind: 'pagebreak'; label: string };

export interface ParsedDoc { name: string; blocks: Block[] }
export interface Segment { id: string; text: string }

export function segmentsOf(blocks: Block[]): Segment[] {
  const out: Segment[] = [];
  for (const b of blocks) {
    if (b.kind === 'heading' || b.kind === 'paragraph') out.push({ id: b.id, text: b.text });
    else if (b.kind === 'list') out.push(...b.items);
    else if (b.kind === 'table') b.rows.forEach((r) => out.push(...r));
  }
  return out.filter((s) => s.text.trim().length > 0);
}

/** Splits segments into batches under a char budget, never splitting a segment. */
export function batchSegments(segs: Segment[], maxChars = 3500, maxCount = 25): Segment[][] {
  const batches: Segment[][] = [];
  let cur: Segment[] = [];
  let size = 0;
  for (const s of segs) {
    const pieces = s.text.length > maxChars ? splitLong(s, maxChars) : [s];
    for (const p of pieces) {
      if (cur.length && (size + p.text.length > maxChars || cur.length >= maxCount)) {
        batches.push(cur); cur = []; size = 0;
      }
      cur.push(p); size += p.text.length;
    }
  }
  if (cur.length) batches.push(cur);
  return batches;
}

/** Very long paragraphs are split at sentence ends into id#0, id#1 … and joined back later. */
function splitLong(s: Segment, max: number): Segment[] {
  const sentences = s.text.match(/[^.!?؟]+[.!?؟]*\s*/g) ?? [s.text];
  const parts: string[] = [];
  let cur = '';
  for (const sen of sentences) {
    if (cur && cur.length + sen.length > max) { parts.push(cur); cur = ''; }
    cur += sen;
  }
  if (cur) parts.push(cur);
  return parts.map((t, i) => ({ id: `${s.id}#${i}`, text: t }));
}

export function joinTranslations(raw: Map<string, string>): Map<string, string> {
  const out = new Map<string, string>();
  const parts = new Map<string, [number, string][]>();
  raw.forEach((v, k) => {
    const m = k.match(/^(.*)#(\d+)$/);
    if (!m) out.set(k, v);
    else parts.set(m[1], [...(parts.get(m[1]) ?? []), [Number(m[2]), v]]);
  });
  parts.forEach((list, k) => out.set(k, list.sort((a, b) => a[0] - b[0]).map((x) => x[1]).join(' ')));
  return out;
}
