/**
 * Binds config.js into the markup and applies brand tokens as CSS custom
 * properties. Small on purpose — this exists so config.js is the only file that
 * changes per project, not so the template becomes a framework.
 */

import { CONFIG } from '../config.js';
import { googleFontsUrl, webFamilies } from './fonts.js';

const get = (path, source = CONFIG) =>
  path.split('.').reduce((value, key) => (value == null ? value : value[key]), source);

/**
 * Load the web fonts from Google Fonts, unless the page hosts its own.
 *
 * After vendor_template.mjs the baked head carries <link data-fonts> pointing
 * at vendor/fonts/fonts.css, and this does nothing: a self-hosted page must
 * never ask Google for anything. Otherwise the stylesheet is added here
 * rather than in the head, so it cannot block first paint of the poster.
 */
function loadFonts() {
  if (document.querySelector('link[data-fonts]')) return;
  const href = googleFontsUrl(webFamilies(CONFIG.brand));
  if (!href) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  link.dataset.fonts = '';
  document.head.appendChild(link);
}

function applyBrand() {
  const { brand } = CONFIG;
  const style = document.documentElement.style;
  style.setProperty('--brand-primary', brand.primary);
  style.setProperty('--brand-ink', brand.ink);
  style.setProperty('--brand-paper', brand.paper);
  style.setProperty('--font-display', brand.displayFont);
  style.setProperty('--font-body', brand.bodyFont);
  document.title = `${brand.name} - ${CONFIG.hero.headline}`;
  const description = document.querySelector('meta[name="description"]');
  if (description) description.setAttribute('content', CONFIG.hero.sub);
}

function bindText() {
  for (const node of document.querySelectorAll('[data-bind]')) {
    const value = get(node.dataset.bind);
    if (value != null) node.textContent = value;
  }
  for (const node of document.querySelectorAll('[data-bind-href]')) {
    const value = get(node.dataset.bindHref);
    if (value != null) node.setAttribute('href', value);
  }
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

/** Built from nodes, not an HTML string, so copy containing `<` or `&` stays text. */
function renderSections() {
  const host = document.querySelector('[data-sections]');
  if (!host) return;
  host.replaceChildren(...CONFIG.sections.map((section) => {
    const panel = element('section', 'panel');
    panel.id = section.id;
    const card = element('div', 'panel__card');
    if (section.kicker) card.append(element('p', 'panel__kicker', section.kicker));
    card.append(element('h2', 'panel__title', section.title), element('p', 'panel__body', section.body));
    panel.append(card);
    return panel;
  }));
}

loadFonts();
applyBrand();
bindText();
renderSections();
