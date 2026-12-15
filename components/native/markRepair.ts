// Batch-only. Coordinates are oriented source pixels, including after registration.
// Keep only an ink bitmap and sparse contrast pairs, never reference RGB data.
import { expandMask } from './selection';
import { clamp, imageToCanvas, sourceSize, type Box, type PhotoSource } from './photo';

export type Strokes = { box: Box; mask: Uint8Array };
type Pair = [number, number, number, number];
export type Mark = Strokes & { pairs: Pair[]; sign: number };
export type Detection = { area: Strokes; mark: Mark };
type Pixels = Pick<ImageData, 'width' | 'height' | 'data'>;

function bounds(box: Box, width: number, height: number, pad: number): Box {
  const x = Math.max(0, box.x - pad), y = Math.max(0, box.y - pad);
  return { x, y, w: Math.min(width, box.x + box.w + pad) - x, h: Math.min(height, box.y + box.h + pad) - y };
}

function luma({ data, width, height }: Pixels, neutral = 0) {
  const g = new Uint8Array(width * height);
  for (let i = 0; i < g.length; i++) {
    const j = 4 * i;
    g[i] = neutral === 1 ? Math.min(data[j],data[j+1],data[j+2]) :
      neutral === -1 ? Math.max(data[j],data[j+1],data[j+2]) : (data[j] * 54 + data[j+1] * 183 + data[j+2] * 19) >> 8;
  }
  if (!neutral) return g;
  // A neutral translucent ink reduces chroma on coloured surfaces. Measure the
  // weakest/strongest channel after a small blur to suppress fine grain.
  const smooth = new Uint8Array(g);
  for (let i=width+1; i<g.length-width-1; i++) {
    smooth[i]=(4*g[i]+2*(g[i-1]+g[i+1]+g[i-width]+g[i+width])+
      g[i-width-1]+g[i-width+1]+g[i+width-1]+g[i+width+1]) >> 4;
  }
  return smooth;
}

// Response to a narrow ridge. A one-sided step edge fails the opposing-side
// test. A second direction keeps long, diagonal or curved lettering detectable.
function ridge(g: Uint8Array, i: number, width: number, radius: number, sign: number) {
  const center = g[i] * sign;
  let best = 0, second = 0;
  for (const delta of [radius, radius * width, radius * (width + 1), radius * (width - 1)]) {
    const diff = center - Math.max(g[i - delta] * sign, g[i + delta] * sign);
    second = Math.max(second, Math.min(best, diff));
    best = Math.max(best, diff);
  }
  return Math.round(.78 * second + .22 * best);
}

function percentile(histogram: Uint32Array, q: number) {
  let left = histogram.reduce((a,b) => a+b,0) * q;
  for (let i = 0; i < histogram.length; i++) if ((left -= histogram[i]) <= 0) return i;
  return 255;
}

// Filter connected components before padding so that isolated highlights do
// not become broad patches. Weak edges must connect to a confident stroke.
function components(response: Uint8Array, w: number, h: number, threshold: number) {
  const ink = new Uint8Array(response.length);
  const queue = new Uint32Array(response.length);
  const weak = Math.max(8, threshold * .58);
  const minimum = clamp(Math.round(w * h * .001), 4, 32);
  let count = 0, x0 = w, y0 = h, x1 = 0, y1 = 0;
  for (let i = 0; i < response.length; i++) {
    if (response[i] < threshold) continue;
    queue[0] = i;
    response[i] = 0;
    let end = 1;
    for (let head = 0; head < end; head++) {
      const pos = queue[head], x = pos % w;
      for (let row = pos - w; row <= pos + w; row += w) {
        for (let k = x ? row - 1 : row; k <= (x < w-1 ? row + 1 : row); k++) {
          if (k < 0 || k >= response.length || response[k] < weak) continue;
          queue[end++] = k;
          response[k] = 0;
        }
      }
    }
    if (end < minimum) continue;
    count += end;
    for (let j = 0; j < end; j++) {
      const p = queue[j], x = p % w, y = Math.floor(p / w);
      ink[p] = 1;
      x0 = Math.min(x0,x); x1 = Math.max(x1,x);
      y0 = Math.min(y0,y); y1 = Math.max(y1,y);
    }
  }
  if (count < Math.max(14, w*h*.009) || count > w*h*.49 ||
    Math.max((x1-x0+1)/w,(y1-y0+1)/h) < .34) return null;
  return ink;
}

