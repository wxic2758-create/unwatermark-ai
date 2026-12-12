// Maintainer-only fixtures. The site and the normal build do not need the full-size source PNGs.
// Studio camera marks are synthetic. "Repaired" always comes from the shipping Manual engine.
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import ts from 'typescript';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');

const folder = process.argv[2];
if (!folder) throw Error('Pass the directory containing the two original PNGs');
const engine = ts.transpileModule(await readFile('components/native/inpaint.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const out = 'public/studio';
const browser = await chromium.launch({ headless: true, proxy: {server:'http://127.0.0.1:1'} });
const boxes = {};
try {
  const page = await browser.newPage();
  await page.addScriptTag({ content: 'var exports = {};\n'+engine });
  for (const id of ['coast', 'cat']) {
    const source = await readFile(join(folder, id+'.png'));
    const { before, result, area } = await page.evaluate(async ({id, original}) => {
      const decode = async (src) => {
        const image = new Image();
        image.src = src;
        await image.decode();
        return image;
      };
      const img = await decode(original);
      const canvas = document.createElement('canvas');
      const c = canvas.getContext('2d', { willReadFrequently: true });
      const width = canvas.width = img.width;
      const height = canvas.height = img.height;
      c.drawImage(img, 0, 0);
      const coast = id === 'coast';
      const x = Math.round(width*(coast ? 0.569 : 0.191));
      const y = Math.round(height*(coast ? 0.542 : 0.498));
      c.save();
      c.translate(x, y);
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.font = coast ? 'bold 46px Arial' : 'bold 29px monospace';
      c.letterSpacing = coast ? '5px' : '0px';
      const label = coast ? 'SAMPLE' : '08  19  ’04';
      const tw = Math.round(c.measureText(label).width);
      const angle = coast ? -0.155 : 0;
      c.rotate(angle);
      c.fillStyle = coast ? 'rgba(255,255,255,0.71)' : '#ffb967';
      c.shadowBlur = 3;
      c.shadowOffsetY = 1;
      c.shadowColor = 'rgba(0,0,0,0.34)';
      c.fillText(label, 0, 0);
      c.restore();
      const w = tw+14;
      const h = Math.round(Math.abs(tw * Math.sin(angle))) + (coast ? 54 : 38);
      const box = { x: Math.floor(x-w/2), y: Math.floor(y-h/2), w, h };
      const before = canvas.toDataURL('image/webp', coast ? .85 : .82);
      // Decode the compressed file users actually open before running the repair.
      c.drawImage(await decode(before), 0, 0);
      const pixels = c.getImageData(0, 0, width, height);
      const mask = window.exports.boxToMask(width, height, box);
      const rgba = await window.exports.inpaintImageDataAsync(pixels.data, width, height, mask);
      c.putImageData(new ImageData(rgba, width, height), 0, 0);
      return { before, result: canvas.toDataURL(), area: { width, height, ...box } };
    }, {id, original:'data:image/png;base64,'+source.toString('base64')});
    const input = Buffer.from(before.split(',')[1], 'base64');
    const output = Buffer.from(result.split(',')[1], 'base64');
    await writeFile(join(out, id+'.webp'), input);
    await writeFile(join(folder, id+'-result.png'), output);
    await sharp(input).resize(240,160,{ position: id === 'coast' ? 'right' : 'center' }).webp({quality:82}).toFile(join(out,id+'-thumb.webp'));
    // Use small, lossless replacement patches so unmodified pixels never jump.
    await sharp(output).extract({left:area.x,top:area.y,width:area.w,height:area.h})
      .webp({lossless:true}).toFile(join(out, id+'-patch.webp'));
    await sharp(input).extract({left:Math.round(area.x+area.w/2-184),top:Math.round(area.y+area.h/2-88),width:368,height:176})
      .resize(500,240).webp({quality:90}).toFile(join(out, (id==='coast'?'text':'date')+'-detail.webp'));
    boxes[id] = area;
    const hash = (b) => createHash('sha256').update(b).digest('hex');
    console.log({id, ...area,source:hash(source),input:hash(input),result:hash(output)});
  }
  const coffee = await readFile('public/images/coffee-example.jpg');
  const area = { width:1200, height:646, x:113, y:47, w:40, h:40 };
  const result = await page.evaluate(async ({source, area}) => {
    const image = new Image();
    image.src = source;
    await image.decode();
    const { width, height } = image;
    if (width !== area.width || height !== area.height) throw Error('Coffee fixture dimensions have changed');
    const canvas = Object.assign(document.createElement('canvas'), {width, height});
    const c = canvas.getContext('2d');
    c.drawImage(image,0,0);
    const mask = window.exports.boxToMask(width, height, area);
    const rgba = await window.exports.inpaintImageDataAsync(c.getImageData(0,0,width,height).data, width, height, mask);
    c.putImageData(new ImageData(rgba, width, height), 0, 0);
    return canvas.toDataURL();
  }, { source:'data:image/jpeg;base64,'+coffee.toString('base64'), area });
  const output = Buffer.from(result.split(',')[1], 'base64');
  await writeFile(join(folder,'coffee-result.png'),output);
  await sharp(output).extract({left:area.x,top:area.y,width:area.w,height:area.h})
    .webp({lossless:true}).toFile(join(out,'coffee-patch.webp'));
  boxes.coffee = area;
  await sharp(coffee).extract({left:0,top:0,width:368,height:176})
    .resize(500,240).webp({quality:90}).toFile(join(out,'logo-detail.webp'));
  await writeFile('components/native/studio-examples.json', JSON.stringify(boxes, null, 2)+'\n');
} finally {
  await browser.close();
}
