/**
 * Which web fonts the config asks for, and where the hosted copy lives.
 *
 * Pure, with no DOM access: bind.js uses it in the browser, and the skill's
 * bake_template.mjs and vendor_template.mjs load the same file from Node, so
 * the page, the baked HTML and the self-hosted font files cannot disagree
 * about the family list or the weights.
 */

const SYSTEM_FONTS = new Set([
  'georgia',
  'serif',
  'sans-serif',
  'monospace',
  'system-ui',
  'ui-sans-serif',
  'ui-serif',
  'ui-monospace',
  '-apple-system',
  'blinkmacsystemfont',
  'arial',
  'helvetica',
]);

/** Regular, semibold and bold upright, plus regular italic. */
export const FONT_AXES = 'ital,wght@0,400;0,600;0,700;1,400';

function familyName(stack) {
  return (stack || '').split(',')[0].replace(/['"]/g, '').trim();
}

/** The first family of each brand font stack that is not a system font, without repeats. */
export function webFamilies(brand) {
  return [brand?.displayFont, brand?.bodyFont]
    .map(familyName)
    .filter((name, index, all) => name && !SYSTEM_FONTS.has(name.toLowerCase()) && all.indexOf(name) === index);
}

/** Google Fonts stylesheet for those families, or null when none is needed. */
export function googleFontsUrl(families) {
  if (!families.length) return null;
  const params = families.map((name) => `family=${encodeURIComponent(name)}:${FONT_AXES}`).join('&');
  return `https://fonts.googleapis.com/css2?${params}&display=swap`;
}
