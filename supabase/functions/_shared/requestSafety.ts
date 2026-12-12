// Bound actual streamed bytes, not the optional and attacker-controlled length header.
export async function readBoundedJson(req: Request, limit = 100000): Promise<unknown> {
  const reader = req.body?.getReader();
  if (!reader) throw new Error('invalid_body');
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) { await reader.cancel(); throw new Error('body_too_large'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
}

export function verifyAcademicNumbers(source: string, translated: string) {
  const numbers = (text: string): string[] => Array.from(text.match(/\d+(?:[.,]\d+)*/g) ?? []);
  const available = numbers(translated);
  for (const number of numbers(source)) {
    const index = available.indexOf(number);
    if (index < 0) throw new Error('Source numbers were changed or omitted');
    available.splice(index, 1);
  }
}