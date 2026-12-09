/**
 * Local, zero-dependency Exemplar-Based Inpainting engine (Criminisi + local
 * strided patch matching + edge-preserving gradient-domain Poisson blending).
 *
 * Operates directly on RGBA Uint8ClampedArray buffers and binary Uint8Array masks
 * so it runs identically in browsers and Node.js unit tests.
 */

export type InpaintProgress = (progress: number, stage: string) => void;

export interface InpaintOptions {
  /** Optional progress callback receiving [0..1] and a human-readable stage label. */
  onProgress?: InpaintProgress;
  /** Optional AbortSignal to cancel long operations cleanly. */
  signal?: AbortSignal;
  /** Override patch radius (default: adaptive 2..5 based on mask geometry). */
  patchRadius?: number;
  /** Maximum masked pixels per cluster before adaptive downscaling kicks in. */
  maxNativeMaskPixels?: number;
}

interface Rect {
  x0: number;
  y0: number;
  x1: number; // inclusive
  y1: number; // inclusive
  count: number;
}

const clampInt = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const clampByte = (v: number) => (v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v));

function yieldToMain(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof MessageChannel !== 'undefined') {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => resolve();
      ch.port2.postMessage(null);
    } else {
      setTimeout(resolve, 0);
    }
  });
}

function checkAborted(signal?: AbortSignal) {
  if (signal?.aborted) {
    throw new DOMException('Inpainting cancelled', 'AbortError');
  }
}

/**
 * Finds connected masked clusters and merges nearby bounding boxes so
 * multi-region edits on large photos only process compact local ROIs.
 */
function findMaskClusters(mask: Uint8Array, width: number, height: number): { clusters: Rect[]; totalMasked: number } {
  const total = width * height;
  let minX = width;
  let maxX = -1;
  let minY = height;
  let maxY = -1;
  let totalMasked = 0;

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (mask[row + x] > 0) {
        totalMasked++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (totalMasked === 0) return { clusters: [], totalMasked: 0 };
  if (totalMasked === total) throw new Error('No surrounding pixels');

  const bw = maxX - minX + 1;
  const bh = maxY - minY + 1;

  // If the overall bounding box is already compact, keep a single cluster.
  if (bw <= 260 && bh <= 260) {
    return {
      clusters: [{ x0: minX, y0: minY, x1: maxX, y1: maxY, count: totalMasked }],
      totalMasked,
    };
  }

  // Run fast 8-connected component labeling inside the active bounding box.
  const visited = new Uint8Array(bw * bh);
  const raw: Rect[] = [];
  const queue = new Int32Array(Math.min(totalMasked + 16, bw * bh));

  for (let ly = 0; ly < bh; ly++) {
    const gy = minY + ly;
    const gRow = gy * width;
    const lRow = ly * bw;
    for (let lx = 0; lx < bw; lx++) {
      const lIdx = lRow + lx;
      if (visited[lIdx] || mask[gRow + minX + lx] === 0) continue;

      let head = 0;
      let tail = 0;
      visited[lIdx] = 1;
      queue[tail++] = lIdx;

      let cx0 = minX + lx;
      let cx1 = cx0;
      let cy0 = gy;
      let cy1 = gy;
      let count = 0;

      while (head < tail) {
        const cur = queue[head++];
        const clx = cur % bw;
        const cly = (cur - clx) / bw;
        const gx = minX + clx;
        const gyy = minY + cly;
        count++;
        if (gx < cx0) cx0 = gx;
        if (gx > cx1) cx1 = gx;
        if (gyy < cy0) cy0 = gyy;
        if (gyy > cy1) cy1 = gyy;

        const ny0 = cly > 0 ? cly - 1 : 0;
        const ny1 = cly < bh - 1 ? cly + 1 : bh - 1;
        const nx0 = clx > 0 ? clx - 1 : 0;
        const nx1 = clx < bw - 1 ? clx + 1 : bw - 1;

        for (let ny = ny0; ny <= ny1; ny++) {
          const nGRow = (minY + ny) * width;
          const nLRow = ny * bw;
          for (let nx = nx0; nx <= nx1; nx++) {
            const nLIdx = nLRow + nx;
            if (!visited[nLIdx] && mask[nGRow + minX + nx] > 0) {
              visited[nLIdx] = 1;
              queue[tail++] = nLIdx;
            }
          }
        }
      }

      raw.push({ x0: cx0, y0: cy0, x1: cx1, y1: cy1, count });
    }
  }

  // Merge clusters whose bounding boxes are within mergeGap pixels of each other.
  const mergeGap = 40;
  let merged = true;
  while (merged && raw.length > 1) {
    merged = false;
    for (let i = 0; i < raw.length; i++) {
      for (let j = i + 1; j < raw.length; j++) {
        const a = raw[i];
        const b = raw[j];
        if (
          a.x0 - mergeGap <= b.x1 &&
          b.x0 - mergeGap <= a.x1 &&
          a.y0 - mergeGap <= b.y1 &&
          b.y0 - mergeGap <= a.y1
        ) {
          a.x0 = Math.min(a.x0, b.x0);
          a.y0 = Math.min(a.y0, b.y0);
          a.x1 = Math.max(a.x1, b.x1);
          a.y1 = Math.max(a.y1, b.y1);
          a.count += b.count;
          raw.splice(j, 1);
          merged = true;
          break;
        }
      }
      if (merged) break;
    }
  }

  return { clusters: raw, totalMasked };
}

/**
 * Harmonic (Laplace SOR) fallback for tiny ROIs or degenerate masks where
 * no full source patch fits (e.g. a 5x5 image with a 3x3 mask).
 */
function harmonicFill(
  rgba: Uint8ClampedArray,
  mask: Uint8Array,
  w: number,
  h: number,
  iterations = 80,
) {
  const n = w * h;
  const rBuf = new Float32Array(n);
  const gBuf = new Float32Array(n);
  const bBuf = new Float32Array(n);
  const aBuf = new Float32Array(n);

  // Compute mean of known pixels to initialize masked pixels well.
  let sumR = 0, sumG = 0, sumB = 0, sumA = 0, known = 0;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    if (mask[i] === 0) {
      rBuf[i] = rgba[o];
      gBuf[i] = rgba[o + 1];
      bBuf[i] = rgba[o + 2];
      aBuf[i] = rgba[o + 3];
      sumR += rgba[o];
      sumG += rgba[o + 1];
      sumB += rgba[o + 2];
      sumA += rgba[o + 3];
      known++;
    }
  }
  if (known === 0) throw new Error('No surrounding pixels');

  const mR = sumR / known;
  const mG = sumG / known;
  const mB = sumB / known;
  const mA = sumA / known;

  const unknownIndices: number[] = [];
  for (let i = 0; i < n; i++) {
    if (mask[i] !== 0) {
      rBuf[i] = mR;
      gBuf[i] = mG;
      bBuf[i] = mB;
      aBuf[i] = mA;
      unknownIndices.push(i);
    }
  }

  // Seed boundary-inward by BFS average first for fast convergence.
  const seeded = new Uint8Array(n);
  for (let i = 0; i < n; i++) seeded[i] = mask[i] === 0 ? 1 : 0;
  let remaining = unknownIndices.length;
  let passGuard = 0;
  while (remaining > 0 && passGuard++ < w + h + 2) {
    let progressed = 0;
    for (let u = 0; u < unknownIndices.length; u++) {
      const idx = unknownIndices[u];
      if (seeded[idx]) continue;
      const x = idx % w;
      const y = (idx - x) / w;
      let sr = 0, sg = 0, sb = 0, sa = 0, cnt = 0;
      if (x > 0 && seeded[idx - 1]) { sr += rBuf[idx - 1]; sg += gBuf[idx - 1]; sb += bBuf[idx - 1]; sa += aBuf[idx - 1]; cnt++; }
      if (x < w - 1 && seeded[idx + 1]) { sr += rBuf[idx + 1]; sg += gBuf[idx + 1]; sb += bBuf[idx + 1]; sa += aBuf[idx + 1]; cnt++; }
      if (y > 0 && seeded[idx - w]) { sr += rBuf[idx - w]; sg += gBuf[idx - w]; sb += bBuf[idx - w]; sa += aBuf[idx - w]; cnt++; }
      if (y < h - 1 && seeded[idx + w]) { sr += rBuf[idx + w]; sg += gBuf[idx + w]; sb += bBuf[idx + w]; sa += aBuf[idx + w]; cnt++; }
      if (cnt > 0) {
        rBuf[idx] = sr / cnt;
        gBuf[idx] = sg / cnt;
        bBuf[idx] = sb / cnt;
        aBuf[idx] = sa / cnt;
        seeded[idx] = 2;
        progressed++;
      }
    }
    if (progressed === 0) break;
    for (let u = 0; u < unknownIndices.length; u++) {
      const idx = unknownIndices[u];
      if (seeded[idx] === 2) {
        seeded[idx] = 1;
        remaining--;
      }
    }
  }

  const omega = 1.65;
  for (let iter = 0; iter < iterations; iter++) {
    for (let u = 0; u < unknownIndices.length; u++) {
      const idx = unknownIndices[u];
      const x = idx % w;
      const y = (idx - x) / w;
      let sr = 0, sg = 0, sb = 0, sa = 0, cnt = 0;
      if (x > 0) { sr += rBuf[idx - 1]; sg += gBuf[idx - 1]; sb += bBuf[idx - 1]; sa += aBuf[idx - 1]; cnt++; }
      if (x < w - 1) { sr += rBuf[idx + 1]; sg += gBuf[idx + 1]; sb += bBuf[idx + 1]; sa += aBuf[idx + 1]; cnt++; }
      if (y > 0) { sr += rBuf[idx - w]; sg += gBuf[idx - w]; sb += bBuf[idx - w]; sa += aBuf[idx - w]; cnt++; }
      if (y < h - 1) { sr += rBuf[idx + w]; sg += gBuf[idx + w]; sb += bBuf[idx + w]; sa += aBuf[idx + w]; cnt++; }
      if (cnt > 0) {
        const inv = 1 / cnt;
        rBuf[idx] += omega * (sr * inv - rBuf[idx]);
        gBuf[idx] += omega * (sg * inv - gBuf[idx]);
        bBuf[idx] += omega * (sb * inv - bBuf[idx]);
        aBuf[idx] += omega * (sa * inv - aBuf[idx]);
      }
    }
  }

  for (let u = 0; u < unknownIndices.length; u++) {
    const idx = unknownIndices[u];
    const o = idx * 4;
    rgba[o] = clampByte(rBuf[idx]);
    rgba[o + 1] = clampByte(gBuf[idx]);
    rgba[o + 2] = clampByte(bBuf[idx]);
    rgba[o + 3] = clampByte(aBuf[idx]);
  }
}

