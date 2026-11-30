#!/usr/bin/env node
/**
 * Write config.js into the template's static HTML.
 *
 * bind.js fills the page from config.js at runtime, which leaves a visitor
 * without JavaScript, a failed module load, or a crawler that does not run
 * scripts looking at a poster with no headline, no sections and no link text.
 * This bakes the same values into index.html so the markup is complete as
 * served. bind.js still runs and writes the same text, so config.js stays the
 * only file edited by hand.
 *
 *   node bake_template.mjs template           rewrite template/index.html
 *   node bake_template.mjs template --check   exit 1 if it is out of date
 *
 * It also writes the font links into the head. By default that is only the
 * two preconnects to Google Fonts, and bind.js adds the stylesheet at runtime
 * as before: a cross-origin stylesheet in the head would block first paint
 * and delay the poster, which is the LCP image. Once vendor_template.mjs has
 * downloaded the fonts, the head links vendor/fonts/fonts.css instead, a small
 * same-origin file, and the page asks Google for nothing.
 *
 * No dependencies. The HTML is edited with patterns rather than a parser, so
 * it relies on the template's own shape: a data-bind element holds text only,
 * and the section list and the font links sit between comment markers.
 */

import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const SECTIONS_START = '<!-- sections:start -->';
const SECTIONS_END = '<!-- sections:end -->';
const FONTS_START = '<!-- fonts:start -->';
const FONTS_END = '<!-- fonts:end -->';
/** Where vendor_template.mjs puts self-hosted fonts, relative to the template. */
export const LOCAL_FONTS = 'vendor/fonts/fonts.css';
export const LOCAL_FONTS_MANIFEST = 'vendor/fonts/fonts.json';

const escapeText = (value) =>
  String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttr = (value) => escapeText(value).replace(/"/g, '&quot;');

const get = (config, path) =>
  path.split('.').reduce((value, key) => (value == null ? value : value[key]), config);

/** Set one attribute on an opening tag, replacing it if present. */
function setAttr(tag, name, value) {
  const attr = ` ${name}="${escapeAttr(value)}"`;
  const existing = new RegExp(`\\s${name}="[^"]*"`);
  if (existing.test(tag)) return tag.replace(existing, () => attr);
  return tag.replace(/(\s*\/?>)$/, (end) => `${attr}${end}`);
}

function replaceOnce(html, pattern, replacer, what) {
  let count = 0;
  const out = html.replace(pattern, (...args) => { count++; return replacer(...args); });
  if (count !== 1) throw new Error(`expected exactly one ${what} in index.html, found ${count}`);
  return out;
}

function renderSections(sections) {
  const lines = [];
  for (const section of sections) {
    lines.push(`<section class="panel" id="${escapeAttr(section.id)}">`, '  <div class="panel__card">');
    if (section.kicker) lines.push(`    <p class="panel__kicker">${escapeText(section.kicker)}</p>`);
    lines.push(
      `    <h2 class="panel__title">${escapeText(section.title)}</h2>`,
      `    <p class="panel__body">${escapeText(section.body)}</p>`,
      '  </div>',
      '</section>',
    );
  }
  return lines;
}

/** Replace what sits between two comment markers, keeping the markers and their indent. */
function replaceBlock(html, startMarker, endMarker, lines, where) {
  const start = html.indexOf(startMarker);
  const end = html.indexOf(endMarker);
  if (start < 0 || end < start) {
    throw new Error(`index.html needs "${startMarker}" and "${endMarker}" ${where}`);
  }
  const indent = html.slice(html.lastIndexOf('\n', start) + 1, start);
  const body = lines.map((line) => `${indent}${line}\n`).join('');
  return `${html.slice(0, start + startMarker.length)}\n${body}${indent}${html.slice(end)}`;
}

const FONT_LINKS = {
  // System fonts only: nothing to load.
  none: [],
  // bind.js adds the stylesheet; these only warm the connections it will use.
  google: [
    '<link rel="preconnect" href="https://fonts.googleapis.com" />',
    '<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />',
  ],
  // data-fonts tells bind.js the page already has its fonts.
  local: [`<link rel="stylesheet" href="${LOCAL_FONTS}" data-fonts />`],
};

/**
 * Return index.html with every config-bound value written into the markup.
 *
 * `fonts` says where the page's web fonts come from: 'google', 'local'
 * (self-hosted under vendor/fonts) or 'none' when the config uses system fonts.
 */
export function bake(html, config, { fonts = 'none' } = {}) {
  const { brand, hero } = config;
  if (!Object.hasOwn(FONT_LINKS, fonts)) throw new Error(`unknown fonts source "${fonts}"`);
  let out = replaceBlock(html, FONTS_START, FONTS_END, FONT_LINKS[fonts], 'inside <head>');

  // Brand tokens: the same custom properties bind.js sets on the root element.
  const tokens = [
    ['--brand-primary', brand.primary],
    ['--brand-ink', brand.ink],
    ['--brand-paper', brand.paper],
    ['--font-display', brand.displayFont],
    ['--font-body', brand.bodyFont],
  ].map(([name, value]) => `${name}: ${value}`).join('; ');
  out = replaceOnce(out, /<html\b[^>]*>/, (tag) => setAttr(tag, 'style', tokens), '<html> tag');

  out = replaceOnce(out, /(<title>)[^<]*(<\/title>)/,
    (_, open, close) => `${open}${escapeText(`${brand.name} - ${hero.headline}`)}${close}`, '<title>');
  out = replaceOnce(out, /<meta\b[^>]*\bname="description"[^>]*>/,
    (tag) => setAttr(tag, 'content', hero.sub), 'meta description');

  out = out.replace(/<[a-z][^>]*\sdata-bind-href="([^"]+)"[^>]*>/g, (tag, path) => {
    const value = get(config, path);
    return value == null ? tag : setAttr(tag, 'href', value);
  });

  // A value missing from config bakes to empty text rather than keeping
  // whatever an earlier bake left there.
  out = out.replace(/(<([a-z][a-z0-9]*)\b[^>]*\sdata-bind="([^"]+)"[^>]*>)[^<]*(<\/\2>)/g,
    (_, open, tagName, path, close) => `${open}${escapeText(get(config, path) ?? '')}${close}`);

  return replaceBlock(out, SECTIONS_START, SECTIONS_END, renderSections(config.sections), 'inside [data-sections]');
}

