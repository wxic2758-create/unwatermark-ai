// Regression test for the static cover, including the period before hydration.
// Set PLAYWRIGHT_MODULE, COVER_URL and COVER_OUT. A live run also needs COVER_VERSION.
// A new browser context is used per choice. Only same-origin GETs can leave it.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';

process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY = '1';
const { chromium, webkit } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { COVER_URL: origin, COVER_OUT: out, COVER_VERSION: version, COVER_FILTER: filter } = process.env;
assert.ok(out && (/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || (origin === 'https://dewatermarknow.com' && version)));
await mkdir(out, { recursive: true });
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

// Store timestamps even for identical frames. Geometry stays in page coordinates
// so scrolling to the footer cannot masquerade as movement on the cover.
function observe() {
  const trace = window.coverTrace = { states: [], events: [] };
  const now = () => Math.round(performance.now() * 10) / 10;
  for (const name of ['DOMContentLoaded', 'studio-ready', 'click', 'pageshow']) {
    window.addEventListener(name, e => trace.events.push([now(), name,
      e.target.closest?.('button')?.textContent?.trim()]), true);
  }
  const box = e => {
    const r = e.getBoundingClientRect();
    return [r.x + scrollX, r.y + scrollY, r.width, r.height].map(x => Math.round(x*1000)/1000);
  };
  const intersects = ([x,y,w,h], [a,b,c,d]) => x < a+c && x+w > a && y < b+d && y+h > b;
  const q = selector => document.querySelector(selector);
  let last;
  function frame() {
    requestAnimationFrame(frame);
    const image = q('.dune-image'), button = q('.dune-compare'), invite = q('.analytics-invite');
    if (!image || !button || !q('.dropzone-upload-btn')) return;
    const rects = {
      image: box(image), patch: box(q('.dune-patch')), selection: box(button),
      caption: box(q('.compare-invite')), eye: box(q('.compare-invite svg')),
      picker: box(q('.studio-dropzone')), upload: box(q('.dropzone-upload-btn')),
    };
    const visible = invite?.getClientRects().length;
    const card = visible ? box(invite) : null;
    const overlap = [];
    if (card) {
      const [left,top,width] = rects.image;
      const portrait = innerWidth <= innerHeight;
      const [x,y,w,h] = portrait ? [640,490,36,80] : [1360,440,40,94];
      const scale = width / (portrait ? 830 : 1585);
      const walker = [left+x*scale,top+y*scale,w*scale,h*scale];
      for (const [name,rect] of Object.entries({ walker, header:box(q('.site-header')),
        picker:rects.picker, selection:rects.selection, caption:rects.caption })) {
        if (intersects(card, rect)) overlap.push(name);
      }
    }
    const state = { rects, scrollY, card, overlap, fonts: document.fonts.status,
      opacity: card ? getComputedStyle(invite).opacity : null, natural: image.naturalWidth,
      src: image.currentSrc.split('/').pop(), control: getComputedStyle(button).visibility,
      options: !!q('#analytics-options'), preference: localStorage.getItem('dwn.analytics.v1') };
    const key = JSON.stringify(state);
    if (key !== last) {
      trace.states.push({ ...state, frames: [] });
      last = key;
    }
    trace.states.at(-1).frames.push(now());
  }
  requestAnimationFrame(frame);
}