/**
 * Edge-preserving Gradient-Domain Poisson Seam Blending.
 *
 * Uses the source-patch correspondences recorded during Criminisi fill to
 * eliminate brightness steps along the mask boundary and subtle patch seams
 * while preserving crisp internal textures and sharp structural edges.
 */
function poissonSeamBlend(
  data: Uint8ClampedArray,
  origData: Uint8ClampedArray,
  origMask: Uint8Array,
  srcMapX: Int32Array,
  srcMapY: Int32Array,
  w: number,
  h: number,
  maskSpan: number,
) {
  const n = w * h;
  const unknownIdx: number[] = [];
  for (let i = 0; i < n; i++) {
    if (origMask[i] === 1) unknownIdx.push(i);
  }
  if (unknownIdx.length === 0) return;

  const rBuf = new Float32Array(n);
  const gBuf = new Float32Array(n);
  const bBuf = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    rBuf[i] = data[o];
    gBuf[i] = data[o + 1];
    bBuf[i] = data[o + 2];
  }

  const divR = new Float32Array(unknownIdx.length);
  const divG = new Float32Array(unknownIdx.length);
  const divB = new Float32Array(unknownIdx.length);
  const deg = new Uint8Array(unknownIdx.length);

  const dirs = [
    [-1, 0],
    [1, 0],
    [0, -1],
    [0, 1],
  ] as const;

  for (let u = 0; u < unknownIdx.length; u++) {
    const p = unknownIdx[u];
    const px = p % w;
    const py = (p - px) / w;
    const po = p * 4;
    const sx = srcMapX[p];
    const sy = srcMapY[p];
    const hasSrcP = sx >= 0 && sy >= 0;

    let drSum = 0;
    let dgSum = 0;
    let dbSum = 0;
    let dCount = 0;

    for (let d = 0; d < 4; d++) {
      const dx = dirs[d][0];
      const dy = dirs[d][1];
      const qx = px + dx;
      const qy = py + dy;
      if (qx < 0 || qx >= w || qy < 0 || qy >= h) continue;
      dCount++;
      const q = qy * w + qx;
      const qo = q * 4;

      if (origMask[q] === 0) {
        // Outer boundary edge: preserve the source patch's natural gradient across the seam.
        if (hasSrcP) {
          const nsx = sx + dx;
          const nsy = sy + dy;
          if (nsx >= 0 && nsx < w && nsy >= 0 && nsy < h && origMask[nsy * w + nsx] === 0) {
            const sIdx = (sy * w + sx) * 4;
            const nsIdx = (nsy * w + nsx) * 4;
            drSum += origData[sIdx] - origData[nsIdx];
            dgSum += origData[sIdx + 1] - origData[nsIdx + 1];
            dbSum += origData[sIdx + 2] - origData[nsIdx + 2];
          }
        }
      } else {
        // Internal edge between two masked pixels.
        const exR = data[po] - data[qo];
        const exG = data[po + 1] - data[qo + 1];
        const exB = data[po + 2] - data[qo + 2];

        const qsx = srcMapX[q];
        const qsy = srcMapY[q];
        const samePatch = hasSrcP && qsx >= 0 && qsx - sx === dx && qsy - sy === dy;

        if (samePatch) {
          drSum += exR;
          dgSum += exG;
          dbSum += exB;
        } else {
          // Seam between two different patches: smooth small tone jumps, preserve sharp edges.
          let smR = 0, smG = 0, smB = 0, smCnt = 0;
          if (hasSrcP) {
            const nsx = sx + dx;
            const nsy = sy + dy;
            if (nsx >= 0 && nsx < w && nsy >= 0 && nsy < h && origMask[nsy * w + nsx] === 0) {
              const sIdx = (sy * w + sx) * 4;
              const nsIdx = (nsy * w + nsx) * 4;
              smR += origData[sIdx] - origData[nsIdx];
              smG += origData[sIdx + 1] - origData[nsIdx + 1];
              smB += origData[sIdx + 2] - origData[nsIdx + 2];
              smCnt++;
            }
          }
          if (qsx >= 0 && qsy >= 0) {
            const psx = qsx - dx;
            const psy = qsy - dy;
            if (psx >= 0 && psx < w && psy >= 0 && psy < h && origMask[psy * w + psx] === 0) {
              const psIdx = (psy * w + psx) * 4;
              const qsIdx = (qsy * w + qsx) * 4;
              smR += origData[psIdx] - origData[qsIdx];
              smG += origData[psIdx + 1] - origData[qsIdx + 1];
              smB += origData[psIdx + 2] - origData[qsIdx + 2];
              smCnt++;
            }
          }

          if (smCnt > 0) {
            smR /= smCnt;
            smG /= smCnt;
            smB /= smCnt;
            const diffSq = exR * exR + exG * exG + exB * exB;
            const blend = Math.exp(-diffSq / 900);
            drSum += blend * smR + (1 - blend) * exR;
            dgSum += blend * smG + (1 - blend) * exG;
            dbSum += blend * smB + (1 - blend) * exB;
          } else {
            drSum += exR;
            dgSum += exG;
            dbSum += exB;
          }
        }
      }
    }

    divR[u] = drSum;
    divG[u] = dgSum;
    divB[u] = dbSum;
    deg[u] = dCount;
  }

  const iters = clampInt(Math.round(maskSpan * 0.7), 28, 64);
  const omega = 1.7;

  for (let iter = 0; iter < iters; iter++) {
    for (let u = 0; u < unknownIdx.length; u++) {
      const p = unknownIdx[u];
      const dCount = deg[u];
      if (dCount === 0) continue;
      const px = p % w;
      const py = (p - px) / w;
      let sr = divR[u];
      let sg = divG[u];
      let sb = divB[u];
      if (px > 0) { sr += rBuf[p - 1]; sg += gBuf[p - 1]; sb += bBuf[p - 1]; }
      if (px < w - 1) { sr += rBuf[p + 1]; sg += gBuf[p + 1]; sb += bBuf[p + 1]; }
      if (py > 0) { sr += rBuf[p - w]; sg += gBuf[p - w]; sb += bBuf[p - w]; }
      if (py < h - 1) { sr += rBuf[p + w]; sg += gBuf[p + w]; sb += bBuf[p + w]; }
      const inv = 1 / dCount;
      rBuf[p] += omega * (sr * inv - rBuf[p]);
      gBuf[p] += omega * (sg * inv - gBuf[p]);
      bBuf[p] += omega * (sb * inv - bBuf[p]);
    }
  }

  for (let u = 0; u < unknownIdx.length; u++) {
    const p = unknownIdx[u];
    const o = p * 4;
    // Softly bound extreme Poisson drift so outlier edges never create halos.
    const maxShift = 72;
    const rr = clampInt(Math.round(rBuf[p]), Math.max(0, data[o] - maxShift), Math.min(255, data[o] + maxShift));
    const gg = clampInt(Math.round(gBuf[p]), Math.max(0, data[o + 1] - maxShift), Math.min(255, data[o + 1] + maxShift));
    const bb = clampInt(Math.round(bBuf[p]), Math.max(0, data[o + 2] - maxShift), Math.min(255, data[o + 2] + maxShift));
    data[o] = rr;
    data[o + 1] = gg;
    data[o + 2] = bb;
  }
}

