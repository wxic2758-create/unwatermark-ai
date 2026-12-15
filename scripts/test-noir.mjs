// Real browser checks for a static, isolated loopback preview. Never target a remote site.
// NOIR_URL=http://127.0.0.1:4197 NOIR_CAPTURE=... PLAYWRIGHT_MODULE=... node scripts/test-noir.mjs
import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import sharp from 'sharp';

const {chromium,webkit} = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const origin = new URL(process.env.NOIR_URL || 'http://127.0.0.1:4197').origin;
assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/);
const dir=process.env.NOIR_CAPTURE;
if (dir) await mkdir(dir,{recursive:true});
const fixtures = ['wide','portrait'].map(size=>resolve('public/studio/dune-'+size+'.webp'));
const summaries=[];
const gallery = JSON.parse(await readFile('components/native/practice-gallery.json','utf8'));

async function journey(browser,width,height,mobile,coverChoice) {
  const chrome=browser.browserType()===chromium;
  const id=browser.browserType().name()+'-'+width+(coverChoice?'x'+height:'');
  const ctx=await browser.newContext({viewport:{width,height},hasTouch:mobile,isMobile:mobile,
    acceptDownloads:true,reducedMotion:'reduce',serviceWorkers:'block'});
  const errors=[],unexpected=[],downloads=[],checks=[];
  ctx.on('page',p=>{
    p.on('pageerror',e=>errors.push(e.message));
    p.on('console',msg=>{ if(msg.type()==='error')errors.push(msg.text().slice(0,140)); });
  });
  const page=await ctx.newPage();
  let offlineScene=false,slow=false,release;
  const ready=new Promise(done=>{release=done});
  await ctx.route('**/*',async route=>{
    const req=route.request(), u=new URL(req.url());
    if (u.protocol==='blob:' && u.origin===origin) return route.continue();
    if (u.origin!==origin||req.method()!=='GET'||u.href.includes('fixture-never-send')||
       (u.pathname.startsWith('/api/')&&!/^\/api\/(auth\/(me|config|google\/start)|ai\/status|pay\/status)$/.test(u.pathname))) {
      unexpected.push(u.origin+u.pathname); return route.abort();
    }
    if(offlineScene&&u.pathname.includes('/studio/dune-'))return route.fulfill({body:'',contentType:'image/webp'});
    if(slow&&req.resourceType()==='script')await ready;
    return route.continue();
  });
  const loc=s=>page.locator(s);
  const btn=name=>page.getByRole('button',{name,exact:true});
  const shot=async name=>{if(dir)await page.screenshot({path:join(dir,id+'-'+name+'.png')});};
  const input=loc('#dewatermarknow-photo-input'), cover=loc('.studio-dropzone'), compare=loc('.dune-compare');
  const pick=async (gesture,file)=>{
    const [chooser]=await Promise.all([page.waitForEvent('filechooser'),gesture()]);
    assert.equal(chooser.isMultiple(),false);
    await chooser.setFiles(file);
  };
  const visible=async (node,tag)=>{
    const b=await node.boundingBox();
    assert.ok(b&&b.width&&b.height&&b.x>=-1&&b.y>=-1&&b.x+b.width<=width+1&&b.y+b.height<=height+1,tag+JSON.stringify(b));
    return b;
  };
  const manual=async (w)=>{
    await loc('#tab-manual-free[aria-selected=true]').waitFor();
    await page.waitForFunction(w=>document.querySelector('[data-selection-canvas]')?.width===w,w);
    await page.waitForTimeout(175);
    assert.equal(await loc('.site-header').isVisible(),false);
    assert.equal(await page.evaluate(()=>window.scrollY),0);
    assert.equal(await loc('.studio-workspace').getAttribute('data-mode'),'manual');
  };
  const fits=async label=>{
    const w=await page.evaluate(()=>document.documentElement.scrollWidth);
    assert.ok(w<=width,label+' overflows '+w);
  };
  const download=async (button,format,w,h)=>{
    const [dl]=await Promise.all([page.waitForEvent('download'),button.click()]);
    const bytes=await readFile(await dl.path());
    const info=await sharp(bytes).metadata();
    assert.deepEqual([info.format,info.width,info.height],[format,w,h]);
    assert.ok(!dl.suggestedFilename().includes('fixture-never-send'));
    downloads.push([format,w,h]);
    return bytes;
  };
  const transfer=async (type,content='files')=>page.evaluate(({type,content})=>{
    const data=new DataTransfer();
    if(content==='files'||content==='mixed')data.items.add(new File(['test'],'broken.webp',{type:'image/webp'}));
    if(content!=='files')data.setData('text/uri-list','https://example.invalid/image.jpg');
    if(content==='mixed')data.setData('text/html','<img>');
    const target=document.querySelector('.studio-cover');
    const e=new Event(type,{bubbles:true,cancelable:true});
    Object.defineProperty(e,'dataTransfer',{value:data});
    target.dispatchEvent(e);
  },{type,content});
  const close=async()=>{await btn('New photo').click();await cover.waitFor();await page.waitForTimeout(140);};
  const bad={name:'fixture-never-send.png',mimeType:'image/png',buffer:Buffer.from([137,80,78,71,13,10,26,10,0,0])};
  page.setDefaultTimeout(7500);
  try {
    // Run before any successful cover load. WebKit can reuse a decoded image
    // from this page even when the next network response is intercepted.
    if (width === 390) {
      const avif = origin + '/studio/dune-portrait.avif';
      const original = origin + '/studio/dune-portrait.webp';
      await page.route(avif, route => route.fulfill({body:'broken', contentType:'image/avif'}));
      await page.route(original, route => route.fulfill({body:'broken', contentType:'image/webp'}));
      await page.goto(origin+'/?both-missing');
      await loc('a[data-shipsite-google-login]').waitFor();
      await compare.waitFor({state:'detached'});
      await visible(cover, 'photo picker when both cover formats fail');
      await page.unroute(original);
      let fallbacks = 0;
      const track = r => { if (r.url() === original) fallbacks++; };
      page.on('request', track);
      await page.goto(origin+'/?damaged-cover');
      await visible(compare, 'portrait fallback');
      assert.equal(await loc('.dune-image').evaluate(i=>i.currentSrc), original);
      assert.equal(fallbacks, 1);
      await compare.tap();
      assert.equal(await compare.getAttribute('aria-pressed'), 'true');
      page.off('request', track);
      await page.unroute(avif);
      checks.push('broken AVIF retries the original WebP once, double failure keeps the picker');
    }
    const response=await page.goto(origin+'/');
    assert.match(response.headers()['x-robots-tag']||'',/noindex/);
    await loc('a[data-shipsite-google-login]').waitFor();
    await page.evaluate(async()=>{await document.fonts.ready;await Promise.all([...document.querySelectorAll('.dune-scene img')].map(i=>i.decode()));});
    const chooser=await visible(cover,'chooser');
    await visible(compare,'patch');
    await visible(loc('.compare-invite'),'eye');
    const invite=loc('.analytics-invite');
    await invite.waitFor();
    const card=await visible(invite,'privacy choices');
    assert.equal(await invite.evaluate(e=>e.parentElement===document.body && getComputedStyle(e).position==='fixed'),true);
    assert.ok(card.x + card.width / 2 > width / 2 && card.x + card.width > width * .8,'right aligned');
    assert.deepEqual(await invite.locator('button, a, [tabindex]').allTextContents(),['No thanks','Allow analytics']);
    const plane=await loc('.dune-plane').boundingBox();
    const portrait=width<=height;
    const [x,y,w,h]=portrait?[640,490,36,80]:[1360,440,40,94];
    const scale=plane.width/(portrait?830:1585);
    const walker={x:plane.x+x*scale,y:plane.y+y*scale,width:w*scale,height:h*scale};
    for(const region of [walker,chooser,await compare.boundingBox(),await loc('.compare-invite').boundingBox(),await loc('.site-header').boundingBox()]){
      assert.ok(card.y>=region.y+region.height || card.y+card.height<=region.y ||
        card.x>=region.x+region.width || card.x+card.width<=region.x,'privacy choices must leave the tool unobstructed');
    }
    assert.equal(await invite.evaluate(e=>getComputedStyle(e).animationName),'none');
    await shot('first-visit');
    const accept=await visible(btn('Allow analytics'),'accept'),decline=await visible(btn('No thanks'),'decline');
    assert.ok(accept.y===decline.y && decline.x+decline.width<accept.x,'Allow analytics must be on the right');
    assert.equal(await btn('Allow analytics').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(248, 247, 244)');
    assert.ok(await invite.locator('button').evaluateAll(buttons=>buttons.every(el=>el.scrollWidth<=el.clientWidth && el.scrollHeight<=el.clientHeight)));
    assert.ok(accept.height>=44 && accept.height===decline.height && Math.abs(accept.width-decline.width)<1);
    assert.equal(await page.evaluate(()=>localStorage.getItem('dwn.analytics.v1')),null);
    checks.push('nonblocking first visit, reduced motion, equal choices, no implied consent');
    await fits('home');
    const selected=async expected=>assert.equal(await compare.getAttribute('aria-pressed'),String(expected));
    const patch=loc('.dune-patch');
    assert.match(await patch.evaluate(i=>i.currentSrc),new RegExp(portrait?'portrait-patch':'wide-patch'));
    if(mobile){
      await loc('.compare-invite').tap();await selected(true);await shot('compare');await compare.tap();await selected(false);
    }else{
      await loc('.compare-invite').hover();await page.mouse.down();await selected(true);await shot('compare');
      await page.mouse.move(12,10);await page.mouse.up();await selected(false);
      for(const key of ['Enter','Space']){
        await compare.focus();await page.keyboard.down(key);await selected(true);
        await page.keyboard.up(key);await selected(false);
      }
    }
    checks.push('responsive comparison, press and release or touch restore');
    if(coverChoice){
      const layout=()=>page.evaluate(()=>[scrollY,document.documentElement.scrollHeight,
        ...['.studio-cover','.dune-image','h1','.studio-dropzone','.dune-compare','.sample-section']
          .map(s=>document.querySelector(s).getBoundingClientRect().toJSON())]);
      const before=await layout();
      if(mobile)await btn(coverChoice).tap();else await btn(coverChoice).click();
      await invite.waitFor({state:'detached'});
      assert.deepEqual(await layout(),before);
      assert.equal(await page.evaluate(()=>localStorage.getItem('dwn.analytics.v1')),coverChoice==='No thanks'?'deny-v1':'allow-v1');
      assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
      checks.push('choice leaves cover geometry unchanged');
      summaries.push({id,version:browser.version(),width,height,mobile,checks,downloads,errors,unexpected});
      console.log('PASS',id,coverChoice,checks.length,'groups');
      return;
    }
    await transfer('dragover','link');await transfer('drop','mixed');
    assert.equal(await loc('[data-drag-active]').count(),0);
    await transfer('dragenter');await loc('[data-drag-active]').waitFor();
    assert.equal(await invite.isVisible(),false);
    await shot('drag');await transfer('dragleave');await loc('[data-drag-active]').waitFor({state:'detached'});
    await transfer('dragenter');await page.keyboard.press('Escape');
    await loc('[data-drag-active]').waitFor({state:'detached'});
    assert.equal(await page.evaluate(()=>window.scrollY),0);
    await transfer('drop');
    await loc('.dropzone-error').waitFor();
    await pick(()=>mobile?cover.tap():cover.press('Space'),{...bad,name:'unsupported.txt',mimeType:'text/plain'});
    await loc('.dropzone-error').waitFor();await shot('error');
    checks.push('links and images ignored, drag exit, Escape, invalid and unsupported files');
    if(chrome&&!mobile){
      const cdp=await ctx.newCDPSession(page);
      for(const type of ['dragEnter','dragOver','drop'])await cdp.send('Input.dispatchDragEvent',{
        type,x:Math.round(width*.79),y:Math.round(height*.33),data:{items:[],files:fixtures,dragOperationsMask:1}
      });
      checks.push('Chromium native drag dispatch, first of two disk files');
    }else await pick(()=>mobile?cover.tap():cover.press('Enter'),fixtures[0]);
    await manual(1585);
    await input.setInputFiles(bad);
    await loc('[data-stage-notice]').waitFor();
    assert.equal(await loc('[data-selection-canvas]').getAttribute('width'),'1585');
    await pick(()=>btn('Replace').click(),fixtures[0]);
    await loc('[data-stage-notice]').waitFor({state:'detached'});
    await manual(1585);
    await close();
    await pick(()=>cover.click({position:{x:18,y:25}}),fixtures[1]);
    await manual(830);await shot('opened');
    await input.setInputFiles(bad);
    await loc('[data-stage-notice]').waitFor();
    await close();
    await page.evaluate(bytes=>{
      const data=new DataTransfer();
      const file=new File([Uint8Array.from(atob(bytes),v=>v.charCodeAt(0))],'fixture-never-send.webp',{type:'image/webp'});
      data.items.add(file);
      const e=new Event('paste',{bubbles:true,cancelable:true});
      Object.defineProperty(e,'clipboardData',{value:data});window.dispatchEvent(e);
    },(await readFile(fixtures[0])).toString('base64'));
    await manual(1585);
    checks.push('picker whitespace, replace same file, damaged replacement keeps photo, paste');
    if(mobile){
      await loc('[data-selection-canvas]').tap();
      await loc('[data-mask-active]').waitFor();
      await btn('Undo').tap();
      await loc('[data-mask-active]').waitFor({state:'detached'});
      checks.push('touch brush and undo');
      await btn('Editing tools').tap();await page.waitForTimeout(140);
      await visible(btn('Back to photo'),'back');
      await shot('tools');await btn('Back to photo').tap();
      await btn('Editing tools').tap();await btn('Rectangle').tap();
    }else await btn('Rectangle').click();
    await page.waitForTimeout(180);
    const frame=await visible(loc('[data-selection-canvas]'),'canvas');
    const xy=(px,py)=>({x:frame.x+px*frame.width/1585,y:frame.y+py*frame.height/992});
    const p1=xy(1220,748),p2=xy(1483,804);
    if(chrome&&mobile) {
      const cdp=await ctx.newCDPSession(page);
      for(const [type,touchPoints] of [['touchStart',[p1]],['touchMove',[p2]],['touchEnd',[]]])
        await cdp.send('Input.dispatchTouchEvent',{type,touchPoints});
      checks.push('CDP touch rectangle');
    }else{
      await page.mouse.move(p1.x,p1.y);await page.mouse.down();await page.mouse.move(p2.x,p2.y,{steps:6});await page.mouse.up();
      checks.push('mouse rectangle');
    }
    const action=loc(mobile?'[data-quick-repair]':'[data-manual-repair]');
    await loc('[data-mask-active]').waitFor();
    await visible(action,'repair');await loc('[data-fit-letters]').click();
    await shot('fitted');
    await action.click();await loc('[data-finish=detail]').waitFor({timeout:30000});
    await page.waitForTimeout(140);await fits('result');
    assert.equal(await loc('[data-stage-notice]').count(),0,'Fit to text status must end before review');
    const save=loc(mobile?'.studio-mobile-actions button:nth-child(2)':'[data-download-photo]');
    await visible(save,'download');
    await btn('Hold original').focus();await page.keyboard.down('Space');
    await loc('.stage-badge-original').waitFor();await page.keyboard.up('Space');
    await btn('Split compare').click();
    await loc('[data-compare]').press('ArrowRight');
    assert.equal(await loc('[data-compare]').inputValue(),'51');
    await btn('Split compare').click();
    await download(save,'png',1585,992);
    await page.locator('[data-stage-notice]',{hasText:'Download started'}).waitFor();
    await visible(loc('[data-stage-notice]'),'download status');await shot('download');
    if (chrome && mobile && width===375) {
      await page.evaluate(()=>{
        const original=HTMLCanvasElement.prototype.toBlob;
        HTMLCanvasElement.prototype.toBlob=function(callback) {
          HTMLCanvasElement.prototype.toBlob=original;
          callback(null);
        };
      });
      await save.click();
      await page.locator('[data-stage-notice]',{hasText:'Could not create'}).waitFor();
      await visible(loc('[data-stage-notice]'),'download error');
      await download(save,'png',1585,992);
      checks.push('local encoding failure, in-view feedback and retry');
    }
    await loc('[data-finish=detail]').click();
    await loc('dialog.finish-room[open]').waitFor();await shot('detail');
    if(width>=375)await visible(loc('dialog .finish-primary'),'detail action');
    await loc('dialog .finish-primary').click();
    await loc('dialog [aria-label="Example for a friend"]').waitFor();
    assert.equal(await loc('dialog[open]').evaluate(el=>el.scrollTop),0);
    await visible(loc('dialog .detail-pair'),'comparison');await shot('share');
    await btn('Back to editor').click();
    if(!mobile && chrome)for(const format of ['jpeg','webp']){
      await btn(format.toUpperCase()).click();await download(save,format,1585,992);
    }
    checks.push('fit, repair, hold, split, download and status, detail, private sharing review');
    await close();
    if(!chrome && width===390){
      const source=origin+'/studio/practice/travel.webp';
      const gate=Promise.withResolvers();
      await page.route(source,async route=>{await gate.promise;await route.continue();});
      const travel=loc('[data-hero-compare=travel]');
      await travel.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
      try {
        await travel.locator('.coast-after img').evaluate(img=>img.decode());
        assert.equal(await travel.locator('.hero-compare-range').count(),0);
      } finally {gate.resolve();}
      await travel.locator('.hero-compare-range').waitFor();
      await page.unroute(source);
      // A late image must not paint over the right-hand row of stock marks.
      const v=await travel.boundingBox();
      const region={left:Math.round(v.x+v.width*.68),top:Math.round(v.y+v.height*.42),
        width:Math.floor(v.width*.15),height:Math.floor(v.height*.16)};
      const capture=async()=>{
        await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true)))));
        return sharp(await page.screenshot()).extract(region).removeAlpha().raw().toBuffer();
      };
      const split=await capture();
      await travel.getByRole('button',{name:'Before'}).tap();const original=await capture();
      await travel.getByRole('button',{name:'After'}).tap();const repaired=await capture();
      const distance=bytes=>bytes.reduce((total,v,i)=>total+Math.abs(v-repaired[i]),0);
      assert.ok(distance(original)>0 && distance(split)<distance(original)*.05);
      await travel.getByRole('button',{name:'After'}).tap();
      checks.push('late original does not cover the repaired half');
    }
    for(const sample of ['product','travel','social','portrait']){
      const card=loc('[data-hero-compare='+sample+']');
      await card.scrollIntoViewIfNeeded();
      const range=card.locator('.hero-compare-range');
      await range.waitFor();
      const viewport=await card.boundingBox();
      const patch=await card.locator('.coast-after img').boundingBox();
      assert.ok(patch.x>=viewport.x && patch.x+patch.width<=viewport.x+viewport.width &&
        patch.y>=viewport.y && patch.y+patch.height<=viewport.y+viewport.height, sample+' mark cropped');
      await range.press('ArrowRight');
      assert.equal(await range.inputValue(),String(gallery[sample].split+1));
      const zoom=card.locator('.sample-zoom');
      await zoom.click();
      assert.equal(await zoom.getAttribute('aria-pressed'),'true');
      await page.waitForFunction(([id,w])=>document.querySelector('[data-hero-compare='+id+'] .coast-after img').getBoundingClientRect().width>w,[sample,patch.width]);
      assert.ok(await card.locator('.coast-image').evaluate(img=>img.getBoundingClientRect().width*devicePixelRatio<=img.naturalWidth+1));
      await zoom.click();
      if(width===375)await shot('example-'+sample);
    }
    await loc('[data-try-sample=portrait]').click();await manual(gallery.portrait.width);await close();
    await loc('a.nav-link[href="/pricing/"]').click();
    await page.waitForURL(origin+'/pricing/');await fits('pricing');await shot('pricing');
    await loc('.site-header a[data-shipsite-google-login]').click();
    await page.getByRole('heading',{name:'Local preview'}).waitFor();
    await page.goto(origin+'/');await loc('a[data-shipsite-google-login]').waitFor();
    checks.push('all four practice images, range keyboard, editor, pricing and isolated sign-in');
    if(width===390 || width===320) {
      // Stop the JS bundles, leaving the native HTML and its early handlers
      // available, as they are on a congested mobile connection.
      slow=true;
      const sample=width===320 ? 'product' : 'portrait';
      const source='/studio/practice/'+sample+'.webp';
      let requests=0;
      page.on('request',req=>{ if(new URL(req.url()).pathname===source)requests++; });
      await page.goto(origin+'/?first-tap',{waitUntil:'commit'});
      await cover.waitFor();
      await loc('[data-try-sample='+sample+']').tap();
      await loc('.try-sample[aria-busy=true] .photo-pending').waitFor({timeout:2000});
      release();
      await manual(gallery[sample].width);
      assert.equal(requests,1,'reuse the preview and any in-flight request');
      const initial=await loc('.manual-selection-count').textContent();
      assert.equal(initial,gallery[sample].count.toLocaleString('en-US')+' px selected');
      await loc('[data-selection-canvas]').tap({position:{x:45,y:45}});
      await btn('Undo').tap();
      assert.equal(await loc('.manual-selection-count').textContent(),initial);
      checks.push('one early sample tap, exact selection after undo, no second photo request');
    }
    if(chrome&&!mobile) {
      const seen=Promise.withResolvers(), gate=Promise.withResolvers();
      await page.route(origin+'/studio/practice/portrait-patch.webp',async route=>{
        seen.resolve();
        await gate.promise;
        return route.continue();
      });
      await page.reload({waitUntil:'domcontentloaded'});
      const portrait=loc('[data-hero-compare=portrait]');
      await portrait.scrollIntoViewIfNeeded();
      await portrait.locator('.coast-status').waitFor();
      try {
        await Promise.race([seen.promise,page.waitForTimeout(1800).then(()=>{throw Error('patch fetch delayed until interaction')})]);
        assert.equal(await portrait.getByRole('button',{name:'After'}).count(),0,'Do not offer an unloaded comparison');
      } finally {gate.resolve();}
      await portrait.getByRole('button',{name:'After'}).click();
      await portrait.locator('.coast-after img').evaluate(img=>img.decode());
      await page.unroute(origin+'/studio/practice/portrait-patch.webp');
      checks.push('slow comparison layer fetched before use, controls gated');
      offlineScene=true;await page.goto(origin+'/?missing');await loc('a[data-shipsite-google-login]').waitFor();
      await compare.waitFor({state:'detached'});await visible(cover,'photo fallback');
      await shot('image-failure');
      offlineScene=false;slow=true;
      await page.goto(origin+'/?slow',{waitUntil:'commit'});
      await cover.waitFor();await pick(()=>cover.click(),fixtures[0]);
      await loc('.studio-dropzone[aria-busy=true] .photo-pending').waitFor({timeout:2000});
      release();await manual(1585);
      checks.push('unavailable imagery, picker before JS hydration');
    }
    assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
    summaries.push({id,version:browser.version(),width,height,mobile,checks,downloads,errors,unexpected});
    console.log('PASS',id,downloads,checks.length,'groups');
  } catch (error) {
    console.error(id,checks,errors,unexpected);await shot('failed');throw error;
  } finally { release();await ctx.close(); }
}
for(const engine of [chromium,webkit]){
  const browser=await engine.launch();
  try{
    for(const [width,height] of [[1280,720],[375,667],[390,844],[320,568]])await journey(browser,width,height,width<700);
    for(const [width,height,choice] of [[1440,900,'Allow analytics'],[1280,600,'No thanks'],[844,390,'Allow analytics'],[568,320,'No thanks']])
      await journey(browser,width,height,width<900,choice);
  }finally {await browser.close();}
}
if(dir)await writeFile(join(dir,'journeys.json'),JSON.stringify(summaries,null,2)+'\n');
