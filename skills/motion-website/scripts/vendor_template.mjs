#!/usr/bin/env node
/**
 * Self-host everything the template would otherwise fetch from a third party.
 *
 * Out of the box the template loads GSAP and Lenis from esm.sh through its
 * import map, and its web fonts from Google Fonts. That keeps it zero-build,
 * but every visitor's browser then contacts two other companies, the page
 * depends on their uptime, and the scripts arrive with no integrity check.
 * Loading Google Fonts from Google's servers has also been ruled a GDPR
 * breach by a German court (LG München I, 3 O 17493/20, January 2022), so a
 * site for an EU client should not ship that way.
 *
 * This script copies the libraries and the fonts into <template>/vendor,
 * points the import map at them, and re-bakes index.html so the font link is
 * local. Afterwards the page makes no third-party request.
 *
 *   node vendor_template.mjs template                       libraries and fonts
 *   node vendor_template.mjs template --subsets latin,latin-ext
 *   node vendor_template.mjs template --libs-only | --fonts-only
 *
 * It needs npm (for the libraries) and network access while it runs, and
 * nothing at runtime. Versions come from the import map, so there is one place
 * to pin them. Run it again after changing a font in config.js.
 */

import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, posix, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { LOCAL_FONTS, LOCAL_FONTS_MANIFEST, bakeDir, loadConfig, loadModule } from './bake_template.mjs';

const run = promisify(execFile);

/**
 * How each known package maps from an import-map specifier to a file inside
 * the package. A key ending in "/" is a directory prefix (three/addons/).
 * Every other file a page needs is found by following relative imports from
 * these entries, so there is no hand-kept file list to fall out of date.
 */
export const PACKAGES = {
  gsap: { '': 'index.js', ScrollTrigger: 'ScrollTrigger.js' },
  lenis: { '': 'dist/lenis.mjs' },
  // The minified build: same exports, about half the bytes of three.module.js.
  three: { '': 'build/three.module.min.js', 'examples/jsm/': 'examples/jsm/' },
};

const CDN = /^https:\/\/esm\.sh\/((?:@[\w.-]+\/)?[\w.-]+)@([\w.-]+)(?:\/(.*))?$/;
const IMPORT_MAP = /(<script type="importmap">)([\s\S]*?)(<\/script>)/;
// A browser that understands unicode-range and woff2; Google serves other
// formats, or one unsplit file, to user agents it does not recognise.
const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const slug = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const human = (bytes) => (bytes >= 1_048_576 ? `${(bytes / 1_048_576).toFixed(2)} MiB` : `${Math.round(bytes / 1024)} KiB`);

/** Read a page's import map. Returns null when the page has none. */
export function readImportMap(html) {
  const match = html.match(IMPORT_MAP);
  if (!match) return null;
  return JSON.parse(match[2]).imports ?? {};
}

/**
 * Split an import map into CDN entries and everything else.
 * Throws on a CDN package or sub-path this script does not know how to place,
 * rather than leaving one specifier on the CDN and reporting success.
 */
export function planImports(imports) {
  const plan = [];
  for (const [specifier, target] of Object.entries(imports)) {
    const match = target.match(CDN);
    if (!match) {
      if (/^https?:/.test(target)) throw new Error(`import map entry "${specifier}" points at ${target}, which is not an esm.sh URL this script can replace`);
      continue;
    }
    const [, name, version, sub = ''] = match;
    const entries = PACKAGES[name];
    if (!entries) throw new Error(`no vendoring rule for package "${name}" (import map entry "${specifier}"); add it to PACKAGES`);
    if (!Object.hasOwn(entries, sub)) throw new Error(`no vendoring rule for "${name}/${sub}" (import map entry "${specifier}")`);
    plan.push({ specifier, name, version, sub, file: entries[sub] });
  }
  return plan;
}

/** Rewrite a page's import map so each planned entry points under `prefix` (e.g. "./vendor/" or "../../vendor/"). */
export function rewriteImportMap(html, plan, prefix) {
  const match = html.match(IMPORT_MAP);
  if (!match) throw new Error('page has no <script type="importmap">');
  const map = JSON.parse(match[2]);
  if (!/^(\.\.?\/|\/)/.test(prefix)) throw new Error(`import-map prefix "${prefix}" must start with ./, ../ or /`);
  for (const entry of plan) map.imports[entry.specifier] = `${prefix}${entry.name}/${entry.file}`;
  const indent = (html.slice(0, match.index).match(/[ \t]*$/) ?? [''])[0];
  const json = JSON.stringify(map, null, 2).split('\n').map((line) => indent + line).join('\n');
  return html.replace(IMPORT_MAP, () => `${match[1]}\n${json}\n${indent}${match[3]}`);
}

