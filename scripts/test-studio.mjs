// Against an existing static export. All network requests intercepted. Never touches a real API.
// PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs STUDIO_CAPTURE=/tmp/preview node scripts/test-studio.mjs
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { extname, resolve, join } from 'node:path';
import sharp from 'sharp';
import { inspectBox, demoType, demoLink, selectionFocus, expandMask, lettering } from '../components/native/selection.ts';

const base = 'https://studio.example.org';
const engine = process.env.STUDIO_ENGINE || 'chromium';
const { [engine]: browserType } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const dist = resolve('dist');
const save = process.env.STUDIO_CAPTURE;
const fixture = process.env.STUDIO_FIXTURES;
const examples = JSON.parse(await readFile('components/native/studio-examples.json','utf8'));
const gallery = JSON.parse(await readFile('components/native/practice-gallery.json','utf8'));
const types = {'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.avif':'image/avif','.webp':'image/webp',
  '.jpg':'image/jpeg','.png':'image/png','.woff2':'font/woff2','.svg':'image/svg+xml','.txt':'text/plain','.json':'application/json'};
const roles = {
  '/api/auth/me':{signedIn:false}, '/api/auth/config':{sign_in_ready:true,provider:'google'},
  '/api/ai/status':{configured:true,signedIn:false,balance:0,signupCredits:3,globalLimited:false,
    tiers:{standard:{credits:1},pro_hd:{credits:3,includesHd:true},upscale:{credits:1}}},
};
const facts = [];
const ok = (name) => { facts.push(name); console.log('PASS',name); };
if (save) await mkdir(save,{recursive:true});
assert.equal(demoLink(base+'/?private=secret#nothing','text'),base+'/#try=text');
for(const value of ['#try=text?file','?code=demo#try=date','#try=other','#try=logo&user=12','#try=constructor','#try=text/']) assert.equal(demoType(value),undefined);
for(const key of ['logo','date','text','portrait','product','travel','social']) assert.equal(demoType('#try='+key),key);
ok('Four gallery links and three legacy links, no query or personal media');
for (const [w,h] of [[9,9],[1,1],[37,9],[7,19],[77,71]]) {
  for (const radius of [1,2,4]) {
    const mask=Uint8Array.from({length:w*h},(_,i)=>Number(i===0||i===w*h-1||((i*1111+3)%61===13)));
    const expanded=expandMask(mask,w,h,radius), expected=new Uint8Array(mask.length);
    for(let i=0;i<w*h;i++){
      if(!mask[i]) continue;
      const x=i%w,y=Math.floor(i/w);
      for(let row=Math.max(0,y-radius);row<=Math.min(y+radius,h-1);row++)
        expected.fill(1,row*w+Math.max(0,x-radius),row*w+Math.min(x+radius+1,w));
    }
    assert.deepEqual(expanded,expected);
  }
}
const region=new Uint8Array(32*32);
for (let y=3;y<25;y++) region.fill(1,32*y+1,32*y+27);
assert.equal(lettering(new Uint8ClampedArray(32*32*4).fill(208),region,32,32),null);
ok('Mask expansion matches bounded reference, flat patches left untouched');
{
  const w=240,h=64,mask=new Uint8Array(w*h),data=new Uint8ClampedArray(w*h*4);
  for(let i=3;i<data.length;i+=4)data[i]=255;
  for(let y=6;y<h-6;y++)mask.fill(1,y*w+9,y*w+w-9);
  for(const [x,y,a,b] of [[26,14,18,32],[180,14,18,32],[99,18,4,4],[99,36,4,4],[136,9,3,2]]){
    for(let row=y;row<y+b;row++)data.fill(255,(row*w+x)*4,(row*w+x+a)*4);
  }
  const refined=lettering(data,mask,w,h);
  assert.ok(refined);
  for(const [x,y] of [[26,14],[197,45],[99,18],[99,36]]) assert.equal(refined[y*w+x],1);
  assert.equal(refined[9*w+136],0);
  assert.ok(refined.every((value,i)=>!value||mask[i]),'refinement escaped the selection');
  ok('Small disconnected highlights ignored while punctuation is retained');
}
assert.deepEqual(selectionFocus(new Uint8Array([1,0,0,0,1,0]),3,2),{x:1/3,y:.5,w:2/3,h:1});
assert.equal(selectionFocus(new Uint8Array(4),2,2),undefined);
for (const p of [{x:0,y:1},{x:1,y:0},{x:.5,y:.5}]) {
 const b=inspectBox(1800,1200,p,3);
 assert.ok(b.x>=0 && b.y>=0 && b.x+b.w<=1.00001 && b.y+b.h<=1.00001);
 assert.ok(Math.abs(b.w*1800-b.h*1200)<.00001);
}
ok('Detail comparison bounds include image edges');
const browser = await browserType.launch({headless:true,proxy:{server:'http://127.0.0.1:1'}});
console.log(engine, browser.version());

