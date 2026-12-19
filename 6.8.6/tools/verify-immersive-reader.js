/**
 * 沉浸式《和合本》圣经阅读器深度重构 · 移动端视口 (390x844, Touch) 全项实测脚本
 * 逐项验证：
 *   1. 长章大幅滚动（诗篇119篇）：顶部常驻卷章名始终固定可见，底部无上一章/下一章/目录栏，正文首行不被遮挡；
 *   2. 纯净沉浸态与解耦手势：默认隐藏主导航栏与按钮；单点呼出/收起控制浮层；滚动自动收起；长按经文（450ms）准确弹出高亮/笔记菜单，上下滑动绝不误触；
 *   3. 双阅读排版模式（逐节换行 vs 段落连排持久化记忆）+ 小标题与关联章节预览抽屉及一键跳转；
 *   4. 三页缓存预渲染与 1:1 跟手左右滑动翻章（含慢拖回弹、跨卷滑动：创世记50章 -> 出埃及记1章、快速轻扫返回），零白屏、零报错。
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

/** 在页面指定坐标或选择器上模拟真实的移动端 Touch 手势（tap / longPress / swipe） */
async function dispatchTouchGesture(page, type, opts) {
  await page.evaluate(
    async ({ type, opts }) => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      function mkTouch(target, x, y) {
        return new Touch({
          identifier: 1,
          target,
          clientX: x,
          clientY: y,
          pageX: x,
          pageY: y,
          radiusX: 10,
          radiusY: 10,
          force: 1
        });
      }
      function fire(target, name, activeTouches, changedTouches) {
        const ev = new TouchEvent(name, {
          bubbles: true,
          cancelable: true,
          touches: activeTouches,
          targetTouches: activeTouches,
          changedTouches
        });
        target.dispatchEvent(ev);
      }

      let targetEl;
      let sx = opts.x || 195;
      let sy = opts.y || 420;
      if (opts.selector) {
        targetEl = document.querySelector(opts.selector);
        if (!targetEl) throw new Error('Gesture target not found: ' + opts.selector);
        const rect = targetEl.getBoundingClientRect();
        sx = rect.left + Math.min(rect.width / 2, 80);
        sy = rect.top + Math.min(rect.height / 2, 16);
      } else {
        targetEl = document.elementFromPoint(sx, sy) || document.querySelector('#readerSwipeViewport');
      }

      if (type === 'tap') {
        const t = mkTouch(targetEl, sx, sy);
        fire(targetEl, 'touchstart', [t], [t]);
        await wait(45);
        fire(targetEl, 'touchend', [], [t]);
      } else if (type === 'longpress') {
        const t = mkTouch(targetEl, sx, sy);
        fire(targetEl, 'touchstart', [t], [t]);
        await wait(opts.duration || 460);
        fire(targetEl, 'touchend', [], [t]);
      } else if (type === 'swipe') {
        const steps = opts.steps || 10;
        const stepDelay = opts.stepDelay || 16;
        const ex = opts.endX ?? sx;
        const ey = opts.endY ?? sy;
        const t0 = mkTouch(targetEl, sx, sy);
        fire(targetEl, 'touchstart', [t0], [t0]);
        for (let i = 1; i <= steps; i++) {
          await wait(stepDelay);
          const cx = sx + ((ex - sx) * i) / steps;
          const cy = sy + ((ey - sy) * i) / steps;
          const tm = mkTouch(targetEl, cx, cy);
          fire(targetEl, 'touchmove', [tm], [tm]);
        }
        await wait(12);
        const te = mkTouch(targetEl, ex, ey);
        fire(targetEl, 'touchend', [], [te]);
      }
    },
    { type, opts }
  );
}

