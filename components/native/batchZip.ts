import { Zip, ZipPassThrough } from 'fflate';
import type { ExportFormat } from './photo';

export type BatchRepair = { name: string; blob: Blob; format: ExportFormat };

function entryName({ name, format }: BatchRepair, counts: Map<string, number>) {
  // Keep a single portable path component. Reserve room for a suffix even for
  // four-byte characters on filesystems with a 255-byte component limit.
  const base = name.normalize('NFC')
    .replace(/\.[^.\\/]*$/, '')
    .replace(/[<>:"/\\|?*\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]+/g, '_')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .replace(/^(con|prn|aux|nul|com[1-9]|lpt[1-9])\./i, '_$&');
  const stem = Array.from(base).slice(0, 56).join('') || 'photo';
  const ext = format === 'jpeg' ? 'jpg' : format;
  const key = stem.toUpperCase() + '.' + ext;
  const n = (counts.get(key) ?? 0) + 1;
  counts.set(key, n);
  return `${stem}-repaired${n > 1 ? ' (' + n + ')' : ''}.${ext}`;
}

export async function buildBatchZip(
  repairs: BatchRepair[],
  onProgress: (percent: number) => void,
) {
  const total = repairs.reduce((sum, { blob }) => sum + blob.size, 0);
  // Bound ZIP32 offsets with two copies of each name, headers, descriptors and footer.
  const maxOverhead = (2 * 255 + 30 + 46 + 16) * repairs.length + 22;
  if (!total || repairs.length >= 0xffff || total + maxOverhead >= 0xffffffff) {
    throw new RangeError('Batch exceeds the ZIP format limits');
  }
  const counts = new Map<string, number>();
  const parts: Blob[] = [];
  const slices = new WeakMap<Uint8Array, Blob>();
  const archive = new Zip((error, chunk) => {
    if (error) throw error;
    // Reuse immutable slices for pass-through data. Only ZIP metadata needs copying.
    parts.push(slices.get(chunk) ?? new Blob([chunk]));
  });
  // The images are already encoded. Store them without recompression, reading
  // bounded slices for the CRC and yielding between slices even on mobile.
  let done = 0;
  const step = 512 * 1024;
  for (const repair of repairs) {
    const entry = new ZipPassThrough(entryName(repair, counts));
    archive.add(entry);
    const { blob } = repair;
    for (let start = 0; start < blob.size; start += step) {
      const slice = blob.slice(start, start + step);
      const bytes = new Uint8Array(await slice.arrayBuffer());
      slices.set(bytes, slice);
      entry.push(bytes, start + step >= blob.size);
      done += bytes.length;
      onProgress(Math.floor(100 * done / total));
    }
  }
  archive.end();
  return new Blob(parts, { type: 'application/zip' });
}