async function checkScreen(width,height) {
  const mobile = width<740;
  const ctx=await browser.newContext({viewport:{width,height}, deviceScaleFactor:1,
    hasTouch:mobile, isMobile:mobile, acceptDownloads:true, serviceWorkers:'block', reducedMotion:'reduce'});
  const page=await ctx.newPage();
  page.setDefaultTimeout(8000);
  const unexpected=[],errors=[];
  const uploadName = 'private-studio-fixture.jpg';
  const marker = 'EXIF_PRIVATE_MARKER';
  const prefix = engine + '-' + width;
  const captured = async (name,fullPage=false)=>{
    if (save) await page.screenshot({path:join(save,prefix+'-'+name+'.jpg'),type:'jpeg',quality:86,fullPage,animations:'disabled'});
  };
  const btn=(name,parent=page)=>parent.getByRole('button',{name,exact:true});
  const el=selector=>page.locator(selector);
  const dialog=el('dialog.finish-room');
  async function overflow(label) {
    const sized=await page.evaluate(()=>({viewport:innerWidth,body:document.documentElement.scrollWidth,
      issues:[...document.querySelectorAll('button,a,input,dialog[open],h1,h2,table')]
        .filter(node=>node.getClientRects().length && !node.classList.contains('sr-only') && !node.classList.contains('skip'))
        .filter(node=>{const b=node.getBoundingClientRect();return b.left<-2||b.right>innerWidth+2})
        .map(node=>node.className || node.tagName),
      inner:[...document.querySelectorAll('.finish-room[open],.studio-topbar,.sample-caption,.share-proof,.review-actions')]
        .filter(node=>node.scrollWidth>node.clientWidth+3).map(n=>n.className)}));
    assert.ok(sized.body<=sized.viewport+1 && !sized.issues.length && !sized.inner.length,label+JSON.stringify(sized));
  }
  async function download(button,name,dimension) {
    const [file]=await Promise.all([page.waitForEvent('download'),button.click()]);
    const bytes=await readFile(await file.path());
    const meta=await sharp(bytes).metadata();
    assert.equal(meta.format,'png');
    assert.deepEqual([meta.width,meta.height],dimension);
    // WebKit writes its own PNG color space and dimensions. Check for source
    // identifiers rather than asserting the encoder never emits metadata.
    assert.ok(!bytes.includes(Buffer.from(uploadName)) && !bytes.includes(Buffer.from(marker)));
    if (meta.exif) console.log(prefix,name,'encoder EXIF length',meta.exif.length);
    assert.ok(!file.suggestedFilename().includes('fixture'));
    if(save && width===1440) await writeFile(join(save,name+'.png'),bytes);
    return bytes;
  }

  try {
    page.on('pageerror',e=>errors.push(e.message));
    page.on('console',msg=>{if(msg.type()==='error') errors.push(msg.text().slice(0,110));});
    await ctx.addInitScript(allowNative=>{
      window.__shared=[];
      window.__copies=[];
      Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.__copies.push(text)}}});
      Object.defineProperty(navigator,'canShare',{value:()=>allowNative});
      Object.defineProperty(navigator,'share',{value:async payload=>{
        window.__shared.push({text:payload.text,keys:Object.keys(payload),type:payload.files[0].type,name:payload.files[0].name});
        if(window.__shared.length===1) throw new DOMException('cancelled','AbortError');
      }});
    },mobile);
    await ctx.route('**/*',async route=>{
      const req=route.request(), u=new URL(req.url());
      // WebKit routes in-memory Blob reads through the browser context too.
      if(u.protocol==='blob:' && u.origin===base) return route.continue();
      if(u.origin!==base||req.method()!=='GET'||u.href.includes('private-studio')||u.href.includes(marker)){
        unexpected.push(u.origin+u.pathname);return route.abort();
      }
      if(roles[u.pathname])return route.fulfill({json:roles[u.pathname]});
      const path=resolve(dist,'.'+u.pathname+(u.pathname.endsWith('/')?'index.html':''));
      if (!path.startsWith(dist+'/'))return route.abort();
      try{return await route.fulfill({body:await readFile(path),contentType:types[extname(path)]||'application/octet-stream'})}
      catch {unexpected.push(u.pathname);return route.fulfill({status:404})}
    });
    await page.goto(base+'/?code=synthetic-only#unrelated');
    await page.waitForSelector('a[data-shipsite-google-login]');
    await page.evaluate(()=>document.fonts.ready);
    assert.equal(await page.getByRole('heading',{level:1}).count(),1);
    assert.equal(await el('.studio-shell[data-state=ready]').count(),0);
    const faq=await page.evaluate(()=>({
      shown:Array.from(document.querySelectorAll('details:has(summary)')).map(n=>[n.querySelector('summary').textContent.trim(), n.querySelector('p')?.textContent.trim()]).filter(x=>x[1]),
      schema:Array.from(document.querySelectorAll('script[type="application/ld+json"]')).flatMap(s=>{
        const d=JSON.parse(s.textContent);
        return (d['@graph']||[d]).filter(d=>d['@type']==='FAQPage').flatMap(x=>x.mainEntity.map(q=>[q.name,q.acceptedAnswer.text]));
      }),
    }));
    assert.equal(faq.schema.length,7);
    assert.deepEqual(faq.shown,faq.schema);
    await overflow('home');
    await captured('home');
    if (save && [1440,390].includes(width)) {
      await page.evaluate(async()=>{await Promise.all([...document.images].map(img=>{img.loading='eager';return img.decode()}))});
      await captured('home-full',true);
    }
    assert.equal(await el('#practice .sample-viewer').count(),4);
    assert.equal(await el('.repair-guide img, .mark-guide, .field-test').count(),0);
    const portrait = el('[data-hero-compare="portrait"]');
    await portrait.scrollIntoViewIfNeeded();
    await btn('After',portrait).click();
    const slider=portrait.locator('.hero-compare-range');
    assert.equal(await slider.inputValue(),'0');
    await slider.press('ArrowRight');
    assert.equal(await slider.inputValue(),'1');
    await btn('Before',portrait).click();
    assert.equal(await slider.inputValue(),'100');
    if (width === (engine === 'webkit' ? 390 : 1440)) {
      for (const [id,area] of Object.entries(gallery)) {
        await page.goto(base+'/?sample='+id+'#practice');
        await el('[data-hero-compare="'+id+'"]').scrollIntoViewIfNeeded();
        await el('[data-hero-compare="'+id+'"] .hero-compare-range').waitFor();
        await el('[data-try-sample="'+id+'"]').click();
        await el('[data-mask-active]').waitFor();
        const count = (await el('.manual-selection-count').innerText()).replace(/,/g,'');
        assert.equal(parseInt(count,10),area.count);
        await el(mobile?'[data-quick-repair]':'[data-manual-repair]').click();
        await el('[data-finish=detail]').waitFor({timeout:20000});
        const saveButton = el(mobile?'.studio-mobile-actions button:nth-child(2)':'[data-download-photo]');
        const png = await download(saveButton,id,[area.width,area.height]);
        const actual = await sharp(png).extract({left:area.x,top:area.y,width:area.w,height:area.h}).removeAlpha().raw().toBuffer();
        const expected = await sharp('public/studio/practice/'+id+'-patch.webp').removeAlpha().raw().toBuffer();
        const error = actual.reduce((total,v,i)=>total+Math.abs(v-expected[i]),0);
        assert.ok(error/expected.length < 1,id+' comparison differs from the Manual download');
      }
      ok(prefix+' four prepared masks and Manual downloads match the gallery');
    }
    // Old text links still open the original rectangle, including Fit to text.
    await page.goto(base+'/?scene=text#try=text');
    await el('#tab-manual-free[aria-selected=true]').waitFor();
    await el('.studio-shell[data-state="ready"]').waitFor();
    await page.waitForTimeout(220);
    await overflow('selected');
    await captured('marked');
    const pixels=async()=>parseInt((await el('.manual-selection-count').innerText()).replace(/,/g,''),10);
    const area=await pixels();
    assert.equal(area,examples.coast.w*examples.coast.h);
    const originalZoom=async()=>parseInt(await el('.zoom-readout').innerText(),10);
    await el('[data-zoom-mark]').click();
    assert.ok(await originalZoom()>100);
    await captured('zoomed');
    const action=el(mobile?'[data-quick-repair]':'[data-manual-repair]');
    const box=await action.boundingBox();
    assert.ok(box && box.y>0&&box.y+box.height<=height,'action outside viewport '+JSON.stringify(box));
    await el('[data-fit-letters]').click();
    if(engine==='chromium') assert.ok(await pixels()<area*.5 && await pixels()>area*.16);
    await captured('coast-fit');
    await el('[title^="Undo"]').click();
    assert.equal(await pixels(),area);
    await action.click();
    await el('.studio-shell[data-state="success"]').waitFor({timeout:20000});
    await el('[data-finish="detail"]').waitFor();
    await page.waitForTimeout(200);
    await captured('repaired');
    await overflow('repaired');
    const bytes=await download(el('[data-download-photo]'),'coast-candidate',[1859,846]);
    const e=examples.coast;
    const patch=await sharp(bytes).extract({left:e.x,top:e.y,width:e.w,height:e.h}).removeAlpha().raw().toBuffer();
    const shipped=await sharp('public/studio/coast-patch.webp').removeAlpha().raw().toBuffer();
    let diff=0;
    for(let i=0;i<patch.length;i++)diff+=Math.abs(patch[i]-shipped[i]);
    console.log(prefix,'patch MAE',diff/patch.length);
    if (engine==='chromium')assert.ok(diff/patch.length < 1);
    if(fixture && engine==='chromium'){
      const historical=await sharp(join(fixture,'coast-result.png')).removeAlpha().raw().toBuffer();
      assert.ok((await sharp(bytes).removeAlpha().raw().toBuffer()).equals(historical));
    }
    ok(prefix+' real Manual export and sample patch');
    await el('[title^="Undo"]').click();
    await el('.studio-shell[data-state=ready]').waitFor();
    await el('[title^="Redo"]').click();
    await el('.studio-shell[data-state=success]').waitFor();
    await el('[data-finish="detail"]').click();
    await el('.inspect-map').waitFor(); await page.waitForTimeout(150);
    await captured('detail');
    await overflow('detail');
    const before=await el('.inspect-map span').getAttribute('style');
    await el('.inspect-map').press('ArrowLeft');
    assert.notEqual(await el('.inspect-map span').getAttribute('style'),before);
    await btn('Last repair').click();
    assert.equal(await el('.inspect-map span').getAttribute('style'),before);
    ok(prefix+' undo, redo, move and restore the repair detail');
    await btn('Share result',dialog).click();
    await overflow('share');
    await captured('share');
    const parts=await el('.detail-pair canvas').evaluateAll(nodes=>nodes.map(n=>n.toDataURL().split(',')[1]));
    const png=await download(btn('Save comparison',dialog),'comparison',[1272,712]);
    assert.equal(parts.length,2);
    for(const [i,part] of parts.entries()){
      const visible=await sharp(Buffer.from(part,'base64')).removeAlpha().raw().toBuffer();
      const saved=await sharp(png).extract({left:24+i*624,top:24,width:600,height:600}).removeAlpha().raw().toBuffer();
      assert.ok(saved.equals(visible),'unexpected comparison pixels');
    }
    await btn('Copy sample link',dialog).click();
    await el('[aria-label="Example for a friend"]').selectOption('travel');
    await btn('Copy sample link',dialog).click();
    assert.deepEqual(await page.evaluate(()=>window.__copies),[base+'/#try=text',base+'/#try=travel']);
    if(mobile){
      const share=btn('Share PNG',dialog);
      await share.click();
      await share.click();
      await page.waitForFunction(()=>window.__shared.length===2);
      const files=await page.evaluate(()=>window.__shared);
      for(const f of files) {
        assert.deepEqual(f.keys,['files']);
        assert.equal(f.type,'image/png');
        assert.equal(f.name,'watermark-comparison.png');
      }
      assert.ok(!JSON.stringify(files).includes(uploadName));
    }
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'hidden'});
    ok(prefix+' reviewed crops only, explicit share, public sample links and dismissal');
    await el('[data-retry-edges]').click();
    await el('.studio-shell[data-state=ready]').waitFor();
    assert.equal(await pixels(),(e.w+4)*(e.h+4));
    await captured('retry');
    await el('[title^="Redo"]').click();
    await el('.studio-shell[data-state=success]').waitFor();
    await el('[data-finish=detail]').click();
    await btn('Retry wider',dialog).click();
    await action.click();
    await el('.studio-shell[data-state=success]').waitFor({timeout:20000});
    ok(prefix+' widen from original, redo or repair');
    const input=el('#dewatermarknow-photo-input');
    const [picker]=await Promise.all([page.waitForEvent('filechooser'),btn('Try my photo').click()]);
    await picker.setFiles({name:uploadName,mimeType:'image/jpeg',buffer:Buffer.from('invalid')});
    await page.waitForFunction(()=>document.querySelector('.studio-feedback')?.innerText.includes('still here'));
    await el('.studio-shell[data-state=success]').waitFor();
    const solid=await sharp({create:{width:360,height:512,channels:3,background:'#5b9280'}})
      .withExif({IFD0:{Artist:marker}}).jpeg().toBuffer();
    assert.ok(solid.includes(Buffer.from(marker)));
    await input.setInputFiles({name:uploadName,mimeType:'image/jpeg',buffer:solid});
    await el('.studio-dims-chip').filter({hasText:'360 × 512'}).waitFor();
    assert.equal(await el('[data-finish=share]').count(),0);
    const layer=el('canvas[data-selection-canvas]');
    await layer.scrollIntoViewIfNeeded();
    await page.waitForTimeout(220);
    const r=await layer.boundingBox();
    await page.mouse.move(r.x+r.width*.38,r.y+r.height*.5);
    await page.mouse.down();
    await page.mouse.move(r.x+r.width*.62,r.y+r.height*.5,{steps:10});
    await page.mouse.up();
    await el('[data-fit-letters]').waitFor();
    const stroke=await pixels();
    await el('[data-fit-letters]').click();
    assert.equal(await pixels(),stroke);
    await el('[data-grow-mask]').click();
    assert.ok(await pixels()>stroke);
    await el('[title^=Undo]').click();
    assert.equal(await pixels(),stroke);
    await el('[title^=Redo]').click();
    await action.click();
    await el('[data-finish=share]').waitFor({timeout:20000});
    await el('[data-finish=share]').click();
    await download(btn('Save comparison',dialog),'synthetic',[1272,712]);
    await btn('Back to editor').click();
    ok(prefix+' invalid replacement preserves work, flat mask unchanged, expansion undo and private EXIF stripped');
    await page.goto(base+'/?scene=date#try=date');
    await el('[data-fit-letters]').waitFor();
    const date=await pixels();
    await el('[data-fit-letters]').click();
    assert.ok((await pixels())<date);
    assert.ok(await originalZoom()>150);
    await page.waitForTimeout(250);
    await overflow('date');
    await captured('date-fit');
    await el('[title^=Undo]').click();
    assert.equal(await pixels(),date);
    await el('[title^=Redo]').click();
    assert.ok(await pixels()<date);
    await action.click();
    await el('.studio-shell[data-state=success]').waitFor({timeout:20000});
    await page.evaluate(()=>location.hash='try=logo');
    await page.waitForTimeout(190);
    await el('.studio-shell[data-state=success]').waitFor();
    await download(el('[data-download-photo]'),'date-fit',[1536,1024]);
    await el('[data-finish=detail]').click();
    await dialog.waitFor();
    await captured('date-detail');
    await btn('Back to editor').click();
    await page.goto(base+'/?scene=logo#try=logo');
    await el('[data-zoom-mark]').waitFor();
    await action.click();
    await el('[data-finish=share]').waitFor({timeout:20000});
    await el('[data-finish=share]').click();
    await dialog.getByText(/CC BY 2.5/).waitFor();
    await download(btn('Save comparison',dialog),'logo-credit',[1272,752]);
    await btn('Back to editor').click();
    ok(prefix+' text fitting, zoom, undo, real date and logo removals with attribution, no hash overwrite');
    if (engine==='chromium' && mobile) {
      await page.goto(base+'/?scene=touch');
      await el('a[data-shipsite-google-login]').waitFor();
      await el('#practice-select').uncheck();
      await el('[data-try-sample=product]').click();
      const canvas=el('canvas[data-selection-canvas]');
      await canvas.waitFor();
      await page.waitForTimeout(450);
      const r=await canvas.boundingBox(), x=r.x+r.width/2, y=r.y+r.height/2;
      const cdp=await ctx.newCDPSession(page);
      const touch=(type,touchPoints=[])=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints});
      const undo=el('[title^=Undo]'), redo=el('[title^=Redo]');
      const loupe=el('.touch-loupe');
      const before=await el('.manual-selection-count').innerText();
      assert.ok(await undo.isDisabled());
      await touch('touchStart',[{x:x-26,y,id:1}]);
      await loupe.waitFor();
      await touch('touchStart',[{x:x-26,y,id:1},{x:x+26,y,id:2}]);
      await touch('touchMove',[{x:x-47,y,id:1},{x:x+47,y,id:2}]);
      await touch('touchEnd');
      await loupe.waitFor({state:'hidden'});
      await page.waitForFunction(()=>parseInt(document.querySelector('.zoom-readout')?.textContent)>150);
      assert.equal(await el('.manual-selection-count').innerText(),before);
      assert.ok(await undo.isDisabled());
      await touch('touchStart',[{x,y,id:3}]);
      await touch('touchMove',[{x:x+18,y:y-8,id:3}]);
      await loupe.waitFor();
      await captured('loupe');
      await touch('touchCancel');
      await loupe.waitFor({state:'hidden'});
      assert.ok(await undo.isDisabled());
      await touch('touchStart',[{x,y,id:4}]);
      await touch('touchMove',[{x:x+18,y:y-8,id:4}]);
      await touch('touchEnd');
      await el('[data-quick-repair]').waitFor();
      const marked=await el('.manual-selection-count').innerText();
      assert.notEqual(marked,before);
      await undo.click();
      assert.equal(await el('.manual-selection-count').innerText(),before);
      await redo.click();
      assert.equal(await el('.manual-selection-count').innerText(),marked);
      await cdp.detach();
      ok(prefix+' pinch without mark, cancel, transient loupe and real stroke undo/redo');
    }
    assert.deepEqual(unexpected,[]);
    assert.deepEqual(errors,[]);
    ok(prefix+' no outbound requests, no POSTs or browser errors');
  } catch(error) {
    await captured('error').catch(()=>{});
    console.error(prefix,{unexpected,errors});
    throw error;
  } finally { await ctx.close(); }
}
try {
  const viewports = engine==='webkit' ? [[390,844],[1280,800]] : [[1440,900],[390,844],[375,812],[1280,800]];
  for(const [w,h] of viewports) await checkScreen(w,h);
  if(save)await writeFile(join(save,engine+'-facts.json'),JSON.stringify(facts,null,2)+'\n');
} finally { await browser.close(); }
