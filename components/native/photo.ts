import { boxToMask, inpaintImageData, inpaintImageDataAsync, type InpaintOptions } from './inpaint';

export type { InpaintOptions, InpaintProgress } from './inpaint';
export type Box = { x: number; y: number; w: number; h: number };
export type PhotoSource = HTMLImageElement | HTMLCanvasElement;
export type ExportFormat = 'png' | 'jpeg' | 'webp';
export const DEFAULT_QUALITY: Record<ExportFormat, number> = {
  png: 100,
  jpeg: 92,
  webp: 90,
};

export const acceptPhotos = 'image/jpeg,image/png,image/webp';
export const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(n, max));

export function paintFirst() {
  return new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
}

export function sourceSize(src: PhotoSource): { w: number; h: number } {
  return src instanceof HTMLImageElement
    ? { w: src.naturalWidth, h: src.naturalHeight }
    : { w: src.width, h: src.height };
}

export function imageToCanvas(src: PhotoSource): HTMLCanvasElement {
  const { w, h } = sourceSize(src);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  if (!g) throw Error('Canvas unavailable');
  g.drawImage(src, 0, 0);
  return c;
}

export function imageToSizedCanvas(
  src: PhotoSource,
  targetW: number,
  targetH: number,
): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = targetW;
  c.height = targetH;
  const g = c.getContext('2d', { willReadFrequently: true });
  if (!g) throw Error('Canvas unavailable');
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, 0, 0, targetW, targetH);
  return c;
}

function estimateDataUrlBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return Number.POSITIVE_INFINITY;
  const b64 = dataUrl.slice(comma + 1);
  return Math.floor((b64.length * 3) / 4);
}

/**
 * Scales cloud-only photos proportionally to the inference limit and the
 * SeeAPI minimum screenable dimensions. Never crop an image for screening.
 * Local Manual Mode does not use this helper.
 */
export function prepareAiImageDataUrl(
  src: PhotoSource,
  maxSide = 2048,
  maxBytes = 5_500_000,
): string {
  const { w, h } = sourceSize(src);
  const longest = Math.max(w, h);
  const shortest = Math.min(w, h);
  const minScreenableSide = 280;
  const scale = Math.min(maxSide / longest, Math.max(1, minScreenableSide / shortest));
  const tw = Math.round(w * scale);
  const th = Math.round(h * scale);
  if (!Number.isFinite(scale) || shortest <= 0 || tw < minScreenableSide || th < minScreenableSide) {
    throw Error('This photo is too narrow for cloud image safety checks. Try a photo with a less extreme aspect ratio or use local manual editing.');
  }

  const c = document.createElement('canvas');
  c.width = tw;
  c.height = th;
  const g = c.getContext('2d');
  if (!g) throw Error('Canvas unavailable');
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, 0, 0, tw, th);

  if (tw * th <= 900_000) {
    const pngUrl = c.toDataURL('image/png');
    if (estimateDataUrlBytes(pngUrl) <= maxBytes) {
      return pngUrl;
    }
  }

  const jpgCanvas = document.createElement('canvas');
  jpgCanvas.width = tw;
  jpgCanvas.height = th;
  const jg = jpgCanvas.getContext('2d');
  if (!jg) throw Error('Canvas unavailable');
  jg.fillStyle = '#ffffff';
  jg.fillRect(0, 0, tw, th);
  jg.imageSmoothingEnabled = true;
  jg.imageSmoothingQuality = 'high';
  jg.drawImage(c, 0, 0);

  for (const q of [0.92, 0.85, 0.78, 0.68]) {
    const jpgUrl = jpgCanvas.toDataURL('image/jpeg', q);
    if (estimateDataUrlBytes(jpgUrl) <= maxBytes) {
      return jpgUrl;
    }
  }
  return jpgCanvas.toDataURL('image/jpeg', 0.6);
}

export async function decodePhoto(blob: Blob) {
  return (await decodePhotoWithFormat(blob)).image;
}