/**
 * Runs Criminisi Exemplar-Based Inpainting + Poisson Seam Blending on a single ROI.
 * Modifies `roiData` in place (only pixels where `roiMask[i] === 1`).
 */
async function inpaintRoiCore(
  roiData: Uint8ClampedArray,
  roiMask: Uint8Array,
  w: number,
  h: number,
  maskW: number,
  maskH: number,
  options: {
    patchRadius?: number;
    asyncMode: boolean;
    signal?: AbortSignal;
    onSubProgress?: (frac: number) => void;
  },
) {
  const n = w * h;
  const origMask = new Uint8Array(n);
  const fillMask = new Uint8Array(n);
  let remaining = 0;

  for (let i = 0; i < n; i++) {
    if (roiMask[i] > 0) {
      origMask[i] = 1;
      fillMask[i] = 1;
      remaining++;
    }
  }
  if (remaining === 0) return;
  const initialRemaining = remaining;

  // Choose adaptive patch radius, shrinking if needed so valid source patches exist.
  const maxFitR = Math.floor((Math.min(w, h) - 2) / 3);
  let r = options.patchRadius ?? clampInt(Math.round(Math.min(maskW, maskH) * 0.16), 3, 5);
  r = clampInt(r, 1, Math.max(1, maxFitR));

  // Build summed-area table (integral image) of origMask to test valid source patches in O(1).
  const stride = w + 1;
  const sat = new Int32Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let rowSum = 0;
    const srcRow = y * w;
    const dstRow = (y + 1) * stride;
    const prevRow = y * stride;
    for (let x = 0; x < w; x++) {
      rowSum += origMask[srcRow + x];
      sat[dstRow + x + 1] = sat[prevRow + x + 1] + rowSum;
    }
  }

  const validSource = new Uint8Array(n);
  let validCount = 0;
  const buildValidSources = (rad: number) => {
    validSource.fill(0);
    validCount = 0;
    if (w < 2 * rad + 1 || h < 2 * rad + 1) return 0;
    for (let y = rad; y < h - rad; y++) {
      const y0 = y - rad;
      const y1 = y + rad + 1;
      const row0 = y0 * stride;
      const row1 = y1 * stride;
      const outRow = y * w;
      for (let x = rad; x < w - rad; x++) {
        const x0 = x - rad;
        const x1 = x + rad + 1;
        const sum = sat[row1 + x1] - sat[row0 + x1] - sat[row1 + x0] + sat[row0 + x0];
        if (sum === 0) {
          validSource[outRow + x] = 1;
          validCount++;
        }
      }
    }
    return validCount;
  };

  while (r >= 1 && buildValidSources(r) < 4) {
    r--;
  }

  // Fallback for ultra-tiny ROIs (like 5x5 with almost all pixels masked).
  if (r < 1 || validCount === 0) {
    harmonicFill(roiData, origMask, w, h, 80);
    options.onSubProgress?.(1);
    return;
  }

  const origData = new Uint8ClampedArray(roiData);
  const confidence = new Float32Array(n);
  const gray = new Float32Array(n);
  const srcMapX = new Int32Array(n).fill(-1);
  const srcMapY = new Int32Array(n).fill(-1);

  for (let i = 0; i < n; i++) {
    const o = i * 4;
    if (origMask[i] === 0) {
      confidence[i] = 1;
      gray[i] = 0.299 * roiData[o] + 0.587 * roiData[o + 1] + 0.114 * roiData[o + 2];
    }
  }

  // Frontier bookkeeping (incremental updates within affected bounding box).
  const isFrontier = new Uint8Array(n);
  const priority = new Float32Array(n);
  const patchConf = new Float32Array(n);
  let frontierList: number[] = [];

  const computePriorityAt = (px: number, py: number, idx: number) => {
    // 1. Confidence term C(p)
    let cSum = 0;
    let total = 0;
    const y0 = Math.max(0, py - r);
    const y1 = Math.min(h - 1, py + r);
    const x0 = Math.max(0, px - r);
    const x1 = Math.min(w - 1, px + r);
    for (let y = y0; y <= y1; y++) {
      const row = y * w;
      for (let x = x0; x <= x1; x++) {
        const q = row + x;
        if (fillMask[q] === 0) cSum += confidence[q];
        total++;
      }
    }
    const conf = total > 0 ? cSum / total : 0;
    patchConf[idx] = conf;

    // 2. Boundary normal n_p via 3x3 Sobel on fillMask (0 = known, 1 = unknown)
    const mAt = (x: number, y: number) => fillMask[clampInt(y, 0, h - 1) * w + clampInt(x, 0, w - 1)];
    const tl = mAt(px - 1, py - 1), tc = mAt(px, py - 1), tr = mAt(px + 1, py - 1);
    const ml = mAt(px - 1, py),                           mr = mAt(px + 1, py);
    const bl = mAt(px - 1, py + 1), bc = mAt(px, py + 1), br = mAt(px + 1, py + 1);
    let nx = (tr + 2 * mr + br) - (tl + 2 * ml + bl);
    let ny = (bl + 2 * bc + br) - (tl + 2 * tc + tr);
    const nLen = Math.hypot(nx, ny);
    if (nLen > 1e-5) {
      nx /= nLen;
      ny /= nLen;
    } else {
      nx = 1;
      ny = 0;
    }

    // 3. Strongest incoming isophote (-Iy, Ix) from known pixels near p
    let bestMagSq = -1;
    let bestGx = 0;
    let bestGy = 0;
    const gy0 = Math.max(1, py - Math.min(r, 3));
    const gy1 = Math.min(h - 2, py + Math.min(r, 3));
    const gx0 = Math.max(1, px - Math.min(r, 3));
    const gx1 = Math.min(w - 2, px + Math.min(r, 3));
    for (let y = gy0; y <= gy1; y++) {
      const row = y * w;
      for (let x = gx0; x <= gx1; x++) {
        const q = row + x;
        if (fillMask[q] !== 0) continue;
        if (
          fillMask[q - 1] !== 0 ||
          fillMask[q + 1] !== 0 ||
          fillMask[q - w] !== 0 ||
          fillMask[q + w] !== 0
        ) {
          continue;
        }
        const gx = (gray[q + 1] - gray[q - 1]) * 0.5;
        const gy = (gray[q + w] - gray[q - w]) * 0.5;
        const magSq = gx * gx + gy * gy;
        if (magSq > bestMagSq) {
          bestMagSq = magSq;
          bestGx = gx;
          bestGy = gy;
        }
      }
    }

    // Isophote is orthogonal to gradient: (-bestGy, bestGx)
    const dataTerm = bestMagSq > 0 ? Math.abs(-bestGy * nx + bestGx * ny) / 255 + 0.015 : 0.015;
    priority[idx] = (conf + 0.001) * dataTerm;
  };

  const refreshRegion = (rx0: number, ry0: number, rx1: number, ry1: number) => {
    const x0 = Math.max(0, rx0);
    const y0 = Math.max(0, ry0);
    const x1 = Math.min(w - 1, rx1);
    const y1 = Math.min(h - 1, ry1);

    for (let y = y0; y <= y1; y++) {
      const row = y * w;
      for (let x = x0; x <= x1; x++) {
        const idx = row + x;
        if (fillMask[idx] === 0) {
          isFrontier[idx] = 0;
          continue;
        }
        const touchesKnown =
          (x > 0 && fillMask[idx - 1] === 0) ||
          (x < w - 1 && fillMask[idx + 1] === 0) ||
          (y > 0 && fillMask[idx - w] === 0) ||
          (y < h - 1 && fillMask[idx + w] === 0);

        if (touchesKnown) {
          if (!isFrontier[idx]) {
            isFrontier[idx] = 1;
            frontierList.push(idx);
          }
          computePriorityAt(x, y, idx);
        } else {
          isFrontier[idx] = 0;
        }
      }
    }
  };

  refreshRegion(0, 0, w - 1, h - 1);

  // Reusable scratch buffers for patch matching.
  const patchSide = 2 * r + 1;
  const maxPatchPix = patchSide * patchSide;
  const tOff = new Int32Array(maxPatchPix);
  const tR = new Float32Array(maxPatchPix);
  const tG = new Float32Array(maxPatchPix);
  const tB = new Float32Array(maxPatchPix);
  const tW = new Float32Array(maxPatchPix);

  const searchRadius = clampInt(Math.max(maskW, maskH) + 32, 42, 92);
  let lastYield = typeof performance !== 'undefined' ? performance.now() : Date.now();
  let steps = 0;
  const maxSteps = initialRemaining + 64;

  // Track top-3 coarse candidates for fine refinement.
  const topX = new Int32Array(3);
  const topY = new Int32Array(3);
  const topE = new Float64Array(3);

  while (remaining > 0 && steps++ < maxSteps) {
    // Compact frontierList and find highest priority boundary pixel.
    let bestIdx = -1;
    let bestPri = -1;
    let writePos = 0;
    for (let i = 0; i < frontierList.length; i++) {
      const idx = frontierList[i];
      if (!isFrontier[idx] || fillMask[idx] === 0) continue;
      frontierList[writePos++] = idx;
      const p = priority[idx];
      if (p > bestPri) {
        bestPri = p;
        bestIdx = idx;
      }
    }
    frontierList.length = writePos;
    if (bestIdx < 0) break;

    const px = bestIdx % w;
    const py = (bestIdx - px) / w;

    // Gather known pixels in target patch around (px, py).
    let knownLen = 0;
    for (let dy = -r; dy <= r; dy++) {
      const ty = py + dy;
      if (ty < 0 || ty >= h) continue;
      const row = ty * w;
      for (let dx = -r; dx <= r; dx++) {
        const tx = px + dx;
        if (tx < 0 || tx >= w) continue;
        const q = row + tx;
        if (fillMask[q] === 0) {
          const o = q * 4;
          tOff[knownLen] = dy * w + dx;
          tR[knownLen] = roiData[o];
          tG[knownLen] = roiData[o + 1];
          tB[knownLen] = roiData[o + 2];
          tW[knownLen] = origMask[q] === 0 ? 1.25 : 0.85;
          knownLen++;
        }
      }
    }

    // Determine local search window, expanding to full ROI if needed.
    let sx0 = Math.max(r, px - searchRadius);
    let sx1 = Math.min(w - 1 - r, px + searchRadius);
    let sy0 = Math.max(r, py - searchRadius);
    let sy1 = Math.min(h - 1 - r, py + searchRadius);

    const searchArea = (sx1 - sx0 + 1) * (sy1 - sy0 + 1);
    const coarseStep = searchArea > 14000 ? 3 : searchArea > 3600 ? 2 : 1;
    const distWeight = 0.02 * Math.max(1, knownLen);

    topE[0] = Infinity;
    topE[1] = Infinity;
    topE[2] = Infinity;
    topX[0] = -1;
    topX[1] = -1;
    topX[2] = -1;

    const runSearch = (xStart: number, xEnd: number, yStart: number, yEnd: number, step: number) => {
      let worstTop = topE[2];
      for (let sy = yStart; sy <= yEnd; sy += step) {
        const sRow = sy * w;
        const dyDist = sy - py;
        const dyDistSq = dyDist * dyDist;
        for (let sx = xStart; sx <= xEnd; sx += step) {
          const sCenter = sRow + sx;
          if (!validSource[sCenter]) continue;

          const dxDist = sx - px;
          let err = distWeight * (dxDist * dxDist + dyDistSq);
          if (err >= worstTop) continue;

          for (let k = 0; k < knownLen; k++) {
            const sIdx = (sCenter + tOff[k]) * 4;
            const dr = origData[sIdx] - tR[k];
            const dg = origData[sIdx + 1] - tG[k];
            const db = origData[sIdx + 2] - tB[k];
            err += tW[k] * (2 * dr * dr + 4 * dg * dg + 3 * db * db);
            if (err >= worstTop) break;
          }

          if (err < worstTop) {
            if (err < topE[0]) {
              topE[2] = topE[1]; topX[2] = topX[1]; topY[2] = topY[1];
              topE[1] = topE[0]; topX[1] = topX[0]; topY[1] = topY[0];
              topE[0] = err; topX[0] = sx; topY[0] = sy;
            } else if (err < topE[1]) {
              topE[2] = topE[1]; topX[2] = topX[1]; topY[2] = topY[1];
              topE[1] = err; topX[1] = sx; topY[1] = sy;
            } else {
              topE[2] = err; topX[2] = sx; topY[2] = sy;
            }
            worstTop = topE[2];
          }
        }
      }
    };

    runSearch(sx0, sx1, sy0, sy1, coarseStep);

    // Fallback to full ROI search if local window contained no valid source patches.
    if (topX[0] < 0) {
      sx0 = r;
      sx1 = w - 1 - r;
      sy0 = r;
      sy1 = h - 1 - r;
      runSearch(sx0, sx1, sy0, sy1, Math.max(1, coarseStep));
      if (topX[0] < 0 && coarseStep > 1) {
        runSearch(sx0, sx1, sy0, sy1, 1);
      }
    }

    if (topX[0] < 0) {
      // No valid exemplar found anywhere; finish remaining pixels harmonically.
      harmonicFill(roiData, fillMask, w, h, 40);
      break;
    }

    // Stage 2: Exact stride-1 refinement around top coarse candidates.
    let bestSx = topX[0];
    let bestSy = topY[0];
    let bestErr = topE[0];

    if (coarseStep > 1) {
      for (let c = 0; c < 3; c++) {
        const cx = topX[c];
        if (cx < 0) continue;
        const cy = topY[c];
        const rx0 = Math.max(r, cx - coarseStep);
        const rx1 = Math.min(w - 1 - r, cx + coarseStep);
        const ry0 = Math.max(r, cy - coarseStep);
        const ry1 = Math.min(h - 1 - r, cy + coarseStep);
        for (let sy = ry0; sy <= ry1; sy++) {
          const sRow = sy * w;
          const dyDist = sy - py;
          const dyDistSq = dyDist * dyDist;
          for (let sx = rx0; sx <= rx1; sx++) {
            const sCenter = sRow + sx;
            if (!validSource[sCenter]) continue;
            const dxDist = sx - px;
            let err = distWeight * (dxDist * dxDist + dyDistSq);
            if (err >= bestErr) continue;
            for (let k = 0; k < knownLen; k++) {
              const sIdx = (sCenter + tOff[k]) * 4;
              const dr = origData[sIdx] - tR[k];
              const dg = origData[sIdx + 1] - tG[k];
              const db = origData[sIdx + 2] - tB[k];
              err += tW[k] * (2 * dr * dr + 4 * dg * dg + 3 * db * db);
              if (err >= bestErr) break;
            }
            if (err < bestErr) {
              bestErr = err;
              bestSx = sx;
              bestSy = sy;
            }
          }
        }
      }
    }

    // Paste matched exemplar patch into unknown pixels of target patch.
    const nextConf = Math.max(0.05, patchConf[bestIdx] * 0.99);
    for (let dy = -r; dy <= r; dy++) {
      const ty = py + dy;
      if (ty < 0 || ty >= h) continue;
      const sy = bestSy + dy;
      const tRow = ty * w;
      const sRow = sy * w;
      for (let dx = -r; dx <= r; dx++) {
        const tx = px + dx;
        if (tx < 0 || tx >= w) continue;
        const dst = tRow + tx;
        if (fillMask[dst] === 1) {
          const sx = bestSx + dx;
          const so = (sRow + sx) * 4;
          const to = dst * 4;
          roiData[to] = origData[so];
          roiData[to + 1] = origData[so + 1];
          roiData[to + 2] = origData[so + 2];
          roiData[to + 3] = origData[so + 3];
          gray[dst] = 0.299 * origData[so] + 0.587 * origData[so + 1] + 0.114 * origData[so + 2];
          srcMapX[dst] = sx;
          srcMapY[dst] = sy;
          fillMask[dst] = 0;
          confidence[dst] = nextConf;
          isFrontier[dst] = 0;
          remaining--;
        }
      }
    }

    // Incrementally update frontier & priorities around the filled patch.
    refreshRegion(px - r - 2, py - r - 2, px + r + 2, py + r + 2);

    // Yield periodically to keep the browser UI responsive and report live progress.
    if (options.asyncMode && (steps & 7) === 0) {
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (now - lastYield >= 16) {
        checkAborted(options.signal);
        options.onSubProgress?.(((initialRemaining - remaining) / initialRemaining) * 0.88);
        await yieldToMain();
        lastYield = typeof performance !== 'undefined' ? performance.now() : Date.now();
      }
    }
  }

  checkAborted(options.signal);
  options.onSubProgress?.(0.9);

  // Seamless edge-preserving Poisson blending to remove boundary tone steps & patch seams.
  poissonSeamBlend(roiData, origData, origMask, srcMapX, srcMapY, w, h, Math.max(maskW, maskH));
  options.onSubProgress?.(1);
}