(async () => {
  const { server, port } = await startServer();
  const url = `http://127.0.0.1:${port}/personal.html`;
  console.log(`[启动] 移动端沉浸式阅读器实测服务: ${url}`);

  const browser = await chromium.launch({
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true
  });

  const errors = [];
  const badHttp = [];

  try {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true
    });
    const page = await context.newPage();

    page.on('pageerror', (e) => {
      console.error('[PageError]', e.message);
      errors.push(e.message);
    });
    page.on('console', (m) => {
      if (m.type() === 'error') {
        console.error('[ConsoleError]', m.text());
        errors.push(m.text());
      }
    });
    page.on('response', (r) => {
      if (r.status() >= 400) badHttp.push(`${r.status()} ${r.url()}`);
    });

    await page.goto(url, { waitUntil: 'networkidle' });

    // 进入「圣经」阅读模块，等待 280ms 让底部导航栏柔和收起过渡动画完成
    await page.locator('.bottom-nav-btn[data-nav-tab="bible"]').click();
    await page.waitForSelector('#readerPaneCur .verse-item[data-verse="1"]');
    await sleep(280);

    // ==================== 实测 1：纯净沉浸态、顶部常驻标题与彻底移除底部翻章栏 ====================
    const initialCheck = await page.evaluate(() => {
      const bottomNavStyle = getComputedStyle(document.querySelector('.bottom-nav'));
      const floatTopStyle = getComputedStyle(document.querySelector('#readerFloatTop'));
      const floatBotStyle = getComputedStyle(document.querySelector('#readerFloatBottom'));
      const pinHeaderRect = document.querySelector('.reader-pin-header').getBoundingClientRect();
      const firstBlockRect = document.querySelector('#readerPaneCur .reader-pane-inner').firstElementChild.getBoundingClientRect();
      const oldBottomChapterNav = document.querySelectorAll('.reader-chapter-nav').length;
      const dockCount = document.querySelectorAll('.verse-action-dock').length;
      return {
        bottomNavOpacity: bottomNavStyle.opacity,
        bottomNavPe: bottomNavStyle.pointerEvents,
        floatTopOpacity: floatTopStyle.opacity,
        floatBotOpacity: floatBotStyle.opacity,
        pinTop: pinHeaderRect.top,
        pinHeight: pinHeaderRect.height,
        firstBlockTop: firstBlockRect.top,
        oldBottomChapterNav,
        dockCount,
        pinText: document.querySelector('#readerPinTitleBtn').innerText.trim(),
        firstHeading: document.querySelector('#readerPaneCur .section-heading')?.innerText.trim()
      };
    });

    assert.strictEqual(initialCheck.bottomNavOpacity, '0', '默认沉浸态下底部导航栏应完全隐藏');
    assert.strictEqual(initialCheck.bottomNavPe, 'none', '默认沉浸态下底部导航栏不应拦截点击');
    assert.strictEqual(initialCheck.floatTopOpacity, '0', '默认沉浸态下顶部操作浮层应隐藏');
    assert.strictEqual(initialCheck.floatBotOpacity, '0', '默认沉浸态下底部设置浮层应隐藏');
    assert.strictEqual(initialCheck.oldBottomChapterNav, 0, '旧版底部上一章/下一章/目录栏必须彻底删除');
    assert.strictEqual(initialCheck.dockCount, 0, '默认沉浸态下不应显示任何笔记或高亮工具栏');
    assert(initialCheck.pinText.includes('创世记 第1章'), `顶部常驻栏标题异常: ${initialCheck.pinText}`);
    assert.strictEqual(initialCheck.firstHeading, '神创造天地', `创世记 1:1 小标题异常: ${initialCheck.firstHeading}`);
    assert(initialCheck.firstBlockTop >= initialCheck.pinHeight, '正文首行不能被顶部常驻吸顶栏遮挡');

    // 选章进入长章《诗篇》第 119 篇（176 节），测试大幅向下滚动与防误触
    await page.locator('#readerPinTitleBtn').click();
    await page.fill('#pickerSearchInput', '诗篇');
    await page.locator('[data-pka="select-book"][data-book="PSA"]').click();
    await page.locator('[data-pka="pick-ch"][data-ch="119"]').click();
    await page.waitForSelector('#readerPaneCur .verse-item[data-verse="176"]');

    // 模拟手指上下滑动浏览 + 大幅滚动至底端 (scrollTop = 3800)
    await dispatchTouchGesture(page, 'swipe', { x: 200, y: 550, endX: 202, endY: 220, steps: 8, stepDelay: 25 });
    await page.evaluate(() => {
      document.querySelector('#readerPaneCur').scrollTop = 3800;
    });
    await sleep(150);

    const afterScrollCheck = await page.evaluate(() => {
      const pinRect = document.querySelector('.reader-pin-header').getBoundingClientRect();
      return {
        pinTop: pinRect.top,
        pinVisible: getComputedStyle(document.querySelector('.reader-pin-header')).opacity === '1',
        pinText: document.querySelector('#readerPinTitleBtn').innerText.trim(),
        scrollTop: document.querySelector('#readerPaneCur').scrollTop,
        controlsOpen: document.body.classList.contains('bible-controls-open'),
        selectedCount: document.querySelectorAll('#readerPaneCur .verse-item.selected').length
      };
    });
    assert.strictEqual(afterScrollCheck.pinTop, 0, '大幅滚动后顶部卷章名必须依然固定在最上方 y=0');
    assert(afterScrollCheck.pinVisible && afterScrollCheck.pinText.includes('诗篇 第119篇'), '诗篇119篇滚动后常驻标题不可消失');
    assert(afterScrollCheck.scrollTop > 2000, '长章滚动未生效');
    assert(!afterScrollCheck.controlsOpen && afterScrollCheck.selectedCount === 0, '上下滑动浏览绝不能误触发单点菜单或长按选节');
    console.log('[1/4] ✓ 纯净沉浸态、诗篇119篇大幅滚动常驻顶栏与防误触校验通过');

    // ==================== 实测 2：单点呼出/收起控制面板 + 滚动自动收起 + 长按经文交互 ====================
    await dispatchTouchGesture(page, 'tap', { x: 195, y: 400 });
    await sleep(260);
    const controlsOpenState = await page.evaluate(() => ({
      bodyCls: document.body.classList.contains('bible-controls-open'),
      bottomNavOpacity: getComputedStyle(document.querySelector('.bottom-nav')).opacity,
      floatTopOpacity: getComputedStyle(document.querySelector('#readerFloatTop')).opacity,
      floatBotOpacity: getComputedStyle(document.querySelector('#readerFloatBottom')).opacity
    }));
    assert(
      controlsOpenState.bodyCls &&
        controlsOpenState.bottomNavOpacity === '1' &&
        controlsOpenState.floatTopOpacity === '1' &&
        controlsOpenState.floatBotOpacity === '1',
      `单点屏幕未呼出完整浮层控制面板: ${JSON.stringify(controlsOpenState)}`
    );
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'immersive_mobile_controls_open.png') });

    // 开始滚动正文时自动收起浮层菜单回归沉浸态
    await sleep(300);
    await page.evaluate(() => {
      document.querySelector('#readerPaneCur').scrollTop += 80;
    });
    await sleep(260);
    const autoClosed = await page.evaluate(() => !document.body.classList.contains('bible-controls-open'));
    assert(autoClosed, '上下滚动正文时应自动平滑收起浮层控制栏');

    // 测试长按经文（460ms）弹出高亮/笔记菜单
    await page.evaluate(() => {
      document.querySelector('#readerPaneCur').scrollTop = 0;
    });
    await sleep(100);
    await dispatchTouchGesture(page, 'longpress', {
      selector: '#readerPaneCur .verse-item[data-verse="105"]',
      duration: 460
    });
    // 先把 105 节滚进视口再长按
    await page.evaluate(() => {
      document.querySelector('#readerPaneCur .verse-item[data-verse="105"]').scrollIntoView({ block: 'center' });
    });
    await sleep(120);
    await dispatchTouchGesture(page, 'longpress', {
      selector: '#readerPaneCur .verse-item[data-verse="105"]',
      duration: 460
    });
    await page.waitForSelector('#readerVerseDockMount .verse-action-dock');

    // 长按选中后，轻点相邻第 106 节验证支持多选
    await dispatchTouchGesture(page, 'tap', {
      selector: '#readerPaneCur .verse-item[data-verse="106"]'
    });
    const dockHeaderTxt = await page.locator('#readerVerseDockMount .verse-action-dock').innerText();
    assert(dockHeaderTxt.includes('105-106'), `长按后点选相邻节多选未生效: ${dockHeaderTxt}`);

    // 添加暖金高亮与灵修笔记
    await page.locator('[data-ra="note-verses"]').click();
    await page.fill('#verseNoteInput', '你的话是我脚前的灯，是我路上的光！');
    await page.click('#btnSaveVerseNote');
    await page.waitForSelector('#readerPaneCur .verse-item[data-verse="105"] .verse-note-tag');
    console.log('[2/4] ✓ 单点呼出/收起面板、滚动自动隐藏与 460ms 长按经文多选笔记校验通过');

    // ==================== 实测 3：双阅读排版模式（逐节换行 vs 段落连排）+ 小标题与关联章节预览跳转 ====================
    await page.locator('#readerPinTitleBtn').click();
    await page.locator('[data-pka="set-testament"][data-val="新约"]').click();
    await page.locator('[data-pka="select-book"][data-book="MAT"]').click();
    await page.locator('[data-pka="pick-ch"][data-ch="5"]').click();
    await page.waitForSelector('#readerPaneCur .section-heading');

    // 单点呼出设置，切换为「段落连排」模式
    await dispatchTouchGesture(page, 'tap', { x: 195, y: 420 });
    await sleep(220);
    await page.locator('[data-ra="set-layout"][data-val="paragraph"]').click();
    // 再次单点正文收起菜单，检验极致纯净的段落连排视觉效果
    await dispatchTouchGesture(page, 'tap', { x: 195, y: 300 });
    await sleep(260);

    const paraModeCheck = await page.evaluate(() => {
      const savedPrefs = JSON.parse(localStorage.getItem('tongxing-personal-v2')).readerPrefs;
      const paraCount = document.querySelectorAll('#readerPaneCur p.bible-paragraph').length;
      const inlineSpans = document.querySelectorAll('#readerPaneCur p.bible-paragraph > span.verse-item.verse-inline').length;
      const headings = [...document.querySelectorAll('#readerPaneCur .section-heading')].map((h) => h.innerText.trim());
      const xrefs = [...document.querySelectorAll('#readerPaneCur .xref-pill')].map((x) => x.innerText.trim());
      return {
        layoutMode: savedPrefs.layoutMode,
        paraCount,
        inlineSpans,
        headings,
        xrefs
      };
    });
    assert.strictEqual(paraModeCheck.layoutMode, 'paragraph', '段落连排模式未持久化到 localStorage');
    assert(paraModeCheck.paraCount >= 5 && paraModeCheck.inlineSpans === 48, `马太福音5章段落连排结构异常: ${JSON.stringify(paraModeCheck)}`);
    assert(paraModeCheck.headings.includes('八福') && paraModeCheck.headings.includes('盐和光'), '马太福音5章小标题缺失');
    assert(paraModeCheck.xrefs.includes('路 6:20-23'), '马太福音5章平行关联章节缺失');

    await page.evaluate(() => { const t = document.querySelector('#appToast'); if (t) t.style.opacity = '0'; });
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'immersive_mobile_paragraph_clean.png') });

    // 在「段落连排」模式下长按第 3 节经文并标记嫩绿高亮，确保行内 <span> 完全精准可用！
    await dispatchTouchGesture(page, 'longpress', {
      selector: '#readerPaneCur span.verse-item[data-verse="3"]',
      duration: 460
    });
    await page.waitForSelector('#readerVerseDockMount .verse-action-dock');
    await page.locator('[data-ra="apply-hl"][data-color="sage"]').click();
    const inlineHlOk = await page
      .locator('#readerPaneCur span.verse-item[data-verse="3"]')
      .evaluate((el) => el.classList.contains('hl-sage'));
    assert(inlineHlOk, '段落连排模式下行内单节高亮未生效');
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'immersive_mobile_paragraph_highlight.png') });

    // 点击「八福」下方的关联章节胶囊「路 6:20-23」 -> 弹出底部预览抽屉 -> 一键跳转至路加福音第 6 章！
    await dispatchTouchGesture(page, 'tap', {
      selector: '#readerPaneCur .xref-pill'
    });
    await page.waitForSelector('#btnJumpToXref');
    await page.waitForFunction(() => !document.querySelector('#xrefLoadingBox'));
    const sheetBody = await page.locator('.modal-body').innerText();
    assert(sheetBody.includes('贫穷的人有福了') || sheetBody.includes('饥饿的人有福了'), `平行经文预览内容异常: ${sheetBody}`);
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'immersive_mobile_xref_sheet.png') });
    await page.click('#btnJumpToXref');
    await sleep(200);
    const jumpedTitle = await page.locator('#readerPinTitleBtn').innerText();
    assert(jumpedTitle.includes('路加福音 第6章'), `点击关联章节一键跳转未生效: ${jumpedTitle}`);
    console.log('[3/4] ✓ 双排版模式（逐节换行/段落连排）、小标题、关联章节预览抽屉与跳转全部通过');

    // ==================== 实测 4：三页预渲染缓存与 1:1 跟手左右滑动跨卷翻章 ====================
    // 跳转至《创世记》第 50 章，验证右侧已提前预渲染《出埃及记》第 1 章
    await page.locator('#readerPinTitleBtn').click();
    await page.locator('[data-pka="set-testament"][data-val="旧约"]').click();
    await page.locator('[data-pka="select-book"][data-book="GEN"]').click();
    await page.locator('[data-pka="pick-ch"][data-ch="50"]').click();
    await sleep(300);

    const preRenderedCheck = await page.evaluate(() => ({
      prevHasVerses: document.querySelectorAll('#readerPanePrev .verse-item').length,
      curHasVerses: document.querySelectorAll('#readerPaneCur .verse-item').length,
      nextHasVerses: document.querySelectorAll('#readerPaneNext .verse-item').length
    }));
    assert.strictEqual(preRenderedCheck.prevHasVerses, 33, '左侧未预渲染创世记 49 章 (33节)');
    assert.strictEqual(preRenderedCheck.curHasVerses, 26, '中间未渲染创世记 50 章 (26节)');
    assert.strictEqual(preRenderedCheck.nextHasVerses, 22, '右侧未预渲染跨卷的出埃及记 1 章 (22节)');

    // 4a. 慢速短距离拖动（仅拖 35px < 25% 屏幕宽）验证丝滑回弹不翻章
    await dispatchTouchGesture(page, 'swipe', {
      x: 260,
      y: 420,
      endX: 225,
      endY: 422,
      steps: 10,
      stepDelay: 30
    });
    await sleep(320);
    assert(
      (await page.locator('#readerPinTitleBtn').innerText()).includes('创世记 第50章'),
      '未达阈值的轻微慢拖应丝滑回弹原章'
    );

    // 4b. 跨卷左滑（从创世记 50 章滑入出埃及记 1 章）
    await dispatchTouchGesture(page, 'swipe', {
      x: 330,
      y: 420,
      endX: 60,
      endY: 422,
      steps: 10,
      stepDelay: 18
    });
    await sleep(380);
    const exoTitle = await page.locator('#readerPinTitleBtn').innerText();
    assert(exoTitle.includes('出埃及记 第1章'), `跨卷左滑翻章失败，当前标题: ${exoTitle}`);

    // 验证后台已自动预渲染下一章《出埃及记》第 2 章 (25节)
    await sleep(220);
    const exo2PreRendered = await page.locator('#readerPaneNext .verse-item').count();
    assert.strictEqual(exo2PreRendered, 25, '跨卷翻章后未后台预渲染出埃及记第 2 章');

    // 4c. 快速右向轻扫（Flick）翻回《创世记》第 50 章
    await dispatchTouchGesture(page, 'swipe', {
      x: 80,
      y: 420,
      endX: 230,
      endY: 420,
      steps: 4,
      stepDelay: 12
    });
    await sleep(380);
    const backGenTitle = await page.locator('#readerPinTitleBtn').innerText();
    assert(backGenTitle.includes('创世记 第50章'), `快速轻扫右滑返回上一章失败，当前标题: ${backGenTitle}`);

    assert.strictEqual(errors.length, 0, `存在控制台或页面报错: ${errors.join('; ')}`);
    assert.strictEqual(badHttp.length, 0, `存在异常 HTTP 请求: ${badHttp.join('; ')}`);
    console.log('[4/4] ✓ 三页预渲染缓存、慢拖回弹、跨卷跟手左滑与快速轻扫返回全部通过（全程 0 报错、0 404）！');

    await context.close();
  } finally {
    await browser.close();
    server.close();
  }
})();