function samplePairs(mask: Uint8Array, w: number, h: number) {
  const d = clamp(Math.round(Math.min(w,h) * .1), 3, 10);
  const pairs: Pair[] = [];
  const step = Math.max(1, Math.floor(Math.sqrt(w*h / 22000)));
  for (let y = 0; y < h; y += step) for (let x = 0; x < w; x += step) {
    if (!mask[y*w+x]) continue;
    for (const [xx,yy] of [[x+d,y],[x-d,y],[x,y+d],[x,y-d]]) {
      if (xx < 0 || yy < 0 || xx >= w || yy >= h || mask[yy*w+xx]) continue;
      pairs.push([x+.5,y+.5,xx+.5,yy+.5]);
    }
  }
  if (pairs.length <= 192) return pairs;
  return Array.from({length:192}, (_,i) => pairs[Math.floor(i*pairs.length/192)]);
}

function detect(g: Uint8Array, width: number, height: number, box: Box, polarity?: number): Mark | null {
  const {x,y,w,h} = box;
  const r = clamp(Math.round(Math.min(w,h)*.17), 3, 14);
  const small = Math.ceil(r*.5);
  const outer = bounds(box, width, height, Math.max(12, r*2));
  let mark: Mark | null = null, best = 0;
  for (const sign of polarity ? [polarity] : [1,-1]) {
    const inner = new Uint32Array(256), ring = new Uint32Array(256);
    const response = new Uint8Array(w*h);
    for (let row = Math.max(small,outer.y); row < Math.min(height-small,outer.y+outer.h); row++) {
      for (let col = Math.max(small,outer.x); col < Math.min(width-small,outer.x+outer.w); col++) {
        const i = row * width + col;
        const a = ridge(g,i,width,small,sign);
        const b = row >= r && row < height-r && col >= r && col < width-r ? ridge(g,i,width,r,sign) : 0;
        const contrast = Math.max(a,b);
        if (col >= x && row >= y && col < x+w && row < y+h) {
          inner[contrast]++;
          response[(row-y)*w+col-x] = contrast;
        } else ring[contrast]++;
      }
    }
    const bg = percentile(ring,.90);
    const threshold = Math.max(14,Math.round(bg*1.45),Math.round(percentile(inner,.98)*.34));
    let signal = 0, noise = 0;
    for (let i = threshold; i < 256; i++) {
      signal += inner[i] * i;
      noise += ring[i] * i;
    }
    const score = signal/(w*h) - 1.18*noise / Math.max(1,ring.reduce((a,b)=>a+b,0));
    if (score < .85 || score <= best) continue;
    const mask = components(response,w,h,threshold);
    if (!mask) continue;
    const pairs = samplePairs(mask,w,h);
    if (pairs.length < 16) continue;
    mark = { mask, box, pairs, sign };
    best = score;
  }
  return mark;
}

// Test a bounded neighbourhood and several isotropic sizes as well as the
// relative-coordinate box. Match stroke-to-gap differences rather than RGB.
// Strong natural edges have little support across the whole set of pairs.
function candidateSizes(mapped: Box, box: Box) {
  const sx = mapped.w / box.w, sy = mapped.h / box.h;
  const scales = [Math.min(sx,sy), Math.max(sx,sy), Math.sqrt(sx*sy), 1];
  return [[mapped.w,mapped.h], ...scales.flatMap(s =>
    [s,s*.94,s*1.06].map(t => [Math.round(box.w*t),Math.round(box.h*t)]))];
}

function align(g: Uint8Array, width: number, height: number, mapped: Box, ref: Mark): Mark | null {
  const { box, pairs, sign } = ref;
  const sizes = candidateSizes(mapped,box);
  const range = clamp(Math.round(Math.min(mapped.w,mapped.h)*.52), 10, 36);
  const cx = mapped.x + mapped.w/2, cy = mapped.y + mapped.h/2;
  const tried = new Set<string>();
  let match: Box | undefined, best = -Infinity, support = 0;
  for (const [w,h] of sizes) {
    if (w > width || h > height || w*h > 1_000_000 || w < 6 || h < 4 || tried.has(w+'x'+h)) continue;
    tried.add(w+'x'+h);
    const fg = new Int32Array(pairs.length), bg = new Int32Array(pairs.length);
    for (let i = 0; i < pairs.length; i++) {
      const [x,y,u,v] = pairs[i];
      fg[i] = Math.floor(x*w/box.w) + Math.floor(y*h/box.h)*width;
      bg[i] = Math.floor(u*w/box.w) + Math.floor(v*h/box.h)*width;
    }
    const left = Math.round(cx-w/2), top = Math.round(cy-h/2);
    let localBest = -Infinity, bx = left, by = top;
    function test(x: number, y: number) {
      if (x < 0 || y < 0 || x+w > width || y+h > height) return;
      const start = y*width+x;
      let sum = 0, hits = 0;
      for (let k = 0; k < fg.length; k++) {
        const d = (g[start+fg[k]] - g[start+bg[k]]) * sign;
        sum += clamp(d,-54,54);
        if (d >= 10) hits++;
      }
      const score = sum / fg.length;
      if (score > localBest) { localBest = score; bx = x; by = y; }
      if (score > best) { best = score; support = hits/fg.length; match = { x,y,w,h }; }
    }
    for (let j = -range; j <= range; j+=2) for (let i = -range; i <= range; i+=2) test(left+i,top+j);
    const x = bx, y = by;
    for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) test(x+i,y+j);
  }
  if (!match || best < 12 || support < .57) return null;
  const {w,h} = match;
  const mask = new Uint8Array(w*h);
  for (let j=0; j<h; j++) for (let i=0; i<w; i++) {
    mask[j*w+i] = ref.mask[Math.floor((j+.5)*box.h/h)*box.w+Math.floor((i+.5)*box.w/w)];
  }
  return { box: match, mask, pairs:samplePairs(mask,w,h), sign };
}