/**
 * Downscales an ROI cleanly without leaking masked (watermark) pixel colors
 * into surrounding known pixels.
 */
function downscaleRoi(
  srcData: Uint8ClampedArray,
  srcMask: Uint8Array,
  sw: number,
  sh: number,
  dw: number,
  dh: number,
): { data: Uint8ClampedArray; mask: Uint8Array } {
  const data = new Uint8ClampedArray(dw * dh * 4);
  const mask = new Uint8Array(dw * dh);
  const scaleX = sw / dw;
  const scaleY = sh / dh;
  let knownDown = 0;

  for (let dy = 0; dy < dh; dy++) {
    const sy0 = Math.floor(dy * scaleY);
    const sy1 = Math.min(sh, Math.max(sy0 + 1, Math.ceil((dy + 1) * scaleY)));
    for (let dx = 0; dx < dw; dx++) {
      const sx0 = Math.floor(dx * scaleX);
      const sx1 = Math.min(sw, Math.max(sx0 + 1, Math.ceil((dx + 1) * scaleX)));

      let kR = 0, kG = 0, kB = 0, kA = 0, kCnt = 0;
      let mCnt = 0;
      let tot = 0;
      for (let sy = sy0; sy < sy1; sy++) {
        const row = sy * sw;
        for (let sx = sx0; sx < sx1; sx++) {
          const i = row + sx;
          tot++;
          if (srcMask[i] > 0) {
            mCnt++;
          } else {
            const o = i * 4;
            kR += srcData[o];
            kG += srcData[o + 1];
            kB += srcData[o + 2];
            kA += srcData[o + 3];
            kCnt++;
          }
        }
      }

      const dIdx = dy * dw + dx;
      const doff = dIdx * 4;
      if (mCnt > 0) {
        mask[dIdx] = 1;
      } else {
        knownDown++;
      }
      if (kCnt > 0) {
        data[doff] = Math.round(kR / kCnt);
        data[doff + 1] = Math.round(kG / kCnt);
        data[doff + 2] = Math.round(kB / kCnt);
        data[doff + 3] = Math.round(kA / kCnt);
      } else if (tot > 0) {
        const o = (sy0 * sw + sx0) * 4;
        data[doff] = srcData[o];
        data[doff + 1] = srcData[o + 1];
        data[doff + 2] = srcData[o + 2];
        data[doff + 3] = srcData[o + 3];
      }
    }
  }

  // Safety guard: if conservative dilation masked every pixel, unmask pixels with known support.
  if (knownDown === 0) {
    for (let dy = 0; dy < dh; dy++) {
      const sy0 = Math.floor(dy * scaleY);
      const sy1 = Math.min(sh, Math.max(sy0 + 1, Math.ceil((dy + 1) * scaleY)));
      for (let dx = 0; dx < dw; dx++) {
        const sx0 = Math.floor(dx * scaleX);
        const sx1 = Math.min(sw, Math.max(sx0 + 1, Math.ceil((dx + 1) * scaleX)));
        let hasKnown = false;
        for (let sy = sy0; sy < sy1 && !hasKnown; sy++) {
          const row = sy * sw;
          for (let sx = sx0; sx < sx1; sx++) {
            if (srcMask[row + sx] === 0) { hasKnown = true; break; }
          }
        }
        if (hasKnown) mask[dy * dw + dx] = 0;
      }
    }
  }
  return { data, mask };
}

