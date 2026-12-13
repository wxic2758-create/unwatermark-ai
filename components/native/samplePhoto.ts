import type { SamplePhoto } from './Editor';

// Only built-in examples are passed here. Share their compressed file between
// preview and full-resolution decode, even if the user switches examples while
// the first request is in flight. This document never caches a user's photo.
const samples = new Map<string, Promise<Blob>>();

export function samplePhoto({ src }: SamplePhoto, source?: Promise<Response> | 'low'): Promise<Blob> {
  const pending = samples.get(src);
  if (pending) return pending;
  const request = source && source !== 'low' ? source : fetch(src, { priority: source ?? 'auto' });
  const bytes = request.then(response => {
    if (!response.ok) throw Error('Sample fetch failed');
    return response.blob();
  });
  samples.set(src, bytes);
  void bytes.catch(() => {
    if (samples.get(src) === bytes) samples.delete(src);
  });
  return bytes;
}

// A 200 response can still contain damaged bytes. A retry must re-fetch it.
export function discardSample({ src }: SamplePhoto) {
  samples.delete(src);
}
