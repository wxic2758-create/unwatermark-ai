// Browser regression for the built contact/review form. All API responses
// are isolated loopback fixtures; no real contact messages, authentication or payments.
// Run: npm run build && PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/test-contact-ui.mjs
// Omit PLAYWRIGHT_MODULE if Playwright is installed in the project.
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
import { createServer } from 'node:http';
import { readFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve,join,extname } from 'node:path';
import assert from 'node:assert/strict';
const root=resolve(process.cwd(),'dist');
const output=await mkdtemp(join(tmpdir(),'dwn-contact-ui-'));
const types={'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript','.json':'application/json','.png':'image/png','.webp':'image/webp','.jpg':'image/jpeg','.svg':'image/svg+xml','.txt':'text/plain','.woff2':'font/woff2'};
const server=createServer(async(req,res)=>{
 try {
  const url=new URL(req.url,'http://127.0.0.1');
  const rel=decodeURIComponent(url.pathname).replace(/^\/+/, '');
  let path=resolve(root,rel||'index.html');
  if(url.pathname.endsWith('/')&&rel)path=join(path,'index.html');
  if(!path.startsWith(root+'/'))throw Error('path');
  const bytes=await readFile(path);
  res.writeHead(200,{'content-type':types[extname(path)]||'application/octet-stream'});res.end(bytes)
 }catch{res.writeHead(404);res.end('not found')}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base='http://127.0.0.1:'+server.address().port;
const caseReference='f0f1f2f3-aaaa-4bbb-8ccc-000000000001';
let browser;
try {
 browser=await chromium.launch({headless:true});
 for(const viewport of [{width:1280,height:900},{width:390,height:844}]){
  const ctx=await browser.newContext({viewport,serviceWorkers:'block'});
  let behavior='send',external=0;const errors=[],posts=[];
  await ctx.route('**/*',async route=>{
   const req=route.request(),u=new URL(req.url());
   if(u.origin!==base){external++;return route.abort();}
   if(u.pathname==='/api/auth/config')return route.fulfill({json:{sign_in_ready:true,provider:'google'}});
   if(u.pathname==='/api/_site/contact'){
     assert.equal(req.method(),'POST');
     posts.push(req.postDataJSON());
     await new Promise(r=>setTimeout(r,100));
     if(behavior==='missing-reference')return route.fulfill({json:{ok:true}});
     if(behavior==='fail')return route.fulfill({status:503,json:{error:'storage_unavailable'}});
     const review=['safety_report','safety_appeal'].includes(posts.at(-1).topic);
     return route.fulfill({json:review?{ok:true,caseReference}:{ok:true}});
   }
   if(u.pathname.startsWith('/api/'))return route.fulfill({json:{ok:true}});
   return route.continue();
  });
  const p=await ctx.newPage();p.on('pageerror',e=>errors.push(e.message));
  await p.goto(base+'/contact/');
  const form=p.locator('#support-form');await form.waitFor();
  const topic=form.locator('[name=topic]'),job=form.locator('[name=jobReference]'),email=form.locator('[name=email]'),message=form.locator('[name=message]'),submit=form.locator('button[type=submit]'),status=form.locator('output[role=status]');
  assert.deepEqual(await topic.locator('option').evaluateAll(e=>e.map(x=>x.value)),['general','billing','privacy','safety_report','safety_appeal']);
  assert.equal(await topic.inputValue(),'general');assert.equal(await job.count(),0);
  assert.equal(await form.locator('input[type=file]').count(),0);
  assert.equal(await email.getAttribute('data-clarity-mask'),'true');
  assert.equal(await message.getAttribute('data-clarity-mask'),'true');
  await topic.selectOption('safety_report');await job.waitFor();
  assert.equal(await job.getAttribute('data-clarity-mask'),'true');
  await job.fill('wrong job reference');await email.fill('qa@example.invalid');await message.fill('Synthetic test report. No private content.');
  assert.equal(await job.evaluate(e=>e.validity.patternMismatch),true);
  await submit.click();await p.waitForTimeout(150);assert.equal(posts.length,0,'Browser validation must reject invalid job ref');
  await job.fill('valid-job_123');assert.equal(await job.evaluate(e=>e.validity.valid),true);
  await form.scrollIntoViewIfNeeded();
  const overflow=await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1);
  assert.equal(overflow,false);
  const formBounds=await form.boundingBox();assert.ok(formBounds.x>=0 && formBounds.x+formBounds.width<=viewport.width+1);
  await p.screenshot({path:join(output,'contact-'+viewport.width+'.png')});
  // Two immediate submit events: busy ref must avoid duplicate report.
  await form.evaluate(e=>{e.requestSubmit();e.requestSubmit()});
  await p.getByText('Report or appeal received. Keep your case reference: '+caseReference+'.',{exact:true}).waitFor();
  assert.equal(posts.length,1);assert.deepEqual(posts[0],{topic:'safety_report',jobReference:'valid-job_123',email:'qa@example.invalid',message:'Synthetic test report. No private content.'});
  assert.equal(await status.getAttribute('data-clarity-mask'),'true');
  assert.equal(await topic.inputValue(),'general');assert.equal(await job.count(),0);assert.equal(await email.inputValue(),'');assert.equal(await message.inputValue(),'');
  await p.screenshot({path:join(output,'receipt-'+viewport.width+'.png')});
  // Appeal without optional job is valid, but missing case reference is never acknowledged.
  behavior='missing-reference';
  await topic.selectOption('safety_appeal');await job.waitFor();await email.fill('qa@example.invalid');await message.fill('Synthetic appeal');
  await submit.click();
  await p.getByText('Message not sent. Please try again later.',{exact:true}).waitFor();
  assert.equal(posts.length,2);assert.deepEqual(posts[1],{topic:'safety_appeal',jobReference:'',email:'qa@example.invalid',message:'Synthetic appeal'});
  assert.equal(await topic.inputValue(),'safety_appeal');assert.equal(await message.inputValue(),'Synthetic appeal');
  behavior='send';
  await submit.click();await p.getByText('Report or appeal received. Keep your case reference: '+caseReference+'.',{exact:true}).waitFor();
  assert.equal(posts.length,3);
  // Existing non-safety contact still works without case reference, failure preserves input.
  await topic.selectOption('billing');assert.equal(await job.count(),0);
  await email.fill('qa@example.invalid');await message.fill('Synthetic billing query');
  behavior='fail';await submit.click();await p.getByText('Message not sent. Please try again later.',{exact:true}).waitFor();
  assert.equal(await topic.inputValue(),'billing');assert.equal(await message.inputValue(),'Synthetic billing query');
  behavior='send';await submit.click();await p.getByText('Message sent. Support can reply to your email.',{exact:true}).waitFor();
  assert.equal(posts.length,5);assert.deepEqual(posts[4],{topic:'billing',email:'qa@example.invalid',message:'Synthetic billing query'});
  assert.deepEqual(errors,[]);
  console.log('PASS',viewport.width,'safety report and appeal, optional/ref pattern validation, private masking, duplicate submit, receipt, failed receipt or service retains inputs, general/billing form, no upload or overflow. mock posts',posts.length,'external blocked',external);
  await ctx.close();
 }
 console.log('Contact UI screenshots:',output);
}finally{await browser?.close();await new Promise(r=>server.close(r))}
