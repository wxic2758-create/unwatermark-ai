// Run against the loopback export or an explicitly pinned release. No external writes.
// PLAYWRIGHT_MODULE=... GALLERY_URL=... GALLERY_VERSION=... GALLERY_OUT=... node scripts/test-gallery.mjs
import { createHash } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import sharp from 'sharp';

const { GALLERY_URL:origin, GALLERY_VERSION:version, GALLERY_OUT:out, GALLERY_FILTER:filter } = process.env;
const live = origin === 'https://dewatermarknow.com';
assert.ok(out && (live ? !!version : /^http:\/\/127\.0\.0\.1:\d+$/.test(origin)));
const {chromium,webkit} = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const areas = JSON.parse(await readFile('components/native/practice-gallery.json'));
const hashes = new Map();
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const ids = ['portrait','product','travel','social'];
for (const id of ids) for (const suffix of ['.webp','-patch.webp','-mask.png']) {
  const path = '/studio/practice/'+id+suffix;
  hashes.set(path,sha(await readFile('public'+path)));
}
await mkdir(out,{recursive:true});

// Compare the actual editor PNG with the browser-decoded marked photo and the
// exact lossless crop displayed by the gallery. Count changes outside the mask.
async function compare(id,original,png) {
  const {width,height,x,y,w,h,count} = areas[id];
  const file = 'public/studio/practice/'+id;
  const rgb = input => sharp(input).removeAlpha().raw().toBuffer();
  const [a,b,patch,mask,meta] = await Promise.all([rgb(original),rgb(png),rgb(file+'-patch.webp'),
    sharp(file+'-mask.png').greyscale().raw().toBuffer(),sharp(png).metadata()]);
  assert.deepEqual([meta.format,meta.width,meta.height],['png',width,height]);
  assert.equal(a.length,b.length);
  let selected=0, changed=0, outside=0, sum=0, peak=0, mismatch=0, sourceError=0, selectedError=0;
  for(let row=0;row<height;row++) for(let col=0;col<width;col++){
    const pos=3*(row*width+col), inside=col>=x&&row>=y&&col<x+w&&row<y+h;
    const j=(row-y)*w+col-x, active=inside && mask[j]>127;
    if(active)selected++;
    let different=false, off=false;
    for(let c=0;c<3;c++){
      if(a[pos+c]!==b[pos+c])different=true;
      if(inside){
        const err=Math.abs(patch[3*j+c]-b[pos+c]);
        sum+=err; peak=Math.max(peak,err); off ||= err!==0;
        if(active){
          selectedError+=err;
          sourceError+=Math.abs(patch[3*j+c]-a[pos+c]);
        }
      }
    }
    if(off)mismatch++;
    if(different){changed++;if(!active)outside++;}
  }
  assert.equal(selected,count);
  const mae=sum/(3*w*h);
  const result={width,height,bytes:png.length,png:sha(png),beforeRGB:sha(a),afterRGB:sha(b),
    patchRGB:sha(patch),selected,changed,outside,mismatch,mae,peak,
    markedBeforeMAE:sourceError/(3*selected),markedAfterMAE:selectedError/(3*selected)};
  assert.ok(changed>count*.8 && outside===0 && mae<1 && selectedError<sourceError*.1,JSON.stringify(result));
  return result;
}

