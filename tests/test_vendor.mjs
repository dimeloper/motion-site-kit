import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  nameFontFiles, parseFontCss, planImports, prefixImports, reachableFiles, readImportMap,
  rewriteImportMap, vendorFonts, vendorLibraries,
} from '../skills/motion-website/scripts/vendor_template.mjs';
import { bake, bakeDir, fontsFor, loadConfig } from '../skills/motion-website/scripts/bake_template.mjs';
import { googleFontsUrl, webFamilies } from '../skills/motion-website/assets/template/src/fonts.js';

const templateDir = new URL('../skills/motion-website/assets/template/', import.meta.url);
const templateHtml = await readFile(new URL('index.html', templateDir), 'utf8');
const templateConfig = await loadConfig(new URL('config.js', templateDir));

async function scratch(t) {
  const dir = await mkdtemp(join(tmpdir(), 'motion-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const PAGE = `<head>
  <script type="importmap">
  {
    "imports": {
      "lenis": "https://esm.sh/lenis@1.3.26",
      "gsap": "https://esm.sh/gsap@3.15.0",
      "gsap/ScrollTrigger": "https://esm.sh/gsap@3.15.0/ScrollTrigger"
    }
  }
  </script>
</head>`;

test('the import map is planned from its pinned CDN URLs', () => {
  assert.deepEqual(planImports(readImportMap(PAGE)), [
    { specifier: 'lenis', name: 'lenis', version: '1.3.26', sub: '', file: 'dist/lenis.mjs' },
    { specifier: 'gsap', name: 'gsap', version: '3.15.0', sub: '', file: 'index.js' },
    { specifier: 'gsap/ScrollTrigger', name: 'gsap', version: '3.15.0', sub: 'ScrollTrigger', file: 'ScrollTrigger.js' },
  ]);
  assert.deepEqual(planImports({ lenis: './vendor/lenis/dist/lenis.mjs' }), [], 'local entries are left alone');
});

test('an import the script cannot place is an error, not a silent CDN leftover', () => {
  assert.throws(() => planImports({ motion: 'https://esm.sh/motion@12.0.0' }), /no vendoring rule for package "motion"/);
  assert.throws(() => planImports({ 'gsap/Flip': 'https://esm.sh/gsap@3.15.0/Flip' }), /no vendoring rule for "gsap\/Flip"/);
  assert.throws(() => planImports({ gsap: 'https://cdn.jsdelivr.net/npm/gsap@3.15.0/+esm' }), /not an esm\.sh URL/);
});

test('rewritten import-map addresses are ones a browser accepts', () => {
  const plan = planImports(readImportMap(PAGE));
  const imports = readImportMap(rewriteImportMap(PAGE, plan, './vendor/'));
  assert.deepEqual(imports, {
    lenis: './vendor/lenis/dist/lenis.mjs',
    gsap: './vendor/gsap/index.js',
    'gsap/ScrollTrigger': './vendor/gsap/ScrollTrigger.js',
  });
  // A bare "vendor/..." address is ignored by browsers: the specifier then fails to resolve.
  assert.throws(() => rewriteImportMap(PAGE, plan, 'vendor/'), /must start with/);
});

test('files are found by following relative imports, and only those', async (t) => {
  const pkg = await scratch(t);
  await mkdir(join(pkg, 'utils'));
  await writeFile(join(pkg, 'index.js'), "import { a } from './core.js';\nexport * from \"./utils/helper.js\";\nimport 'bare';");
  await writeFile(join(pkg, 'core.js'), "import('./lazy.js');");
  await writeFile(join(pkg, 'lazy.js'), '');
  await writeFile(join(pkg, 'utils/helper.js'), "import '../core.js';");
  await writeFile(join(pkg, 'unused.js'), '');
  assert.deepEqual(await reachableFiles(pkg, ['index.js']), ['core.js', 'index.js', 'lazy.js', 'utils/helper.js']);
  await assert.rejects(reachableFiles(pkg, ['missing.js']), /is missing/);
});

test('libraries are copied with their licence and the page is rewired', async (t) => {
  const root = await scratch(t);
  const site = join(root, 'site');
  const modules = join(root, 'node_modules');
  for (const [name, version, files] of [
    ['gsap', '3.15.0', { 'index.js': "export * from './gsap-core.js';", 'gsap-core.js': '', 'ScrollTrigger.js': '', 'Flip.js': '' }],
    ['lenis', '1.3.26', { 'dist/lenis.mjs': '', LICENSE: 'MIT' }],
    ['three', '0.170.0', { 'build/three.module.min.js': '', 'examples/jsm/loaders/GLTFLoader.js': "import '../utils/Geo.js';", 'examples/jsm/utils/Geo.js': '', 'examples/jsm/unused/X.js': '', LICENSE: 'MIT' }],
  ]) {
    for (const [file, text] of Object.entries(files)) {
      await mkdir(join(modules, name, file, '..'), { recursive: true });
      await writeFile(join(modules, name, file), text);
    }
    await writeFile(join(modules, name, 'package.json'), JSON.stringify({ name, version, license: "Standard 'no charge' license" }));
  }
  await mkdir(join(site, 'src'), { recursive: true });
  const html = PAGE.replace('"gsap/ScrollTrigger"', '"three": "https://esm.sh/three@0.170.0",\n      "three/addons/": "https://esm.sh/three@0.170.0/examples/jsm/",\n      "gsap/ScrollTrigger"');
  await writeFile(join(site, 'index.html'), html);
  await writeFile(join(site, 'src/scene.js'), "import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';");
  const page = join(site, 'index.html');
  const plans = new Map([[page, planImports(readImportMap(html))]]);
  const copied = await vendorLibraries({ plans, sourceDirs: [site], packagesDir: modules, vendorDir: join(site, 'vendor') });

  assert.deepEqual(await prefixImports([site], 'three/addons/'), ['loaders/GLTFLoader.js']);
  assert.deepEqual((await readdir(join(site, 'vendor/gsap'))).sort(), ['NOTICE.txt', 'ScrollTrigger.js', 'gsap-core.js', 'index.js']);
  assert.match(await readFile(join(site, 'vendor/gsap/NOTICE.txt'), 'utf8'), /gsap 3\.15\.0\nLicense: Standard 'no charge' license/);
  assert.deepEqual((await readdir(join(site, 'vendor/lenis'))).sort(), ['LICENSE', 'dist']);
  assert.deepEqual(copied.find((p) => p.name === 'three').files,
    ['build/three.module.min.js', 'examples/jsm/loaders/GLTFLoader.js', 'examples/jsm/utils/Geo.js']);
  const imports = readImportMap(await readFile(page, 'utf8'));
  assert.equal(imports.three, './vendor/three/build/three.module.min.js');
  assert.equal(imports['three/addons/'], './vendor/three/examples/jsm/');
  assert.ok(Object.values(imports).every((target) => target.startsWith('./vendor/')));

  // The installed version must be the pinned one.
  await writeFile(join(modules, 'lenis/package.json'), JSON.stringify({ name: 'lenis', version: '1.4.0' }));
  await assert.rejects(vendorLibraries({ plans, sourceDirs: [site], packagesDir: modules, vendorDir: join(site, 'vendor') }),
    /lenis@1\.4\.0 is installed .* pins 1\.3\.26/);
});

const face = (family, subset, style, weight, file) => `/* ${subset} */
@font-face {
  font-family: '${family}';
  font-style: ${style};
  font-weight: ${weight};
  font-display: swap;
  src: url(https://fonts.gstatic.com/s/${file}.woff2) format('woff2');
  unicode-range: U+0000-00FF;
}
`;
const GOOGLE_CSS = [
  face('Inter', 'cyrillic', 'normal', 400, 'inter/cyr'),
  face('Inter', 'latin', 'normal', 400, 'inter/lat'),
  face('Inter', 'latin', 'normal', 700, 'inter/lat'),
  face('Inter', 'latin', 'italic', 400, 'inter/lat-i'),
  face('Instrument Serif', 'latin', 'normal', 400, 'is/lat'),
].join('');

function fakeFetch({ licences = ['ofl/inter/OFL.txt', 'ofl/instrumentserif/OFL.txt'], css = GOOGLE_CSS } = {}) {
  const calls = [];
  const impl = async (url, options) => {
    calls.push({ url, options });
    const reply = (ok, body) => ({ ok, status: ok ? 200 : 404, text: async () => body, arrayBuffer: async () => Buffer.from(body) });
    if (url.startsWith('https://fonts.googleapis.com/')) return reply(true, css);
    if (url.startsWith('https://fonts.gstatic.com/')) return reply(true, `font:${url}`);
    return reply(licences.some((path) => url.endsWith(path)), 'OFL text');
  };
  return { impl, calls };
}

test('a Google Fonts stylesheet is split into labelled faces', () => {
  const faces = parseFontCss(GOOGLE_CSS);
  assert.equal(faces.length, 5);
  assert.deepEqual(faces[3], { ...faces[3], subset: 'latin', family: 'Inter', style: 'italic', weight: '400' });
  const names = nameFontFiles(faces);
  assert.equal(names.get('https://fonts.gstatic.com/s/inter/lat.woff2'), 'inter-latin-normal-400_700.woff2',
    'one variable file serving two weights is stored once, named for both');
  assert.equal(names.size, 4);
});

test('fonts are downloaded, rewritten to local URLs and shipped with their licence', async (t) => {
  const out = join(await scratch(t), 'fonts');
  const { impl, calls } = fakeFetch();
  const lines = [];
  const families = ['Instrument Serif', 'Inter'];
  const result = await vendorFonts({ families, cssUrl: googleFontsUrl(families), outDir: out, fetchImpl: impl, log: (line) => lines.push(line) });

  assert.match(calls[0].options.headers['User-Agent'], /Chrome/, 'Google only serves split woff2 to a browser user agent');
  const css = await readFile(join(out, 'fonts.css'), 'utf8');
  assert.ok(!/https?:\/\/fonts\./.test(css.split('*/').slice(1).join('*/')), 'no face may still load from Google');
  assert.equal([...css.matchAll(/url\(([^)]+)\)/g)].length, 5);
  for (const [, file] of css.matchAll(/url\(([^)]+)\)/g)) assert.ok((await readFile(join(out, file))).length > 0);
  assert.deepEqual(result.files, ['instrument-serif-latin-normal-400.woff2', 'inter-cyrillic-normal-400.woff2',
    'inter-latin-italic-400.woff2', 'inter-latin-normal-400_700.woff2']);
  assert.equal(await readFile(join(out, 'INTER-LICENSE.txt'), 'utf8'), 'OFL text');
  assert.equal(await readFile(join(out, 'INSTRUMENT-SERIF-LICENSE.txt'), 'utf8'), 'OFL text');
  const manifest = JSON.parse(await readFile(join(out, 'fonts.json'), 'utf8'));
  assert.deepEqual(manifest.families, families);
  assert.deepEqual(manifest.missingLicenses, []);
  assert.match(lines[0], /4 files.*subsets kept: all 2; offered: cyrillic, latin/);
});

test('subsets narrow the download, and a subset that empties a family is an error', async (t) => {
  const out = join(await scratch(t), 'fonts');
  const families = ['Instrument Serif', 'Inter'];
  const args = { families, cssUrl: googleFontsUrl(families), outDir: out, log: () => {} };
  const result = await vendorFonts({ ...args, subsets: ['latin'], fetchImpl: fakeFetch().impl });
  assert.ok(!result.files.some((file) => file.includes('cyrillic')));
  assert.equal(result.files.length, 3);
  await assert.rejects(vendorFonts({ ...args, subsets: ['cyrillic'], fetchImpl: fakeFetch().impl }),
    /no faces left for Instrument Serif after keeping subsets \[cyrillic\]; it offers \[cyrillic, latin\]/);
});

test('a family Google does not return, or a missing licence, is reported', async (t) => {
  const out = join(await scratch(t), 'fonts');
  const log = [];
  await assert.rejects(vendorFonts({ families: ['Inter', 'Not A Font'], cssUrl: 'https://fonts.googleapis.com/css2?x', outDir: out,
    fetchImpl: fakeFetch().impl, log: () => {} }), /returned no faces for: Not A Font/);
  const result = await vendorFonts({ families: ['Inter'], cssUrl: 'https://fonts.googleapis.com/css2?x', outDir: out,
    fetchImpl: fakeFetch({ licences: [] }).impl, log: (line) => log.push(line) });
  assert.deepEqual(result.missingLicenses, ['Inter']);
  assert.ok(log.some((line) => /warning: no licence text found for Inter/.test(line)));
});

test('system fonts need no download and leave no font directory', async (t) => {
  const out = join(await scratch(t), 'fonts');
  await mkdir(out);
  await writeFile(join(out, 'stale.woff2'), 'x');
  const { impl, calls } = fakeFetch();
  const result = await vendorFonts({ families: [], cssUrl: null, outDir: out, fetchImpl: impl, log: () => {} });
  assert.deepEqual(result.files, []);
  assert.equal(calls.length, 0);
  await assert.rejects(readdir(out), { code: 'ENOENT' });
});

test('web families skip system fonts and repeats', () => {
  assert.deepEqual(webFamilies({ displayFont: '"Instrument Serif", Georgia, serif', bodyFont: '"Inter", system-ui' }), ['Instrument Serif', 'Inter']);
  assert.deepEqual(webFamilies({ displayFont: 'Georgia, serif', bodyFont: 'system-ui, sans-serif' }), []);
  assert.deepEqual(webFamilies({ displayFont: 'Syne', bodyFont: 'Syne, sans-serif' }), ['Syne']);
  assert.equal(googleFontsUrl([]), null);
});

test('the head carries preconnects for Google, one local link when vendored, nothing for system fonts', () => {
  const google = bake(templateHtml, templateConfig, { fonts: 'google' });
  assert.equal(google, templateHtml, 'the committed template is the Google default');
  assert.equal(google.match(/rel="preconnect"/g).length, 2);
  assert.ok(!google.includes('data-fonts'), 'bind.js adds the Google stylesheet, so it cannot block first paint');

  const local = bake(templateHtml, templateConfig, { fonts: 'local' });
  assert.ok(local.includes('<link rel="stylesheet" href="vendor/fonts/fonts.css" data-fonts />'));
  assert.ok(!/fonts\.(googleapis|gstatic)\.com/.test(local), 'a self-hosted page must not name Google at all');

  const none = bake(templateHtml, templateConfig, { fonts: 'none' });
  assert.ok(!none.includes('rel="preconnect"') && !none.includes('data-fonts'));
  assert.equal(bake(local, templateConfig, { fonts: 'google' }), templateHtml, 'switching back restores the default');
  assert.throws(() => bake(templateHtml, templateConfig, { fonts: 'cdn' }), /unknown fonts source/);
});

test('the bake follows vendored fonts and refuses a stale set', async (t) => {
  const dir = await scratch(t);
  await mkdir(join(dir, 'src'));
  await mkdir(join(dir, 'vendor/fonts'), { recursive: true });
  await writeFile(join(dir, 'index.html'), templateHtml);
  await writeFile(join(dir, 'config.js'), await readFile(new URL('config.js', templateDir)));
  await writeFile(join(dir, 'src/fonts.js'), await readFile(new URL('src/fonts.js', templateDir)));
  assert.equal(await fontsFor(dir, templateConfig), 'google');

  await writeFile(join(dir, 'vendor/fonts/fonts.json'), JSON.stringify({ families: ['Inter', 'Instrument Serif'] }));
  assert.equal(await fontsFor(dir, templateConfig), 'local');
  assert.ok((await bakeDir(dir)).baked.includes('vendor/fonts/fonts.css'));

  // Fonts were vendored for another pair: pointing the page back at Google
  // would undo the reason they were vendored, so this stops instead.
  await writeFile(join(dir, 'vendor/fonts/fonts.json'), JSON.stringify({ families: ['Syne'] }));
  await assert.rejects(fontsFor(dir, templateConfig), /holds fonts for \[Syne\] but config\.js asks for \[Instrument Serif, Inter\]/);
  await writeFile(join(dir, 'vendor/fonts/fonts.json'), '{ not json');
  await assert.rejects(fontsFor(dir, templateConfig));
});

test('bind.js leaves a self-hosted page alone', async () => {
  const source = await readFile(new URL('src/bind.js', templateDir), 'utf8');
  const body = source.slice(source.indexOf('function loadFonts()'), source.indexOf('function applyBrand()'));
  assert.match(body, /if \(document\.querySelector\('link\[data-fonts\]'\)\) return;\n\s+const href = googleFontsUrl/,
    'the data-fonts guard must come before anything that could reach Google');
});

const THIRD_PARTY = /esm\.sh|fonts\.googleapis\.com|fonts\.gstatic\.com|unpkg\.com|cdn\.jsdelivr\.net|cdnjs\.cloudflare\.com/;

test('nothing the published site serves names a third-party host', async () => {
  const docs = new URL('../docs/', import.meta.url);
  const offenders = [];
  let scanned = 0;
  async function scan(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = new URL(entry.name + (entry.isDirectory() ? '/' : ''), dir);
      // Fold's source and its dependencies are not served; its built demo is.
      if (entry.isDirectory()) {
        if (!['node_modules', 'source', 'archive', 'frames'].includes(entry.name)) await scan(path);
      } else if (/\.(html|js|mjs|css)$/.test(entry.name)) {
        scanned++;
        const text = await readFile(path, 'utf8');
        // The header of a vendored stylesheet records where it was copied from.
        const body = path.pathname.endsWith('/vendor/fonts/fonts.css') ? text.slice(text.indexOf('*/')) : text;
        const hit = body.match(THIRD_PARTY);
        if (hit) offenders.push(`${path.pathname.split('/docs/')[1]}: ${hit[0]}`);
      }
    }
  }
  await scan(docs);
  assert.ok(scanned > 40, `expected to scan the whole site, saw ${scanned} files`);
  assert.deepEqual(offenders, []);
});
