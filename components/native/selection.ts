// Local watermark tools use a binary mask. No image, user text or coordinates enter a link.
// Keep previously shared links working even though the featured photos changed.
export const demos = {
  portrait: 'portrait', product: 'product', travel: 'travel', social: 'social',
  text: 'coast', date: 'cat', logo: 'coffee',
} as const;
export type Demo = keyof typeof demos;
export function demoType(hash: string): Demo | undefined {
  return (Object.keys(demos) as Demo[]).find(key => hash === '#try=' + key);
}
export function demoLink(origin: string, sample: Demo) {
  return new URL('/#try=' + sample, origin).href;
}

export type Point = { x: number; y: number };
export type Focus = Point & { w: number; h: number };
export const middle: Point = { x: 0.5, y: 0.5 };

export function selectionBounds(mask: Uint8Array, width: number, height: number) {
  const start = mask.indexOf(1);
  if (start < 0 || mask.length !== width * height) return;
  const end = mask.lastIndexOf(1);
  let left = width;
  let right = 0;
  const top = Math.floor(start / width);
  const bottom = Math.floor(end / width);
  for (let row = top; row <= bottom; row++) {
    const line = mask.subarray(row * width, (row + 1) * width);
    const x = line.indexOf(1);
    if (x < 0) continue;
    left = Math.min(left, x);
    right = Math.max(right, line.lastIndexOf(1));
  }
  return { x: left, y: top, w: right - left + 1, h: bottom - top + 1 };
}

// Use normalized image coordinates, including when HD changes the output dimensions.
export function selectionFocus(mask: Uint8Array, width: number, height: number): Focus | undefined {
  const box = selectionBounds(mask, width, height);
  if (!box) return;
  const { x, y, w, h } = box;
  return { x: (x + w / 2) / width, y: (y + h / 2) / height, w: w / width, h: h / height };
}

export type Photo = HTMLImageElement | HTMLCanvasElement;
export function pixelSize(image: Photo) {
  return 'naturalWidth' in image ? { w: image.naturalWidth, h: image.naturalHeight }
    : { w: image.width, h: image.height };
}

export function inspectBox(width: number, height: number, center: Point, magnification: number) {
  const size = Math.min(width, height) / magnification;
  const x = Math.max(0, Math.min(width - size, center.x * width - size * 0.5));
  const y = Math.max(0, Math.min(height - size, center.y * height - size * 0.5));
  return { x: x / width, y: y / height, w: size / width, h: size / height };
}

// A small expansion catches the anti-aliased border and shadows around a mark.
// Two separable passes keep the work proportional to the selected area.
export type Region = {x:number;y:number;w:number;h:number};
export function maskBounds(mask: Uint8Array, w: number, h: number, pad: number): Region | null {
  const p = selectionFocus(mask, w, h);
  if (!p) return null;
  const x = Math.max(0, Math.round((p.x-p.w/2)*w) - pad);
  const y = Math.max(0, Math.round((p.y-p.h/2)*h) - pad);
  return {x,y,w:Math.min(w, Math.round((p.x+p.w/2)*w)+pad)-x,
    h:Math.min(h, Math.round((p.y+p.h/2)*h)+pad)-y};
}

export function expandMask(mask: Uint8Array, w: number, h: number, radius: number): Uint8Array {
  const r = Math.min(6, Math.max(0, Math.round(radius)));
  const area = maskBounds(mask,w,h,r);
  const out = new Uint8Array(mask.length);
  if (!area) return out;
  const {x,y,w:rw,h:rh} = area;
  const counts = new Uint8Array(rw);
  for (let row = -r; row < rh; row++) {
    const enter = (y+row+r)*w+x;
    const exit = (y+row-r-1)*w+x;
    let occupied = 0;
    for (let col = 0; col < rw; col++) {
      if (row+r < rh) counts[col] += mask[enter+col];
      if (row > r) counts[col] -= mask[exit+col];
    }
    if (row < 0) continue;
    for (let col = -r; col < rw; col++) {
      if (col+r < rw) occupied += counts[col+r];
      if (col > r) occupied -= counts[col-r-1];
      if (col >= 0 && occupied) out[(y+row)*w+x+col] = 1;
    }
  }
  return out;
}