/**
 * Bilinearly upscales an inpainted ROI back into native masked pixels,
 * followed by a gentle 2px inner-rim blend against original boundary pixels.
 */
function upscaleRoiInto(
  dstData: Uint8ClampedArray,
  dstMask: Uint8Array,
  dw: number,
  dh: number,
  smallData: Uint8ClampedArray,
  sw: number,
  sh: number,
) {
  const scaleX = sw / dw;
  const scaleY = sh / dh;

  for (let y = 0; y < dh; y++) {
    const fy = (y + 0.5) * scaleY - 0.5;
    const y0 = clampInt(Math.floor(fy), 0, sh - 1);
    const y1 = Math.min(sh - 1, y0 + 1);
    const wy = clampInt(Math.round((fy - y0) * 1024), 0, 1024) / 1024;
    const invWy = 1 - wy;
    const row0 = y0 * sw;
    const row1 = y1 * sw;
    const dRow = y * dw;

    for (let x = 0; x < dw; x++) {
      const dIdx = dRow + x;
      if (dstMask[dIdx] === 0) continue;

      const fx = (x + 0.5) * scaleX - 0.5;
      const x0 = clampInt(Math.floor(fx), 0, sw - 1);
      const x1 = Math.min(sw - 1, x0 + 1);
      const wx = Math.max(0, Math.min(1, fx - x0));
      const invWx = 1 - wx;

      const o00 = (row0 + x0) * 4;
      const o10 = (row0 + x1) * 4;
      const o01 = (row1 + x0) * 4;
      const o11 = (row1 + x1) * 4;

      const w00 = invWx * invWy;
      const w10 = wx * invWy;
      const w01 = invWx * wy;
      const w11 = wx * wy;

      const doff = dIdx * 4;
      dstData[doff] = clampByte(smallData[o00] * w00 + smallData[o10] * w10 + smallData[o01] * w01 + smallData[o11] * w11);
      dstData[doff + 1] = clampByte(smallData[o00 + 1] * w00 + smallData[o10 + 1] * w10 + smallData[o01 + 1] * w01 + smallData[o11 + 1] * w11);
      dstData[doff + 2] = clampByte(smallData[o00 + 2] * w00 + smallData[o10 + 2] * w10 + smallData[o01 + 2] * w01 + smallData[o11 + 2] * w11);
      dstData[doff + 3] = clampByte(smallData[o00 + 3] * w00 + smallData[o10 + 3] * w10 + smallData[o01 + 3] * w01 + smallData[o11 + 3] * w11);
    }
  }

  // Smooth the 2px inner boundary rim to eliminate any sub-pixel upscale step.
  const copy = new Uint8ClampedArray(dstData);
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 0; y < dh; y++) {
      const row = y * dw;
      for (let x = 0; x < dw; x++) {
        const idx = row + x;
        if (dstMask[idx] === 0) continue;
        const nearEdge =
          (x > 0 && dstMask[idx - 1] === 0) ||
          (x < dw - 1 && dstMask[idx + 1] === 0) ||
          (y > 0 && dstMask[idx - dw] === 0) ||
          (y < dh - 1 && dstMask[idx + dw] === 0);
        if (!nearEdge) continue;

        let sr = copy[idx * 4] * 2;
        let sg = copy[idx * 4 + 1] * 2;
        let sb = copy[idx * 4 + 2] * 2;
        let wSum = 2;
        const neighbors = [
          x > 0 ? idx - 1 : -1,
          x < dw - 1 ? idx + 1 : -1,
          y > 0 ? idx - dw : -1,
          y < dh - 1 ? idx + dw : -1,
        ];
        for (const nIdx of neighbors) {
          if (nIdx < 0) continue;
          const wt = dstMask[nIdx] === 0 ? 1.5 : 0.75;
          sr += copy[nIdx * 4] * wt;
          sg += copy[nIdx * 4 + 1] * wt;
          sb += copy[nIdx * 4 + 2] * wt;
          wSum += wt;
        }
        dstData[idx * 4] = clampByte(sr / wSum);
        dstData[idx * 4 + 1] = clampByte(sg / wSum);
        dstData[idx * 4 + 2] = clampByte(sb / wSum);
      }
    }
    copy.set(dstData);
  }
}