// Read the rendered word inside the corner marks. The source pixels are pale
// letters on dark sand. Also register a separate high-contrast dune landmark
// against the first screenshot by searching +/- 4 screen pixels in x and y.
async function pixels(png, rects, reference) {
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({resolveWithObject:true});
  const { width, height } = info;
  const [x,y,w,h] = rects.selection;
  const crop = (left,top,w,h) => {
    const rows = [];
    for (let j=top; j<top+h; j++) {
      const start = 3 * (j * width + left);
      rows.push(data.subarray(start, start + w * 3));
    }
    return Buffer.concat(rows);
  };
  const area = [Math.round(x+.07*w), Math.round(y+.18*h), Math.floor(.86*w), Math.floor(.60*h)];
  const word = crop(...area);
  let l = width, t = height, r = 0, b = 0, count = 0;
  for (let i=0; i<word.length; i+=3) {
    if (Math.min(word[i],word[i+1],word[i+2]) <= 98) continue;
    const u = area[0] + (i/3 % area[2]), v = area[1] + Math.floor(i/3 / area[2]);
    l = Math.min(l,u); t = Math.min(t,v); r = Math.max(r,u); b = Math.max(b,v); count++;
  }
  const [left,top,size] = rects.image;
  const portrait = width <= height;
  const scale = size / (portrait ? 830 : 1585);
  const point = [Math.round(left + (portrait ? 220 : 1380)*scale),
    Math.round(top + (portrait ? 550 : 490)*scale)];
  const region = (dx,dy) => crop(point[0]-14+dx, point[1]-12+dy, 28, 24);
  const base = reference || region(0,0);
  let best = Infinity, shift;
  for (let dy=-4; dy<=4; dy++) for (let dx=-4; dx<=4; dx++) {
    const p = region(dx,dy);
    let delta = 0;
    for (let i=0;i<base.length;i++) delta += Math.abs(p[i]-base[i]);
    if (delta < best) { best = delta; shift = [dx,dy]; }
  }
  return { base, measured: { ink: count ? [l,t,r-l+1,b-t+1] : null, count, wordHash: sha(word),
    landmark: point, shift, meanError: +(best/base.length).toFixed(3), pngHash: sha(png) } };
}