export function estimate(pixels: Pixels, box: Box, reference?: Mark, extra = 0): Detection | null {
  if (box.w * box.h > 1_000_000 || box.w < 6 || box.h < 4) return null;
  const g = luma(pixels);
  let mark = reference ? align(g,pixels.width,pixels.height,box,reference) : detect(g,pixels.width,pixels.height,box);
  if (!mark && !reference) {
    for (const polarity of [1,-1]) {
      mark = detect(luma(pixels,polarity),pixels.width,pixels.height,box,polarity);
      if (mark) break;
    }
  }
  if (!mark) return null;
  const { w,h } = mark.box;
  const pad = (reference ? 2 : 1) + extra;
  return { area: { box:mark.box, mask:expandMask(mark.mask,w,h,pad) }, mark };
}

const directions = [[1,0],[0,1],[1,1],[-1,1],[2,1],[2,-1],[1,2],[-1,2]];

// Look for a clean translation that explains the *visible* neighbourhood.
// Reject poor fits (including most natural textures) and never copy an ink pixel.
// A low residual is particularly useful for repeated patterns and straight edges.
function cleanOffset(pixels: Pixels, area: Strokes) {
  const { data, width, height } = pixels;
  const { box:{x,y,w,h}, mask } = area;
  const limit = Math.min(64,x,y,width-x-w,height-y-h);
  if (limit < 6) return 0;
  const stride = Math.max(1,Math.floor(Math.sqrt(w*h / 256)));
  const visible: number[] = [], covered: number[] = [];
  let low = 255, high = 0;
  // Stagger the grid. Uniform strides can miss periodic texture completely.
  for (let row=0; row<h; row+=stride) for (let col=0; col<w; col+=stride) {
    const j = Math.min(h-1, row + (col/stride) % stride);
    const i = Math.min(w-1, col + (row/stride) % stride);
    const p = (y+j)*width+x+i;
    if (mask[j*w+i]) { covered.push(p); continue; }
    visible.push(p);
    low = Math.min(low,data[p*4+1]); high = Math.max(high,data[p*4+1]);
  }
  if (high-low < 30 || visible.length < 32 || !covered.length) return 0;
  const marked = (p:number) => {
    const u = p%width-x, v = Math.floor(p/width)-y;
    return u>=0 && v>=0 && u<w && v<h && mask[v*w+u];
  };
  let best = 2, offset = 0;
  for (let v=-limit;v<=limit;v++) for (let u=-limit;u<=limit;u++) {
    const shift = v*width+u;
    if (u*u+v*v < 25) continue;
    let loss=0, n=0;
    for (let k=0;k<visible.length;k++) {
      const p = visible[k], q = p+shift;
      if (marked(q)) continue;
      const a = 4*p,b = 4*q;
      loss += Math.min(96, Math.abs(data[a]-data[b])+Math.abs(data[a+1]-data[b+1])+Math.abs(data[a+2]-data[b+2]));
      n++;
      if (loss > best*3*visible.length) break;
    }
    if (n < visible.length*.70 || loss >= best*3*n) continue;
    let invalid = 0;
    for (const p of covered) if (marked(p+shift)) invalid++;
    const cost = loss/(3*n) + invalid/covered.length*5 + .001*Math.hypot(u,v);
    if (cost < best) { best=cost; offset=shift; }
  }
  return offset;
}

