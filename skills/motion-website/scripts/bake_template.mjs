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
 * No dependencies. The HTML is edited with patterns rather than a parser, so
 * it relies on the template's own shape: a data-bind element holds text only,
 * and the section list sits between the two "sections" comment markers.
 */

import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const SECTIONS_START = '<!-- sections:start -->';
const SECTIONS_END = '<!-- sections:end -->';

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

function renderSections(sections, indent) {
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
  return lines.map((line) => indent + line).join('\n');
}

/** Return index.html with every config-bound value written into the markup. */
export function bake(html, config) {
  const { brand, hero } = config;
  let out = html;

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

  const start = out.indexOf(SECTIONS_START);
  const end = out.indexOf(SECTIONS_END);
  if (start < 0 || end < start) {
    throw new Error(`index.html needs "${SECTIONS_START}" and "${SECTIONS_END}" inside [data-sections]`);
  }
  const indent = out.slice(out.lastIndexOf('\n', start) + 1, start);
  out = `${out.slice(0, start + SECTIONS_START.length)}\n${renderSections(config.sections, indent)}\n${indent}${out.slice(end)}`;

  return out;
}

/**
 * Load config.js as text and import it from a data URL. A plain import() would
 * depend on Node treating a bare .js file as an ES module, which needs either a
 * package.json or Node 22.12+; the template has no package.json by design.
 */
export async function loadConfig(path) {
  const source = await readFile(path, 'utf8');
  const { CONFIG } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
  if (!CONFIG) throw new Error(`${path} does not export CONFIG`);
  return CONFIG;
}

async function main() {
  const args = process.argv.slice(2);
  const check = args.includes('--check');
  const dir = resolve(args.find((arg) => !arg.startsWith('--')) ?? 'template');
  const htmlPath = resolve(dir, 'index.html');
  const html = await readFile(htmlPath, 'utf8');
  const baked = bake(html, await loadConfig(resolve(dir, 'config.js')));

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
