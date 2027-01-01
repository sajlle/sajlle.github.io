'use strict';

const fs = require('node:fs');
const path = require('node:path');

const BRAND_VIEW = '_partials/header/brand.njk';
const EGG_VIEW = '_partials/holiday-easter-egg.njk';
const BRAND_ANCHOR_PATTERN = /<a href="\{\{\s*config\.root\s*\}\}" class="brand" rel="start">[\s\S]*?<\/a>/;

hexo.extend.filter.register('theme_inject', injects => {
  const cfg = hexo.config.holidayEasterEgg;
  if (!cfg || cfg.enable === false || cfg.mode === 'off') return;

  const currentView = hexo.theme.getView(BRAND_VIEW);
  const brandSource = currentView && typeof currentView._content === 'string'
    ? currentView._content
    : fs.readFileSync(path.join(hexo.theme_dir, 'layout', BRAND_VIEW), 'utf8');

  if (!BRAND_ANCHOR_PATTERN.test(brandSource)) {
    throw new Error('NexT brand partial changed; review holiday-easter-egg injection.');
  }

  const eggMarkup = fs.readFileSync(
    path.join(hexo.base_dir, 'templates/holiday-easter-egg.njk'),
    'utf8'
  );
  hexo.theme.setView(EGG_VIEW, eggMarkup);

  const patchedBrand = brandSource.replace(BRAND_ANCHOR_PATTERN, match => [
    '{%- if is_home() -%}',
    '<div class="holiday-egg-title-row">',
    match,
    `{{ partial('${EGG_VIEW}') }}`,
    '</div>',
    '{%- else -%}',
    match,
    '{%- endif -%}'
  ].join('\n'));

  hexo.theme.setView(BRAND_VIEW, patchedBrand);
  injects.style.push('source/_data/holiday-easter-egg.styl');
}, 20);
