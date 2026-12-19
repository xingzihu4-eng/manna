#!/usr/bin/env node
/**
 * 同行读经 · 个人版 Web / Netlify 自动化构建脚本
 * - 将 src/ 下的个人版资源输出至 dist-web/
 * - 自动生成统一时间戳版本号并批量替换 HTML/JS 模块引用中的 ?v=... 与 Service Worker 缓存名
 *   （彻底避免手动改版本号漏改导致的浏览器缓存不一致）
 *
 * 用法：node tools/build-personal-web.js [--ver=20261209b]
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SRC_DIR = path.join(ROOT, 'src');
const OUT_DIR = path.join(ROOT, 'dist-web');

function makeVersionTag() {
  const arg = process.argv.find((a) => a.startsWith('--ver='));
  if (arg) return arg.slice(6).trim();
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}${pad(d.getHours())}${pad(d.getMinutes())}`;
}

function copyDir(src, dest, transformFn = null) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDir(srcPath, destPath, transformFn);
    } else if (transformFn && /\.(html|js|css)$/.test(entry.name)) {
      const content = fs.readFileSync(srcPath, 'utf8');
      fs.writeFileSync(destPath, transformFn(content, entry.name), 'utf8');
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function run() {
  const ver = makeVersionTag();
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const stampText = (content, fileName) => {
    let out = content.replace(/\?v=[A-Za-z0-9._-]+/g, `?v=${ver}`);
    if (fileName === 'personal.html') {
      out = out.replace(/var VER = '[^']+';/, `var VER = 'cunp-html-${ver}';`);
    }
    if (fileName === 'personal-sw.js') {
      out = out.replace(/const SHELL_CACHE = '[^']+';/, `const SHELL_CACHE = 'tongxing-personal-shell-${ver}';`);
    }
    return out;
  };

  // 1. 顶层入口文件（同时生成 index.html 与根 _headers，供 Cloudflare Pages / Vercel / iOS PWA 直接部署）
  for (const fname of ['personal.html', 'personal-sw.js', 'personal.manifest.json']) {
    const srcFile = path.join(SRC_DIR, fname);
    if (!fs.existsSync(srcFile)) continue;
    const destFile = path.join(OUT_DIR, fname);
    if (/\.(html|js)$/.test(fname)) {
      const stamped = stampText(fs.readFileSync(srcFile, 'utf8'), fname);
      fs.writeFileSync(destFile, stamped, 'utf8');
      if (fname === 'personal.html') {
        fs.writeFileSync(path.join(OUT_DIR, 'index.html'), stamped, 'utf8');
      }
    } else {
      fs.copyFileSync(srcFile, destFile);
    }
  }
  const rootHeaders = [
    '/index.html',
    '  Cache-Control: no-cache, must-revalidate',
    '/personal.html',
    '  Cache-Control: no-cache, must-revalidate',
    '/personal-sw.js',
    '  Cache-Control: no-cache, must-revalidate',
    '/personal.manifest.json',
    '  Cache-Control: no-cache, must-revalidate',
    '/data/bible/*',
    '  Cache-Control: public, max-age=31536000, immutable',
    '/data/books/items/*',
    '  Cache-Control: public, max-age=604800',
    ''
  ].join('\n');
  fs.writeFileSync(path.join(OUT_DIR, '_headers'), rootHeaders, 'utf8');

  // 2. 个人版模块目录与圣经数据目录
  copyDir(path.join(SRC_DIR, 'personal'), path.join(OUT_DIR, 'personal'), stampText);
  copyDir(path.join(SRC_DIR, 'data', 'bible'), path.join(OUT_DIR, 'data', 'bible'));
  // 同步属灵书籍目录及本地内置推荐导读（避免大体积远程正文包进入前端壳）
  const booksSrc = path.join(SRC_DIR, 'data', 'books');
  const booksOut = path.join(OUT_DIR, 'data', 'books');
  if (fs.existsSync(booksSrc)) {
    fs.mkdirSync(booksOut, { recursive: true });
    for (const bf of ['catalog.json', 'index.html', '_headers']) {
      const sf = path.join(booksSrc, bf);
      if (fs.existsSync(sf)) fs.copyFileSync(sf, path.join(booksOut, bf));
    }
    const guideSrc = path.join(booksSrc, 'items', 'b_guide_recommend.gz');
    if (fs.existsSync(guideSrc)) {
      fs.mkdirSync(path.join(booksOut, 'items'), { recursive: true });
      fs.copyFileSync(guideSrc, path.join(booksOut, 'items', 'b_guide_recommend.gz'));
    }
  }

  console.log(`[build-personal-web] 构建完成 -> dist-web/ (统一版本号: ${ver})`);
}

run();