// Interpolate across the narrowest compatible gap. All rays sample only the
// immutable input. A large colour jump is evidence against crossing an edge.
export function restore(pixels: Pixels, {box, mask}: Strokes): Uint8ClampedArray {
  const {data, width, height} = pixels;
  const {x,y,w,h} = box;
  const out = new Uint8ClampedArray(data);
  const offset = cleanOffset(pixels,{box,mask});
  const known = (u:number,v:number) => u < x || v < y || u >= x+w || v >= y+h || !mask[(v-y)*w+u-x];
  for (let row = y; row < y+h; row++) for (let col = x; col < x+w; col++) {
    if (known(col,row)) continue;
    if (offset) {
      const q = row * width + col + offset;
      if (known(q%width,Math.floor(q/width)) && data[4*q+3]===255) {
        const p = 4*(row*width+col);
        out[p]=data[4*q]; out[p+1]=data[4*q+1]; out[p+2]=data[4*q+2];
        continue;
      }
    }
    let red = 0, green = 0, blue = 0, total = 0;
    for (const [dx,dy] of directions) {
      let a = 1, b = 1;
      while (a <= 32 && !known(col-dx*a,row-dy*a)) a++;
      while (b <= 32 && !known(col+dx*b,row+dy*b)) b++;
      const u = col-dx*a, v = row-dy*a, s = col+dx*b, t = row+dy*b;
      if (a>32 || b>32 || u<0 || v<0 || s<0 || t<0 || u>=width || s>=width || v>=height || t>=height) continue;
      const i = (v*width+u)*4, j = (t*width+s)*4;
      if (data[i+3] < 128 || data[j+3] < 128) continue;
      const diff = Math.abs(data[i]-data[j]) + Math.abs(data[i+1]-data[j+1]) + Math.abs(data[i+2]-data[j+2]);
      const cost = 2 + (a+b)*Math.hypot(dx,dy) + diff*.27;
      const weight = 1 / (cost*cost*cost);
      const mix = weight/(a+b);
      red += mix*(data[i]*b+data[j]*a);
      green += mix*(data[i+1]*b+data[j+1]*a);
      blue += mix*(data[i+2]*b+data[j+2]*a);
      total += weight;
    }
    if (!total) throw Error('No clean neighbours');
    const p = 4*(row*width+col);
    out[p] = red/total;
    out[p+1] = green/total;
    out[p+2] = blue/total;
  }
  return out;
}

export function detectOnPhoto(source: PhotoSource, box: Box, reference?: Mark, extra = 0) {
  // Decode just the search area into JavaScript. A panoramic mismatch may
  // imply an enormous search window, in which case a manual check is safer.
  const { w,h } = sourceSize(source);
  if (box.w*box.h > 1_000_000 || Math.min(box.w,box.h) < 4) return null;
  const sizes = reference ? candidateSizes(box,reference.box) : [[box.w,box.h]];
  const padX = Math.ceil((Math.max(...sizes.map(s=>s[0]))-box.w)/2) + 40;
  const padY = Math.ceil((Math.max(...sizes.map(s=>s[1]))-box.h)/2) + 40;
  const x = Math.max(0,box.x-padX), y = Math.max(0,box.y-padY);
  const width = Math.min(w,box.x+box.w+padX)-x, height = Math.min(h,box.y+box.h+padY)-y;
  if (width*height > 4_000_000) return null;
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  try {
    const ctx = canvas.getContext('2d', {willReadFrequently:true});
    if (!ctx) throw Error('Canvas unavailable');
    ctx.drawImage(source,-x,-y);
    const detection = estimate(ctx.getImageData(0,0,width,height),{...box,x:box.x-x,y:box.y-y},reference,extra);
    if (!detection) return null;
    const local = detection.area.box;
    const located = {...local,x:local.x+x,y:local.y+y};
    return { area:{...detection.area,box:located}, mark:{...detection.mark,box:located} };
  } finally { canvas.width = 0; }
}

export function repairStrokes(source: PhotoSource, area: Strokes) {
  const canvas = imageToCanvas(source);
  const ctx = canvas.getContext('2d',{willReadFrequently:true});
  if (!ctx) throw Error('Canvas unavailable');
  const region = bounds(area.box, canvas.width, canvas.height, 68);
  const pixels = ctx.getImageData(region.x,region.y,region.w,region.h);
  const box = { ...area.box, x:area.box.x-region.x, y:area.box.y-region.y };
  pixels.data.set(restore(pixels,{ box, mask:area.mask }));
  ctx.putImageData(pixels,region.x,region.y);
  return canvas;
}
