'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const THEMES = {
  original: null,
  'mid-autumn': 'mid-autumn-theme',
  halloween: 'halloween-theme',
  autumn: 'autumn-theme',
  christmas: 'christmas-theme'
};

function scriptHash(filePath) {
  return createHash('sha256')
    .update(fs.readFileSync(filePath))
    .digest('hex').slice(0, 12);
}

hexo.extend.filter.register('theme_inject', injects => {
  // Older checkouts can keep using the original boolean configuration.
  // The named setting takes precedence so seasonal styles never overlap.
  const selected = hexo.config.seasonalTheme
    ?? (hexo.config.midAutumnTheme === true ? 'mid-autumn' : 'original');

  if (!Object.hasOwn(THEMES, selected)) {
    throw new Error(`Unknown seasonalTheme: ${selected}. Choose ${Object.keys(THEMES).join(', ')}.`);
  }

  const name = THEMES[selected];
  if (!name) return;

  if (selected === 'halloween' || selected === 'autumn' || selected === 'christmas') {
    // Seasonal palettes have a fixed reading mode, independent of the OS.
    // Reuse its installed syntax theme before NexT resolves highlighting.
    const theme = hexo.theme.config;
    const isDarkSkin = selected === 'halloween' || selected === 'christmas';
    const codeTheme = theme.codeblock.theme[isDarkSkin ? 'dark' : 'light'];
    theme.codeblock.theme = { light: codeTheme, dark: codeTheme };
    const color = selected === 'halloween' ? '#1c1924' : selected === 'christmas' ? '#121b19' : '#f3eee5';
    theme.theme_color = { light: color, dark: color };

    // Override the brand partial in memory, leaving the NexT checkout intact.
    hexo.theme.setView('_partials/header/brand.njk', fs.readFileSync(
      path.join(hexo.base_dir, 'templates/seasonal-brand.njk'), 'utf8'
    ));
    injects.bodyEnd.file(`${name}-edge`, `source/_data/${name}-edge.njk`);
  }

  if (selected === 'christmas') {
    const snowVersion = scriptHash(path.join(hexo.source_dir, 'js/snow-fall.js'));
    injects.bodyEnd.raw('christmas-snow-fall',
      `<script src="{{ url_for('/js/snow-fall.js?v=${snowVersion}') }}" defer></script>`);
  }

  if ((selected === 'halloween' || selected === 'christmas') && hexo.theme.config.back2top.enable && !hexo.theme.config.back2top.sidebar) {
    const widgets = fs.readFileSync(path.join(hexo.theme_dir, 'layout/_partials/widgets.njk'), 'utf8');
    const control = /<div class="back-to-top" role="button"[^>]*>[\s\S]*?<\/div>/;
    if (!control.test(widgets)) throw new Error(`NexT back-to-top template changed; review the ${selected} control.`);
    const widgetName = selected === 'halloween' ? 'halloween-pumpkin' : 'christmas-tree';
    const markup = fs.readFileSync(path.join(hexo.base_dir, `templates/${widgetName}.njk`), 'utf8');
    hexo.theme.setView('_partials/widgets.njk', widgets.replace(control, () => markup));
    injects.style.push(`source/_data/${widgetName}.styl`);
    const version = scriptHash(path.join(hexo.source_dir, `js/${widgetName}.js`));
    injects.bodyEnd.raw(widgetName,
      `<script src="{{ url_for('/js/${widgetName}.js?v=${version}') }}" defer></script>`);
  }

  injects.style.push(`source/_data/${name}.styl`);
  injects.header.file(name, `source/_data/${name}.njk`);
});
