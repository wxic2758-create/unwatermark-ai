// node --test scripts/test-batch-zip.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { unzipSync } from 'fflate';
import { buildBatchZip } from '../components/native/batchZip.ts';

test('ZIP stores complete bytes, uses actual formats and avoids colliding extraction paths', async () => {
  const cases = [
    ['沙丘.webp', 'png', '沙丘-repaired.png'],
    ['沙丘.PNG', 'png', '沙丘-repaired (2).png'],
    ['../路径\\照片:1?.png', 'jpeg', '_路径_照片_1_-repaired.jpg'],
    ['E\u0301te\u0301.jpg', 'webp', 'Été-repaired.webp'],
    ['été.jpeg', 'webp', 'été-repaired (2).webp'],
    ['.png', 'png', 'photo-repaired.png'],
    ['🗻'.repeat(126) + '.png', 'png', '🗻'.repeat(56) + '-repaired.png'],
  ];
  const entries = cases.map(([name, format], i) => ({
    name, format, blob: new Blob([new Uint8Array(1100000 + i).fill(i + 1)]),
  }));
  const progress = [];
  const archive = await buildBatchZip(entries, percent => progress.push(percent));
  assert.equal(archive.type, 'application/zip');
  const contents = unzipSync(new Uint8Array(await archive.arrayBuffer()));
  assert.deepEqual(Object.keys(contents), cases.map(([, , output]) => output));
  for (const [i, file] of Object.keys(contents).entries()) {
    assert.ok(Buffer.byteLength(file) <= 255);
    assert.deepEqual(contents[file], new Uint8Array(await entries[i].blob.arrayBuffer()));
  }
  assert.ok(progress.length > entries.length);
  assert.deepEqual(progress, progress.toSorted((a, b) => a - b));
  assert.equal(progress.at(-1), 100);
});

test('Empty, oversized or unreadable batches never return a partial archive', async () => {
  const file = { name: 'first.jpg', format: 'jpeg', blob: new Blob(['data']) };
  const oversized = { ...file, blob: { size: 2 ** 32 } };
  const broken = { ...file, blob: { size: 8, slice() { throw Error('Read failed'); } } };
  await assert.rejects(buildBatchZip([], () => {}), RangeError);
  await assert.rejects(buildBatchZip([oversized], () => {}), RangeError);
  await assert.rejects(buildBatchZip([file, broken], () => {}), /Read failed/);
});