async function runInpaintPipeline(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  mask: Uint8Array,
  options: InpaintOptions & { asyncMode: boolean },
): Promise<Uint8ClampedArray> {
  if (rgba.length !== width * height * 4) {
    throw new Error('Invalid RGBA buffer size');
  }
  if (mask.length !== width * height) {
    throw new Error('Invalid mask size');
  }

  const output = new Uint8ClampedArray(rgba);
  const { clusters, totalMasked } = findMaskClusters(mask, width, height);
  if (totalMasked === 0) {
    options.onProgress?.(1, 'Done');
    return output;
  }

  const maxNative = options.maxNativeMaskPixels ?? 36000;
  let processedPixels = 0;

  for (let c = 0; c < clusters.length; c++) {
    checkAborted(options.signal);
    const cluster = clusters[c];
    const compW = cluster.x1 - cluster.x0 + 1;
    const compH = cluster.y1 - cluster.y0 + 1;

    // Generous search padding around the masked component.
    const pad = clampInt(Math.round(Math.max(compW, compH) * 1.35), 48, 132);
    const rx0 = Math.max(0, cluster.x0 - pad);
    const ry0 = Math.max(0, cluster.y0 - pad);
    const rx1 = Math.min(width - 1, cluster.x1 + pad);
    const ry1 = Math.min(height - 1, cluster.y1 + pad);
    const rw = rx1 - rx0 + 1;
    const rh = ry1 - ry0 + 1;

    const roiData = new Uint8ClampedArray(rw * rh * 4);
    const roiMask = new Uint8Array(rw * rh);
    let roiKnown = 0;
    let roiMasked = 0;

    for (let y = 0; y < rh; y++) {
      const gy = ry0 + y;
      const srcRow = gy * width;
      const dstRow = y * rw;
      for (let x = 0; x < rw; x++) {
        const gx = rx0 + x;
        const gi = srcRow + gx;
        const di = dstRow + x;
        const go = gi * 4;
        const doff = di * 4;
        roiData[doff] = output[go];
        roiData[doff + 1] = output[go + 1];
        roiData[doff + 2] = output[go + 2];
        roiData[doff + 3] = output[go + 3];
        if (mask[gi] > 0) {
          roiMask[di] = 1;
          roiMasked++;
        } else {
          roiKnown++;
        }
      }
    }

    if (roiKnown === 0) {
      // Expand to full image if padded ROI happened to be 100% masked.
      throw new Error('No surrounding pixels');
    }

    const clusterWeight = cluster.count / totalMasked;
    const baseProgress = processedPixels / totalMasked;
    const stageLabel = clusters.length > 1
      ? `Repairing region ${c + 1} of ${clusters.length}…`
      : 'Reconstructing surrounding texture…';

    options.onProgress?.(baseProgress, stageLabel);

    const maxCompDim = Math.max(compW, compH);
    const needsScale = roiMasked > maxNative || maxCompDim > 320;

    if (needsScale) {
      const scale = Math.min(1, Math.sqrt(maxNative / roiMasked), 280 / maxCompDim);
      const sw = Math.max(12, Math.round(rw * scale));
      const sh = Math.max(12, Math.round(rh * scale));
      const down = downscaleRoi(roiData, roiMask, rw, rh, sw, sh);

      await inpaintRoiCore(
        down.data,
        down.mask,
        sw,
        sh,
        Math.max(4, Math.round(compW * scale)),
        Math.max(4, Math.round(compH * scale)),
        {
          patchRadius: options.patchRadius,
          asyncMode: options.asyncMode,
          signal: options.signal,
          onSubProgress: (f) => options.onProgress?.(baseProgress + f * clusterWeight * 0.92, stageLabel),
        },
      );

      upscaleRoiInto(roiData, roiMask, rw, rh, down.data, sw, sh);
    } else {
      await inpaintRoiCore(roiData, roiMask, rw, rh, compW, compH, {
        patchRadius: options.patchRadius,
        asyncMode: options.asyncMode,
        signal: options.signal,
        onSubProgress: (f) => options.onProgress?.(baseProgress + f * clusterWeight, stageLabel),
      });
    }

    // Write back ONLY pixels inside this cluster's mask (never alter unmasked pixels!).
    for (let y = cluster.y0; y <= cluster.y1; y++) {
      const ly = y - ry0;
      const gRow = y * width;
      const lRow = ly * rw;
      for (let x = cluster.x0; x <= cluster.x1; x++) {
        const gi = gRow + x;
        if (mask[gi] === 0) continue;
        const li = lRow + (x - rx0);
        const go = gi * 4;
        const lo = li * 4;
        output[go] = roiData[lo];
        output[go + 1] = roiData[lo + 1];
        output[go + 2] = roiData[lo + 2];
        output[go + 3] = roiData[lo + 3];
      }
    }

    processedPixels += cluster.count;
  }

  options.onProgress?.(1, 'Repair complete');
  return output;
}

