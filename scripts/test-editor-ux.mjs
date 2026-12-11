// Browser regression for the built editor. Uses only isolated loopback mocks.
// Run: npm run build && PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/test-editor-ux.mjs
// Omit PLAYWRIGHT_MODULE if Playwright is installed in the project.
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
import { createServer } from 'node:http';
import { readFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import sharp from 'sharp';
import { join, resolve, extname } from 'node:path';
import assert from 'node:assert/strict';
const root=resolve(process.cwd(),'dist');
const image=await sharp({ create: { width:512, height:512, channels:3, background:'#347968' } }).png().toBuffer();
const output=await mkdtemp(join(tmpdir(),'dwn-editor-ux-'));
const mime={'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript','.json':'application/json','.png':'image/png','.webp':'image/webp','.jpg':'image/jpeg','.svg':'image/svg+xml','.txt':'text/plain'};
const server=createServer(async(req,res)=>{
 try{
  const url=new URL(req.url,'http://127.0.0.1');
  const rel=decodeURIComponent(url.pathname).replace(/^\/+/, '');
  let path=resolve(root,rel || 'index.html');
  if(url.pathname.endsWith('/') && rel)path=join(path,'index.html');
  if(!path.startsWith(root+'/'))throw Error('path');
  const bytes=await readFile(path);
  res.writeHead(200,{'content-type':mime[extname(path)]||'application/octet-stream'});res.end(bytes)
 }catch{res.writeHead(404);res.end('not found')}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin='http://127.0.0.1:'+server.address().port;
let browser;
try{
 browser=await chromium.launch({headless:true});
 async function fixture({signedIn=true,credits=3,viewport={width:1280,height:900},failure='none'}={}){
  const ctx=await browser.newContext({viewport,serviceWorkers:'block'});
  if(signedIn)await ctx.addCookies([{name:'shipsite_session_hint',value:'1',url:origin,sameSite:'Lax'}]);
  const page=await ctx.newPage();
  const result={page,ctx,posts:0,gets:0,imageGets:0,events:[],external:0,errors:[],payloads:[]};
  page.on('pageerror',e=>result.errors.push(e.message));
  await ctx.route('**/*',async route=>{
   const u=new URL(route.request().url());
   if(u.origin!==origin){result.external++;return route.abort();}
   if(u.pathname==='/api/ai/status')return route.fulfill({json:{configured:true,signedIn,balance:credits,signupCredits:3,globalLimited:false,tiers:{standard:{credits:1,model:'fal-ai/flux-2/turbo/edit'},pro_hd:{credits:3,model:'fal-ai/flux-pro/kontext',includesHd:true},upscale:{credits:1,model:'fal-ai/recraft/upscale/crisp'}}}});
   if(u.pathname==='/api/auth/config')return route.fulfill({json:{sign_in_ready:true,provider:'google'}});
   if(u.pathname==='/api/auth/me')return route.fulfill({json:signedIn?{signedIn:true,user:{email:'fixture@example.invalid',name:'Fixture User',picture:null},plan:'free',subscription:false}:{signedIn:false}});
   if(u.pathname==='/api/_site/events'){result.events.push(route.request().postDataJSON());return route.fulfill({json:{ok:true}});}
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
   return route.continue();
  });
  await page.goto(origin+'/');
  await page.locator('[data-sample-id="coffee"]').click();
  await page.locator('[data-studio-workspace="active"]').waitFor();
  await page.locator('[data-ai-rights-confirmation]').waitFor();
  return result;
 }

 const failures=[];
 async function check(testName, fn){
   if(process.env.EDITOR_UX_TEST_FILTER && !testName.includes(process.env.EDITOR_UX_TEST_FILTER)) return;
   try{await fn();console.log('PASS',testName)}
   catch(e){failures.push([testName,e.message]);console.error('FAIL',testName,e.message)}
 }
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
    assert.equal(await page.locator('.pill-badge-mask').count(),0,'Pan must not paint mask');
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
      assert.equal(await page.locator('.pill-badge-mask').count(),0,'Pending direct canvas brush must not paint mask');
      assert.match(await page.locator('.manual-selection-count').innerText(),/Paint or box/);
      assert.equal(await page.getByRole('button',{name:'Undo',exact:true}).isDisabled(),true);
      await page.keyboard.press('b');await page.keyboard.press('r');await page.keyboard.press('Control+z');
      assert.equal(await page.locator('.pill-badge-mask').count(),0);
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
      assert.equal(await page.locator('[data-ai-task-recovery]').count(),0);
      assert.deepEqual(f.errors,[]);
    } finally { await ctx.close(); }
  });
 }
 await check('Sign-in and pricing new tabs preserve editor',async()=>{
   const guest=await fixture({signedIn:false});
   try{
     const link=guest.page.locator('[data-ai-google-signin][data-ai-credits-badge]');
     await link.waitFor();assert.equal(await link.getAttribute('target'),'_blank');
     const [newTab]=await Promise.all([guest.ctx.waitForEvent('page'),link.click()]);
     await newTab.waitForLoadState();
     assert.match(newTab.url(),/\/api\/auth\/google\/start/);
     assert.equal(await guest.page.locator('[data-studio-workspace="active"]').count(),1);
     await newTab.close();assert.equal(guest.posts,0);
   }finally{await guest.ctx.close();}
   const member=await fixture();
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
       await page.locator('.pill-badge-mask').waitFor();
       await repair.click();
       await page.getByText(/Repair complete\. Toggle Split Compare/).first().waitFor({timeout:15000});
     }
     await localRepair();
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
 await check('Mobile editing tools jump, result download and account header fit',async()=>{
   const f=await fixture({viewport:{width:390,height:844}});const {page,ctx}=f;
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
    await page.screenshot({path:join(output,'mobile-result.png')});
    const [download]=await Promise.all([page.waitForEvent('download'),dl.click()]);
    assert.match(download.suggestedFilename(),/dewatermarknow-repaired/);
    assert.equal(f.posts,1);
    assert.deepEqual(f.errors,[]);
   }finally{await ctx.close();}
 });
 if(failures.length){console.error('FAILED TESTS',JSON.stringify(failures));process.exitCode=1}
}finally{await browser?.close();await new Promise(r=>server.close(r));}