const RELATIVE_IMPORT = /(?:\bfrom|\bimport)\s*(?:\(\s*)?['"](\.{1,2}\/[^'"]+)['"]/g;

/** Every file reachable from `entries` through relative imports, as package-relative POSIX paths. */
export async function reachableFiles(packageDir, entries) {
  const seen = new Set();
  const queue = [...entries];
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    const source = await readFile(join(packageDir, file), 'utf8').catch(() => {
      throw new Error(`${join(packageDir, file)} is missing; is the package version right?`);
    });
    seen.add(file);
    for (const [, target] of source.matchAll(RELATIVE_IMPORT)) {
      const next = posix.normalize(posix.join(posix.dirname(file), target));
      if (next.startsWith('..')) throw new Error(`${file} imports ${target}, which leaves the package`);
      queue.push(next);
    }
  }
  return [...seen].sort();
}

async function walk(dir, skip = new Set(['vendor', 'node_modules', 'frames'])) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!skip.has(entry.name)) out.push(...await walk(join(dir, entry.name), skip));
    } else out.push(join(dir, entry.name));
  }
  return out;
}

/** Sub-paths a site imports through a directory-prefix specifier such as "three/addons/". */
export async function prefixImports(siteDirs, specifier) {
  const found = new Set();
  const pattern = new RegExp(`['"]${specifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^'"]+)['"]`, 'g');
  for (const dir of siteDirs) {
    for (const file of await walk(dir)) {
      if (!/\.(js|mjs|html)$/.test(file)) continue;
      for (const [, sub] of (await readFile(file, 'utf8')).matchAll(pattern)) found.add(sub);
    }
  }
  return [...found].sort();
}

/**
 * Copy the files a set of pages needs from installed packages into vendorDir.
 *
 * `plans` maps each HTML page to its planned import-map entries (see
 * planImports); `sourceDirs` are scanned for directory-prefix imports;
 * `packagesDir` is a node_modules directory holding the planned packages at
 * the planned versions. Rewrites each page's import map and returns what it
 * copied.
 */
export async function vendorLibraries({ plans, sourceDirs, packagesDir, vendorDir }) {
  const wanted = new Map();
  for (const plan of plans.values()) {
    for (const entry of plan) {
      const known = wanted.get(entry.name) ?? { version: entry.version, entries: new Set(), prefixes: [] };
      if (known.version !== entry.version) throw new Error(`${entry.name} is pinned to both ${known.version} and ${entry.version}; use one version`);
      if (entry.sub.endsWith('/')) known.prefixes.push(entry);
      else known.entries.add(entry.file);
      wanted.set(entry.name, known);
    }
  }
  const copied = [];
  for (const [name, { version, entries, prefixes }] of wanted) {
    const packageDir = join(packagesDir, name);
    const meta = JSON.parse(await readFile(join(packageDir, 'package.json'), 'utf8'));
    if (meta.version !== version) throw new Error(`${name}@${meta.version} is installed in ${packagesDir} but the import map pins ${version}`);
    for (const prefix of prefixes) {
      for (const sub of await prefixImports(sourceDirs, prefix.specifier)) entries.add(prefix.file + sub);
    }
    const files = await reachableFiles(packageDir, entries);
    const notices = (await readdir(packageDir)).filter((file) => /^(LICEN[CS]E|NOTICE)/i.test(file));
    await rm(join(vendorDir, name), { recursive: true, force: true });
    for (const file of [...files, ...notices]) {
      await mkdir(dirname(join(vendorDir, name, file)), { recursive: true });
      await cp(join(packageDir, file), join(vendorDir, name, file));
    }
    // A package with no licence file still needs its terms next to the code.
    if (!notices.length) {
      await writeFile(join(vendorDir, name, 'NOTICE.txt'),
        `${meta.name} ${meta.version}\nLicense: ${typeof meta.license === 'string' ? meta.license : 'see the package'}\n${meta.homepage ?? ''}\n`);
    }
    copied.push({ name, version, files, notices: notices.length ? notices : ['NOTICE.txt'] });
  }
  for (const [page, plan] of plans) {
    if (!plan.length) continue;
    // An import-map address must start with "./", "../" or "/". A bare
    // "vendor/..." is ignored by the browser and the specifier stops resolving.
    const path = relative(dirname(page), vendorDir).split(sep).join('/');
    const prefix = `${path.startsWith('.') ? path : `./${path}`}/`;
    await writeFile(page, rewriteImportMap(await readFile(page, 'utf8'), plan, prefix));
  }
  return copied;
}