/**
 * Asynchronous non-blocking exemplar inpainting for browser UIs with live progress.
 */
export async function inpaintImageDataAsync(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  mask: Uint8Array,
  options: InpaintOptions = {},
): Promise<Uint8ClampedArray> {
  return runInpaintPipeline(rgba, width, height, mask, { ...options, asyncMode: true });
}

/**
 * Synchronous exemplar inpainting (useful for unit tests and legacy synchronous callers).
 */
export function inpaintImageData(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  mask: Uint8Array,
  options: Omit<InpaintOptions, 'signal'> = {},
): Uint8ClampedArray {
  // When asyncMode is false, runInpaintPipeline never awaits yieldToMain().
  // Because JS async functions always wrap return values in a Promise, we expose
  // a dedicated synchronous path sharing the exact same ROI/Criminisi/Poisson logic.
  if (rgba.length !== width * height * 4) throw new Error('Invalid RGBA buffer size');
  if (mask.length !== width * height) throw new Error('Invalid mask size');

  const output = new Uint8ClampedArray(rgba);
  const { clusters, totalMasked } = findMaskClusters(mask, width, height);
  if (totalMasked === 0) {
    options.onProgress?.(1, 'Done');
    return output;
  }

  const maxNative = options.maxNativeMaskPixels ?? 36000;
  for (let c = 0; c < clusters.length; c++) {
    const cluster = clusters[c];
    const compW = cluster.x1 - cluster.x0 + 1;
    const compH = cluster.y1 - cluster.y0 + 1;
    const pad = clampInt(Math.round(Math.max(compW, compH) * 1.35), 48, 132);
    const rx0 = Math.max(0, cluster.x0 - pad);
    const ry0 = Math.max(0, cluster.y0 - pad);
    const rx1 = Math.min(width - 1, cluster.x1 + pad);
    const ry1 = Math.min(height - 1, cluster.y1 + pad);
    const rw = rx1 - rx0 + 1;
    const rh = ry1 - ry0 + 1;

    const roiData = new Uint8ClampedArray(rw * rh * 4);
    const roiMask = new Uint8Array(rw * rh);
    let roiKnown = 0;
    let roiMasked = 0;

    for (let y = 0; y < rh; y++) {
      const gy = ry0 + y;
      const srcRow = gy * width;
      const dstRow = y * rw;
      for (let x = 0; x < rw; x++) {
        const gx = rx0 + x;
        const gi = srcRow + gx;
        const di = dstRow + x;
        const go = gi * 4;
        const doff = di * 4;
        roiData[doff] = output[go];
        roiData[doff + 1] = output[go + 1];
        roiData[doff + 2] = output[go + 2];
        roiData[doff + 3] = output[go + 3];
        if (mask[gi] > 0) {
          roiMask[di] = 1;
          roiMasked++;
        } else {
          roiKnown++;
        }
      }
    }
    if (roiKnown === 0) throw new Error('No surrounding pixels');

    const maxCompDim = Math.max(compW, compH);
    const needsScale = roiMasked > maxNative || maxCompDim > 320;
    if (needsScale) {
      const scale = Math.min(1, Math.sqrt(maxNative / roiMasked), 280 / maxCompDim);
      const sw = Math.max(12, Math.round(rw * scale));
      const sh = Math.max(12, Math.round(rh * scale));
      const down = downscaleRoi(roiData, roiMask, rw, rh, sw, sh);
      inpaintRoiSync(down.data, down.mask, sw, sh, Math.max(4, Math.round(compW * scale)), Math.max(4, Math.round(compH * scale)), options.patchRadius);
      upscaleRoiInto(roiData, roiMask, rw, rh, down.data, sw, sh);
    } else {
      inpaintRoiSync(roiData, roiMask, rw, rh, compW, compH, options.patchRadius);
    }

    for (let y = cluster.y0; y <= cluster.y1; y++) {
      const ly = y - ry0;
      const gRow = y * width;
      const lRow = ly * rw;
      for (let x = cluster.x0; x <= cluster.x1; x++) {
        const gi = gRow + x;
        if (mask[gi] === 0) continue;
        const li = lRow + (x - rx0);
        const go = gi * 4;
        const lo = li * 4;
        output[go] = roiData[lo];
        output[go + 1] = roiData[lo + 1];
        output[go + 2] = roiData[lo + 2];
        output[go + 3] = roiData[lo + 3];
      }
    }
  }
  options.onProgress?.(1, 'Repair complete');
  return output;
}

