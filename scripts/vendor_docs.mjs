#!/usr/bin/env node
/**
 * Self-host the libraries and fonts the published site in docs/ uses.
 *
 * GitHub Pages serves docs/ as it is committed, so the files live in the repo
 * under docs/vendor: GSAP, Lenis and the parts of Three.js the examples
 * import, plus the examples' web fonts. The pages then make no third-party
 * request, and the browser tests run against the same files visitors get.
 *
 *   npm ci --prefix scripts/hero-clip        # the pinned packages are the source
 *   node scripts/vendor_docs.mjs             # copy libraries, download fonts
 *   node scripts/vendor_docs.mjs --libs-only # no network needed
 *   node scripts/vendor_docs.mjs --check     # verify docs/vendor, offline (CI)
 *
 * Versions come from scripts/hero-clip/package.json, which pins them exactly;
 * --check compares every committed library file byte for byte with that
 * install, so docs/vendor cannot drift from the versions the tests use.
 */

import { readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PACKAGES, prefixImports, readImportMap, vendorFonts, vendorLibraries,
} from '../skills/motion-website/scripts/vendor_template.mjs';
import { loadConfig } from '../skills/motion-website/scripts/bake_template.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const docs = join(repo, 'docs');
const vendorDir = join(docs, 'vendor');
const packagesDir = join(repo, 'scripts/hero-clip/node_modules');
const EXAMPLES = ['local', 'saas', 'commerce'];
const PAGES = ['index.html', ...EXAMPLES.map((name) => `examples/${name}/index.html`)].map((page) => join(docs, page));
// Where page scripts live; scanned for three/addons/ imports.
const SOURCE_DIRS = [join(docs, 'src'), join(docs, 'examples/shared'), ...EXAMPLES.map((name) => join(docs, 'examples', name))];
/** Import-map specifier -> [package, sub-path key in PACKAGES]. */
const SPECIFIERS = {
  gsap: ['gsap', ''],
  'gsap/ScrollTrigger': ['gsap', 'ScrollTrigger'],
  lenis: ['lenis', ''],
  three: ['three', ''],
  'three/addons/': ['three', 'examples/jsm/'],
};
// The examples set five weights, one more than the template's default axes.
const FONT_AXES = 'ital,wght@0,400;0,500;0,600;0,700;1,400';
// The demo copy is English. Latin and Latin Extended cover it and Western
// European names; the other subsets would add files no page here requests.
const FONT_SUBSETS = ['latin', 'latin-ext'];
const LIBS_MANIFEST = join(vendorDir, 'vendor.json');
const rel = (path) => relative(repo, path);

async function pinnedVersions() {
  const meta = JSON.parse(await readFile(join(repo, 'scripts/hero-clip/package.json'), 'utf8'));
  return { ...meta.dependencies, ...meta.devDependencies };
}

async function plans() {
  const versions = await pinnedVersions();
  const out = new Map();
  for (const page of PAGES) {
    const imports = readImportMap(await readFile(page, 'utf8'));
    if (imports === null) throw new Error(`${rel(page)} has no import map`);
    out.set(page, Object.keys(imports).map((specifier) => {
      const known = SPECIFIERS[specifier];
      if (!known) throw new Error(`${rel(page)}: no vendoring rule for import-map entry "${specifier}"`);
      const [name, sub] = known;
      if (!versions[name]) throw new Error(`${name} is not pinned in scripts/hero-clip/package.json`);
      return { specifier, name, version: versions[name], sub, file: PACKAGES[name][sub] };
    }));
  }
  return out;
}

async function exampleFamilies() {
  const { webFamilies } = await import('../skills/motion-website/assets/template/src/fonts.js');
  const families = [];
  for (const name of EXAMPLES) {
    const config = await loadConfig(join(docs, 'examples', name, 'config.js'));
    for (const family of webFamilies(config.brand)) if (!families.includes(family)) families.push(family);
  }
  if (!families.length) throw new Error('no web fonts found in the example configs; refusing to write an empty font set');
  return families.sort();
}

async function listFiles(dir, base = dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) out.push(...await listFiles(join(dir, entry.name), base));
    else out.push(relative(base, join(dir, entry.name)).split('\\').join('/'));
  }
  return out.sort();
}

async function vendor({ libs, fonts }) {
  if (libs) {
    const copied = await vendorLibraries({ plans: await plans(), sourceDirs: SOURCE_DIRS, packagesDir, vendorDir });
    await writeFile(LIBS_MANIFEST, `${JSON.stringify({
      source: 'scripts/hero-clip/package.json',
      packages: Object.fromEntries(copied.map(({ name, version, files, notices }) => [name, { version, files, notices }])),
    }, null, 2)}\n`);
    for (const { name, version, files } of copied) console.log(`libraries: ${name}@${version}, ${files.length} files`);
  }
  if (fonts) {
    const families = await exampleFamilies();
    const params = families.map((name) => `family=${encodeURIComponent(name)}:${FONT_AXES}`).join('&');
    await vendorFonts({
      families, subsets: FONT_SUBSETS, outDir: join(vendorDir, 'fonts'),
      cssUrl: `https://fonts.googleapis.com/css2?${params}&display=swap`,
    });
  }
}