/**
 * Load one of the template's modules as text and import it from a data URL. A
 * plain import() would depend on Node treating a bare .js file as an ES
 * module, which needs either a package.json or Node 22.12+; the template has
 * no package.json by design. Only works for modules without imports.
 */
export async function loadModule(path) {
  const source = await readFile(path, 'utf8');
  return import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
}

export async function loadConfig(path) {
  const { CONFIG } = await loadModule(path);
  if (!CONFIG) throw new Error(`${path} does not export CONFIG`);
  return CONFIG;
}

/**
 * Decide where a template's fonts come from.
 *
 * Self-hosted files win when vendor_template.mjs has written them. If they
 * were downloaded for a different set of families than the config now names,
 * this throws rather than quietly pointing the page back at Google: someone
 * who vendored the fonts did it to stop those requests.
 */
export async function fontsFor(dir, config) {
  const { webFamilies } = await loadModule(resolve(dir, 'src/fonts.js'));
  const families = webFamilies(config.brand);
  let manifest;
  try {
    manifest = JSON.parse(await readFile(resolve(dir, LOCAL_FONTS_MANIFEST), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error(`cannot read ${LOCAL_FONTS_MANIFEST}: ${error.message}`);
    return families.length ? 'google' : 'none';
  }
  const have = [...(manifest.families ?? [])].sort().join(', ');
  const want = [...families].sort().join(', ');
  if (have !== want) {
    throw new Error(`${LOCAL_FONTS_MANIFEST} holds fonts for [${have}] but config.js asks for [${want}]. `
      + 'Run vendor_template.mjs again, or delete vendor/fonts to load them from Google Fonts.');
  }
  return families.length ? 'local' : 'none';
}

/** Read a template directory and return its index.html as served and as baked. */
export async function bakeDir(dir) {
  const htmlPath = resolve(dir, 'index.html');
  const html = await readFile(htmlPath, 'utf8');
  const config = await loadConfig(resolve(dir, 'config.js'));
  const fonts = await fontsFor(dir, config);
  return { htmlPath, html, baked: bake(html, config, { fonts }), fonts };
}

async function main() {
  const args = process.argv.slice(2);
  const check = args.includes('--check');
  const dir = resolve(args.find((arg) => !arg.startsWith('--')) ?? 'template');
  const { htmlPath, html, baked, fonts } = await bakeDir(dir);
  console.log({
    none: 'fonts: system fonts only',
    google: 'fonts: Google Fonts, loaded by bind.js (run vendor_template.mjs to self-host)',
    local: `fonts: self-hosted, ${LOCAL_FONTS}`,
  }[fonts]);

  if (baked === html) {
    console.log(`${htmlPath} matches config.js`);
    return;
  }
  if (check) {
    console.error(`error: ${htmlPath} is out of date with config.js. Run bake_template.mjs without --check.`);
    process.exit(1);
  }
  await writeFile(htmlPath, baked);
  console.log(`baked config.js into ${htmlPath}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => {
    console.error(`error: ${error.message}`);
    process.exit(2);
  });
}