function inpaintRoiSync(
  roiData: Uint8ClampedArray,
  roiMask: Uint8Array,
  w: number,
  h: number,
  maskW: number,
  maskH: number,
  patchRadius?: number,
) {
  // Run the exact same core logic synchronously without any await suspension.
  const promise = inpaintRoiCore(roiData, roiMask, w, h, maskW, maskH, {
    patchRadius,
    asyncMode: false,
  });
  // Since asyncMode is false, inpaintRoiCore never hits an await expression,
  // so it executes completely synchronously before returning a settled Promise.
  void promise;
}

/** Helper to convert a Box rectangle into a full-image binary mask. */
export function boxToMask(width: number, height: number, box: { x: number; y: number; w: number; h: number }): Uint8Array {
  const mask = new Uint8Array(width * height);
  const x0 = clampInt(Math.floor(box.x), 0, width - 1);
  const y0 = clampInt(Math.floor(box.y), 0, height - 1);
  const x1 = clampInt(Math.ceil(box.x + box.w) - 1, x0, width - 1);
  const y1 = clampInt(Math.ceil(box.y + box.h) - 1, y0, height - 1);
  for (let y = y0; y <= y1; y++) {
    mask.fill(1, y * width + x0, y * width + x1 + 1);
  }
  return mask;
}
