import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import sharp from 'sharp';
import {
  boxToMask,
  inpaintImageData,
  inpaintImageDataAsync,
} from '../components/native/inpaint.ts';

function makeImage(w, h, fn) {
  const buf = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b, a = 255] = fn(x, y);
      const o = (y * w + x) * 4;
      buf[o] = r;
      buf[o + 1] = g;
      buf[o + 2] = b;
      buf[o + 3] = a;
    }
  }
  return buf;
}

function measureMaskedMAE(expected, actual, mask) {
  let err = 0;
  let count = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] === 0) continue;
    const o = i * 4;
    err +=
      Math.abs(expected[o] - actual[o]) +
      Math.abs(expected[o + 1] - actual[o + 1]) +
      Math.abs(expected[o + 2] - actual[o + 2]);
    count += 3;
  }
  return count > 0 ? err / count : 0;
}

function assertUnmaskedUntouched(input, output, mask) {
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] !== 0) continue;
    const o = i * 4;
    if (
      input[o] !== output[o] ||
      input[o + 1] !== output[o + 1] ||
      input[o + 2] !== output[o + 2] ||
      input[o + 3] !== output[o + 3]
    ) {
      throw new Error(`Unmasked pixel ${i} was modified!`);
    }
  }
}

async function runTests() {
  console.log('Running inpainting algorithm test suite...');

  // 1. Solid color background with bright watermark
  {
    const w = 160, h = 120;
    const clean = makeImage(w, h, () => [42, 130, 110, 255]);
    const marked = new Uint8ClampedArray(clean);
    const mask = boxToMask(w, h, { x: 60, y: 40, w: 36, h: 28 });
    for (let i = 0; i < mask.length; i++) {
      if (mask[i]) {
        marked[i * 4] = 255;
        marked[i * 4 + 1] = 255;
        marked[i * 4 + 2] = 255;
      }
    }
    const out = inpaintImageData(marked, w, h, mask);
    assertUnmaskedUntouched(marked, out, mask);
    const mae = measureMaskedMAE(clean, out, mask);
    console.log(`  [PASS] Solid color MAE = ${mae.toFixed(3)}`);
    assert.ok(mae < 1.0, `Expected solid MAE < 1.0, got ${mae}`);
  }

  // 2. Smooth 2D linear gradient (tests Poisson tone matching & seamless boundary)
  {
    const w = 180, h = 140;
    const clean = makeImage(w, h, (x, y) => [
      Math.round(30 + (x / w) * 180),
      Math.round(50 + (y / h) * 160),
      Math.round(200 - (x / w) * 100),
      255,
    ]);
    const marked = new Uint8ClampedArray(clean);
    const mask = boxToMask(w, h, { x: 70, y: 50, w: 34, h: 30 });
    for (let i = 0; i < mask.length; i++) {
      if (mask[i]) {
        marked[i * 4] = 255;
        marked[i * 4 + 1] = 0;
        marked[i * 4 + 2] = 255;
      }
    }
    const out = inpaintImageData(marked, w, h, mask);
    assertUnmaskedUntouched(marked, out, mask);
    const mae = measureMaskedMAE(clean, out, mask);
    console.log(`  [PASS] Smooth 2D gradient MAE = ${mae.toFixed(3)}`);
    assert.ok(mae < 3.5, `Expected gradient MAE < 3.5, got ${mae}`);
  }

  // 3. Textured diagonal stripes / wood-grain pattern (exemplar superiority over blur)
  {
    const w = 200, h = 160;
    const clean = makeImage(w, h, (x, y) => {
      const wave = Math.sin((x * 0.35 + y * 0.25)) * 45 + Math.cos((x * 0.12 - y * 0.18)) * 18;
      return [
        Math.max(0, Math.min(255, Math.round(135 + wave))),
        Math.max(0, Math.min(255, Math.round(92 + wave * 0.75))),
        Math.max(0, Math.min(255, Math.round(58 + wave * 0.5))),
        255,
      ];
    });
    const marked = new Uint8ClampedArray(clean);
    const mask = boxToMask(w, h, { x: 80, y: 60, w: 32, h: 32 });
    for (let i = 0; i < mask.length; i++) {
      if (mask[i]) {
        marked[i * 4] = 255;
        marked[i * 4 + 1] = 255;
        marked[i * 4 + 2] = 255;
      }
    }
    const out = inpaintImageData(marked, w, h, mask);
    assertUnmaskedUntouched(marked, out, mask);
    const mae = measureMaskedMAE(clean, out, mask);
    console.log(`  [PASS] Diagonal wood-grain texture MAE = ${mae.toFixed(3)}`);
    assert.ok(mae < 8.0, `Expected texture MAE < 8.0, got ${mae}`);
  }

  // 4. Mask touching image corner and border (edge safety)
  {
    const w = 140, h = 120;
    const clean = makeImage(w, h, (x, y) => [
      Math.round(80 + (x / w) * 90),
      Math.round(110 + (y / h) * 80),
      150,
      255,
    ]);
    const marked = new Uint8ClampedArray(clean);
    const mask = boxToMask(w, h, { x: 0, y: 0, w: 28, h: 24 });
    for (let i = 0; i < mask.length; i++) {
      if (mask[i]) {
        marked[i * 4] = 10;
        marked[i * 4 + 1] = 10;
        marked[i * 4 + 2] = 10;
      }
    }
    const out = inpaintImageData(marked, w, h, mask);
    assertUnmaskedUntouched(marked, out, mask);
    const mae = measureMaskedMAE(clean, out, mask);
    console.log(`  [PASS] Corner/border-touching mask MAE = ${mae.toFixed(3)}`);
    assert.ok(mae < 8.0, `Expected corner mask MAE < 8.0, got ${mae}`);
  }

  // 5. Multiple separate masked regions in one pass (cluster ROI decomposition)
  {
    const w = 640, h = 480;
    const clean = makeImage(w, h, (x, y) => [
      Math.round(60 + (x / w) * 120),
      Math.round(90 + (y / h) * 100),
      120,
      255,
    ]);
    const marked = new Uint8ClampedArray(clean);
    const mask = new Uint8Array(w * h);
    const m1 = boxToMask(w, h, { x: 24, y: 24, w: 40, h: 30 });
    const m2 = boxToMask(w, h, { x: 540, y: 400, w: 50, h: 34 });
    for (let i = 0; i < mask.length; i++) {
      if (m1[i] || m2[i]) {
        mask[i] = 1;
        marked[i * 4] = 250;
        marked[i * 4 + 1] = 250;
        marked[i * 4 + 2] = 250;
      }
    }
    const t0 = performance.now();
    const out = await inpaintImageDataAsync(marked, w, h, mask);
    const dt = performance.now() - t0;
    assertUnmaskedUntouched(marked, out, mask);
    const mae = measureMaskedMAE(clean, out, mask);
    console.log(`  [PASS] Multi-region (2 distant clusters) MAE = ${mae.toFixed(3)} in ${dt.toFixed(1)}ms`);
    assert.ok(mae < 4.5, `Expected multi-region MAE < 4.5, got ${mae}`);
  }

  // 6. Tiny 5x5 acceptance fixture & full-mask error handling
  {
    const w = 5, h = 5;
    const clean = makeImage(w, h, () => [100, 150, 200, 255]);
    const marked = new Uint8ClampedArray(clean);
    const mask = boxToMask(w, h, { x: 2, y: 2, w: 1, h: 1 });
    marked[(2 * w + 2) * 4] = 0;
    const out = inpaintImageData(marked, w, h, mask);
    assertUnmaskedUntouched(marked, out, mask);
    const mae = measureMaskedMAE(clean, out, mask);
    console.log(`  [PASS] Tiny 5x5 image MAE = ${mae.toFixed(3)}`);
    assert.ok(mae < 1.0);

    const fullMask = new Uint8Array(w * h).fill(1);
    assert.throws(() => inpaintImageData(marked, w, h, fullMask), /No surrounding pixels/);
    console.log('  [PASS] Full-image mask cleanly throws No surrounding pixels');
  }

  // 7. Large photo performance benchmark (2400x1800 with 2 watermarks + async progress)
  {
    const w = 2400, h = 1800;
    const img = makeImage(w, h, (x, y) => [
      Math.round(70 + ((x + y) % 100) * 0.8),
      Math.round(110 + (y / h) * 80),
      Math.round(140 + (x / w) * 60),
      255,
    ]);
    const mask = new Uint8Array(w * h);
    const b1 = boxToMask(w, h, { x: 120, y: 120, w: 180, h: 80 });
    const b2 = boxToMask(w, h, { x: 1950, y: 1580, w: 220, h: 90 });
    for (let i = 0; i < mask.length; i++) {
      if (b1[i] || b2[i]) mask[i] = 1;
    }
    const progressValues = [];
    const t0 = performance.now();
    const out = await inpaintImageDataAsync(img, w, h, mask, {
      onProgress: (p) => progressValues.push(p),
    });
    const dt = performance.now() - t0;
    assertUnmaskedUntouched(img, out, mask);
    console.log(`  [PASS] Large 2400x1800 (2 watermarks) finished in ${dt.toFixed(0)}ms (${progressValues.length} progress updates)`);
    assert.ok(dt < 3000, `Expected large photo < 3000ms, took ${dt}ms`);
    assert.ok(progressValues.length >= 2 && progressValues.at(-1) === 1);
  }

  // 8. Giant 4000x3000 photo with huge 500x400 mask (tests adaptive scale protection)
  {
    const w = 4000, h = 3000;
    const img = new Uint8ClampedArray(w * h * 4);
    img.fill(128);
    const mask = boxToMask(w, h, { x: 1500, y: 1100, w: 500, h: 400 });
    const t0 = performance.now();
    const out = await inpaintImageDataAsync(img, w, h, mask);
    const dt = performance.now() - t0;
    assertUnmaskedUntouched(img, out, mask);
    console.log(`  [PASS] 4000x3000 giant 500x400 mask (adaptive downscale) finished in ${dt.toFixed(0)}ms`);
    assert.ok(dt < 3000, `Expected 4000x3000 giant mask < 3000ms, took ${dt}ms`);
  }

  // 9. Real-world test on public/images/coffee-example.jpg diamond watermark
  {
    const { data, info } = await sharp('public/images/coffee-example.jpg')
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const rgba = new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength);
    // Diamond mark is in upper-left around x: 105..160, y: 40..95 on 1200x630
    const box = {
      x: Math.round(info.width * 0.088),
      y: Math.round(info.height * 0.065),
      w: Math.round(info.width * 0.042),
      h: Math.round(info.height * 0.075),
    };
    const mask = boxToMask(info.width, info.height, box);
    const t0 = performance.now();
    const out = await inpaintImageDataAsync(rgba, info.width, info.height, mask);
    const dt = performance.now() - t0;
    assertUnmaskedUntouched(rgba, out, mask);
    // Verify the bright white diamond pixels (~255) were replaced by dark brown wood tones (< 140)
    let sumLuma = 0;
    let cnt = 0;
    for (let i = 0; i < mask.length; i++) {
      if (!mask[i]) continue;
      const o = i * 4;
      sumLuma += 0.299 * out[o] + 0.587 * out[o + 1] + 0.114 * out[o + 2];
      cnt++;
    }
    const avgLuma = sumLuma / cnt;
    console.log(
      `  [PASS] Real coffee-example.jpg (${info.width}x${info.height}) diamond removed in ${dt.toFixed(1)}ms (repaired avg luma = ${avgLuma.toFixed(1)})`,
    );
    assert.ok(avgLuma > 30 && avgLuma < 130, `Expected brown wood luma 30..130, got ${avgLuma}`);
  }

  console.log('All inpainting tests passed!');
}

runTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
