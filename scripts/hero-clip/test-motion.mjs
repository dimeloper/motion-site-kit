/** Browser regression checks. Run with npm run test:motion in this directory.
 * Chrome executable may be supplied with CHROME_PATH. Runtime dependencies are
 * served from pinned npm packages so the checks do not depend on a CDN.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { startLocalServer } from './local-server.mjs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const docs = resolve(repo, process.env.MOTION_DOCS_ROOT ?? 'docs');
const modules = resolve(repo, 'scripts/hero-clip/node_modules');
const { server, url } = await startLocalServer(docs);
let browser;
const tests = [];
function test(name, run) { tests.push([name, run]); }
const state = page => page.$eval('[data-hero]', el => el.dataset.motion);
const ready = page => page.waitForFunction(() => document.querySelector('[data-hero]').dataset.motion === 'ready');
const fallback = page => page.waitForFunction(() => !!document.querySelector('[data-hero]').dataset.fallbackReason);

test('forward, reverse and numeric scrub use an actual GSAP animation', async page => {
  await page.evaluateOnNewDocument(() => {
    window.memoryStats = { live: 0, peak: 0 };
    const bitmapIds = new WeakMap();
    const fetchOriginal = window.fetch.bind(window);
    window.fetch = async (...args) => {
      const response = await fetchOriginal(...args);
      const readBlob = response.blob.bind(response);
      response.blob = async () => { const blob = await readBlob(); blob.sourceUrl = String(args[0]); return blob; };
      return response;
    };
    const drawOriginal = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (...args) {
      window.lastFrameUrl = bitmapIds.get(args[0]);
      return drawOriginal.apply(this, args);
    };
    const decode = window.createImageBitmap.bind(window);
    window.createImageBitmap = async (...args) => {
      const bitmap = await decode(...args);
      bitmapIds.set(bitmap, args[0].sourceUrl);
      const bytes = bitmap.width * bitmap.height * 4;
      window.memoryStats.live += bytes;
      window.memoryStats.peak = Math.max(window.memoryStats.peak, window.memoryStats.live);
      const close = bitmap.close.bind(bitmap);
      bitmap.close = () => { window.memoryStats.live -= bytes; close(); };
      return bitmap;
    };
    window.frameSignature = () => {
      const canvas = document.querySelector('[data-canvas]');
      const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      let hash = 2166136261;
      for (let i = 0; i < pixels.length; i += 97) hash = Math.imul(hash ^ pixels[i], 16777619);
      return hash;
    };
  });
  await page.goto(url);
  await ready(page);
  const firstFrame = await page.evaluate(() => window.frameSignature());
  assert.match(await page.evaluate(() => window.lastFrameUrl), /\/avif\//, 'AVIF-capable Chrome should use AVIF');
  await page.evaluate(() => {
    const c = document.querySelector('canvas');
    window.firstPixels = c.getContext('2d').getImageData(0,0,c.width,c.height).data;
  });
  const inspect = () => page.evaluate(async () => {
    const { ScrollTrigger } = await import('/vendor/gsap/ScrollTrigger.js');
    const st = ScrollTrigger.getAll()[0];
    return { linked: !!st.animation, frame: st.animation?.targets()[0].frame, end: st.end };
  });
  const start = await inspect();
  assert.equal(start.linked, true);
  assert.ok(start.frame < 1);
  await page.evaluate(y => window.scrollTo(0, y), start.end * 0.8);
  await page.waitForFunction(async () => {
    const { ScrollTrigger } = await import('/vendor/gsap/ScrollTrigger.js');
    return ScrollTrigger.getAll()[0].animation.targets()[0].frame > 80;
  });
  await page.waitForFunction(first => window.frameSignature() !== first, {}, firstFrame);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await page.waitForFunction(async () => {
    const { ScrollTrigger } = await import('/vendor/gsap/ScrollTrigger.js');
    return ScrollTrigger.getAll()[0].animation.targets()[0].frame < 1;
  });
  await page.waitForFunction(() => window.lastFrameUrl?.endsWith('/0000.webp') || window.lastFrameUrl?.endsWith('/0000.avif'));
  const difference = await page.evaluate(() => {
    const c = document.querySelector('canvas');
    const pixels = c.getContext('2d').getImageData(0,0,c.width,c.height).data;
    let sum=0, max=0;
    for(let i=0;i<pixels.length;i++) { const d=Math.abs(pixels[i]-window.firstPixels[i]);sum+=d;max=Math.max(max,d); }
    return { mean:sum/pixels.length,max };
  });
  console.log('  Reverse pixel difference', difference);
  assert.ok(difference.mean < 2, 'reverse must restore the first image within rasterization tolerance');
  assert.equal(await state(page), 'ready');
  const memory = await page.evaluate(() => window.memoryStats);
  assert.ok(memory.peak <= 128 * 1024 * 1024);
  console.log(`  Peak live bitmap RGBA accounting: ${(memory.peak / 1048576).toFixed(1)} MiB`);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
  await page.waitForFunction(() => window.memoryStats.live === 0);
});

test('failed AVIF capability probe selects WebP and still animates', async page => {
  const requested = [];
  page.on('request', req => { if (/\/frames\/.*\.(avif|webp)$/.test(req.url())) requested.push(req.url()); });
  await page.evaluateOnNewDocument(() => {
    const original = window.fetch.bind(window);
    window.fetch = (...args) => String(args[0]).startsWith('data:image/avif')
      ? Promise.reject(new Error('AVIF unavailable')) : original(...args);
  });
  await page.goto(url);
  await ready(page);
  assert.ok(requested.some(path => path.endsWith('.webp')));
  assert.ok(requested.every(path => !path.endsWith('.avif')));
});

test('reduced motion stays static and does not request a ladder', async page => {
  let requests = 0;
  page.on('request', req => { if (req.url().endsWith('/manifest.json')) requests++; });
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await page.goto(url);
  await fallback(page);
  assert.equal(await state(page), 'static');
  assert.equal(requests, 0);
  assert.equal(await page.$$eval('.pin-spacer', els => els.length), 0);
});

test('a missing frame returns to the poster and releases decoded bitmaps', async page => {
  await page.evaluateOnNewDocument(() => {
    window.bitmapStats = { opened: 0, closed: 0 };
    const decode = window.createImageBitmap.bind(window);
    window.createImageBitmap = async (...args) => {
      const bitmap = await decode(...args);
      window.bitmapStats.opened++;
      const close = bitmap.close.bind(bitmap);
      bitmap.close = () => { window.bitmapStats.closed++; close(); };
      return bitmap;
    };
  });
  await page.setRequestInterception(true);
  page.on('request', req => req.url().includes('/avif/0007.') || req.url().includes('/webp/0007.')
    ? req.respond({ status: 404 }) : req.continue());
  await page.goto(url);
  await fallback(page);
  const stats = await page.evaluate(() => window.bitmapStats);
  assert.equal(stats.opened, stats.closed);
  assert.equal(await page.$eval('[data-canvas]', el => el.classList.contains('is-ready')), false);
});

test('overlapping initialization cannot remove the newer animation', async page => {
  await page.goto(url);
  await ready(page);
  await page.evaluate(async () => {
    const { initMotion } = await import('/src/motion.js');
    await Promise.all([initMotion(), initMotion()]);
  });
  assert.equal(await state(page), 'ready');
  assert.equal(await page.$$eval('.pin-spacer', els => els.length), 1);
});

test('loading deadline returns to a usable poster', async page => {
  await page.setRequestInterception(true);
  page.on('request', async req => {
    if (req.url().endsWith('/config.js')) {
      const config = (await readFile(resolve(docs, 'config.js'), 'utf8')).replace('loadTimeoutMs: 30000', 'loadTimeoutMs: 150');
      await req.respond({ status: 200, contentType: 'text/javascript', body: config });
    } else if (req.url().endsWith('/manifest.json')) {
      // Deliberately pending until the engine aborts the request.
    } else await req.continue();
  });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await fallback(page);
  assert.equal(await state(page), 'static');
});

test('late decode failure releases the renderer and returns to the poster', async page => {
  await page.setRequestInterception(true);
  page.on('request', req => /\/(avif|webp)\/0007\./.test(req.url())
    ? req.respond({ status: 200, contentType: 'image/avif', body: 'broken image' }) : req.continue());
  await page.goto(url);
  await fallback(page);
  assert.equal(await page.$eval('[data-hero]', el => el.dataset.fallbackReason), 'decode-failed');
  assert.equal(await page.$$eval('.pin-spacer', els => els.length), 0);
});

test('pagehide releases pin and pageshow restores exactly one animation', async page => {
  await page.goto(url);
  await ready(page);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
  assert.equal(await state(page), 'static');
  assert.equal(await page.$$eval('.pin-spacer', els => els.length), 0);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
  await ready(page);
  assert.equal(await page.$$eval('.pin-spacer', els => els.length), 1);
});

test('the poster loads from its fixed path without JavaScript', async page => {
  await page.setJavaScriptEnabled(false);
  await page.goto(url);
  const poster = await page.$eval('.hero__poster', img => ({ ok: img.complete && img.naturalWidth > 0, src: img.currentSrc }));
  assert.ok(poster.ok, 'poster image must decode');
  assert.match(poster.src, /\/frames\/poster\/\d+\.webp$/);
});

test('pinning after a slow preload keeps the content the visitor scrolled to', async page => {
  // Chrome's scroll anchoring would hide the jump. Safari does not anchor, so
  // switch it off to test what Safari visitors see.
  await page.evaluateOnNewDocument(() => document.addEventListener('DOMContentLoaded', () => {
    const style = document.createElement('style');
    style.textContent = '*, html, body { overflow-anchor: none !important; }';
    document.head.append(style);
  }));
  const held = [];
  let release = false;
  await page.setRequestInterception(true);
  page.on('request', req => {
    if (!release && /\/frames\/\d+\/(avif|webp)\//.test(req.url())) held.push(req);
    else req.continue();
  });
  await page.goto(url);
  await page.waitForFunction(() => document.querySelector('[data-hero]').dataset.motion === 'preloading');
  await page.evaluate(() => window.scrollTo({ top: 2400, behavior: 'instant' }));
  await page.waitForFunction(() => Math.abs(scrollY - 2400) < 2);
  const before = await page.evaluate(() => {
    const el = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
    el.dataset.anchorProbe = '1';
    return el.getBoundingClientRect().top;
  });
  release = true;
  held.splice(0).forEach(req => req.continue());
  await ready(page);
  await new Promise(resolve => setTimeout(resolve, 300));
  const after = await page.evaluate(() => {
    const el = document.querySelector('[data-anchor-probe]');
    return { top: el.getBoundingClientRect().top, same: document.elementFromPoint(innerWidth / 2, innerHeight / 2) === el };
  });
  assert.ok(Math.abs(after.top - before) <= 2, `content moved ${after.top - before}px when the pin engaged`);
  assert.equal(after.same, true);
});

test('a resize that leaves the hero size unchanged does not re-measure the pin', async page => {
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await page.goto(url);
  await ready(page);
  const refreshes = await page.evaluate(async () => {
    const { ScrollTrigger } = await import('/vendor/gsap/ScrollTrigger.js');
    // Let load, font and image refreshes finish first: count only what the resize causes.
    if (document.readyState !== 'complete') await new Promise(resolve => addEventListener('load', resolve, { once: true }));
    await document.fonts.ready;
    let last = performance.now();
    ScrollTrigger.addEventListener('refresh', () => { last = performance.now(); });
    while (performance.now() - last < 700) await new Promise(resolve => setTimeout(resolve, 100));
    let count = 0;
    ScrollTrigger.addEventListener('refresh', () => count++);
    window.dispatchEvent(new Event('resize'));
    await new Promise(resolve => setTimeout(resolve, 600));
    return count;
  });
  assert.equal(refreshes, 0);
});

test('desktop 1600px sequence stays within the same bitmap budget', async page => {
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
  await tests[0][1](page);
});

for (const name of ['local', 'saas', 'commerce']) {
  test(`${name}: offscreen suspension and context-loss fallback`, async page => {
    await page.evaluateOnNewDocument(() => {
      window.gpuDraws = 0;
      const Observer = window.IntersectionObserver;
      window.IntersectionObserver = class extends Observer {
        constructor(callback, options) {
          super((entries, observer) => {
            for (const entry of entries) {
              if (entry.target.hasAttribute('data-hero')) window.heroIntersection = entry.isIntersecting;
            }
            // Model a browser delivery that batches an earlier visible crossing
            // with the newest offscreen crossing. Consumers must use the latest.
            const last = entries.at(-1);
            if (last?.target.hasAttribute('data-hero') && !last.isIntersecting) {
              callback([{ target: last.target, isIntersecting: true }, ...entries], observer);
            } else callback(entries, observer);
          }, options);
        }
      };
      for (const name of ['drawArrays', 'drawElements']) {
        const original = WebGL2RenderingContext.prototype[name];
        WebGL2RenderingContext.prototype[name] = function (...args) {
          window.gpuDraws++;
          return original.apply(this, args);
        };
      }
    });
    await page.goto(`${url}/examples/${name}/index.html`);
    await ready(page);
    await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }));
    await page.waitForFunction(() => document.querySelector('[data-hero]').getBoundingClientRect().bottom < 0);
    // Geometry changes before the browser necessarily delivers its observer
    // callback. Wait for that delivery, then assert actual GPU submissions stop.
    await page.waitForFunction(() => window.heroIntersection === false);
    const paused = await page.evaluate(async () => {
      await new Promise(resolve => setTimeout(resolve, 300));
      const before = window.gpuDraws;
      await new Promise(resolve => setTimeout(resolve, 300));
      return { before, after: window.gpuDraws, bottom: document.querySelector('[data-hero]').getBoundingClientRect().bottom, scroll: scrollY };
    });
    assert.equal(paused.before, paused.after, `offscreen hero should not submit GPU draws: ${JSON.stringify(paused)}`);
    const before = await page.evaluate(() => window.gpuDraws);
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await page.waitForFunction(before => window.gpuDraws > before, {}, before);
    await page.evaluate(() => {
      const canvas = document.querySelector('[data-canvas]');
      const context = canvas.getContext('webgl2');
      context.getExtension('WEBGL_lose_context').loseContext();
    });
    await fallback(page);
    assert.equal(await page.$eval('[data-hero]', el => el.dataset.fallbackReason), 'context-lost');
    assert.equal(await page.$$eval('.pin-spacer', els => els.length), 0);
    assert.ok(await page.$eval('.hero__poster', el => Number(getComputedStyle(el).opacity) > 0));
  });
}

const countGpuWork = () => {
  window.gpuDraws = 0;
  window.liveTextures = 0;
  window.liveFramebuffers = 0;
  const proto = WebGL2RenderingContext.prototype;
  const wrap = (name, effect) => {
    const original = proto[name];
    proto[name] = function (...args) { effect(args); return original.apply(this, args); };
  };
  wrap('drawArrays', () => window.gpuDraws++);
  wrap('drawElements', () => window.gpuDraws++);
  wrap('createTexture', () => window.liveTextures++);
  wrap('deleteTexture', ([t]) => { if (t) window.liveTextures--; });
  wrap('createFramebuffer', () => window.liveFramebuffers++);
  wrap('deleteFramebuffer', ([f]) => { if (f) window.liveFramebuffers--; });
};

for (const name of ['saas', 'commerce']) {
  test(`${name}: an idle hero stops submitting GPU draws`, async page => {
    await page.evaluateOnNewDocument(countGpuWork);
    await page.goto(`${url}/examples/${name}/index.html`);
    await ready(page);
    // Vortex's intro, late ScrollTrigger refreshes after the page's images
    // load, and a scrub easing out all legitimately draw. On a slow CI runner
    // they land seconds later than locally, so wait for a full second with no
    // draws. A scene that draws every frame never gets one and fails here.
    const quiet = await page.evaluate(async () => {
      const deadline = performance.now() + 15000;
      let last = window.gpuDraws, since = performance.now();
      while (performance.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 100));
        if (window.gpuDraws !== last) { last = window.gpuDraws; since = performance.now(); }
        else if (performance.now() - since >= 1000) return { settled: true };
      }
      return { settled: false, draws: window.gpuDraws };
    });
    assert.ok(quiet.settled, `${name} never stopped drawing with nothing changing: ${JSON.stringify(quiet)}`);
    const before = await page.evaluate(() => window.gpuDraws);
    await page.evaluate(() => window.scrollBy(0, 300));
    await page.waitForFunction(before => window.gpuDraws > before, {}, before);
  });
}

for (const name of ['local', 'saas', 'commerce']) test(`${name}: re-initialising the hero does not leak GPU textures or framebuffers`, async page => {
  await page.evaluateOnNewDocument(countGpuWork);
  await page.goto(`${url}/examples/${name}/index.html`);
  await ready(page);
  const first = await page.evaluate(() => ({ textures: window.liveTextures, framebuffers: window.liveFramebuffers }));
  const cycles = 3;
  for (let cycle = 0; cycle < cycles; cycle++) {
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
    await page.waitForFunction(() => document.querySelector('[data-hero]').dataset.motion === 'static');
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    await ready(page);
  }
  const last = await page.evaluate(() => ({ textures: window.liveTextures, framebuffers: window.liveFramebuffers }));
  // three r170's WebGLState creates four 1x1 placeholder textures per renderer
  // and renderer.dispose() never deletes them. Anything beyond those is ours.
  const placeholders = 4 * cycles;
  assert.deepEqual(last, { textures: first.textures + placeholders, framebuffers: first.framebuffers },
    'each cycle must release what it allocated');
});

for (const demo of ['local', 'saas', 'commerce']) {
  test(`${demo}: an open menu stops the page scrolling behind it`, async page => {
    await page.goto(`${url}/examples/${demo}/index.html`);
    await ready(page);
    await page.click('[data-menu-open]');
    await page.waitForFunction(() => document.querySelector('[data-nav-menu]').classList.contains('is-open'));
    const before = await page.evaluate(() => scrollY);
    await page.mouse.move(195, 600);
    await page.mouse.wheel({ deltaY: 800 });
    await new Promise(resolve => setTimeout(resolve, 700));
    assert.equal(await page.evaluate(() => scrollY), before, 'page scrolled behind the open menu');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('[data-nav-menu]').hidden);
    await page.mouse.wheel({ deltaY: 800 });
    await page.waitForFunction(before => scrollY > before + 100, {}, before);
  });
}

test('failed Halo model returns to the real poster', async page => {
  await page.setRequestInterception(true);
  page.on('request', req => req.url().endsWith('.glb') ? req.respond({ status: 404 }) : req.continue());
  await page.goto(`${url}/examples/commerce/index.html`);
  await fallback(page);
  assert.equal(await page.$eval('[data-hero]', el => el.dataset.fallbackReason), 'webgl-failed');
});

for (const demo of ['local', 'saas', 'commerce']) {
  test(`${demo}: keyboard menu and accessibility`, async page => {
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    await page.goto(`${url}/examples/${demo}/index.html`);
    await fallback(page);
    await page.addScriptTag({ path: resolve(modules, 'axe-core/axe.min.js') });
    const audit = async () => {
      const violations = await page.evaluate(async () => (await window.axe.run(document, {
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] },
      })).violations.map(v => ({ id: v.id, targets: v.nodes.map(n => ({ target: n.target, summary: n.failureSummary })) })));
      assert.deepEqual(violations, []);
    };
    await audit();
    await page.focus('[data-menu-open]');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.activeElement === document.querySelector('[data-menu-close]'));
    assert.equal(await page.$eval('[data-menu-open]', el => el.getAttribute('aria-expanded')), 'true');
    await page.keyboard.down('Shift');
    await page.keyboard.press('Tab');
    await page.keyboard.up('Shift');
    assert.ok(await page.evaluate(() => document.querySelector('[data-nav-menu]').contains(document.activeElement)));
    await page.keyboard.press('Tab');
    assert.ok(await page.evaluate(() => document.querySelector('[data-nav-menu]').contains(document.activeElement)));
    await audit();
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('[data-nav-menu]').hidden);
    assert.ok(await page.evaluate(() => document.activeElement === document.querySelector('[data-menu-open]')));
    assert.equal(await page.$eval('[data-menu-open]', el => el.getAttribute('aria-expanded')), 'false');
  });
}

for (const demo of ['local', 'saas', 'commerce']) {
  test(`${demo}: reopening a menu survives the previous close timer`, async page => {
    await page.evaluateOnNewDocument(() => {
      const original = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (type, ...args) {
        return /webgl/.test(type) ? null : original.call(this, type, ...args);
      };
    });
    await page.goto(`${url}/examples/${demo}/index.html`);
    await fallback(page);
    await page.click('[data-menu-open]');
    await page.waitForFunction(() => document.querySelector('[data-nav-menu]').classList.contains('is-open'));
    await page.evaluate(() => {
      document.querySelector('[data-menu-close]').click();
      document.querySelector('[data-nav-menu]').dispatchEvent(new TransitionEvent('transitionend', { propertyName: 'opacity' }));
      document.querySelector('[data-menu-open]').click();
    });
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 500)));
    assert.equal(await page.$eval('[data-nav-menu]', menu => menu.hidden), false);
    assert.ok(await page.evaluate(() => document.querySelector('[data-nav-menu]').contains(document.activeElement)));
  });
}

test('invalid concurrency returns to poster before fetching frames', async page => {
  let ladders = 0;
  await page.setRequestInterception(true);
  page.on('request', async req => {
    if (req.url().endsWith('/manifest.json')) ladders++;
    if (req.url().endsWith('/config.js')) {
      const body = (await readFile(resolve(docs, 'config.js'), 'utf8')).replace('concurrency: 8', 'concurrency: 0');
      await req.respond({ status: 200, contentType: 'text/javascript', body });
    } else await req.continue();
  });
  await page.goto(url);
  await fallback(page);
  assert.equal(await page.$eval('[data-hero]', el => el.dataset.fallbackReason), 'invalid-config');
  assert.equal(ladders, 0);
});

test('changing reduced motion stops an active frame hero and can restore it', async page => {
  await page.goto(url);
  await ready(page);
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await fallback(page);
  assert.equal(await state(page), 'static');
  assert.equal(await page.$$eval('.pin-spacer', els => els.length), 0);
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'no-preference' }]);
  await ready(page);
  assert.equal(await page.$$eval('.pin-spacer', els => els.length), 1);
});

test('vgpu unavailable keeps its real poster without loading the engine', async page => {
  const engines = [];
  page.on('request', req => { if (req.url().includes('/engine-')) engines.push(req.url()); });
  await page.evaluateOnNewDocument(() => Object.defineProperty(navigator, 'gpu', { value: undefined }));
  await page.goto(`${url}/examples/vgpu/demo/index.html`);
  await page.waitForFunction(() => document.querySelector('.stage').dataset.reason === 'no-webgpu');
  assert.equal(engines.length, 0);
  assert.ok(await page.$eval('.stage img', img => img.complete && img.naturalWidth > 0));
  await page.click('[data-finish="1"]');
  await page.waitForFunction(() => {
    const image = document.querySelector('.artwork img');
    return image.src.endsWith('poster-champagne.png') && image.complete;
  });
  assert.equal(await page.$eval('[data-finish="1"]', el => el.getAttribute('aria-pressed')), 'true');
  await page.addScriptTag({ path: resolve(modules, 'axe-core/axe.min.js') });
  assert.deepEqual(await page.evaluate(async () => (await window.axe.run(document, {
    runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] },
  })).violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) }))), []);
  await page.screenshot({ path: '/tmp/motion-fold-mobile.png', fullPage: true });
});

test('vgpu accepts finish selection and reduced motion while initialization is pending', async page => {
  await page.evaluateOnNewDocument(() => Object.defineProperty(navigator, 'gpu', { value: {} }));
  await page.setRequestInterception(true);
  page.on('request', async request => {
    if (request.url().includes('/engine-')) {
      await request.respond({ status: 200, contentType: 'text/javascript', body: `
        export async function createStudy() {
          await new Promise(resolve => { window.releaseStudy = resolve; });
          return { draw() {}, dispose() { window.studyDisposed = true; } };
        }
      ` });
    } else await request.continue();
  });
  await page.goto(`${url}/examples/vgpu/demo/index.html`);
  await page.waitForFunction(() => !!window.releaseStudy);
  await page.click('[data-finish="1"]');
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.$eval('.stage', el => el.dataset.reason), undefined,
    'selecting a finish before initialization must not fail the renderer');
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await page.waitForFunction(() => document.querySelector('.stage').dataset.reason === 'reduced-motion');
  await page.evaluate(() => window.releaseStudy());
  await page.waitForFunction(() => window.studyDisposed);
  assert.equal(await page.$eval('.stage', el => el.dataset.state), 'static');
});

test('vgpu renders, reverses and falls back after device loss when available', async page => {
  await page.setViewport({ width: 1440, height: 1000, deviceScaleFactor: 1 });
  await page.evaluateOnNewDocument(() => {
    if (typeof GPUAdapter === 'undefined') return;
    const original = GPUAdapter.prototype.requestDevice;
    GPUAdapter.prototype.requestDevice = async function (...args) {
      const device = await original.apply(this, args);
      window.testDevice = device;
      device.lost.then(info => { window.testDeviceFailure ??= { reason: info.reason, message: info.message }; });
      device.addEventListener('uncapturederror', event => {
        window.testDeviceFailure ??= { error: event.error.message };
      });
      return device;
    };
  });
  await page.goto(`${url}/examples/vgpu/demo/index.html`);
  await page.waitForFunction(() => {
    const state = document.querySelector('.stage').dataset;
    return state.state === 'ready' || !!state.reason;
  });
  // A software adapter may fail asynchronously after the first submission,
  // while the canvas is still fading in. Ready is not a permanent state.
  await page.waitForFunction(() => !!document.querySelector('.stage').dataset.reason ||
    Number(getComputedStyle(document.querySelector('canvas')).opacity) === 1);
  const status = await page.$eval('.stage', el => ({ ...el.dataset }));
  if (status.state !== 'ready') {
    assert.equal(status.state, 'static');
    assert.ok(await page.$eval('.stage img', img => img.complete && img.naturalWidth > 0));
    assert.equal(await page.$eval('.track', el => el.classList.contains('is-live')), false);
    console.log('  Adapter diagnostic:', await page.evaluate(() => window.testDeviceFailure ?? null));
    console.log(`  Browser WebGPU unavailable: ${status.reason}; native shader pixel tests are separate.`);
    return;
  }
  const move = async progress => {
    await page.evaluate(progress => {
      const track = document.querySelector('.track'), stage = document.querySelector('.stage');
      window.scrollTo({ top: track.offsetTop + progress * (track.offsetHeight - stage.offsetHeight) - parseFloat(getComputedStyle(stage).top), behavior: 'instant' });
    }, progress);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.evaluate(() => window.testDevice.queue.onSubmittedWorkDone());
    // Element screenshots can scroll an oversized artwork into view, changing
    // the very scroll progress being tested. Capture the visible stage directly.
    const clip = await page.$eval('.stage', el => {
      const r = el.getBoundingClientRect();
      return { x: r.left + scrollX, y: Math.max(0, r.top) + scrollY,
        width: r.width, height: Math.min(r.height, innerHeight - Math.max(0, r.top)) };
    });
    return await page.screenshot({ clip, captureBeyondViewport: false });
  };
  const first = await move(0);
  const last = await move(1);
  const hash = bytes => createHash('sha256').update(bytes).digest('hex');
  assert.notEqual(hash(first), hash(last), 'scroll must visibly change the study');
  const reverse = await move(0);
  assert.equal(hash(first), hash(reverse), 'reverse must restore the study');
  await page.screenshot({ path: '/tmp/motion-fold-desktop.png' });
  await page.evaluate(() => window.testDevice.destroy());
  await page.waitForFunction(() => document.querySelector('.stage').dataset.state === 'static');
  assert.ok(await page.$eval('.stage img', img => img.complete && img.naturalWidth > 0));
});

test('the landing hero and everything in it fit the viewport it is pinned in', async page => {
  // A pinned hero taller than the viewport hides its own bottom for the whole
  // sequence. On an iPhone (714px small viewport) the old 820px minimum cut the
  // caption in half and put the bottom bar entirely off-screen.
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  for (const [width, height] of [[402, 714], [375, 560], [874, 402], [1280, 600], [1440, 900]]) {
    await page.setViewport({ width, height, deviceScaleFactor: 1 });
    await page.goto(url);
    const boxes = await page.evaluate(() => Object.fromEntries(['.hero', '.hero__actions', '.hero__caption', '.hero__bottom'].map(selector => {
      const el = document.querySelector(selector);
      const r = el.getBoundingClientRect();
      return [selector, getComputedStyle(el).display === 'none' ? null : { top: r.top, bottom: r.bottom, left: r.left, right: r.right }];
    })));
    const size = `${width}x${height}`;
    assert.ok(boxes['.hero'].bottom <= height + 0.5, `${size}: hero is ${boxes['.hero'].bottom - height}px taller than the viewport`);
    for (const key of ['.hero__actions', '.hero__caption', '.hero__bottom']) {
      if (boxes[key]) assert.ok(boxes[key].top >= 0 && boxes[key].bottom <= height + 0.5, `${size}: ${key} is outside the viewport`);
    }
    const overlap = (a, b) => a && b && a.top < b.bottom && b.top < a.bottom && a.left < b.right && b.left < a.right;
    assert.ok(!overlap(boxes['.hero__actions'], boxes['.hero__bottom']), `${size}: actions overlap the bottom bar`);
    assert.ok(!overlap(boxes['.hero__caption'], boxes['.hero__bottom']), `${size}: caption overlaps the bottom bar`);
    assert.ok(!overlap(boxes['.hero__caption'], boxes['.hero__actions']), `${size}: caption overlaps the actions`);
  }
});

// Every pinned hero must fit the viewport it is pinned in, at phone, landscape,
// short-laptop, tablet and desktop sizes. Secondary pieces may step aside on
// short screens; whatever is shown must sit inside the hero and not collide.
const HERO_PARTS = {
  local: ['.hero__headline', '.hero__sub', '.hero__ctas', '.hero__aside', '.hero__proximity', '.hero__status'],
  saas: ['.hero__eyebrow', '.hero__headline', '.hero__lead', '.hero__sub', '.hero__ctas', '.hero__stats', '.hero__tags', '.hero__status'],
  commerce: ['.hero__headline', '.hero__sub', '.hero__ctas', '.hero__status'],
};
for (const [name, parts] of Object.entries(HERO_PARTS)) {
  test(`${name}: the hero and everything shown in it fit the viewport it is pinned in`, async page => {
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    for (const [width, height] of [[402, 714], [375, 560], [874, 402], [1024, 700], [1280, 600], [1440, 900], [820, 1180]]) {
      await page.setViewport({ width, height, deviceScaleFactor: 1 });
      await page.goto(`${url}/examples/${name}/index.html`);
      const issues = await page.evaluate(selectors => {
        const box = el => { const r = el.getBoundingClientRect(); return { t: r.top + scrollY, b: r.bottom + scrollY, l: r.left, r: r.right }; };
        const hero = box(document.querySelector('[data-hero]'));
        const found = [];
        if (hero.b > innerHeight + 0.5) found.push(`hero is ${Math.round(hero.b - innerHeight)}px taller than the viewport`);
        const shown = selectors.map(s => [s, document.querySelector(s)])
          .filter(([, el]) => el && getComputedStyle(el).display !== 'none' && el.getClientRects().length)
          .map(([s, el]) => [s, box(el), el]);
        for (const [s, b] of shown) if (b.b > hero.b + 0.5 || b.t < hero.t - 0.5) found.push(`${s} is cut off by the hero's edge`);
        for (let i = 0; i < shown.length; i++) for (let j = i + 1; j < shown.length; j++) {
          const [sa, a, ea] = shown[i], [sb, b, eb] = shown[j];
          if (ea.contains(eb) || eb.contains(ea)) continue;
          if (a.t < b.b - 1 && b.t < a.b - 1 && a.l < b.r - 1 && b.l < a.r - 1) found.push(`${sa} overlaps ${sb}`);
        }
        return found;
      }, parts);
      assert.deepEqual(issues, [], `${name} at ${width}x${height}`);
    }
  });
}

test('Safari bar tint strips follow the dark hero and step aside for light sections', async page => {
  // Only iOS WebKit renders the strips (see edge-tint.js); this checks the
  // logic that decides when each edge is claimed and in what colour.
  await page.goto(url);
  const strips = () => page.$$eval('.edge-tint', els => els.map(el => el.hidden ? 'hidden' : el.style.backgroundColor));
  await page.waitForFunction(() => document.querySelectorAll('.edge-tint').length === 2);
  assert.deepEqual(await strips(), ['rgb(14, 19, 11)', 'rgb(14, 19, 11)']);
  await page.evaluate(() => window.scrollTo({ top: document.querySelector('#start').offsetTop, behavior: 'instant' }));
  await page.waitForFunction(() => [...document.querySelectorAll('.edge-tint')].every(el => el.hidden));
  assert.equal(await page.$eval('.edge-tint', el => getComputedStyle(el).display), 'none');
});

// The published site self-hosts its libraries and fonts in docs/vendor. One
// request to another origin means a visitor's browser contacted a third party.
for (const [route, family] of [
  ['/', null],
  ['/examples/local/index.html', 'Cormorant Garamond'],
  ['/examples/saas/index.html', 'Syne'],
  ['/examples/commerce/index.html', 'Syne'],
  ['/kit/index.html', null],
  ['/examples/vgpu/demo/index.html', null],
]) {
  test(`${route} loads with no third-party request`, async page => {
    const foreign = [];
    const failed = [];
    page.on('request', request => {
      const target = request.url();
      if (/^https?:/.test(target) && !target.startsWith(url)) foreign.push(target);
    });
    page.on('response', response => {
      if (response.status() >= 400 && !response.url().endsWith('/favicon.ico')) failed.push(`${response.status()} ${response.url()}`);
    });
    await page.goto(url + route, { waitUntil: 'networkidle0' });
    assert.deepEqual(foreign, [], 'requests left the site');
    assert.deepEqual(failed, [], 'a self-hosted file is missing');
    if (family) {
      await page.evaluate(() => document.fonts.ready);
      const loaded = await page.evaluate(name => [...document.fonts].some(face =>
        face.family.replace(/['"]/g, '') === name && face.status === 'loaded'), family);
      assert.ok(loaded, `${family} must load from docs/vendor/fonts`);
    }
  });
}

test('docs remains readable without JavaScript and exposes real example links', async page => {
  await page.setViewport({ width: 320, height: 800, deviceScaleFactor: 1 });
  await page.setJavaScriptEnabled(false);
  await page.goto(url);
  assert.equal(await page.$eval('h1', el => el.textContent.replace(/\s+/g, ' ')), 'Make theweb move.');
  assert.equal(await page.$$eval('.project', items => items.length), 4);
  assert.ok(await page.$eval('[data-hero] img', img => img.complete && img.naturalWidth > 0));
  assert.equal(await page.$eval('[data-loader]', el => getComputedStyle(el).display), 'none');
  assert.ok(await page.$eval('#setup', el => el.textContent.includes('git clone')));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
});

test('docs copy controls and catalog search, selection and config work', async page => {
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await page.evaluateOnNewDocument(() => Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: async text => { window.copiedText = text; } },
  }));
  await page.goto(url);
  await page.click('[data-copy]');
  assert.ok(await page.evaluate(() => window.copiedText.includes('git clone')));
  await page.addScriptTag({ path: resolve(modules, 'axe-core/axe.min.js') });
  const audit = () => page.evaluate(async () => (await window.axe.run(document, {
    runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] },
  })).violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) })));
  assert.deepEqual(await audit(), []);
  await page.goto(`${url}/kit/index.html`);
  await page.waitForSelector('[data-family="featured-work"]');
  await page.type('#family-search', 'material');
  assert.equal(await page.$$eval('.catalog-families button:not([hidden])', els => els.length), 1);
  await page.click('.catalog-families button:not([hidden])');
  assert.equal(await page.$eval('.catalog-preview [data-family]', el => el.dataset.family), 'material-board');
  await page.click('[data-copy]');
  assert.equal(await page.evaluate(() => JSON.parse(window.copiedText).type), 'material-board');
  await page.$eval('#family-search', el => { el.value = ''; el.dispatchEvent(new Event('input')); });
  const families = await page.$$eval('.catalog-families button', els => els.map(el => el.dataset.family));
  assert.equal(families.length, 34);
  for (const family of families) {
    await page.click(`.catalog-families button[data-family="${family}"]`);
    assert.equal(await page.$eval('[data-source]', el => JSON.parse(el.textContent).type), family);
    assert.equal(await page.$$eval('h1', els => els.length), 1);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${family} overflows`);
  }
  await page.click('.catalog-families button[data-family="featured-work"]');
  await page.addScriptTag({ path: resolve(modules, 'axe-core/axe.min.js') });
  assert.deepEqual(await audit(), []);
});

test('falsy renderer guards never print as text', async page => {
  await page.goto(`${url}/kit/preview.html?recipe=studio`);
  const text = await page.evaluate(async () => {
    const { compose } = await import('/kit/compose.js?v=14');
    const host = document.createElement('div');
    compose(host, [{ type: 'spotlight-stage', id: 's', headline: 'Stage', image: { src: 'x.webp', alt: '' }, thumbs: [] }], { warn: false });
    return host.textContent.trim();
  });
  assert.equal(text, 'Stage');
});

test('recipe browser selects compositions, changes viewport and exports the selected brief', async page => {
  await page.setViewport({ width: 1440, height: 1000, deviceScaleFactor: 1 });
  await page.evaluateOnNewDocument(() => Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: async text => { window.copiedRecipe = text; } },
  }));
  await page.goto(`${url}/kit/index.html`);
  await page.waitForSelector('#recipe-select option');
  for (const recipe of ['product', 'hospitality', 'exhibition', 'studio']) {
    await page.select('#recipe-select', recipe);
    await page.waitForFunction(key => document.querySelector('#recipe-frame').contentDocument?.body?.dataset.recipe === key, { timeout: 15000 }, recipe)
      .catch(async error => {
        const frame = await page.evaluate(() => {
          const f = document.querySelector('#recipe-frame'), d = f.contentDocument;
          return { src: f.getAttribute('src'), document: d?.URL, readyState: d?.readyState, shows: d?.body?.dataset.recipe, selected: document.querySelector('#recipe-select').value };
        });
        throw new Error(`preview never showed ${recipe}: ${JSON.stringify(frame)}`, { cause: error });
      });
    await page.click('[data-copy-recipe]');
    await page.waitForFunction(() => window.copiedRecipe === document.querySelector('[data-recipe-source]').textContent);
    const exported = await page.evaluate(() => JSON.parse(window.copiedRecipe));
    assert.ok(exported.page.order.length > 0);
    assert.ok(exported.image.src);
    assert.equal(await page.$eval('#recipe-frame', el => el.contentDocument.querySelector('h1').textContent), exported.headline);
    assert.equal(await page.$eval('[data-open-recipe]', el => el.href), `${url}/kit/preview.html?recipe=${recipe}`);
  }
  await page.click('[data-preview-width="mobile"]');
  assert.equal(await page.$eval('#recipe-frame', el => el.clientWidth), 390);
  assert.equal(await page.$eval('[data-preview-width="mobile"]', el => el.getAttribute('aria-pressed')), 'true');
  await page.click('[data-preview-width="desktop"]');
  assert.ok(await page.$eval('#recipe-frame', el => el.clientWidth > 1000));
});

test('a recipe preview that loads the wrong recipe corrects itself', async page => {
  // Chrome occasionally dropped a src change during the frame's first load and
  // finished loading the previous recipe. Reproduce the end state directly:
  // the select says one recipe, the frame loads another.
  await page.setViewport({ width: 1440, height: 1000, deviceScaleFactor: 1 });
  await page.goto(`${url}/kit/index.html`);
  await page.waitForSelector('#recipe-select option');
  await page.select('#recipe-select', 'exhibition');
  await page.waitForFunction(() => document.querySelector('#recipe-frame').contentDocument?.body?.dataset.recipe === 'exhibition');
  await page.evaluate(() => document.querySelector('#recipe-frame').contentWindow.location.replace('preview.html?recipe=product'));
  await page.waitForFunction(() => document.querySelector('#recipe-frame').contentDocument?.body?.dataset.recipe === 'exhibition'
    && document.querySelector('#recipe-frame').contentWindow.location.search === '?recipe=exhibition', { timeout: 10000 });
});

test('story sections support keyboard comparison and project selection', async page => {
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await page.goto(`${url}/kit/index.html#family=image-comparison`);
  await page.waitForSelector('.comparison-control input');
  await page.focus('.comparison-control input');
  await page.keyboard.press('End');
  assert.equal(await page.$eval('.comparison-frame', el => el.style.getPropertyValue('--comparison')), '100%');
  await page.keyboard.press('Home');
  assert.equal(await page.$eval('.comparison-control input', el => el.getAttribute('aria-valuetext')), '0% Champagne');
  await page.click('.catalog-families button[data-family="project-index"]');
  await page.focus('.project-row:nth-child(2)');
  assert.equal(await page.$eval('.project-row:nth-child(2)', el => el.getAttribute('aria-pressed')), 'true');
  assert.ok(await page.$eval('.project-visit', el => el.href.endsWith('/examples/saas/')));
  await page.addScriptTag({ path: resolve(modules, 'axe-core/axe.min.js') });
  const violations = await page.evaluate(async () => (await axe.run(document.querySelector('.catalog-preview'))).violations.map(v => v.id));
  assert.deepEqual(violations, []);
});

test('complete recipes preserve content order and fit desktop and phone layouts', async page => {
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  for (const width of [1440, 390]) {
    await page.setViewport({ width, height: 900, deviceScaleFactor: 1 });
    for (const recipe of ['studio', 'product', 'hospitality', 'exhibition']) {
      await page.goto(`${url}/kit/preview.html?recipe=${recipe}`);
      await page.waitForSelector('[data-family]');
      assert.equal(await page.$$eval('h1', els => els.length), 1);
      const sections = await page.$$eval('[data-kit]>section', els => els.map(el => el.id));
      const expected = { studio: 'projects', product: 'chapters', hospitality: 'featured', exhibition: 'comparison' };
      assert.equal(sections[0], expected[recipe]);
      for (const id of sections) {
        await page.$eval(`[id="${id}"]`, el => el.scrollIntoView());
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${recipe}/${width}/${id}`);
      }
      await page.addScriptTag({ path: resolve(modules, 'axe-core/axe.min.js') });
      assert.deepEqual(await page.evaluate(async () => (await axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] } })).violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) }))), [], `${recipe}/${width}`);
    }
  }
});

try {
  browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: ['--enable-unsafe-swiftshader', '--enable-unsafe-webgpu'] });
  if (process.env.TEST_FILTER && !tests.some(([name]) => name.includes(process.env.TEST_FILTER))) {
    throw new Error(`No tests match TEST_FILTER=${process.env.TEST_FILTER}`);
  }
  for (const [name, run] of tests) {
    if (process.env.TEST_FILTER && !name.includes(process.env.TEST_FILTER)) continue;
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
    try { await run(page); assert.deepEqual(errors, []); console.log(`PASS ${name}`); }
    finally { await page.close(); }
  }
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