async function check(browser,width,height,id) {
  const engine=browser.browserType().name(), mobile=width<500;
  const key=[engine,width,id].join('-'), path=s=>join(out,key+'-'+s);
  if(filter && !new RegExp(filter).test(key))return;
  const ctx=await browser.newContext({viewport:{width,height},locale:'en-US',hasTouch:mobile,isMobile:mobile,
    deviceScaleFactor:mobile?2:1,acceptDownloads:true,serviceWorkers:'block'});
  const fresh=await ctx.storageState();
  assert.deepEqual([fresh.cookies.length,fresh.origins.length],[0,0]);
  const rec={key,id,origin,version,engine,browser:browser.version(),width,height,fresh:true,reads:0,blocked:[],errors:[],assets:[],screenshots:{}};
  const pending=[];
  await ctx.route('**/*',route=>{
    const r=route.request(), u=new URL(r.url());
    if(u.protocol==='blob:' && u.origin===origin)return route.continue();
    if(u.origin===origin && r.method()==='GET' && !u.search && !r.postDataBuffer()){
      if(u.pathname==='/api/ai/status')return route.fulfill({json:{signedIn:false,configured:false}});
      if(/^\/(?:$|studio\/|images\/|_next\/static\/|__shipsite\/static\/|brand\/|favicon|site\.webmanifest|api\/auth\/(?:config|me)$)/.test(u.pathname)){
        rec.reads++;
        return route.continue();
      }
    }
    rec.blocked.push([r.method(),u.origin,u.pathname]);
    return route.abort();
  });
  // Capture the public URL inside this isolated browser without touching system clipboard.
  await ctx.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{
    writeText:async value=>{window.copiedSample=value;}
  }}));
  const page=await ctx.newPage(), l=s=>page.locator(s);
  const press=el=>mobile?el.tap():el.click();
  const center=el=>el.evaluate(node=>node.scrollIntoView({behavior:'instant',block:'center'}));
  const settle=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true)))));
  const snap=async (tag,node=page)=>{
    await settle();
    const bytes=await node.screenshot({path:path(tag+'.png'),animations:'disabled',scale:'css'});
    rec.screenshots[tag]=sha(bytes);
    return bytes;
  };
  page.setDefaultTimeout(17000);
  page.setDefaultNavigationTimeout(45000);
  page.on('pageerror',e=>rec.errors.push(e.message));
  page.on('response',r=>{
    const name=new URL(r.url()).pathname;
    if(!hashes.has(name))return;
    pending.push((async()=>{
      const entry={name,status:r.status(),worker:r.headers()['x-shipsite-worker-version']};
      rec.assets.push(entry);
      // Chromium may hand the entire response to a Blob without retaining a CDP copy.
      if (!name.includes('-')) return;
      try {entry.sha256=sha(await r.body());} catch {entry.interrupted=true;}
    })());
  });
  const card=l('[data-hero-compare="'+id+'"]'),slider=card.locator('input[type=range]');
  const go=l('[data-try-sample="'+id+'"]'), checkbox=l('#practice-select'), workspace=l('.studio-workspace[data-mode="manual"]');
  const area=areas[id];
  try{
    const doc=await page.goto(origin+'/');
    assert.equal(doc.status(),200);
    if(live)assert.equal(doc.headers()['x-shipsite-worker-version'],version);
    rec.home=sha(await doc.body());
    await l('.analytics-invite').waitFor();
    await page.evaluate(()=>document.fonts.ready);
    await page.waitForTimeout(275);
    rec.sections=await page.evaluate(()=>['.studio-cover','#practice','#batch'].map(s=>{
      const n=document.querySelector(s),r=n.getBoundingClientRect();
      return [s,r.y+scrollY,r.height,n.querySelector('h1,h2').textContent];
    }));
    const [hero,gallery,batch]=rec.sections;
    assert.ok(Math.abs(hero[1]+hero[2]-gallery[1])<1 && Math.abs(gallery[1]+gallery[2]-batch[1])<1);
    assert.deepEqual(await l('#practice [data-hero-compare]').evaluateAll(el=>el.map(n=>n.dataset.heroCompare)),ids);
    assert.equal(await l('.sample-rail,.field-test,.mark-guide,[data-preview-id],.practice-photos').count(),0);
    assert.equal(await l('footer a[href="/#practice"]').count(),1);
    assert.equal(await l('#examples-and-limits,#watermark-types').count(),2);
    assert.match(await l('.practice-note').innerText(),/AI-generated.*free Manual/);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    rec.initial=await page.evaluate(()=>performance.getEntriesByType('resource').filter(r=>r.name.includes('/studio/practice/')).map(r=>r.name));
    assert.deepEqual(rec.initial,[]);
    if(id==='portrait'){
      const [picker]=await Promise.all([page.waitForEvent('filechooser'),press(l('.studio-dropzone'))]);
      assert.equal(picker.isMultiple(),false);
      await picker.setFiles([]);
      rec.pickerWhileCard=true;
      await press(l('footer a[href="/#practice"]'));
      await page.waitForURL(origin+'/#practice');
    }
    await center(card);
    await slider.waitFor();
    await l('.analytics-invite').waitFor({state:'hidden'});
    assert.equal(await slider.inputValue(),String(area.split));
    assert.equal(await checkbox.isChecked(),true);
    rec.source=await card.locator('.coast-image').evaluate(async img=>{
      if(!img.src.startsWith('blob:'))throw Error('Expected a shared sample blob');
      const bytes=await (await fetch(img.src)).arrayBuffer();
      const hash=await crypto.subtle.digest('SHA-256',bytes);
      return Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('');
    });
    assert.equal(rec.source,hashes.get('/studio/practice/'+id+'.webp'));
    const before=await card.locator('.coast-image').evaluate(img=>{
      const c=Object.assign(document.createElement('canvas'),{width:img.naturalWidth,height:img.naturalHeight});
      c.getContext('2d').drawImage(img,0,0);
      return c.toDataURL().split(',')[1];
    });
    const original=Buffer.from(before,'base64');
    const box=await card.boundingBox(), point=f=>({x:box.x+box.width*f,y:box.y+box.height*.5});
    const start=area.split/100,finish=.21;
    if(mobile && engine==='chromium'){
      const cd=await ctx.newCDPSession(page);
      for(let i=0;i<=12;i++)await cd.send('Input.dispatchTouchEvent',{type:i?'touchMove':'touchStart',touchPoints:[point(start+(finish-start)*i/12)]});
      await cd.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      await cd.detach();
      rec.drag='touch';
    }else{
      const a=point(start),b=point(finish);
      await page.mouse.move(a.x,a.y);await page.mouse.down();await page.mouse.move(b.x,b.y,{steps:12});await page.mouse.up();
      rec.drag='mouse';
    }
    await settle();
    rec.split=[area.split,+await slider.inputValue()];
    assert.ok(Math.abs(rec.split[1]-finish*100)<=4,JSON.stringify(rec.split));
    await snap('drag');
    const toggle=name=>press(card.getByRole('button',{name,exact:true}));
    await toggle('Before');
    assert.equal(await slider.inputValue(),'100');
    const imgBefore=await snap('before',card);
    await toggle('After');
    assert.equal(await slider.inputValue(),'0');
    const imgAfter=await snap('after',card);
    assert.notEqual(sha(imgBefore),sha(imgAfter));
    await toggle('After');
    assert.equal(await slider.inputValue(),String(area.split));
    const zoom=card.locator('.sample-zoom');
    if(await zoom.count()){
      await press(zoom);assert.equal(await card.getAttribute('data-zoomed'),'true');
      rec.zoom=await card.locator('.coast-image').evaluate(el=>el.getBoundingClientRect().width*devicePixelRatio);
      assert.ok(rec.zoom<=area.width+1);
      await press(zoom);
    }
    await center(card);await snap('sample',card.locator('..'));
    if(id==='portrait'){
      for(const other of ids){
        const view=l('[data-hero-compare="'+other+'"]');
        await center(view);await view.locator('.hero-compare-range').waitFor();
      }
      await l('#practice').evaluate(el=>el.scrollIntoView({behavior:'instant'}));
      await settle();
      await snap('fold');
      await snap('gallery',l('#practice'));
    }
    await press(checkbox);assert.equal(await checkbox.isChecked(),false);
    await press(go);
    await workspace.waitFor();
    const canvas=l('canvas[data-selection-canvas]');
    await canvas.waitFor();
    await page.waitForTimeout(250);
    assert.equal(await workspace.getAttribute('data-step'),'select');
    assert.equal(await l('[data-mask-active]').count(),0);
    assert.equal(await l('[data-manual-repair]').isDisabled(),true);
    assert.equal(rec.assets.filter(a=>a.name.endsWith('-mask.png')).length,0);
    const unselected=Buffer.from(await canvas.evaluate(n=>n.toDataURL().split(',')[1]),'base64');
    const inputHash=async bytes=>sha(await sharp(bytes).removeAlpha().raw().toBuffer());
    rec.unselectedRGB=await inputHash(unselected);
    assert.equal(rec.unselectedRGB,await inputHash(original));
    await snap('unselected');
    await press(page.getByRole('button',{name:'New photo'}));
    await checkbox.waitFor();
    // The gallery remounts with its default on. Explicitly exercise both states.
    if(await checkbox.isChecked())await press(checkbox);
    assert.equal(await checkbox.isChecked(),false);
    await press(checkbox);
    assert.equal(await checkbox.isChecked(),true);
    await center(card);await slider.waitFor();
    await press(go);await workspace.waitFor();
    await l('[data-mask-active]').waitFor({state:'attached'});
    rec.selected=parseInt((await l('.manual-selection-count').textContent()).replaceAll(',',''),10);
    assert.equal(rec.selected,area.count);
    assert.equal(await workspace.getAttribute('data-step'),'marked');
    await canvas.waitFor();await page.waitForTimeout(275);
    await snap('selected');
    const repair=l(mobile?'[data-quick-repair]':'[data-manual-repair]');
    assert.equal((await repair.innerText()).trim(),'Repair Selection');
    const t=Date.now();
    await press(repair);await l('.studio-shell[data-state=success]').waitFor({timeout:40000});
    await l('[data-finish=detail]').waitFor();
    rec.repairMs=Date.now()-t;
    await page.waitForTimeout(250);
    await snap('repaired');
    const [download]=await Promise.all([page.waitForEvent('download'),press(l(mobile?'.studio-mobile-actions button:nth-child(2)':'[data-download-photo]'))]);
    await download.saveAs(path('export.png'));
    rec.export=await compare(id,original,await readFile(path('export.png')));
    await press(l('[data-finish=share]'));
    const selector=l('[aria-label="Example for a friend"]');
    assert.equal(await selector.inputValue(),id);
    assert.deepEqual(await selector.locator('option').evaluateAll(nodes=>nodes.map(n=>n.value)),ids);
    if(live){
      await press(page.getByRole('button',{name:'Copy sample link'}));
      await page.waitForFunction(()=>window.copiedSample);
      rec.link=await page.evaluate(()=>window.copiedSample);
      assert.equal(rec.link,origin+'/#try='+id);
      await snap('share');
    }
    await Promise.all(pending);
    for(const [name,expected] of hashes){
      if(!name.startsWith('/studio/practice/'+id))continue;
      const reads=rec.assets.filter(a=>a.name===name&&!a.interrupted);
      assert.ok(reads.length && reads.every(a=>a.status===200&&(a.sha256??rec.source)===expected&&(!live||a.worker===version)),name+JSON.stringify(reads));
    }
    assert.deepEqual(rec.errors,[]);
    assert.ok(rec.blocked.every(([method,host])=>method==='GET'&&host==='https://static.cloudflareinsights.com'),JSON.stringify(rec.blocked));
    console.log('PASS',key,rec.drag,rec.split,rec.selected,'pixels, changed',rec.export.changed,'patch MAE',rec.export.mae);
  }catch(e){
    rec.failure=e.stack;
    console.error('FAIL',key,e.message.slice(0,650));
    await snap('failure').catch(()=>{});
    process.exitCode=1;
  }finally{
    await ctx.close();
    await writeFile(join(out,key+'.json'),JSON.stringify(rec,null,2)+'\n');
  }
}
for(const [engine,w,h] of [[chromium,1440,900],[chromium,360,800],[webkit,390,844],[webkit,320,568]]){
  if(filter&&!ids.some(id=>new RegExp(filter).test([engine.name(),w,id].join('-'))))continue;
  const browser=await engine.launch();
  try{for(const id of ids)await check(browser,w,h,id);}
  finally{await browser.close();}
}
