import type { SamplePhoto } from './Editor';
import areas from './practice-gallery.json';

const scenes = {
  portrait: { label: 'Photographer’s signature', description: 'A handwritten signature over dark hair and a knit sweater' },
  product: { label: 'Brand stamp', description: 'A circular logo across the stitching on a leather bag' },
  travel: { label: 'Tiled watermarks', description: 'Eight diagonal stock marks over waves and a rocky cove' },
  social: { label: 'Social handle', description: 'A colorful play icon and username over a cat’s fur' },
};
export type PracticeId = keyof typeof areas;
export const practicePhotos = (Object.keys(areas) as PracticeId[]).map(id => ({
  id, demo: id,
  ...scenes[id],
  src: `/studio/practice/${id}.webp`,
  patch: `/studio/practice/${id}-patch.webp`,
  mask: `/studio/practice/${id}-mask.png`,
  area: areas[id],
  tag: 'Selected watermark',
  hint: 'The mark is selected. Choose Repair Selection to try it.',
}));

export function openPracticePhoto(sample: SamplePhoto, preselect: boolean): SamplePhoto {
  return preselect ? sample : {
    ...sample, area: undefined, mask: undefined, hint: 'Brush over the mark, then choose Repair Selection.',
  };
}

// Only the marked WebP and the cropped binary selection are used by the editor.
// A missing mask must never silently select the entire bounding rectangle.
export async function practiceSelection(src: string, area: NonNullable<SamplePhoto['area']>) {
  const { width, height, x, y, w, h } = area;
  const image = new Image();
  image.src = src;
  await image.decode();
  if (image.naturalWidth !== w || image.naturalHeight !== h) throw Error('Invalid selection size');
  const canvas = Object.assign(document.createElement('canvas'), {width:w, height:h});
  const ctx = canvas.getContext('2d');
  if (!ctx) throw Error('Canvas unavailable');
  ctx.drawImage(image, 0, 0);
  const data = ctx.getImageData(0, 0, w, h).data;
  const mask = new Uint8Array(width * height);
  for (let row = 0; row < h; row++) {
    for (let col = 0; col < w; col++) {
      if (data[(row * w + col) * 4] > 127) mask[(y + row) * width + x + col] = 1;
    }
  }
  return mask;
}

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