async function run(browser, width, height, allow, slow, id) {
  const mobile = width < 500, engine = browser.browserType().name();
  const context = await browser.newContext({ viewport:{width,height}, deviceScaleFactor:1,
    locale:'en-US', hasTouch:mobile, isMobile:mobile, serviceWorkers:'block' });
  const result = { id, origin, version, engine, browser:browser.version(), width,height,allow,slow,
    pages:[], reads:0, blocked:[], errors:[], shots:{}, traces:[] };
  const file = name => join(out, id + name);
  const page = await context.newPage();
  page.setDefaultTimeout(18000);
  page.on('pageerror', e => result.errors.push(e.message));
  await context.addInitScript(observe);
  let resume, reloading = false;
  const scripts = new Promise(resolve => { resume = resolve; });
  await context.route('**/*', async route => {
    const req = route.request(), u = new URL(req.url());
    if (u.protocol === 'blob:' && u.origin === origin) return route.continue();
    if (req.method() === 'GET' && u.href === origin+'/api/ai/status') {
      return route.fulfill({json:{signedIn:false,configured:false}});
    }
    if (u.origin !== origin || req.method() !== 'GET' || u.search || req.postDataBuffer() ||
        !/^\/(?:$|studio\/|images\/|_next\/static\/|__shipsite\/static\/|brand\/|favicon|site\.webmanifest|api\/auth\/(?:config|me)$)/.test(u.pathname)) {
      result.blocked.push([req.method(),u.origin,u.pathname]);
      return route.abort();
    }
    result.reads++;
    if (slow && req.resourceType() === 'script') await scripts;
    if (slow && !reloading && !process.env.COVER_NATIVE_FONT && req.resourceType() === 'font') {
      await scripts;
      await new Promise(r => setTimeout(r, 950));
    }
    if (slow && reloading && /dune-(wide|portrait)\./.test(u.pathname)) {
      await new Promise(r => setTimeout(r, 900));
    }
    await route.continue();
  });
  const loc = s => page.locator(s);
  const button = name => page.getByRole('button', { name, exact:true });
  const press = el => mobile ? el.tap() : el.click();
  const invite = loc('.analytics-invite');
  const selected = () => page.evaluate(() => localStorage.getItem('dwn.analytics.v1'));
  const ready = async () => {
    await loc('.dune-compare').waitFor();
    // Observe natural loading. Forcing decode() here changes WebKit's AVIF
    // downsampling and can move an antialiased edge by a pixel on its own.
    await page.waitForFunction(() => document.fonts.status === 'loaded' &&
      [...document.querySelectorAll('.dune-scene img')].every(i => i.complete && i.naturalWidth>0));
    await page.waitForTimeout(260);
  };
  const visit = async (reload=false) => {
    const nav = { waitUntil:'commit', timeout:50000 };
    const response = await (reload ? page.reload(nav) : page.goto(origin+'/',nav));
    result.pages.push([response.status(), response.headers()['x-shipsite-worker-version']]);
    assert.equal(response.status(), 200);
    if (version) assert.equal(result.pages.at(-1)[1],version);
  };
  let first, base;
  const shot = async (tag, held=false) => {
    const before = await page.evaluate(() => ({ start:performance.now(), y:scrollY,
      rects:window.coverTrace.states.at(-1)?.rects, opacity:document.querySelector('.analytics-invite')
        ? getComputedStyle(document.querySelector('.analytics-invite')).opacity : null }));
    assert.equal(before.y,0);
    const png = await page.screenshot({path:file('-'+tag+'.png'),scale:'css'});
    const end = await page.evaluate(() => performance.now());
    const match = await pixels(png, before.rects, base);
    const p = result.shots[tag] = {start:before.start, end, opacity:before.opacity, ...match.measured};
    if (!base) { base = match.base; first = p; }
    if (held) {
      assert.ok(p.count < first.count / 10, tag+' should show the patch');
    } else {
      assert.ok(p.count>300, tag+' expected visible SAMPLE');
      assert.deepEqual(p.ink, first.ink, tag+' word');
      assert.deepEqual(p.shift, [0,0], tag+' landmark');
    }
  };
  const record = async () => {
    const trace = await page.evaluate(() => ({ ...window.coverTrace,
      paints:performance.getEntriesByType('paint').map(e => [e.name,e.startTime]),
      assets:performance.getEntriesByType('resource').filter(r => /dune-|home-|woff2/.test(r.name))
        .map(r => [r.name.split('/').pop(),Math.round(r.responseEnd)]) }));
    result.traces.push(trace);
    const initial = result.traces[0].states[0].rects;
    for (const state of trace.states) {
      if (result.traces.length>1) assert.equal(state.card,null,'card on revisit');
      assert.deepEqual(state.overlap,[], 'overlap at '+state.frames[0]);
      for (const [key,rect] of Object.entries(state.rects)) {
        const delta = Math.max(...rect.map((v,i) => Math.abs(v-initial[key][i])));
        result.maxDelta[key] = Math.max(result.maxDelta[key] || 0, delta);
        if (!state.scrollY) result.atTop[key] = Math.max(result.atTop[key] || 0, delta);
        assert.ok(delta<.01, key+' drift '+delta+' at '+state.frames[0]);
      }
    }
  };
  try {
    result.maxDelta = {};
    result.atTop = {};
    assert.deepEqual(await context.storageState(), {cookies:[], origins:[]});
    await visit();
    if (slow) {
      // The intrinsic size can arrive in a header before the first pixels.
      await page.waitForFunction(() => {
        const image = document.querySelector('.dune-image');
        return image?.complete && image.naturalWidth > 0;
      });
      await page.waitForTimeout(process.env.COVER_NATIVE_FONT ? 500 : 280);
      assert.equal(await invite.count(),0);
      await shot('static');
    }
    resume();
    await invite.waitFor({state:'attached'});
    if (slow) await shot('appearing');
    await ready();
    await shot('card');
    assert.equal(await selected(),null);
    result.card = await invite.boundingBox();
    if (width===1440) assert.deepEqual(result.card,{x:1014,y:688,width:408,height:194});
    const hit = await page.evaluate(() =>
      ['.dune-compare','.compare-invite','.studio-dropzone','.analytics-choices button','.analytics-allow'].map(s => {
        const e = document.querySelector(s), r = e.getBoundingClientRect();
        return e.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
      }));
    assert.ok(hit.every(Boolean));
    // Exercise comparison while the card is still visible.
    if (mobile) await loc('.compare-invite').tap();
    else { await loc('.compare-invite').hover(); await page.mouse.down(); }
    await page.waitForTimeout(220);
    assert.equal(await loc('.dune-compare').getAttribute('aria-pressed'),'true');
    await shot('repaired',true);
    if (mobile) await loc('.dune-compare').tap();
    else { await page.mouse.up(); await page.mouse.move(1,1); }
    await page.waitForTimeout(240);
    await shot('restored');
    await press(button(allow?'Allow analytics':'No thanks'));
    await invite.waitFor({state:'detached'});
    await shot('dismissed');
    await page.waitForTimeout(280);
    await shot('saved');
    const choice = allow ? 'allow-v1' : 'deny-v1';
    assert.equal(await selected(), choice);
    await record();

    reloading = true;
    await visit(true);
    await ready();
    assert.equal(await selected(),choice);
    await shot('reload');
    const launcher = button('Analytics preferences');
    const legal = await launcher.evaluate(e => {
      const link = e.closest('.footer-col').querySelector('a[href="/privacy/"]');
      return e.closest('.footer-col').querySelector('.footer-col-title').textContent === 'Legal' &&
        ['fontFamily','fontWeight','fontSize','color'].every(k => getComputedStyle(e)[k]===getComputedStyle(link)[k]);
    });
    assert.ok(legal);
    await press(launcher);
    await loc('#analytics-options').waitFor();
    await page.waitForTimeout(300);
    await page.screenshot({path:file('-footer.png')});
    const top = async () => {
      await page.evaluate(() => scrollTo({top:0,behavior:'instant'}));
      await page.waitForTimeout(250);
    };
    await top();
    await shot('options-open');
    await press(button(allow?'Withdraw consent':'Accept analytics'));
    await loc('#analytics-options').waitFor({state:'detached'});
    const other = allow ? 'deny-v1' : 'allow-v1';
    assert.equal(await selected(),other);
    await top();
    await shot('changed');
    await record();
    await visit();
    await ready();
    assert.equal(await selected(),other);
    await shot('revisit');
    await record();
    assert.deepEqual(result.errors,[]);
    for (const [method,site,path] of result.blocked) {
      assert.ok((site==='https://static.cloudflareinsights.com' && method==='GET') ||
        (site===origin && path==='/api/_site/events' && method==='HEAD'), [method,site,path].join(' '));
    }
    result.frames = result.traces.flatMap(t => t.states).reduce((n,s) => n+s.frames.length,0);
    console.log('PASS',id,result.frames,first.ink);
  } catch (error) {
    result.failure = String(error);
    result.lastTrace = await page.evaluate(() => window.coverTrace).catch(() => null);
    await page.screenshot({path:file('-failure.png'),timeout:2000}).catch(() => {});
    console.error('FAIL',id,error.message);
    process.exitCode = 1;
  } finally {
    resume();
    await writeFile(file('.json'),JSON.stringify(result)+'\n');
    await context.close();
  }
}

for (const engine of [chromium,webkit]) {
  const browser = await engine.launch();
  try {
    for (const [w,h] of [[1440,900],[1366,768],[1280,600],[390,844],[320,568]]) {
      for (const slow of [true,false]) for (const allow of [true,false]) {
        const id = [engine.name(),w+'x'+h,slow?'slow':'cold',allow?'allow':'deny'].join('-');
        if (!filter || new RegExp(filter).test(id)) await run(browser,w,h,allow,slow,id);
      }
    }
  } finally { await browser.close(); }
}
