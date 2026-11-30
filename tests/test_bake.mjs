import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { bake as bakeWith, bakeDir, loadConfig } from '../skills/motion-website/scripts/bake_template.mjs';

const templateDir = new URL('../skills/motion-website/assets/template/', import.meta.url);
const html = await readFile(new URL('index.html', templateDir), 'utf8');
const config = await loadConfig(new URL('config.js', templateDir));

const variant = (changes) => ({ ...structuredClone(config), ...changes });
// The committed template loads its fonts from Google; tests/test_vendor.mjs covers the other sources.
const bake = (page, settings) => bakeWith(page, settings, { fonts: 'google' });

test('the committed template is baked from its config', async () => {
  const { baked, fonts } = await bakeDir(new URL('.', templateDir).pathname);
  assert.equal(fonts, 'google', 'the committed template must not carry vendored fonts');
  assert.ok(baked === html, 'template/index.html is out of date: run node skills/motion-website/scripts/bake_template.mjs template');
});

test('no bound element is empty in the served HTML', () => {
  const empty = [...html.matchAll(/<([a-z][a-z0-9]*)\b[^>]*\sdata-bind="([^"]+)"[^>]*><\/\1>/g)];
  assert.deepEqual(empty.map((match) => match[2]), []);
  const withoutHref = [...html.matchAll(/<a\b[^>]*data-bind-href[^>]*>/g)]
    .filter(([tag]) => !/\shref="[^"]+"/.test(tag));
  assert.deepEqual(withoutHref, []);
});

test('headline, sections and call to action are present without JavaScript', () => {
  assert.ok(html.includes(`>${config.hero.headline}</h1>`));
  assert.ok(html.includes(`<title>${config.brand.name} - ${config.hero.headline}</title>`));
  for (const section of config.sections) {
    assert.ok(html.includes(`<section class="panel" id="${section.id}">`));
    assert.ok(html.includes(`<h2 class="panel__title">${section.title}</h2>`));
  }
  assert.ok(html.includes(`href="${config.cta.href}">${config.cta.label}</a>`));
});

test('baking is idempotent and follows a changed config', () => {
  const changed = variant({
    hero: { ...config.hero, headline: 'Sound from every side' },
    sections: [{ id: 'only', title: 'One section', body: 'Body.' }],
  });
  const once = bake(html, changed);
  assert.equal(bake(once, changed), once);
  assert.ok(once.includes('>Sound from every side</h1>'));
  assert.ok(once.includes('<title>Acme - Sound from every side</title>'));
  assert.equal(once.match(/<section class="panel"/g).length, 1);
  assert.ok(!once.includes('panel__kicker'), 'a section without a kicker renders none');
  assert.equal(bake(once, config), html, 'baking the original config restores the original file');
});

test('copy and URLs are escaped, not interpreted', () => {
  const baked = bake(html, variant({
    hero: { ...config.hero, headline: 'Fish & <b>chips</b>', sub: 'Say "hello"' },
    cta: { ...config.cta, href: 'https://example.com/?a=1&b="2"' },
  }));
  assert.ok(baked.includes('>Fish &amp; &lt;b&gt;chips&lt;/b&gt;</h1>'));
  assert.ok(baked.includes('content="Say &quot;hello&quot;"'));
  assert.ok(baked.includes('href="https://example.com/?a=1&amp;b=&quot;2&quot;"'));
  assert.ok(!baked.includes('<b>chips</b>'));
});

test('a value removed from config bakes to empty text', () => {
  const hero = { ...config.hero };
  delete hero.eyebrow;
  const baked = bake(html, variant({ hero }));
  assert.ok(baked.includes('data-bind="hero.eyebrow"></p>'));
});

test('brand tokens are written to the root element', () => {
  const baked = bake(html, variant({ brand: { ...config.brand, primary: '#ff0055' } }));
  assert.match(baked, /<html\b[^>]*style="--brand-primary: #ff0055; /);
  assert.equal(baked.match(/<html\b[^>]*>/)[0].match(/style=/g).length, 1);
});

test('a page without section markers is rejected with a clear error', () => {
  assert.throws(() => bake(html.replace('<!-- sections:start -->', ''), config), /sections:start/);
});
