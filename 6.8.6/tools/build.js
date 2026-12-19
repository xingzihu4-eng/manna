/**
 * Manna (v5.6.0) 网页与离线容器资产构建脚本。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const ORIG_HTML = fs.readFileSync(path.join(ROOT, 'original', 'index.html'), 'utf8');
const APP_JS = fs.readFileSync(path.join(ROOT, 'src', 'app.js'), 'utf8');
const MANNA_ICON_B64 = fs.readFileSync(path.join(ROOT, 'src', '_manna_icon_b64.txt'), 'utf8').trim();

const scriptIdx = ORIG_HTML.indexOf('<script>(() => {');
if (scriptIdx < 0) throw new Error('未在 original/index.html 中找到脚本起始标记');

const headerHtml = ORIG_HTML.slice(0, scriptIdx)
  .replace(/data:image\/png;base64,[A-Za-z0-9+/=]+/g, MANNA_ICON_B64)
  .replace(/同行读经\s*4\.\d+\.\d+\s*·\s*截图登记册/g, 'Manna · 小组读经登记册')
  .replace(/<strong>同行读经<\/strong>/g, '<strong>Manna</strong>')
  .replace(/Manna 5\.\d+\.\d+/g, 'Manna 5.9.5')
  .replace(/同行读经\s*4\.\d+\.\d+/g, 'Manna 5.9.5')
  .replace(/小组读经登记册\s*·\s*4\.\d+\.\d+/g, '小组读经登记册 · 5.9.5')
  .replace(
    /<link rel="stylesheet" href="\.\/chat\.css[^"]*"><script src="\.\/chat-reader\.js[^"]*"><\/script>/,
    '<link rel="manifest" href="./manifest.json"><meta name="apple-mobile-web-app-capable" content="yes"><link rel="stylesheet" href="./chat.css?v=595"><script src="./ocr-engine.js?v=595"></script><script src="./chat-reader.js?v=595"></script>'
  )
  .replace(
    '<div class="brand">',
    '<button type="button" id="brandTrigger" class="brand" data-a="openHandoff" aria-pressed="false" aria-label="Manna">'
  )
  .replace(
    '</div></div></div></header>',
    '</div></button></div></header>'
  );

const finalIndexHtml = `${headerHtml}<script>\n${APP_JS}\n</script></body></html>\n`;
fs.writeFileSync(path.join(ROOT, 'src', 'index.html'), finalIndexHtml, 'utf8');

const SRC_ROOT = path.join(ROOT, 'src');

function copyDir(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name.startsWith('_') || (srcDir === SRC_ROOT && entry.name === 'app.js')) continue;
    const sp = path.join(srcDir, entry.name);
    const dp = path.join(dstDir, entry.name);
    if (entry.isDirectory()) copyDir(sp, dp);
    else fs.copyFileSync(sp, dp);
  }
}

const distWeb = path.join(ROOT, 'dist-web');
fs.rmSync(distWeb, { recursive: true, force: true });
copyDir(path.join(ROOT, 'src'), distWeb);

const manifest = {
  name: 'Manna · 小组读经登记册',
  short_name: 'Manna',
  description: '从群聊截图或文字接龙中快速登记并统计小组读经情况',
  start_url: './index.html',
  display: 'standalone',
  background_color: '#f4f4eb',
  theme_color: '#194b40',
  icons: MANNA_ICON_B64 ? [{ src: MANNA_ICON_B64, sizes: '128x128', type: 'image/png' }] : []
};
fs.writeFileSync(path.join(distWeb, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');

console.log('网页版构建完成 -> dist-web/ (Manna 5.9.5)');
