// Browser regression for the built editor. Uses only isolated loopback mocks.
// Run: npm run build && PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/test-editor-ux.mjs
// Omit PLAYWRIGHT_MODULE if Playwright is installed in the project.
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
import { readFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { setTimeout as pause } from 'node:timers/promises';
import sharp from 'sharp';
import { unzipSync } from 'fflate';
import { join, resolve, extname } from 'node:path';
import assert from 'node:assert/strict';
const root=resolve(process.cwd(),'dist');
const image=await sharp({ create: { width:512, height:512, channels:3, background:'#347968' } }).png().toBuffer();
const output=await mkdtemp(join(tmpdir(),'dwn-editor-ux-'));
const mime={'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript','.json':'application/json','.png':'image/png','.avif':'image/avif','.webp':'image/webp','.jpg':'image/jpeg','.svg':'image/svg+xml','.txt':'text/plain'};
// The browser sees the deployment origin, but every byte comes from disk or a fixture.
const origin='https://dewatermarknow.com';
const production=!(await readFile(join(root,'index.html'),'utf8')).match(/name="robots" content="[^"]*noindex/);
// A UI update can finish before its asynchronous consent check and POST.
// Wait for the observed request rather than assuming a render is a network barrier.
async function expectObserved(read, expected) {
  const deadline=Date.now()+3000;
  let actual=read();
  while (expected.length && actual.length<expected.length && Date.now()<deadline) {
    await pause(10);
    actual=read();
  }
  assert.deepEqual(actual,expected);
}
function expectEvents(read, expected) { return expectObserved(read,production?expected:[]); }
function expectCount(read, expected) {
  return expectEvents(()=>Array(read()).fill(true),Array(expected).fill(true));
}
async function staticResponse(route,url) {
  let file=resolve(root,'.'+url.pathname);
  if(url.pathname.endsWith('/'))file=join(file,'index.html');
  if(!file.startsWith(root+'/'))return route.abort();
  try { return await route.fulfill({body:await readFile(file),contentType:mime[extname(file)]||'application/octet-stream'}); }
  catch { return route.fulfill({status:404}); }
}
let browser;
try{
 browser=await chromium.launch({headless:true,proxy:{server:'http://127.0.0.1:1'}});
 async function fixture({signedIn=true,credits=3,viewport={width:1440,height:900},hasTouch=false,failure='none',openSample=true,optIn=true,externalEnabled=false,fixtureOrigin=origin,privacy,analyticsFault,pollGate,statusGate,authGate,storage}={}){
  const ctx=await browser.newContext({viewport,hasTouch,serviceWorkers:'block'});
  if(privacy)await ctx.addInitScript(mode=>{
    if(mode==='gpc')Object.defineProperty(navigator,'globalPrivacyControl',{get:()=>true});
    if(mode==='dnt')Object.defineProperty(navigator,'doNotTrack',{get:()=>'1'});
    if(mode==='storage-read')Object.defineProperty(window,'localStorage',{get(){throw Error('unavailable');}});
    if(mode==='storage-write')Storage.prototype.setItem=function(){throw Error('unavailable');};
  },privacy);
  if(externalEnabled)await ctx.addInitScript(()=>Object.defineProperty(navigator,'webdriver',{get:()=>false}));
  if(optIn)await ctx.addInitScript(()=>{
    if(localStorage.getItem('dwn.analytics.v1')===null)localStorage.setItem('dwn.analytics.v1','allow-v1');
  });
  if(analyticsFault) await ctx.addInitScript(fault => {
    const original = window.fetch;
    window.fetch = (...args) => {
      if (args[0] === '/api/_site/events') {
        if (fault === 'throw') throw Error('fixture failure');
        return Promise.reject(Error('fixture failure'));
      }
      return original(...args);
    };
  }, analyticsFault);
  if(signedIn)await ctx.addCookies([{name:'shipsite_session_hint',value:'1',url:fixtureOrigin,sameSite:'Lax'}]);
  // Cloud flow fixtures simulate a member who explicitly chose AI in this tab.
  if (signedIn && openSample && !storage) storage = 'ai';
  if(storage)await ctx.addInitScript(setting => {
    if(setting === 'blocked'){
      Object.defineProperty(window,'sessionStorage',{get(){throw new DOMException('Unavailable','SecurityError')}});
    }else{
      sessionStorage.setItem('dwn.editor.mode',setting);
    }
  },storage);
  const page=await ctx.newPage();
  const result={page,ctx,analyticsChecks:0,posts:0,gets:0,imageGets:0,events:[],mirrors:[],external:0,errors:[],payloads:[]};
  page.on('pageerror',e=>result.errors.push(e.message));
  await ctx.route('**/*',async route=>{
   const u=new URL(route.request().url());
   if(u.href==='https://plausible.shipsolo.io/api/event'){
     assert.ok(externalEnabled && production);
     assert.equal(route.request().headers().referer,undefined);
     assert.equal(route.request().headers().cookie,undefined);
     result.mirrors.push(route.request().postDataJSON());
     return route.fulfill({status:202});
   }
   if(u.origin!==fixtureOrigin){result.external++;return route.abort();}
   if(u.pathname==='/api/ai/status'){
     await statusGate;
     if(failure==='status')return route.fulfill({status:503,json:{error:'unavailable'}});
     return route.fulfill({json:{configured:true,signedIn,balance:credits,signupCredits:3,globalLimited:false,tiers:{standard:{credits:1,model:'fal-ai/flux-2/turbo/edit'},pro_hd:{credits:3,model:'fal-ai/flux-pro/kontext',includesHd:true},upscale:{credits:1,model:'fal-ai/recraft/upscale/crisp'}}}});}
   if(u.pathname==='/api/auth/config'||u.pathname==='/api/auth/me')await authGate;
   if(u.pathname==='/api/auth/config')return route.fulfill({json:{sign_in_ready:true,provider:'google'}});
   if(u.pathname==='/api/auth/me')return route.fulfill({json:signedIn?{signedIn:true,user:{email:'fixture@example.invalid',name:'Fixture User',picture:null},plan:'free',subscription:false}:{signedIn:false}});
   if(u.pathname==='/api/_site/events'){const req=route.request();
     assert.equal(req.headers().referer,undefined);
     assert.equal(req.headers().cookie,undefined);
     assert.ok(production,'Preview must never request analytics');
     assert.equal(req.headers()['x-analytics-consent'],'allow-v1');
     if(req.method()==='HEAD'){
       result.analyticsChecks++;
       if(privacy==='transient' && result.analyticsChecks===1)return route.abort();
       return route.fulfill({status:204,headers:privacy==='http-only'?{}:{'X-Analytics-Consent':'allow-v1'}});
     }
     const data=req.postDataJSON();
     assert.ok(!JSON.stringify(data).includes('fixture'));
     result.events.push(data);return route.fulfill({json:{ok:true},headers:externalEnabled?{'X-Analytics-Plausible':'enabled-v1'}:{}});}
   if(u.pathname==='/api/ai/upscale'||u.pathname==='/api/ai/remove-watermark'){
     result.posts++;
     assert.equal(route.request().method(),'POST');
     const body=route.request().postDataJSON();
     assert.equal(body.rightsConfirmed,true);
     assert.match(body.imageDataUrl,/^data:image\/(png|jpeg);base64,/);
     assert.deepEqual(Object.keys(body).sort(),u.pathname==='/api/ai/upscale'?['imageDataUrl','rightsConfirmed']:['imageDataUrl','rightsConfirmed','tier']);
     result.payloads.push(body);
     credits--;
     if(failure==='submit-network')return route.abort('failed');
     if(failure==='submit-html')return route.fulfill({status:502,contentType:'text/html',body:'<html>Gateway error</html>'});
     if(failure==='submit-json')return route.fulfill({status:502,json:{error:'bad_gateway'}});
     return route.fulfill({status:202,json:{jobId:'test-hd',tier:'upscale',stage:'upscaling',status:'IN_QUEUE',creditsCost:1,balance:credits}});
   }
   if(u.pathname==='/api/ai/jobs/test-hd'){
      await pollGate;
      assert.equal(route.request().method(),'GET');result.gets++;
      if(failure==='expired-poll')return route.fulfill({json:{jobId:'test-hd',tier:'upscale',stage:'failed',status:'FAILED',error:'result_expired',refunded:false,balance:credits}});
      if(failure==='poll'&&result.gets<=4)return route.fulfill({status:502,json:{error:'ai_upstream_error'}});
      if(failure==='terminal'||(failure==='poll-terminal'&&result.gets>4)){
       if(failure==='poll-terminal'&&result.gets<=4)return route.fulfill({status:502,json:{error:'ai_upstream_error'}});
       credits=3;return route.fulfill({json:{jobId:'test-hd',tier:'upscale',stage:'failed',status:'FAILED',error:'content_policy_violation',refunded:true,balance:credits}});
      }
      if(failure==='poll-terminal'&&result.gets<=4)return route.fulfill({status:502,json:{error:'ai_upstream_error'}});
      return route.fulfill({json:{jobId:'test-hd',tier:'upscale',stage:'completed',status:'COMPLETED',imageUrl:'/api/ai/jobs/test-hd/image',balance:credits}});
   }
   if(u.pathname==='/api/ai/jobs/test-hd/image'){
     result.imageGets++;
     if(failure==='expired-image')return route.fulfill({status:410,json:{error:'result_expired'}});
     if(failure==='image'&&result.imageGets===1)return route.fulfill({status:502,body:'mock failure'});
     return route.fulfill({status:200,contentType:'image/png',body:image});
   }
   if(u.pathname.startsWith('/api/'))return route.fulfill({json:{ok:true}});
   return staticResponse(route,u);
  });
  await page.goto(fixtureOrigin+'/?utm_source=google&code=fixture#label');
  if(!openSample)return result;
  if(signedIn)await page.locator('[data-shipsite-account="signed-in"]').first().waitFor({state:'attached'});
  await page.locator('#practice-select').uncheck();
  await page.locator('[data-try-sample="product"]').click();
  await page.locator('[data-studio-workspace="active"]').waitFor();
  await page.locator(signedIn?'[data-ai-rights-confirmation]':'[data-manual-repair]').waitFor();
  return result;
 }

 const failures=[];
 async function check(testName, fn){
   if(process.env.EDITOR_UX_TEST_FILTER && !testName.includes(process.env.EDITOR_UX_TEST_FILTER)) return;
   try{await fn();console.log('PASS',testName)}
   catch(e){failures.push([testName,e.message]);console.error('FAIL',testName,e.message)}
 }
 const expectMode = (page, mode) => page.locator(`#tab-${mode}[aria-selected="true"]`).waitFor();
 const photoFile = {name:'fixture.png', mimeType:'image/png', buffer:image};
 for (const inputMethod of ['picker', 'drop', 'paste', 'sample']) {
  await check(`Anonymous ${inputMethod} defaults to Manual and keeps explicit choices`, async () => {
   const f = await fixture({signedIn:false, openSample:false});
   const {page,ctx} = f;
   try {
    await page.locator('[data-shipsite-google-login]').first().waitFor({state:'attached'});
    const input = page.locator('#dewatermarknow-photo-input');
    await input.setInputFiles({...photoFile, buffer:Buffer.from('invalid')});
    await page.locator('.dropzone-error').waitFor();
    if(inputMethod === 'picker'){
      const chooser = page.waitForEvent('filechooser');
      await page.locator('.dropzone-upload-btn').click();
      await (await chooser).setFiles(photoFile);
    }else if(inputMethod === 'sample'){
      await page.locator('#practice-select').uncheck();
      await page.locator('[data-try-sample="product"]').click();
    }else{
      await page.evaluate(({method, bytes}) => {
        const transfer = new DataTransfer();
        transfer.items.add(new File([new Uint8Array(bytes)],'fixture.png',{type:'image/png'}));
        const target = document.querySelector('.studio-dropzone');
        target.dispatchEvent(method === 'drop'
          ? new DragEvent('drop',{bubbles:true,dataTransfer:transfer})
          : new ClipboardEvent('paste',{bubbles:true,clipboardData:transfer}));
      }, {method:inputMethod,bytes:[...image]});
    }
    await expectMode(page, 'manual-free');
    await page.locator('#tab-manual-free').click();
    await expectEvents(()=>f.events.filter(e=>e.event==='image_selected').map(e=>e.props),[{
      workspace:'single', source:inputMethod, mode:'local', format:inputMethod==='sample'?'webp':'png',
    }]);
    await expectCount(()=>f.events.filter(e=>e.event==='mode_selected').length,0);
    await page.locator('#tab-ai-auto').click();
    // Painting opens the manual controls for this image only.
    await page.locator('[data-selection-canvas]').click();
    await expectMode(page, 'manual-free');
    const replace = page.waitForEvent('filechooser');
    await page.getByRole('button',{name:'Replace',exact:true}).click();
    await (await replace).setFiles(photoFile);
    await expectMode(page, 'ai-auto');
    await page.getByRole('button',{name:/New photo/}).click();
    await page.locator('#practice-select').uncheck();
    await page.locator('[data-try-sample="product"]').click();
    await expectMode(page, 'ai-auto');
    await page.reload();
    await input.setInputFiles(photoFile);
    await expectMode(page, 'ai-auto');
    await page.locator('#tab-manual-free').click();
    await input.setInputFiles(photoFile);
    await expectMode(page,'manual-free');
    await expectEvents(()=>f.events.filter(e=>e.event==='mode_selected').map(e=>e.props.mode),['ai_standard','local']);
    await expectEvents(()=>f.events.filter(e=>e.event==='image_selected').map(e=>e.props.mode),['local','ai_standard','ai_standard','ai_standard','local']);
    assert.equal(f.posts,0);
   } finally {await ctx.close();}
  });
 }
 // Hold each independent status source until after image decode. Responses
 // are explicitly released so the checks do not depend on network timing.
 for(const first of ['auth','ai']){
  for(const choice of [null,'ai-auto','manual-free']){
   await check(`Fast guest decode, ${first} responds first, choice ${choice ?? 'default'}`,async()=>{
    const auth = Promise.withResolvers();
    const ai = Promise.withResolvers();
    const f=await fixture({signedIn:false,openSample:false,authGate:auth.promise,statusGate:ai.promise});
    try {
     await f.page.locator('#dewatermarknow-photo-input').setInputFiles(photoFile);
     await expectMode(f.page,'manual-free');
     if(choice)await f.page.locator('#tab-'+choice).click();
     const expected=choice ?? 'manual-free';
     for(const source of [first,first==='auth'?'ai':'auth']){
      const endpoint=source==='auth'?'/api/auth/config':'/api/ai/status';
      const response=f.page.waitForResponse(res=>res.url().endsWith(endpoint));
      (source==='auth'?auth:ai).resolve();
      await (await response).finished();
      await expectMode(f.page,expected);
     }
     await f.page.locator('[data-ai-credits-badge][href]').waitFor();
     await expectMode(f.page,expected);
     await expectEvents(()=>f.events.filter(e=>e.event==='image_selected').map(e=>e.props.mode),['local']);
     await expectEvents(()=>f.events.filter(e=>e.event==='mode_selected').map(e=>e.props.mode),choice==='ai-auto'?['ai_standard']:[]);
     assert.equal(f.posts,0);
    }finally{auth.resolve();ai.resolve();await f.ctx.close();}
   });
  }
 }
 for(const first of ['auth','ai','neither']){
  await check(`Member without a mode choice starts in Manual with ${first} status already available`,async()=>{
   const auth=Promise.withResolvers();
   const ai=Promise.withResolvers();
   const f=await fixture({signedIn:true,openSample:false,authGate:auth.promise,statusGate:ai.promise});
   try{
    if(first==='auth'){
     auth.resolve();
     await f.page.locator('[data-shipsite-account="signed-in"]').first().waitFor({state:'attached'});
    }else if(first==='ai'){
     const response=f.page.waitForResponse(res=>res.url().endsWith('/api/ai/status'));
     ai.resolve();
     await (await response).finished();
    }
    await f.page.locator('#dewatermarknow-photo-input').setInputFiles(photoFile);
    await expectMode(f.page,'manual-free');
    if(first==='neither'){
     await f.page.locator('[data-selection-canvas]').click();
     await f.page.locator('[data-manual-repair]:enabled').waitFor();
    }
    auth.resolve();ai.resolve();
    await f.page.locator('[data-shipsite-account="signed-in"]').first().waitFor({state:'attached'});
    await f.page.locator('.studio-topup-link').waitFor();
    await expectMode(f.page,'manual-free');
    if(first==='neither')assert.ok(await f.page.locator('[data-manual-repair]').isEnabled());
    await expectEvents(()=>f.events.filter(e=>e.event==='image_selected').map(e=>e.props.mode),['local']);
    await expectCount(()=>f.events.filter(e=>e.event==='mode_selected').length,0);
    assert.equal(f.posts,0);
   }finally{auth.resolve();ai.resolve();await f.ctx.close();}
  });
 }
 for(const storage of ['blocked','invalid','ai','manual']){
  await check(`Unavailable AI status with ${storage} session storage`,async()=>{
   const f=await fixture({signedIn:false,openSample:false,failure:'status',storage});
   try{
    await f.page.locator('#dewatermarknow-photo-input').setInputFiles(photoFile);
    await expectMode(f.page,storage==='ai'?'ai-auto':'manual-free');
    await f.page.locator('#tab-ai-auto').click();
    await f.page.locator('.studio-ai-prerequisite button').waitFor();
    const replace = f.page.waitForEvent('filechooser');
    await f.page.getByRole('button',{name:'Replace',exact:true}).click();
    await (await replace).setFiles(photoFile);
    await expectMode(f.page,'ai-auto');
    assert.equal(f.posts,0);
   }finally{await f.ctx.close();}
  });
 }
 await check('Local Batch previews one photo, processes the rest and downloads only current repairs',async()=>{
   const f=await fixture({signedIn:false,openSample:false});
   try {
     const batch=f.page.locator('#batch-workspace');
     assert.equal(await batch.count(),0);
     assert.equal(await f.page.locator('footer a[href="/batch/"]').count(),1);
     await f.page.locator('#batch-link[href="/batch/"]').click();
     await f.page.waitForURL(origin+'/batch/');
     assert.equal(await f.page.locator('#dewatermarknow-photo-input').count(),0);
     assert.equal(await batch.locator('.studio-cover').count(),0);
     assert.equal(await batch.locator('[data-step=empty] .editor-stage button').innerText(),'Choose photos');
     const photo = {...photoFile,name:'沙丘.png'};
     await batch.locator('input[type=file]').setInputFiles([photo,photo,photo]);
     const canvas=batch.locator('.studio-canvas-col .editor-stage [data-batch-selection]');
     await canvas.scrollIntoViewIfNeeded();
     // This solid-colour fixture has no mark. Exercise the explicit original full-box path.
     await batch.getByLabel('Repair method').selectOption('classic');
     const queue=batch.locator('.batch-queue li button');
     assert.equal(await queue.count(),3);
     assert.equal(await queue.first().getAttribute('aria-current'),'true');
     const zip=batch.locator('[data-download-zip]');
     const preview=batch.getByRole('button',{name:'Repair and preview'});
     const hint=batch.locator('[data-stage-notice]');
     await zip.click();
     await hint.filter({hasText:'Repair a photo before downloading'}).waitFor();
     await preview.click();
     await hint.filter({hasText:'Tap the watermark'}).waitFor();
     await canvas.click();
     assert.equal(await batch.locator('[data-corner]').count(),4);
     const box=await canvas.boundingBox();
     await f.page.mouse.move(box.x+box.width*.3,box.y+box.height*.35);
     await f.page.mouse.down();
     await f.page.mouse.move(box.x+box.width*.45,box.y+box.height*.42);
     await f.page.mouse.up();
     await batch.getByRole('button',{name:'Undo',exact:true}).click();
     await batch.getByRole('button',{name:'Redo',exact:true}).click();
     await preview.dblclick();
     await batch.getByRole('button',{name:'Confirm & process 2 photos'}).waitFor();
     assert.equal(await batch.locator('[data-status=ready]').count(),1);
     assert.equal(await batch.getByRole('button',{name:'Split compare'}).getAttribute('aria-pressed'),'true');
     assert.equal(await batch.locator('[data-compare]').inputValue(),'50');
     const toggle=batch.getByRole('button',{name:'Split compare'});
     const initial=await toggle.boundingBox();
     await toggle.click();
     assert.deepEqual(await toggle.boundingBox(),initial);
     await f.page.mouse.click(initial.x+initial.width/2,initial.y+initial.height/2);
     assert.equal(await toggle.getAttribute('aria-pressed'),'true');
     const download=async (expected,retry=false)=>{
       const [file]=await Promise.all([f.page.waitForEvent('download'),
         retry ? zip.dispatchEvent('click',{detail:2}) : zip.click()]);
       assert.equal(file.suggestedFilename(),'dewatermarknow-repaired.zip');
       const entries=unzipSync(await readFile(await file.path()));
       assert.deepEqual(Object.keys(entries),expected);
       for(const bytes of Object.values(entries)){
         const {format,width,height}=await sharp(bytes).metadata();
         assert.deepEqual([format,width,height],['png',512,512]);
       }
     };
     await f.page.evaluate(()=>{
       const create=URL.createObjectURL;
       URL.createObjectURL=blob=>{
         if(blob.type!=='application/zip')return create(blob);
         URL.createObjectURL=create;
         throw Error('Simulated archive failure');
       };
     });
     await zip.click();
     await batch.locator('.batch-status-line').filter({hasText:'Could not create the ZIP'}).waitFor();
     // A fast touch retry is reported as the second click on mobile Chromium.
     await download(['沙丘-repaired.png'],true);
     await f.page.evaluate(()=>{
       const original=HTMLCanvasElement.prototype.toBlob;
       HTMLCanvasElement.prototype.toBlob=function(done){
         HTMLCanvasElement.prototype.toBlob=original;
         done(null);
       };
     });
     await batch.getByRole('button',{name:'Confirm & process 2 photos'}).click();
     await batch.getByRole('button',{name:'Retry 1 photo'}).waitFor();
     assert.equal(await queue.nth(1).getAttribute('data-status'),'failed');
     assert.equal(await queue.last().getAttribute('data-status'),'ready');
     await download(['沙丘-repaired.png','沙丘-repaired (2).png']);
     await batch.getByRole('button',{name:'Retry 1 photo'}).click();
     await batch.locator('.batch-status-line').filter({hasText:'3 ready'}).waitFor();
     assert.equal(await batch.getAttribute('data-state'),'success');
     await download(['沙丘-repaired.png','沙丘-repaired (2).png','沙丘-repaired (3).png']);
     await queue.last().click();
     await batch.getByRole('button',{name:'Repair again'}).waitFor();
     assert.equal(await batch.locator('.split-divider,[data-compare],.compare-inline-group').count(),0);
     await batch.getByRole('button',{name:'Repair again'}).click();
     await canvas.press('ArrowRight');
     await batch.locator('.batch-status-line').filter({hasText:'2 ready · 1 pending'}).waitFor();
     await download(['沙丘-repaired.png','沙丘-repaired (2).png']);
     await batch.getByRole('button',{name:'Remove photo'}).click();
     await batch.getByRole('button',{name:'Remove photo'}).click();
     await batch.getByRole('button',{name:'Remove repair'}).click();
     await download(['沙丘-repaired.png']);
     await batch.getByRole('button',{name:'Remove photo'}).click();
     await batch.getByRole('button',{name:'Cancel'}).click();
     assert.equal(await queue.count(),1);
     await batch.getByRole('button',{name:'Remove photo'}).click();
     await batch.getByRole('button',{name:'Remove repair'}).click();
     assert.equal(await zip.count(),0);
     await expectEvents(()=>f.events.filter(e=>e.event==='image_selected').map(e=>e.props.workspace),['batch','batch','batch']);
     assert.ok(f.events.filter(e=>e.props.workspace==='batch').every(e=>e.path==='/batch/'));
     assert.equal(f.posts,0);
   } finally {await f.ctx.close();}
 });
 await check('Space repeats prevent scrolling, drag pans canvas and focused controls retain native Space',async()=>{
   const f=await fixture();const {page,ctx}=f;
   try{
    const canvas=page.locator('canvas[data-selection-canvas]');
    const frame=page.locator('.editor-canvas-frame');
    const zoomIn=page.getByRole('button',{name:'Zoom in'});
    await zoomIn.click();await zoomIn.click();await zoomIn.click();
    assert.equal(await page.locator('.zoom-readout').innerText(),'175%');
    await page.evaluate(()=>window.scrollTo(0,120));
    await page.waitForTimeout(100);
    const stage=await page.locator('.editor-stage').boundingBox();
    // Pointer returns from mouse-focused zoom button to canvas area.
    const x=stage.x+stage.width*0.5,y=Math.min(700,stage.y+stage.height*0.48);
    await page.mouse.move(x,y);
    const startY=await page.evaluate(()=>scrollY);
    const oldTransform=await frame.evaluate(el=>el.style.transform);
    await page.keyboard.down('Space');
    const scrollYs=[await page.evaluate(()=>scrollY)];
    for(let i=0;i<10;i++){await page.keyboard.down('Space');await page.waitForTimeout(25);scrollYs.push(await page.evaluate(()=>scrollY));}
    await page.mouse.down();
    await page.mouse.move(x+95,y+85,{steps:7});
    const dragTransform=await frame.evaluate(el=>el.style.transform);
    for(let i=0;i<8;i++){await page.keyboard.down('Space');await page.waitForTimeout(25);scrollYs.push(await page.evaluate(()=>scrollY));}
    await page.mouse.up();await page.keyboard.up('Space');await page.waitForTimeout(120);
    scrollYs.push(await page.evaluate(()=>scrollY));
    assert.ok(scrollYs.every(v=>v===startY),'Space actually scrolled page: '+JSON.stringify({startY,scrollYs}));
    assert.notEqual(oldTransform,dragTransform,'Pan transform must change');
    assert.equal(await page.locator('[data-mask-active]').count(),0,'Pan must not paint mask');
    // Focus input and button while pointer remains over canvas; native controls win.
    const checkbox=page.locator('[data-ai-rights-confirmation]');
    assert.equal(await checkbox.isChecked(),false);
    await checkbox.focus();
    await page.keyboard.press('Space');
    assert.equal(await checkbox.isChecked(),true);
    const priorZoom=await page.locator('.zoom-readout').innerText();
    await page.getByRole('button',{name:'Zoom out'}).focus();
    await page.keyboard.press('Tab');
    assert.equal(await zoomIn.evaluate(el=>el===document.activeElement),true,'Tab navigation focuses Zoom in');
    const stageNow=await page.locator('.editor-stage').boundingBox();
    await page.mouse.move(stageNow.x+stageNow.width*0.5,Math.min(700,stageNow.y+stageNow.height*.48));
    await page.keyboard.press('Space');
    assert.notEqual(await page.locator('.zoom-readout').innerText(),priorZoom);
    assert.deepEqual(f.errors,[]);
    console.log('Space proof',JSON.stringify({startY,scrollYs,oldTransform,dragTransform}));
   }finally{await ctx.close();}
 });
 for(const scenario of ['poll','image','poll-terminal','terminal']){
  await check('Pending job recovery '+scenario,async()=>{
   const f=await fixture({failure:scenario});const{page,ctx}=f;
   try{
    await page.locator('[data-ai-rights-confirmation]').check();
    const remove=page.locator('[data-ai-auto-remove]');
    await remove.click();
    const recovery=page.locator('[data-ai-task-recovery]');
    if(scenario==='terminal'){
      await page.getByText(/AI result did not pass our content safety checks/).first().waitFor({timeout:15000});
      assert.equal(await recovery.count(),0);
      assert.equal(f.posts,1);
      assert.equal(await remove.isDisabled(),false);
    }else{
      await recovery.waitFor({timeout:18000});
      assert.equal(f.posts,1);
      assert.equal(f.gets,scenario.startsWith('poll')?4:1);
      assert.equal(await remove.isDisabled(),true);
      assert.equal(await page.locator('[data-ai-upscale]').isDisabled(),true);
      await page.screenshot({path:join(output,'recovery-'+scenario+'.png')});
      await page.locator('#tab-manual-free').click();
      for(const card of await page.locator('.manual-tool-card').all()) assert.equal(await card.isDisabled(),true,'Manual tool must be locked during pending recovery');
      assert.equal(await page.locator('[data-manual-repair]').isDisabled(),true);
      const manualStage=await page.locator('.editor-stage').boundingBox();
      const px=manualStage.x+manualStage.width*.5,py=Math.min(600,manualStage.y+manualStage.height*.48);
      await page.mouse.move(px,py);await page.mouse.down();await page.mouse.move(px+70,py+45,{steps:7});await page.mouse.up();
      await page.waitForTimeout(60);
      assert.equal(await page.locator('[data-mask-active]').count(),0,'Pending direct canvas brush must not paint mask');
      assert.match(await page.locator('.manual-selection-count').innerText(),/Paint or box/);
      assert.equal(await page.getByRole('button',{name:'Undo',exact:true}).isDisabled(),true);
      await page.keyboard.press('b');await page.keyboard.press('r');await page.keyboard.press('Control+z');
      assert.equal(await page.locator('[data-mask-active]').count(),0);
      await page.locator('#tab-ai-auto').click();
      const preGets=f.gets;
      await page.locator('[data-ai-resume]').click();
      if(scenario==='poll-terminal'){
       await page.getByText(/AI result did not pass our content safety checks/).first().waitFor({timeout:15000});
      }else{
       await page.getByText(/AI-edited result ready/).first().waitFor({timeout:15000});
       await page.locator('[data-ai-output-disclosure]').waitFor();
      }
      assert.equal(await recovery.count(),0);
      assert.equal(f.posts,1);
      assert.equal(f.gets,preGets+1);
      if(scenario==='image')assert.equal(f.imageGets,2);
      assert.equal(await remove.isDisabled(),false);
    }
    await expectEvents(()=>f.events.filter(e=>e.event==='task_start').map(e=>e.props.mode),['ai_standard']);
    await expectEvents(()=>f.events.filter(e=>e.event==='repair_failed').map(e=>e.props.reason),scenario.includes('terminal')?['moderation']:[]);
    await expectCount(()=>f.events.filter(e=>e.event==='task_complete').length,scenario.includes('terminal')?0:1);
    assert.deepEqual(f.errors,[]);
   }finally{await ctx.close();}
  });
 }
 for (const failure of ['expired-poll','expired-image']) {
  await check('24-hour expiry '+failure+' unlocks editor without resubmitting',async()=>{
    const f=await fixture({failure});const{page,ctx}=f;
    try{
      await page.getByText(/Cloud results can be retrieved for 24 hours/).waitFor();
      await page.locator('[data-ai-rights-confirmation]').check();
      const remove=page.locator('[data-ai-auto-remove]');
      await remove.click();
      await page.getByText(/24-hour access window has expired/).waitFor({timeout:15000});
      assert.equal(f.posts,1);
      assert.equal(f.gets,1);
      await expectEvents(()=>f.events.filter(e=>e.event==='repair_failed').map(e=>e.props.reason),['expired']);
      assert.equal(f.imageGets,failure==='expired-image'?1:0);
      assert.equal(await page.locator('[data-ai-task-recovery]').count(),0);
      assert.equal(await remove.isDisabled(),false);
      assert.deepEqual(f.errors,[]);
    }finally{await ctx.close();}
  });
 }
 for (const scenario of ['submit-network','submit-html','submit-json']) {
  await check('Ambiguous submission '+scenario+' warns before retry',async()=>{
    const f=await fixture({failure:scenario}); const {page,ctx}=f;
    try {
      await page.locator('[data-ai-rights-confirmation]').check();
      await page.locator('[data-ai-auto-remove]').click();
      await page.getByText("We couldn't confirm whether the AI request started. Check your credit balance before retrying.").waitFor({timeout:15000});
      assert.equal(f.posts,1);
      assert.equal(f.gets,0);
      await expectCount(()=>f.events.filter(e=>e.event==='repair_failed').length,0);
      assert.equal(await page.locator('[data-ai-task-recovery]').count(),0);
      assert.deepEqual(f.errors,[]);
    } finally { await ctx.close(); }
  });
 }
 await check('Sign-in and pricing new tabs preserve editor',async()=>{
   const guest=await fixture({signedIn:false,analyticsFault:'throw'});
   try{
     const link=guest.page.locator('[data-ai-google-signin][data-ai-credits-badge]');
     await link.waitFor();assert.equal(await link.getAttribute('target'),'_blank');
     const [newTab]=await Promise.all([guest.ctx.waitForEvent('page'),link.click()]);
     await newTab.waitForLoadState();
     assert.match(newTab.url(),/\/api\/auth\/google\/start/);
     assert.equal(await guest.page.locator('[data-studio-workspace="active"]').count(),1);
     await newTab.close();assert.equal(guest.posts,0);
   }finally{await guest.ctx.close();}
   const member=await fixture({analyticsFault:'reject'});
   try{
     const link=member.page.locator('.studio-topup-link');
     assert.equal(await link.getAttribute('target'),'_blank');
     const [newTab]=await Promise.all([member.ctx.waitForEvent('page'),link.click()]);
     await newTab.waitForLoadState();
     assert.match(newTab.url(),/\/pricing\/?$/);
     assert.equal(await member.page.locator('[data-studio-workspace="active"]').count(),1);
     await newTab.close();assert.equal(member.posts,0);
   }finally{await member.ctx.close();}
 });
 await check('AI provenance survives local edits and follows history, reset and replacement',async()=>{
   const f=await fixture();const {page,ctx}=f;
   try{
     const file=page.locator('#dewatermarknow-photo-input');
     const disclosure=page.locator('[data-ai-output-disclosure]');
     const undo=page.getByRole('button',{name:'Undo',exact:true});
     const redo=page.getByRole('button',{name:'Redo',exact:true});
     const reset=page.getByRole('button',{name:'Reset',exact:true});
     // Use a small, fully synthetic photo; all provider routes are loopback mocks.
     await file.setInputFiles({name:'synthetic.png',mimeType:'image/png',buffer:image});
     await page.locator('.studio-dims-chip').filter({hasText:'512 × 512 px'}).waitFor();
     assert.equal(await disclosure.count(),0);
     await page.locator('[data-ai-rights-confirmation]').check();
     await page.locator('[data-ai-auto-remove]').click();
     await disclosure.waitFor();
     assert.equal(await disclosure.innerText(),'AI-edited');
     await page.locator('#tab-manual-free').click();
     const brush=page.getByRole('button',{name:'Brush',exact:true});
     const canvas=page.locator('canvas[data-selection-canvas]');
     const repair=page.locator('[data-manual-repair]');
     async function localRepair(){
       await brush.click();
       await canvas.scrollIntoViewIfNeeded();
       const rect=await canvas.boundingBox();
       const x=rect.x+rect.width*.35,y=rect.y+rect.height*.42;
       await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+35,y+15,{steps:5});await page.mouse.up();
       await page.locator('[data-mask-active]').waitFor();
       await repair.click();
       await page.getByText(/Repair complete\. Toggle Split Compare/).first().waitFor({timeout:15000});
     }
     await localRepair();
     for(const format of ['png','jpeg','webp']){
      await page.getByRole('button',{name:format.toUpperCase(),exact:true}).click();
      await Promise.all([page.waitForEvent('download'),
        production && page.waitForResponse(res=>res.url().endsWith('/api/_site/events') && res.request().postDataJSON()?.event==='export'),
        page.locator('[data-download-photo]').click()]);
    }
    await expectEvents(()=>f.events.filter(e=>e.event.startsWith('export')).map(e=>[e.event,e.props.format]),
      ['png','jpeg','webp'].flatMap(format=>[['export_requested',format],['export',format]]));
    await page.evaluate(()=>{HTMLCanvasElement.prototype.toBlob=function(callback){callback(null);};});
    await page.locator('[data-download-photo]').click();
    await page.getByText(/Could not create the WEBP file/).first().waitFor();
    await expectCount(()=>f.events.filter(e=>e.event==='export_requested').length,4);
    await expectCount(()=>f.events.filter(e=>e.event==='export').length,3);
    assert.equal(await disclosure.innerText(),'AI-edited','Local repair must not erase AI provenance');
     await undo.click();await disclosure.waitFor(); // undo local repair
     await undo.click();await disclosure.waitFor(); // undo mask stroke
     await undo.click();await disclosure.waitFor({state:'hidden'}); // undo AI edit
     await redo.click();await disclosure.waitFor(); // redo AI edit
     await redo.click();await disclosure.waitFor(); // redo mask stroke
     await redo.click();await disclosure.waitFor(); // redo local repair
     await reset.click();await disclosure.waitFor({state:'hidden'});
     await undo.click();await disclosure.waitFor(); // undo reset restores the AI-derived result
     await redo.click();await disclosure.waitFor({state:'hidden'});
     await undo.click();await disclosure.waitFor();
     // Replacing the photo clears provenance and the prior edit history.
     const replacement=await sharp({create:{width:480,height:480,channels:3,background:'#586581'}}).png().toBuffer();
     await file.setInputFiles({name:'replacement.png',mimeType:'image/png',buffer:replacement});
     await page.locator('.studio-dims-chip').filter({hasText:'480 × 480 px'}).waitFor();
     assert.equal(await disclosure.count(),0);
     assert.equal(await undo.isDisabled(),true);
     assert.equal(await redo.isDisabled(),true);
     await localRepair();
     assert.equal(await disclosure.count(),0,'A new local-only photo must not be labeled AI-edited');
     assert.equal(f.posts,1,'Local editing and history must not issue AI requests');
     assert.deepEqual(f.errors,[]);
   }finally{await ctx.close();}
 });
 await check('Explicit AI tier changes count once per new tier',async()=>{
   const f=await fixture();
   try{
     const select=tier=>f.page.locator('[data-ai-tier="'+tier+'"]').click();
     const change=tier=>Promise.all([production && f.page.waitForResponse(res=>res.url().endsWith('/api/_site/events') &&
       res.request().postDataJSON()?.event==='mode_selected'),select(tier)]);
     await select('standard');
     await change('pro_hd');
     await select('pro_hd');
     await change('standard');
     await expectEvents(()=>f.events.filter(e=>e.event==='mode_selected').map(e=>e.props.mode),['ai_pro_hd','ai_standard']);
   }finally{await f.ctx.close();}
 });
 const homeGeometry = page => page.evaluate(() => {
   const root=document.documentElement;
   return [scrollX,scrollY,root.scrollWidth,root.scrollHeight,
     ...['.studio-cover','.dune-image','.cover-message h1','.studio-dropzone','.dune-compare','.sample-section']
       .map(selector => document.querySelector(selector).getBoundingClientRect().toJSON())];
 });
 await check('Refreshing before answering leaves the picker usable without opting in',async()=>{
   const f=await fixture({signedIn:false,openSample:false,optIn:false,viewport:{width:390,height:844}});
   const {page}=f;
   try{
     const card=page.locator('.analytics-invite');
     await card.waitFor();
     await page.evaluate(()=>document.fonts.ready);
     const home=await homeGeometry(page);
     await page.reload({waitUntil:'domcontentloaded'});
     await page.reload({waitUntil:'domcontentloaded'});
     await card.waitFor();
     await page.evaluate(()=>document.fonts.ready);
     assert.deepEqual(await homeGeometry(page),home);
     assert.equal(await page.evaluate(()=>localStorage.getItem('dwn.analytics.v1')),null);
     const [chooser]=await Promise.all([page.waitForEvent('filechooser'),page.locator('.studio-dropzone').click()]);
     await chooser.setFiles(photoFile);
     await expectMode(page,'manual-free');
     assert.equal(await card.isVisible(),false);
     assert.equal(await page.evaluate(()=>localStorage.getItem('dwn.analytics.v1')),null);
     assert.equal(f.analyticsChecks,0);
     assert.deepEqual(f.events,[]);
   }finally{await f.ctx.close();}
 });
 for(const accept of [false,true]){
  await check('First visit: '+(accept?'accept':'decline')+' persists without replaying anything',async()=>{
   const f=await fixture({signedIn:false,openSample:false,optIn:false});
   const {page,ctx}=f;
   try{
     const invite=page.getByRole('complementary',{name:'Help improve the editor'});
     const choice=()=>page.evaluate(()=>localStorage.getItem('dwn.analytics.v1'));
     await invite.waitFor();
     await page.evaluate(()=>document.fonts.ready);
     const home=await homeGeometry(page);
     assert.equal(await choice(),null);
     assert.equal(await page.evaluate(()=>document.activeElement===document.body),true);
     assert.equal(await page.locator('[aria-modal=true],dialog[open]').count(),0);
     assert.deepEqual(await invite.locator('button, a, [tabindex]').allTextContents(),['No thanks','Allow analytics']);
     await page.keyboard.press('Tab');
     assert.equal(await page.evaluate(()=>document.activeElement.textContent),'No thanks');
     if(accept)await page.keyboard.press('Tab');
     assert.equal(await page.evaluate(()=>document.activeElement.textContent),accept?'Allow analytics':'No thanks');
     assert.equal(await page.evaluate(()=>document.activeElement.matches(':focus-visible')),true);
     await page.keyboard.press('Enter');
     await invite.waitFor({state:'hidden'});
     assert.deepEqual(await homeGeometry(page),home);
     assert.equal(await choice(),accept?'allow-v1':'deny-v1');
     assert.equal(await page.evaluate(()=>scrollY),0);
     assert.equal(f.analyticsChecks,0);
     assert.deepEqual(f.events,[]);
     const expected=[];
     for(const path of ['/','/about/']){
       if(path==='/')await page.reload();else await page.goto(origin+path);
       await page.locator('.analytics-invite').waitFor({state:'detached'});
       if(accept)expected.push(path);
       await expectEvents(()=>f.events.map(e=>e.path),expected);
       assert.equal(await choice(),accept?'allow-v1':'deny-v1');
     }
     await page.getByRole('button',{name:'Analytics preferences'}).click();
     await page.getByRole('button',{name:accept?'Withdraw consent':'Accept analytics'}).click();
     assert.equal(await choice(),accept?'deny-v1':'allow-v1');
     await page.goto(origin+'/');
     await page.locator('.analytics-invite').waitFor({state:'detached'});
     if(!accept)expected.push('/');
     await expectEvents(()=>f.events.map(e=>e.path),expected);
     await expectCount(()=>f.analyticsChecks,expected.length);
     assert.deepEqual(f.mirrors,[]);assert.deepEqual(f.errors,[]);assert.equal(f.external,0);
   }finally{await ctx.close();}
  });
 }
 await check('Consent changes across tabs without losing the editor or replaying earlier activity',async()=>{
   const f=await fixture({signedIn:false,openSample:false,optIn:false});const {page,ctx}=f;
   try{
     await page.locator('.analytics-invite').waitFor();
     await page.locator('#dewatermarknow-photo-input').setInputFiles(photoFile);
     await expectMode(page,'manual-free');
     assert.equal(await page.locator('.analytics-invite').isVisible(),false);
     assert.equal(await page.evaluate(()=>localStorage.getItem('dwn.analytics.v1')),null);
     assert.equal(f.analyticsChecks,0);
     const launcher=page.getByRole('button',{name:'Analytics preferences'});
     await launcher.focus();await launcher.press('Enter');
     await page.getByRole('button',{name:'Reject analytics'}).click();
     assert.equal(await launcher.evaluate(el=>el===document.activeElement),true);
     await launcher.click();await page.getByRole('button',{name:'Accept analytics'}).click();
     assert.deepEqual(f.events,[]);
     await page.locator('#tab-ai-auto').click();
     await expectEvents(()=>f.events.map(e=>e.event),['mode_selected']);
     const second=await ctx.newPage();await second.goto(origin+'/about/');
     await expectEvents(()=>f.events.map(e=>e.event),['mode_selected','page_view']);
     await second.getByRole('button',{name:'Analytics preferences'}).click();
     await second.getByRole('button',{name:'Withdraw consent'}).click();
     await page.locator('#tab-manual-free').click();
     await expectMode(page,'manual-free');
     assert.equal(await page.locator('[data-selection-canvas]').count(),1);
     await expectEvents(()=>f.events.map(e=>e.event),['mode_selected','page_view']);
   }finally{await ctx.close();}
 });
 for(const privacy of ['dnt','gpc','storage-read','storage-write','http-only']){
  await check('Analytics disabled for '+privacy,async()=>{
    const f=await fixture({signedIn:false,openSample:false,optIn:false,privacy});
    try{
      const {page}=f;
      if(['dnt','gpc','storage-read'].includes(privacy)){
        await page.locator('.analytics-invite').waitFor({state:'detached'});
        assert.equal(f.analyticsChecks,0);
      }
      await page.getByRole('button',{name:'Analytics preferences'}).click();
      const accept=page.getByRole('button',{name:'Accept analytics'});
      if(privacy==='gpc'||privacy==='dnt')assert.ok(await accept.isDisabled());
      else await accept.click();
      await page.locator('#dewatermarknow-photo-input').setInputFiles(photoFile);
      await expectMode(page,'manual-free');
      await page.locator('#tab-ai-auto').click();
      await expectMode(page,'ai-auto');
      assert.deepEqual(f.events,[]);assert.deepEqual(f.mirrors,[]);
    }finally{await f.ctx.close();}
  });
 }
 await check('Explicit HTTP denial silences later operations for this document only',async()=>{
   const f=await fixture({privacy:'http-only',signedIn:false,openSample:false});
   try{
     const {page}=f;
     const launcher=page.getByRole('button',{name:'Analytics preferences'});
     await launcher.click();
     if(production)await page.getByText(/Collection is off for this page/).waitFor();
     await launcher.click();
     await page.locator('#dewatermarknow-photo-input').setInputFiles(photoFile);
     await expectMode(page,'manual-free');
     for(const tab of ['ai-auto','manual-free','ai-auto'])await page.locator('#tab-'+tab).click();
     await launcher.click();
     await page.getByRole('button',{name:'Withdraw consent'}).click();
     assert.equal(await page.evaluate(()=>localStorage.getItem('dwn.analytics.v1')),'deny-v1');
     await launcher.click();await page.getByRole('button',{name:'Accept analytics'}).click();
     await page.locator('#tab-manual-free').click();
     await expectCount(()=>f.analyticsChecks,1);
     assert.deepEqual(f.events,[]);assert.deepEqual(f.mirrors,[]);
     await page.reload();
     await expectCount(()=>f.analyticsChecks,2);
   }finally{await f.ctx.close();}
 });
 await check('A failed permission request leaves the next action eligible',async()=>{
   const f=await fixture({privacy:'transient',signedIn:false,openSample:false});
   try{
     await expectCount(()=>f.analyticsChecks,1);
     await f.page.locator('#dewatermarknow-photo-input').setInputFiles(photoFile);
     await expectMode(f.page,'manual-free');
     await expectEvents(()=>f.events.map(e=>e.event),['image_selected']);
     await f.page.locator('#tab-ai-auto').click();
     await expectEvents(()=>f.events.map(e=>e.event),['image_selected','mode_selected']);
     await expectCount(()=>f.analyticsChecks,3);
   }finally{await f.ctx.close();}
 });
 await check('External projection uses a local opt-in substitute only',async()=>{
   const f=await fixture({signedIn:false,externalEnabled:true,openSample:false});
   try{
     const {page}=f;
     await page.locator('#dewatermarknow-photo-input').setInputFiles(photoFile);
     await expectMode(page,'manual-free');
     await page.locator('#tab-ai-auto').click();
     await page.locator('#tab-manual-free').click();
     if(production)await page.waitForFunction(()=>performance.getEntriesByType('resource')
       .filter(e=>e.name==='https://plausible.shipsolo.io/api/event').length===2);
     await expectEvents(()=>f.mirrors,[
       {name:'pageview',domain:'dewatermarknow.com',url:origin+'/'},
       {name:'image_selected',domain:'dewatermarknow.com',url:origin+'/',props:{workspace:'single',source:'non_sample'}},
     ]);
   }finally{await f.ctx.close();}
 });
 await check('An operation retains its original consent across decode',async()=>{
   const f=await fixture({signedIn:false,optIn:false,openSample:false});
   try{
     const {page}=f;
     await page.evaluate(()=>{
       const original=HTMLImageElement.prototype.decode;
       HTMLImageElement.prototype.decode=async function(){
         if(this.src.startsWith('blob:'))await new Promise(resolve=>{window.releaseFixtureDecode=resolve;});
         return original.call(this);
       };
     });
     const upload=()=>page.locator('#dewatermarknow-photo-input').setInputFiles(photoFile);
     const release=()=>page.evaluate(()=>{window.releaseFixtureDecode();delete window.releaseFixtureDecode;});
     const preferences=page.getByRole('button',{name:'Analytics preferences'});
     await upload();
     await page.waitForFunction(()=>!!window.releaseFixtureDecode);
     await preferences.click();await page.getByRole('button',{name:'Accept analytics'}).click();
     await release();await expectMode(page,'manual-free');
     await upload();await page.waitForFunction(()=>!!window.releaseFixtureDecode);
     await preferences.click();await page.getByRole('button',{name:'Withdraw consent'}).click();
     await preferences.click();await page.getByRole('button',{name:'Accept analytics'}).click();
     await release();await expectMode(page,'manual-free');
     assert.deepEqual(f.events,[]);
   }finally{await f.ctx.close();}
 });
 await check('Withdrawing during an AI attempt suppresses its delayed completion',async()=>{
   const gate=Promise.withResolvers();
   const f=await fixture({pollGate:gate.promise,viewport:{width:390,height:844}});
   try{
     const {page}=f;
     await page.locator('[data-ai-rights-confirmation]').check();
     const submitted=page.waitForResponse(res=>res.url().endsWith('/api/ai/remove-watermark'));
     await page.locator('[data-ai-auto-remove]').click();
     await submitted;
     const launcher=page.getByRole('button',{name:'Analytics preferences'});
     await launcher.click();
     const bounds=await page.locator('#analytics-options').boundingBox();
     assert.ok(bounds.x>=0 && bounds.x+bounds.width<=390);
     assert.equal(await launcher.evaluate(el=>!!el.closest('footer')),true);
     for(const choice of await page.locator('#analytics-options button').all()){
       const style=await choice.evaluate(el=>({height:el.getBoundingClientRect().height,border:getComputedStyle(el).borderTopWidth}));
       assert.ok(style.height>=44 && parseFloat(style.border)>=1);
     }
     const policy=page.locator('#analytics-options a');
     assert.equal(await policy.getAttribute('target'),'_blank');
     assert.equal(await policy.getAttribute('rel'),'noopener noreferrer');
     await page.getByRole('button',{name:'Withdraw consent'}).click();
     await launcher.click();await page.getByRole('button',{name:'Accept analytics'}).click();
     gate.resolve();
     await page.getByText(/AI-edited result ready/).first().waitFor();
     assert.equal(f.events.filter(e=>e.event==='task_complete').length,0);
     await expectCount(()=>f.events.filter(e=>e.event==='task_start').length,1);
   }finally{gate.resolve();await f.ctx.close();}
 });
 await check('Wrong origin disables all optional collection even after acceptance',async()=>{
   const f=await fixture({fixtureOrigin:'https://wrong-fixture.invalid',externalEnabled:true,signedIn:false});
   try{
     await f.page.locator('#tab-ai-auto').click();
     await expectMode(f.page,'ai-auto');
     assert.deepEqual(f.events,[]);assert.deepEqual(f.mirrors,[]);
   }finally{await f.ctx.close();}
 });
 await check('Local cancellation and terminal failure have separate outcomes',async()=>{
   const f=await fixture({signedIn:false,openSample:false});const {page,ctx}=f;
   try{
     const tiny=await sharp({create:{width:8,height:8,channels:3,background:'#337799'}}).png().toBuffer();
     await page.locator('#dewatermarknow-photo-input').setInputFiles({...photoFile,buffer:tiny});
     await page.locator('[data-selection-canvas]').click();
     // Observe the real Cancel button as soon as the running UI mounts.
     await page.evaluate(()=>{
       const observer=new MutationObserver(()=>{
         const cancel=[...document.querySelectorAll('button')].find(b=>b.textContent==='Cancel'&&b.offsetWidth);
         if(cancel){ observer.disconnect();cancel.click(); }
       });
       observer.observe(document.body,{childList:true,subtree:true});
     });
     const repair=page.locator('[data-manual-repair]');
     await repair.click();
     await page.getByText('Repair cancelled.',{exact:true}).first().waitFor();
     await expectCount(()=>f.events.filter(e=>e.event==='repair_failed').length,0);
     // Deterministic local rendering failure after the real attempt starts.
     await page.evaluate(()=>{
       const prototype=CanvasRenderingContext2D.prototype;
       const original=prototype.getImageData;
       prototype.getImageData=function(){prototype.getImageData=original;throw Error('fixture readback unavailable');};
     });
     await repair.click();
     await page.getByText(/Cannot repair this area/).first().waitFor();
     await expectEvents(()=>f.events.filter(e=>e.event==='repair_failed').map(e=>e.props.reason),['local']);
     await expectCount(()=>f.events.filter(e=>e.event==='task_complete').length,0);
   }finally{await ctx.close();}
 });
 await check('Mobile editing tools jump, result download and account header fit',async()=>{
   const f=await fixture({viewport:{width:390,height:844},hasTouch:true});const {page,ctx}=f;
   try{
    const jump=page.locator('.studio-mobile-actions button').first();
    await jump.waitFor();
    assert.ok((await jump.boundingBox()).y<844);
    const trigger=page.locator('[data-shipsite-account="signed-in"]>button');
    await trigger.waitFor();
    const bounds=await trigger.boundingBox();
    assert.ok(bounds.x+bounds.width<=390,'Account trigger clipped');
    await trigger.click();
    const signout=page.locator('[data-shipsite-sign-out]');
    await signout.waitFor();
    const signoutBox=await signout.boundingBox();
    assert.ok(signoutBox.x+signoutBox.width<=390,'Account menu clipped');
    await trigger.click();
    await jump.click();await page.waitForTimeout(350);
    const pane=await page.locator('.studio-sidebar').boundingBox();
    assert.ok(pane.y>=0&&pane.y<250,'Editing tools failed jump: '+JSON.stringify(pane));
    await page.locator('[data-ai-rights-confirmation]').check();
    await page.locator('[data-ai-auto-remove]').click();
    await page.getByText(/AI-edited result ready/).first().waitFor({timeout:15000});
    const dl=page.locator('.studio-mobile-actions button').nth(1);
    await dl.waitFor();
    const dlbox=await dl.boundingBox();
    assert.ok(dlbox.y>=0&&dlbox.y+dlbox.height<=844,'Result download button not visible after completion');
    const canvas=await page.locator('canvas[data-selection-canvas]').boundingBox();
    assert.ok(canvas.y>=-20&&canvas.y<844,'Result canvas not visible after completion');
    const toggle=page.getByRole('button',{name:'Split compare'});
    const undo=page.getByRole('button',{name:'Undo',exact:true});
    const geometry=()=>Promise.all([toggle.boundingBox(),undo.boundingBox(),page.locator('.editor-canvas-frame').boundingBox()]);
    const initial=await geometry();
    const {x,y,width,height}=initial[0];
    const tap=()=>page.touchscreen.tap(x+width/2,y+height/2);
    await tap();
    assert.equal(await toggle.getAttribute('aria-pressed'),'true');
    assert.deepEqual(await geometry(),initial);
    await tap();
    assert.equal(await toggle.getAttribute('aria-pressed'),'false');
    await page.screenshot({path:join(output,'mobile-result.png')});
    const [download]=await Promise.all([page.waitForEvent('download'),dl.click()]);
    assert.match(download.suggestedFilename(),/dewatermarknow-repaired/);
    assert.equal(f.posts,1);
    assert.deepEqual(f.errors,[]);
   }finally{await ctx.close();}
 });
 if(failures.length){console.error('FAILED TESTS',JSON.stringify(failures));process.exitCode=1}
}finally{await browser?.close();}