export async function readPhotoFormat(blob: Blob): Promise<ExportFormat> {
  const bytes = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  const head = String.fromCharCode(...bytes);
  if (bytes[0] === 255 && bytes[1] === 216) return 'jpeg';
  if (head.startsWith('\x89PNG\r\n\x1a\n')) return 'png';
  if (head.startsWith('RIFF') && head.endsWith('WEBP')) return 'webp';
  throw Error('Unsupported photo');
}

export async function decodePhotoWithFormat(blob: Blob) {
  const format = await readPhotoFormat(blob);
  const url = URL.createObjectURL(blob);
  const img = new Image();
  try {
    img.src = url;
    await img.decode();
    if (!img.naturalWidth || !img.naturalHeight) throw Error('Empty image');
    return { image: img, format };
  } finally {
    URL.revokeObjectURL(url);
  }
}

type PhotoDimensions = Pick<HTMLImageElement, 'naturalWidth' | 'naturalHeight'>;

export function mapBox(b: Box, src: PhotoDimensions, dst: PhotoDimensions): Box {
  const sx = dst.naturalWidth / src.naturalWidth;
  const sy = dst.naturalHeight / src.naturalHeight;
  const x = clamp(Math.round(b.x * sx), 0, dst.naturalWidth - 1);
  const y = clamp(Math.round(b.y * sy), 0, dst.naturalHeight - 1);
  return {
    x,
    y,
    w: clamp(Math.round((b.x + b.w) * sx) - x, 1, dst.naturalWidth - x),
    h: clamp(Math.round((b.y + b.h) * sy) - y, 1, dst.naturalHeight - y),
  };
}

export function createMask(w: number, h: number): Uint8Array {
  return new Uint8Array(w * h);
}

export function cloneMask(mask: Uint8Array): Uint8Array {
  return new Uint8Array(mask);
}

export function countMaskPixels(mask: Uint8Array): number {
  let count = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] > 0) count++;
  }
  return count;
}

/**
 * Scales a binary mask from (srcW, srcH) to (dstW, dstH) using nearest-neighbor mapping.
 * Used when local manual touch-ups are applied on top of an HD-upscaled canvas.
 */
export function scaleMask(
  mask: Uint8Array,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
): Uint8Array {
  if (srcW === dstW && srcH === dstH) return mask;
  const out = new Uint8Array(dstW * dstH);
  for (let y = 0; y < dstH; y++) {
    const sy = Math.min(srcH - 1, Math.floor((y * srcH) / dstH));
    const srcRow = sy * srcW;
    const dstRow = y * dstW;
    for (let x = 0; x < dstW; x++) {
      const sx = Math.min(srcW - 1, Math.floor((x * srcW) / dstW));
      out[dstRow + x] = mask[srcRow + sx];
    }
  }
  return out;
}

/**
 * Draws a continuous circular brush capsule onto a binary mask (value 1 = select, 0 = erase).
 * Returns the number of pixels whose state changed.
 */
export function paintBrushStroke(
  mask: Uint8Array,
  w: number,
  h: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  radius: number,
  value: 0 | 1,
): number {
  const r = Math.max(1, radius);
  const rSq = r * r;
  const minX = Math.max(0, Math.floor(Math.min(x0, x1) - r));
  const maxX = Math.min(w - 1, Math.ceil(Math.max(x0, x1) + r));
  const minY = Math.max(0, Math.floor(Math.min(y0, y1) - r));
  const maxY = Math.min(h - 1, Math.ceil(Math.max(y0, y1) + r));

  const dx = x1 - x0;
  const dy = y1 - y0;
  const lenSq = dx * dx + dy * dy;
  let changed = 0;

  for (let y = minY; y <= maxY; y++) {
    const row = y * w;
    for (let x = minX; x <= maxX; x++) {
      let t = 0;
      if (lenSq > 0.0001) {
        t = ((x - x0) * dx + (y - y0) * dy) / lenSq;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
      }
      const px = x0 + t * dx;
      const py = y0 + t * dy;
      const ddx = x - px;
      const ddy = y - py;
      if (ddx * ddx + ddy * ddy <= rSq) {
        const idx = row + x;
        if (mask[idx] !== value) {
          mask[idx] = value;
          changed++;
        }
      }
    }
  }
  return changed;
}

