const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch(); const p = await b.newPage();
  const svg = require('fs').readFileSync(__dirname + '/../app/icons/icon.svg', 'utf8');
  const font = require('fs').readFileSync(__dirname + '/../app/fonts/andika-latin-700-normal.woff2').toString('base64');
  for (const s of [180, 192, 512]) {
    await p.setViewportSize({ width: s, height: s });
    await p.setContent(`<style>@font-face{font-family:Andika;src:url(data:font/woff2;base64,${font})}body{margin:0}svg{width:${s}px;height:${s}px;display:block}</style>${svg}`);
    await p.evaluate(() => document.fonts.ready);
    await p.screenshot({ path: __dirname + `/../app/icons/icon-${s}.png`, omitBackground: true });
  }
  await b.close();
})();