/** Split a Google Fonts stylesheet into its @font-face blocks, each labelled with its subset. */
export function parseFontCss(css) {
  const faces = [];
  for (const [, subset, block] of css.matchAll(/\/\*\s*([\w-]+)\s*\*\/\s*(@font-face\s*\{[^}]*\})/g)) {
    const field = (name) => block.match(new RegExp(`${name}:\\s*([^;]+);`))?.[1].trim();
    const url = block.match(/url\((https:\/\/[^)]+)\)/)?.[1];
    if (!url) continue;
    faces.push({
      subset, block, url,
      family: field('font-family').replace(/['"]/g, ''),
      style: field('font-style'),
      weight: field('font-weight'),
    });
  }
  return faces;
}

/**
 * Give every remote font file a readable local name. A variable font serves
 * several weights from one file, so the name lists all the weights it covers.
 */
export function nameFontFiles(faces) {
  const byUrl = new Map();
  for (const face of faces) {
    const entry = byUrl.get(face.url) ?? { ...face, weights: new Set() };
    entry.weights.add(face.weight.replace(/\s+/g, '-'));
    byUrl.set(face.url, entry);
  }
  const names = new Map();
  for (const [url, { family, subset, style, weights }] of byUrl) {
    const ext = url.match(/\.(woff2?|ttf|otf)(?:$|\?)/)?.[1] ?? 'woff2';
    names.set(url, `${slug(family)}-${subset}-${style}-${[...weights].sort().join('_')}.${ext}`);
  }
  if (new Set(names.values()).size !== names.size) throw new Error('two font files would share one local name');
  return names;
}

const LICENSE_PATHS = ['ofl/%s/OFL.txt', 'apache/%s/LICENSE.txt', 'ufl/%s/UFL.txt', 'ufl/%s/LICENCE.txt'];

/**
 * Download the fonts for `families` into outDir, with a fonts.css that points
 * at the local files and the licence text each font's terms require to travel
 * with it. `subsets` limits which unicode ranges are kept; null keeps all.
 */
export async function vendorFonts({ families, cssUrl, outDir, subsets = null, fetchImpl = fetch, log = console.log }) {
  await rm(outDir, { recursive: true, force: true });
  if (!families.length) return { families, files: [], bytes: 0, missingLicenses: [] };
  await mkdir(outDir, { recursive: true });

  const get = async (url, options) => {
    const response = await fetchImpl(url, options);
    if (!response.ok) throw new Error(`${url} answered ${response.status}`);
    return response;
  };
  const css = await (await get(cssUrl, { headers: { 'User-Agent': BROWSER_UA } })).text();
  const all = parseFontCss(css);
  const delivered = new Set(all.map((face) => face.family));
  const absent = families.filter((family) => !delivered.has(family));
  if (absent.length) throw new Error(`Google Fonts returned no faces for: ${absent.join(', ')}. Check the family names in config.js`);
  const available = [...new Set(all.map((face) => face.subset))].sort();
  const faces = subsets ? all.filter((face) => subsets.includes(face.subset)) : all;
  for (const family of families) {
    if (!faces.some((face) => face.family === family)) {
      throw new Error(`no faces left for ${family} after keeping subsets [${subsets.join(', ')}]; it offers [${available.join(', ')}]`);
    }
  }

  const names = nameFontFiles(faces);
  let bytes = 0;
  for (const [url, name] of names) {
    const data = Buffer.from(await (await get(url)).arrayBuffer());
    if (!data.length) throw new Error(`${url} was empty`);
    bytes += data.length;
    await writeFile(join(outDir, name), data);
  }
  const local = faces.map((face) => `/* ${face.subset} */\n${face.block.replace(face.url, names.get(face.url))}`).join('\n');
  await writeFile(join(outDir, 'fonts.css'),
    `/* Self-hosted copy of ${cssUrl}\n   Written by vendor_template.mjs; do not edit. Licence texts sit alongside. */\n${local}\n`);

  const missingLicenses = [];
  for (const family of families) {
    const key = family.toLowerCase().replace(/[^a-z0-9]/g, '');
    let text = null;
    for (const path of LICENSE_PATHS) {
      const response = await fetchImpl(`https://raw.githubusercontent.com/google/fonts/main/${path.replace('%s', key)}`);
      if (response.ok) { text = await response.text(); break; }
    }
    if (text) await writeFile(join(outDir, `${slug(family).toUpperCase()}-LICENSE.txt`), text);
    else missingLicenses.push(family);
  }

  const files = [...names.values()].sort();
  await writeFile(join(outDir, 'fonts.json'), `${JSON.stringify({
    families, source: cssUrl, subsets: subsets ?? 'all', files, bytes, missingLicenses,
  }, null, 2)}\n`);
  log(`fonts: ${files.length} files, ${human(bytes)}, for ${families.join(', ')}`
    + ` (subsets kept: ${subsets ? subsets.join(', ') : `all ${available.length}`}; offered: ${available.join(', ')})`);
  for (const family of missingLicenses) {
    log(`warning: no licence text found for ${family} in github.com/google/fonts. `
      + `Its terms almost certainly require one next to the files: add it to ${outDir} before publishing.`);
  }
  return { families, files, bytes, missingLicenses };
}