/** Offline verification of the committed docs/vendor. Returns a list of problems. */
export async function check() {
  const problems = [];
  const same = async (a, b) => (await readFile(a)).equals(await readFile(b));

  // Libraries: recorded versions match the pins, every recorded file matches
  // the installed package, and nothing unrecorded sits next to them.
  const versions = await pinnedVersions();
  const manifest = JSON.parse(await readFile(LIBS_MANIFEST, 'utf8'));
  const names = Object.keys(manifest.packages);
  if (!names.length) problems.push('vendor.json records no packages');
  let compared = 0;
  for (const name of names) {
    const { version, files, notices } = manifest.packages[name];
    if (versions[name] !== version) problems.push(`${name}: vendored ${version}, pinned ${versions[name]}`);
    for (const file of files) {
      const ok = await same(join(vendorDir, name, file), join(packagesDir, name, file)).catch(() => false);
      if (!ok) problems.push(`${name}/${file}: differs from the installed package, or one of them is missing`);
      compared++;
    }
    const present = await listFiles(join(vendorDir, name)).catch(() => []);
    const expected = [...files, ...notices].sort();
    for (const file of present) if (!expected.includes(file)) problems.push(`vendor/${name}/${file}: not in vendor.json; remove it or vendor again`);
    for (const file of notices) if (!present.includes(file)) problems.push(`vendor/${name}/${file}: licence notice is missing`);
  }

  // Pages: every import-map target is a local file that exists, and every
  // three/addons/ module a script imports was vendored.
  for (const page of PAGES) {
    const imports = readImportMap(await readFile(page, 'utf8')) ?? {};
    if (!Object.keys(imports).length) problems.push(`${rel(page)}: no import map entries`);
    for (const [specifier, target] of Object.entries(imports)) {
      if (/^https?:/.test(target)) { problems.push(`${rel(page)}: "${specifier}" still points at ${target}`); continue; }
      // Browsers ignore an import-map address that does not start with ./, ../ or /.
      if (!/^(\.\.?\/|\/)/.test(target)) { problems.push(`${rel(page)}: "${specifier}" -> "${target}" is a bare address the browser will ignore; it must start with ./ or ../`); continue; }
      if (specifier.endsWith('/')) {
        for (const sub of await prefixImports(SOURCE_DIRS, specifier)) {
          const file = resolve(dirname(page), target, sub);
          await readFile(file).catch(() => problems.push(`${rel(page)}: ${specifier}${sub} is imported but ${rel(file)} is not vendored`));
        }
      } else {
        const file = resolve(dirname(page), target);
        await readFile(file).catch(() => problems.push(`${rel(page)}: "${specifier}" points at ${rel(file)}, which does not exist`));
      }
    }
  }

  // Fonts: the set matches the example configs, every referenced file exists,
  // nothing is orphaned, and each family's licence text is present.
  const fontsDir = join(vendorDir, 'fonts');
  const fonts = JSON.parse(await readFile(join(fontsDir, 'fonts.json'), 'utf8'));
  const want = await exampleFamilies();
  if (fonts.families.join(', ') !== want.join(', ')) {
    problems.push(`fonts are vendored for [${fonts.families.join(', ')}] but the example configs use [${want.join(', ')}]`);
  }
  const css = await readFile(join(fontsDir, 'fonts.css'), 'utf8');
  const referenced = [...css.matchAll(/url\(([^)]+)\)/g)].map(([, url]) => url);
  if (!referenced.length) problems.push('fonts.css references no font files');
  for (const url of referenced) if (/^https?:|^\/\//.test(url)) problems.push(`fonts.css still loads ${url}`);
  const fontFiles = (await listFiles(fontsDir)).filter((file) => /\.(woff2?|ttf|otf)$/.test(file));
  for (const url of new Set(referenced)) if (!fontFiles.includes(url)) problems.push(`fonts.css references ${url}, which is missing`);
  for (const file of fontFiles) if (!referenced.includes(file)) problems.push(`vendor/fonts/${file}: not referenced by fonts.css`);
  for (const family of want) {
    const licence = `${family.toLowerCase().replace(/[^a-z0-9]+/g, '-').toUpperCase()}-LICENSE.txt`;
    await readFile(join(fontsDir, licence)).catch(() => problems.push(`vendor/fonts/${licence}: licence text for ${family} is missing`));
  }

  return { problems, summary: `${names.length} packages (${compared} files compared with scripts/hero-clip/node_modules), `
    + `${PAGES.length} pages, ${fontFiles.length} font files for ${want.length} families` };
}

if (import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const args = process.argv.slice(2);
  try {
    if (args.includes('--check')) {
      const { problems, summary } = await check();
      for (const problem of problems) console.error(`FAIL: ${problem}`);
      console.log(problems.length ? `docs/vendor has ${problems.length} problem(s)` : `docs/vendor verified: ${summary}`);
      process.exit(problems.length ? 1 : 0);
    }
    await vendor({ libs: !args.includes('--fonts-only'), fonts: !args.includes('--libs-only') });
  } catch (error) {
    console.error(`error: ${error.message}`);
    process.exit(2);
  }
}
