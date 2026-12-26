/**
 * 《简体新标点和合本（神版 / CUNP-S）》+ 全角空格排版 +「暖纸护眼」主题专项浏览器实测脚本
 */
const assert = require('assert');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');

const ROOT_WEB = path.resolve(__dirname, '..', 'dist-web');
const ARTIFACT_DIR = 'C:/Users/HCX/.gemini/antigravity/brain/9268754d-0374-4e74-ab80-28732caee2c0';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml'
};

function startServer() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      const rel = urlPath === '/' ? 'personal.html' : urlPath.replace(/^\/+/, '');
      const fp = path.resolve(ROOT_WEB, rel);
      if (!fp.startsWith(ROOT_WEB) || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) {
        res.writeHead(404);
        res.end('404');
        return;
      }
      const ext = path.extname(fp).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(fp).pipe(res);
    });
    srv.listen(0, '127.0.0.1', () => resolve({ server: srv, port: srv.address().port }));
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const { server, port } = await startServer();
  const url = `http://127.0.0.1:${port}/personal.html`;

  const browser = await chromium.launch({
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true
  });

  const errors = [];

  try {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true
    });
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

    await page.goto(url, { waitUntil: 'networkidle' });

    // 进入圣经阅读器（默认创世记第 1 章）
    await page.locator('.bottom-nav-btn[data-nav-tab="bible"]').click();
    await page.waitForSelector('#readerPaneCur .verse-item[data-verse="1"]');
    await sleep(280);

    // 1. 呼出控制面板并切换至「暖纸护眼 (warmpaper)」主题
    await page.evaluate(() => {
      const el = document.querySelector('#readerSwipeViewport');
      const t = new Touch({ identifier: 1, target: el, clientX: 195, clientY: 420, pageX: 195, pageY: 420 });
      el.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, cancelable: true, touches: [t], targetTouches: [t], changedTouches: [t] }));
      el.dispatchEvent(new TouchEvent('touchend', { bubbles: true, cancelable: true, touches: [], targetTouches: [], changedTouches: [t] }));
    });
    await sleep(220);
    await page.locator('[data-ra="set-theme"][data-val="warmpaper"]').click();
    await sleep(150);
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'gen1_warmpaper_settings.png') });

    // 刷新页面验证持久化记忆，并再次进入圣经阅读页
    await page.reload({ waitUntil: 'networkidle' });
    await page.locator('.bottom-nav-btn[data-nav-tab="bible"]').click();
    await page.waitForSelector('#readerPaneCur .verse-item[data-verse="1"]');
    await sleep(280);

    // 2. 在真实浏览器中验证：新标点文本、\u3000 全角空格像素宽度（确认未折叠）、小标题无前导空格、暖纸护眼精确 RGB 色值！
    const audit = await page.evaluate(() => {
      const getText = (v) => document.querySelector(`#readerPaneCur .verse-item[data-verse="${v}"] .verse-text`)?.textContent || '';

      // 测量第 1 节与第 3 节中 \u3000 全角空格字符在屏幕上的真实渲染像素宽度
      function measureIdeoSpaceWidth(verseNum) {
        const span = document.querySelector(`#readerPaneCur .verse-item[data-verse="${verseNum}"] .verse-text`);
        const textNode = span?.firstChild;
        if (!textNode || textNode.nodeType !== Node.TEXT_NODE) return 0;
        const idx = textNode.nodeValue.indexOf('\u3000');
        if (idx < 0) return -1;
        const range = document.createRange();
        range.setStart(textNode, idx);
        range.setEnd(textNode, idx + 1);
        return range.getBoundingClientRect().width;
      }

      const shellBg = getComputedStyle(document.querySelector('.reader-immersive-shell')).backgroundColor;
      const bodyInk = getComputedStyle(document.querySelector('#readerPaneCur .verse-text')).color;
      const pinTitleColor = getComputedStyle(document.querySelector('#readerPinTitleBtn')).color;
      const headingEl = document.querySelector('#readerPaneCur .section-heading');
      const headingStyle = getComputedStyle(headingEl);
      const verseNumColor = getComputedStyle(document.querySelector('#readerPaneCur .verse-num')).color;

      const allHeadings = [...document.querySelectorAll('#readerPaneCur .section-heading')].map((h) => h.textContent);

      return {
        themeAttr: document.documentElement.getAttribute('data-theme'),
        v1: getText(1),
        v2: getText(2),
        v3: getText(3),
        v5: getText(5),
        v12: getText(12),
        spaceWidthV1: measureIdeoSpaceWidth(1),
        spaceWidthV3: measureIdeoSpaceWidth(3),
        allHeadings,
        colors: {
          shellBg,
          bodyInk,
          pinTitleColor,
          headingColor: headingStyle.color,
          headingWeight: headingStyle.fontWeight,
          verseNumColor
        }
      };
    });

    console.log('=== 浏览器实测审计结果 ===');
    console.log(JSON.stringify(audit, null, 2));

    // 断言 1：CUNP-S 新标点与全角空格原文
    assert.strictEqual(audit.v1, '起初，\u3000神创造天地。', '创 1:1 文本不匹配');
    assert.strictEqual(audit.v2, '地是空虚混沌，渊面黑暗；\u3000神的灵运行在水面上。', '创 1:2 文本不匹配');
    assert.strictEqual(audit.v3, '\u3000神说：“要有光”，就有了光。', '创 1:3 文本不匹配');
    assert.strictEqual(audit.v5, '\u3000神称光为“昼”，称暗为“夜”。有晚上，有早晨，这是头一日。', '创 1:5 文本不匹配');
    assert(audit.v12.endsWith('果子都包着核。\u3000神看着是好的。'), '创 1:12 文本不匹配');

    // 断言 2：全角空格在 HTML 中真实渲染宽度 >= 15px（18px 字号下约 18px），绝未被折叠！且小标题前无空格！
    assert(audit.spaceWidthV1 >= 15, `创 1:1 全角空格被折叠或宽度异常: ${audit.spaceWidthV1}px`);
    assert(audit.spaceWidthV3 >= 15, `创 1:3 节首全角空格被折叠或宽度异常: ${audit.spaceWidthV3}px`);
    for (const h of audit.allHeadings) {
      assert(!/^[\u3000\s]/.test(h), `小标题开头不应有空格: "${h}"`);
    }

    // 断言 3：「暖纸护眼」主题持久化与 5 项精确色号校验
    assert.strictEqual(audit.themeAttr, 'warmpaper', '暖纸护眼主题未持久化生效');
    assert.strictEqual(audit.colors.shellBg, 'rgb(250, 246, 238)', '背景色应为 #FAF6EE');
    assert.strictEqual(audit.colors.bodyInk, 'rgb(46, 42, 39)', '正文色应为 #2E2A27');
    assert.strictEqual(audit.colors.pinTitleColor, 'rgb(158, 102, 78)', '顶部信息栏色应为 #9E664E');
    assert.strictEqual(audit.colors.headingColor, 'rgb(61, 56, 52)', '分段小标题色应为 #3D3834');
    assert.strictEqual(audit.colors.headingWeight, '600', '分段小标题应为半粗体 600');
    assert.strictEqual(audit.colors.verseNumColor, 'rgb(87, 81, 76)', '经文节号色应为 #57514C');

    // 截取逐节换行模式下的《创世记》第 1 章暖纸护眼效果
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'gen1_warmpaper_verse_mode.png') });

    // 再切换为「段落连排」模式截取《创世记》第 1 章暖纸护眼效果
    await page.evaluate(() => {
      const el = document.querySelector('#readerSwipeViewport');
      const t = new Touch({ identifier: 1, target: el, clientX: 195, clientY: 420, pageX: 195, pageY: 420 });
      el.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, cancelable: true, touches: [t], targetTouches: [t], changedTouches: [t] }));
      el.dispatchEvent(new TouchEvent('touchend', { bubbles: true, cancelable: true, touches: [], targetTouches: [], changedTouches: [t] }));
    });
    await sleep(200);
    await page.locator('[data-ra="set-layout"][data-val="paragraph"]').click();
    await page.evaluate(() => {
      const el = document.querySelector('#readerSwipeViewport');
      const t = new Touch({ identifier: 1, target: el, clientX: 195, clientY: 260, pageX: 195, pageY: 260 });
      el.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, cancelable: true, touches: [t], targetTouches: [t], changedTouches: [t] }));
      el.dispatchEvent(new TouchEvent('touchend', { bubbles: true, cancelable: true, touches: [], targetTouches: [], changedTouches: [t] }));
    });
    await sleep(260);
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'gen1_warmpaper_paragraph_mode.png') });

    assert.strictEqual(errors.length, 0, `存在报错: ${errors.join('; ')}`);
    console.log('✓ 《创世记》第 1 章新标点、全角空格像素渲染宽度与「暖纸护眼」主题全部校验通过！');
    await context.close();
  } finally {
    await browser.close();
    server.close();
  }
})();