async function installPackages(plan) {
  const staging = await mkdtemp(join(tmpdir(), 'motion-vendor-'));
  const specs = [...new Set(plan.map((entry) => `${entry.name}@${entry.version}`))];
  console.log(`installing ${specs.join(' ')} ...`);
  await writeFile(join(staging, 'package.json'), '{"private":true}\n');
  try {
    await run('npm', ['install', '--silent', '--no-audit', '--no-fund', '--ignore-scripts', ...specs], { cwd: staging });
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw new Error(error.code === 'ENOENT' ? 'npm is required to download the libraries' : `npm install failed: ${error.stderr || error.message}`);
  }
  return staging;
}

async function main() {
  const args = process.argv.slice(2);
  const flag = (name) => args.includes(name);
  const subsetsAt = args.indexOf('--subsets');
  const subsets = subsetsAt >= 0 ? (args[subsetsAt + 1] ?? '').split(',').map((s) => s.trim()).filter(Boolean) : null;
  if (subsetsAt >= 0 && !subsets.length) throw new Error('--subsets needs a comma-separated list, e.g. latin,latin-ext');
  const dir = resolve(args.find((arg, i) => !arg.startsWith('--') && i !== subsetsAt + 1) ?? 'template');
  const page = join(dir, 'index.html');
  const vendorDir = join(dir, 'vendor');

  if (!flag('--fonts-only')) {
    const imports = readImportMap(await readFile(page, 'utf8'));
    if (imports === null) throw new Error(`${page} has no import map; nothing to vendor`);
    const plan = planImports(imports);
    if (!plan.length) {
      console.log('libraries: the import map has no esm.sh entries left; already self-hosted');
    } else {
      const staging = await installPackages(plan);
      try {
        const copied = await vendorLibraries({ plans: new Map([[page, plan]]), sourceDirs: [dir], packagesDir: join(staging, 'node_modules'), vendorDir });
        for (const { name, version, files } of copied) {
          const size = (await Promise.all(files.map((file) => stat(join(vendorDir, name, file))))).reduce((sum, s) => sum + s.size, 0);
          console.log(`libraries: ${name}@${version}, ${files.length} files, ${human(size)}`);
        }
      } finally {
        await rm(staging, { recursive: true, force: true });
      }
    }
  }

  if (!flag('--libs-only')) {
    const config = await loadConfig(join(dir, 'config.js'));
    const { webFamilies, googleFontsUrl } = await loadModule(join(dir, 'src/fonts.js'));
    const families = webFamilies(config.brand);
    if (!families.length) console.log('fonts: config.js uses system fonts only; nothing to download');
    await vendorFonts({ families, cssUrl: googleFontsUrl(families), outDir: dirname(join(dir, LOCAL_FONTS)), subsets });
    // An empty manifest would read as "fonts are vendored, for no families".
    if (!families.length) await rm(join(dir, LOCAL_FONTS_MANIFEST), { force: true });
  }

  const { htmlPath, html, baked, fonts } = await bakeDir(dir);
  if (baked !== html) await writeFile(htmlPath, baked);
  console.log(`baked ${htmlPath} (fonts: ${fonts})`);

  const left = [...(await readFile(page, 'utf8')).matchAll(/https:\/\/(?:esm\.sh|fonts\.googleapis\.com|fonts\.gstatic\.com)/g)].length;
  console.log(left
    ? `${left} third-party reference(s) remain in index.html (expected only after --libs-only or --fonts-only)`
    : 'index.html no longer references esm.sh or Google Fonts');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => {
    console.error(`error: ${error.message}`);
    process.exit(1);
  });
}