/**
 * Fills or clears a rectangular area inside a binary mask.
 * Returns the number of pixels whose state changed.
 */
export function paintMaskRect(
  mask: Uint8Array,
  w: number,
  h: number,
  box: Box,
  value: 0 | 1,
): number {
  const x0 = clamp(Math.floor(box.x), 0, w - 1);
  const y0 = clamp(Math.floor(box.y), 0, h - 1);
  const x1 = clamp(Math.ceil(box.x + box.w) - 1, x0, w - 1);
  const y1 = clamp(Math.ceil(box.y + box.h) - 1, y0, h - 1);
  let changed = 0;
  for (let y = y0; y <= y1; y++) {
    const row = y * w;
    for (let x = x0; x <= x1; x++) {
      const idx = row + x;
      if (mask[idx] !== value) {
        mask[idx] = value;
        changed++;
      }
    }
  }
  return changed;
}

/**
 * Backward-compatible synchronous box repair powered by the upgraded
 * exemplar-based inpainting engine.
 */
export function patchPhoto(image: PhotoSource, box: Box): HTMLCanvasElement {
  const c = imageToCanvas(image);
  const g = c.getContext('2d', { willReadFrequently: true });
  if (!g) throw Error('Canvas unavailable');
  const imgData = g.getImageData(0, 0, c.width, c.height);
  const mask = boxToMask(c.width, c.height, box);
  const out = inpaintImageData(imgData.data, c.width, c.height, mask);
  imgData.data.set(out);
  g.putImageData(imgData, 0, 0);
  return c;
}

/**
 * Asynchronous non-blocking mask repair with real progress callbacks.
 */
export async function inpaintCanvasAsync(
  source: PhotoSource,
  mask: Uint8Array,
  options?: InpaintOptions & { maskSize?: { w: number; h: number } },
): Promise<HTMLCanvasElement> {
  const c = imageToCanvas(source);
  const g = c.getContext('2d', { willReadFrequently: true });
  if (!g) throw Error('Canvas unavailable');
  const imgData = g.getImageData(0, 0, c.width, c.height);
  const effectiveMask =
    options?.maskSize && (options.maskSize.w !== c.width || options.maskSize.h !== c.height)
      ? scaleMask(mask, options.maskSize.w, options.maskSize.h, c.width, c.height)
      : mask;
  const out = await inpaintImageDataAsync(imgData.data, c.width, c.height, effectiveMask, options);
  imgData.data.set(out);
  g.putImageData(imgData, 0, 0);
  return c;
}

/**
 * Asynchronous non-blocking box repair (used by Batch review mode).
 */
export async function inpaintBoxAsync(
  source: PhotoSource,
  box: Box,
  options?: InpaintOptions,
): Promise<HTMLCanvasElement> {
  const { w, h } = sourceSize(source);
  const mask = boxToMask(w, h, box);
  return inpaintCanvasAsync(source, mask, options);
}

/**
 * Exports a canvas to PNG (lossless), JPEG, or WebP Blob.
 * For JPEG, composites over white to avoid black transparency artifacts.
 */
export function exportCanvasBlob(
  canvas: HTMLCanvasElement,
  format: ExportFormat,
  quality = 0.92,
): Promise<Blob> {
  const mime =
    format === 'jpeg' ? 'image/jpeg' : format === 'webp' ? 'image/webp' : 'image/png';

  let target = canvas;
  if (format === 'jpeg') {
    const tmp = document.createElement('canvas');
    tmp.width = canvas.width;
    tmp.height = canvas.height;
    const ctx = tmp.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, tmp.width, tmp.height);
      ctx.drawImage(canvas, 0, 0);
      target = tmp;
    }
  }

  return new Promise<Blob>((resolve, reject) => {
    target.toBlob(
      (blob) => {
        if (!blob) reject(new Error(`Could not create ${format.toUpperCase()} file.`));
        else resolve(blob);
      },
      mime,
      format === 'png' ? undefined : clamp(quality, 0.1, 1),
    );
  });
}