// A specular highlight can match the ink colour. Measure connected components
// before dilating, when a single bright pixel is still easy to distinguish from
// a stroke. Scale the cutoff from a second substantial component so one large
// shape cannot eliminate the punctuation in a line of small type.
function removeGlints(seeds: Uint8Array, width: number) {
  const queue = new Uint32Array(seeds.length);
  let largest = 0;
  let second = 0;
  for (let i = 0; i < seeds.length; i++) {
    if (seeds[i] !== 1) continue;
    let end = 1;
    seeds[i] = 2;
    queue[0] = i;
    for (let head = 0; head < end; head++) {
      const pixel = queue[head], col = pixel % width;
      for (let row = pixel - width; row <= pixel + width; row += width) {
        if (row < 0 || row >= seeds.length) continue;
        const right = col === width-1 ? row : row+1;
        for (let j = col === 0 ? row : row-1; j <= right; j++) {
          if (seeds[j] !== 1) continue;
          seeds[j] = 2;
          queue[end++] = j;
        }
      }
    }
    second = Math.max(second, Math.min(largest, end));
    largest = Math.max(largest, end);
    // 0 is background, 1 is unvisited. Sizes above 12 need no distinction.
    const size = 1 + Math.min(12,end);
    for (let k = 0; k < end; k++) seeds[queue[k]] = size;
  }
  const threshold = Math.max(1, Math.min(12, Math.floor(second * .02)));
  for (let i = 0; i < seeds.length; i++) seeds[i] = Number(seeds[i] > threshold);
}

// Within a hand-drawn area, look for a repeated ink colour that stands out from
// a narrow ring of neighbouring pixels. Keep the result clipped to that area.
// Ambiguous or excessively large inputs should retain the user's exact mask.
export function lettering(data: Uint8ClampedArray, mask: Uint8Array, w: number, h: number) {
  if (mask.length !== w*h || data.length !== mask.length*4 || !w || !h) return null;
  const bounds = maskBounds(mask,w,h,0);
  if (!bounds || bounds.w < 6 || bounds.h < 4) return null;
  const histogram = new Uint32Array(512);
  const background = new Uint32Array(512);
  const totals = new Float64Array(512*3);
  let inside=0, outside=0;
  for (let i=0; i<mask.length; i++) {
    const k=i*4;
    if (data[k+3]<128) continue;
    const bin=(data[k]>>5)*64+(data[k+1]>>5)*8+(data[k+2]>>5);
    if (mask[i]) {
      inside++;
      histogram[bin]++;
      totals[bin*3]+=data[k];
      totals[bin*3+1]+=data[k+1];
      totals[bin*3+2]+=data[k+2];
    } else { background[bin]++; outside++; }
  }
  if (inside < 48 || outside < 12) return null;
  let best = 0, score = 0;
  for (let bin=0;bin<512;bin++) {
    const n=histogram[bin];
    if (n<Math.max(8,inside*.008) || n>inside*.64) continue;
    const improbable = n/inside - (background[bin]+1)/(outside+1)*1.6;
    if (improbable <= 0) continue;
    const strength = improbable / (1 + background[bin]/outside*24);
    if (strength > score) {best=bin;score=strength;}
  }
  if (score < .014) return null;
  const [r,g,b]=[0,1,2].map(i=>totals[best*3+i]/histogram[best]);
  const dist = (k:number) => Math.max(Math.abs(data[k]-r),Math.abs(data[k+1]-g),Math.abs(data[k+2]-b));
  const ring = new Uint32Array(256);
  for (let i=0;i<mask.length;i++) if (!mask[i] && data[i*4+3]>=128) ring[Math.floor(dist(i*4))]++;
  let d=0, n=0;
  while (d<255 && n < outside*.06) n+=ring[d++];
  if (d < 27) return null;
  const threshold=Math.min(64,Math.max(16,d*.46));
  const seeds = new Uint8Array(mask.length);
  for (let i=0;i<seeds.length;i++) {
    if (mask[i] && data[i*4+3]>=128 && dist(i*4)<=threshold) seeds[i]=1;
  }
  removeGlints(seeds,w);
  const ink = maskBounds(seeds,w,h,0);
  if (!ink || Math.max(ink.w,ink.h)<Math.max(bounds.w,bounds.h)*.4) return null;
  const spread=Math.max(2,Math.min(4,Math.round(Math.min(ink.w,ink.h)*.07)));
  const result=expandMask(seeds,w,h,spread);
  let total=0;
  for(let i=0;i<mask.length;i++) {
    result[i] &= mask[i];
    total+=result[i];
  }
  return total>inside*.90 || total<inside*.025 ? null : result;
}

export function fitLettering(source: Photo, mask: Uint8Array, width: number, height: number) {
  const region=maskBounds(mask,width,height,10);
  if (!region || region.w*region.h>2_000_000) return null;
  const {x,y,w,h}=region;
  const canvas=document.createElement('canvas');
  canvas.width=w;
  canvas.height=h;
  try {
    const g=canvas.getContext('2d',{willReadFrequently:true});
    if (!g) return null;
    g.drawImage(source, -x, -y, width, height);
    const local=new Uint8Array(w*h);
    for (let i=0;i<h;i++) local.set(mask.subarray((i+y)*width+x,(i+y)*width+x+w), i*w);
    const selected=lettering(g.getImageData(0,0,w,h).data,local,w,h);
    if (!selected) return null;
    const output=new Uint8Array(mask.length);
    for (let i=0;i<h;i++) output.set(selected.subarray(i*w,(i+1)*w), (i+y)*width+x);
    return output;
  } catch { return null; }
  finally {canvas.width=canvas.height=0;}
}
