/**
 * 移动端窄屏（375x812）实测验收：
 * 1. 书卷选择页：每行 5 卷、标准 66 卷缩写大字号突出、完整卷名单行省略、章数底部展示、原有分类筛选正常；
 * 2. 章节选择页：每行固定 5 章、间距均匀且高亮当前章；
 * 3. 阅读页顶部栏：最左侧书卷章名及最右侧「和合本」冗余文字已删除，顶部正中标题严格居中，控制栏正常呼出。
 */
const assert = require('assert');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');

const ROOT_WEB = path.resolve(__dirname, '..', 'dist-web');
const ARTIFACT_DIR = 'C:/Users/HCX/.gemini/antigravity/brain/9268754d-0374-4e74-ab80-28732caee2c0';

const EXPECTED_ABBRS = {
  GEN: '创', EXO: '出', LEV: '利', NUM: '民', DEU: '申', JOS: '书', JDG: '士', RUT: '得',
  '1SA': '撒上', '2SA': '撒下', '1KI': '王上', '2KI': '王下', '1CH': '代上', '2CH': '代下',
  EZR: '拉', NEH: '尼', EST: '斯', JOB: '伯', PSA: '诗', PRO: '箴', ECC: '传', SNG: '歌',
  ISA: '赛', JER: '耶', LAM: '哀', EZK: '结', DAN: '但', HOS: '何', JOL: '珥', AMO: '摩',
  OBA: '俄', JON: '拿', MIC: '弥', NAM: '鸿', HAB: '哈', ZEP: '番', HAG: '该', ZEC: '亚', MAL: '玛',
  MAT: '太', MRK: '可', LUK: '路', JHN: '约', ACT: '徒', ROM: '罗', '1CO': '林前', '2CO': '林后',
  GAL: '加', EPH: '弗', PHP: '腓', COL: '西', '1TH': '帖前', '2TH': '帖后', '1TI': '提前', '2TI': '提后',
  TIT: '多', PHM: '门', HEB: '来', JAS: '雅', '1PE': '彼前', '2PE': '彼后', '1JN': '约一', '2JN': '约二',
  '3JN': '约三', JUD: '犹', REV: '启'
};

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
    // 移动端经典窄屏 375x812 验收
    const context = await browser.newContext({
      viewport: { width: 375, height: 812 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true
    });
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

    await page.goto(url, { waitUntil: 'networkidle' });

    // 1. 进入圣经阅读页，验证顶部左右两侧冗余文字已删除、正中间标题严格居中
    await page.locator('.bottom-nav-btn[data-nav-tab="bible"]').click();
    await page.waitForSelector('#readerPaneCur .cuv-chapnum');
    await sleep(300);

    const readerTopCheck = await page.evaluate(() => {
      const pinBtn = document.querySelector('#readerPinTitleBtn');
      const pinRect = pinBtn.getBoundingClientRect();
      const pinCenter = (pinRect.left + pinRect.right) / 2;
      const vw = window.innerWidth;
      return {
        hasRunningBar: Boolean(document.querySelector('#readerPaneCur .cuv-running')),
        hasRightHeheText: [...document.querySelectorAll('#readerPaneCur span')].some(
          (el) => el.textContent.trim() === '和合本'
        ),
        pinText: pinBtn.innerText.replace(/\s+/g, ' ').trim(),
        centerDiffPx: Math.abs(pinCenter - vw / 2),
        overflowX: document.documentElement.scrollWidth > vw
      };
    });
    assert.strictEqual(readerTopCheck.hasRunningBar, false, '顶部左右两翼冗余栏 .cuv-running 必须已移除');
    assert.strictEqual(readerTopCheck.hasRightHeheText, false, '顶部右侧「和合本」字样必须已移除');
    assert(readerTopCheck.pinText.includes('创世记 第1章'), `顶部正中标题应包含「创世记 第1章」，实际: ${readerTopCheck.pinText}`);
    assert(readerTopCheck.centerDiffPx <= 1.5, `顶部标题未严格居中，偏移 ${readerTopCheck.centerDiffPx}px`);
    assert.strictEqual(readerTopCheck.overflowX, false, '阅读页存在横向溢出');
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'ui_reader_clean_top_375.png') });

    // 2. 打开书卷选择弹窗（旧约 39 卷），验证 5 列布局、缩写字号 > 完整卷名、单行省略、章数清晰且分类正常
    await page.locator('#readerPinTitleBtn').click();
    await page.waitForSelector('#pickerBooksGrid');
    await sleep(200);

    const otCheck = await page.evaluate((expectedAbbrs) => {
      const grid = document.querySelector('#pickerBooksGrid');
      const cols = getComputedStyle(grid).gridTemplateColumns.trim().split(/\s+/).length;
      const cards = [...grid.querySelectorAll('.picker-book-btn')];
      const rects = cards.map((c) => c.getBoundingClientRect());
      // 前 5 个按钮在同一行（top 相同），第 6 个在第二行
      const firstRowSameTop = rects.slice(0, 5).every((r) => Math.abs(r.top - rects[0].top) < 1);
      const sixthNextRow = rects[5].top > rects[0].bottom - 1;
      const heights = new Set(rects.map((r) => Math.round(r.height)));
      const abbrSize = parseFloat(getComputedStyle(cards[0].querySelector('.picker-book-abbr')).fontSize);
      const nameSize = parseFloat(getComputedStyle(cards[0].querySelector('.picker-book-name')).fontSize);
      const countSize = parseFloat(getComputedStyle(cards[0].querySelector('.picker-book-count')).fontSize);
      const wrongAbbrs = [];
      for (const c of cards) {
        const id = c.dataset.book;
        const actual = c.querySelector('.picker-book-abbr')?.textContent.trim();
        if (expectedAbbrs[id] !== actual) wrongAbbrs.push(`${id}: ${actual} !== ${expectedAbbrs[id]}`);
      }
      return {
        count: cards.length,
        cols,
        firstRowSameTop,
        sixthNextRow,
        heightVariants: [...heights],
        abbrSize,
        nameSize,
        countSize,
        wrongAbbrs,
        gridOverflow: grid.scrollWidth > grid.clientWidth + 1
      };
    }, EXPECTED_ABBRS);

    assert.strictEqual(otCheck.count, 39, '旧约应有 39 卷');
    assert.strictEqual(otCheck.cols, 5, `书卷网格应为 5 列，实际 ${otCheck.cols}`);
    assert(otCheck.firstRowSameTop && otCheck.sixthNextRow, '前 5 卷未精确排成第一行');
    assert.strictEqual(otCheck.heightVariants.length, 1, `书卷网格卡片高度不一致: ${otCheck.heightVariants}`);
    assert(otCheck.abbrSize >= 18 && otCheck.abbrSize > otCheck.nameSize, '缩写字号应明显大于完整卷名');
    assert.strictEqual(otCheck.wrongAbbrs.length, 0, `旧约缩写不匹配: ${otCheck.wrongAbbrs.join(', ')}`);
    assert.strictEqual(otCheck.gridOverflow, false, '旧约 5 列网格出现横向溢出');
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'ui_picker_ot_5col_375.png') });

    // 3. 切换「新约 27 卷」，校验全部 27 卷缩写 + 长卷名（如 帖撒罗尼迦前书）单行省略不撑高
    await page.locator('[data-pka="set-testament"][data-val="新约"]').click();
    await sleep(180);

    const ntCheck = await page.evaluate((expectedAbbrs) => {
      const grid = document.querySelector('#pickerBooksGrid');
      const cards = [...grid.querySelectorAll('.picker-book-btn')];
      const heights = new Set(cards.map((c) => Math.round(c.getBoundingClientRect().height)));
      const wrongAbbrs = [];
      for (const c of cards) {
        const id = c.dataset.book;
        const actual = c.querySelector('.picker-book-abbr')?.textContent.trim();
        if (expectedAbbrs[id] !== actual) wrongAbbrs.push(`${id}: ${actual} !== ${expectedAbbrs[id]}`);
      }
      const oneThCard = cards.find((c) => c.dataset.book === '1TH');
      const oneThNameEl = oneThCard?.querySelector('.picker-book-name');
      const oneThStyle = oneThNameEl ? getComputedStyle(oneThNameEl) : null;
      return {
        count: cards.length,
        heightVariants: [...heights],
        wrongAbbrs,
        oneThEllipsis: oneThStyle?.textOverflow === 'ellipsis' && oneThStyle?.whiteSpace === 'nowrap',
        gridOverflow: grid.scrollWidth > grid.clientWidth + 1
      };
    }, EXPECTED_ABBRS);

    assert.strictEqual(ntCheck.count, 27, '新约应有 27 卷');
    assert.strictEqual(ntCheck.heightVariants.length, 1, `新约存在长卷名撑高卡片问题: ${ntCheck.heightVariants}`);
    assert.strictEqual(ntCheck.wrongAbbrs.length, 0, `新约缩写不匹配: ${ntCheck.wrongAbbrs.join(', ')}`);
    assert.strictEqual(ntCheck.oneThEllipsis, true, '长卷名应设置 nowrap + ellipsis');
    assert.strictEqual(ntCheck.gridOverflow, false, '新约 5 列网格出现横向溢出');
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'ui_picker_nt_5col_375.png') });

    // 验证「四福音书」分类筛选逻辑完好
    await page.locator('[data-pka="set-cat"][data-val="四福音书"]').click();
    await sleep(150);
    const gospelCount = await page.locator('#pickerBooksGrid .picker-book-btn').count();
    assert.strictEqual(gospelCount, 4, `四福音书筛选数量应为 4，实际: ${gospelCount}`);

    // 4. 点击「马太福音」进入章节选择页，验证每行固定 5 章 + 高亮状态
    await page.locator('[data-pka="set-cat"][data-val="全部新约"]').click();
    await page.locator('[data-pka="select-book"][data-book="MAT"]').click();
    await page.waitForSelector('.picker-chapters-grid');
    await sleep(180);

    const chCheck = await page.evaluate(() => {
      const grid = document.querySelector('.picker-chapters-grid');
      const cols = getComputedStyle(grid).gridTemplateColumns.trim().split(/\s+/).length;
      const btns = [...grid.querySelectorAll('.picker-ch-btn')];
      const rects = btns.map((b) => b.getBoundingClientRect());
      const firstRowSameTop = rects.slice(0, 5).every((r) => Math.abs(r.top - rects[0].top) < 1);
      const sixthNextRow = rects[5].top > rects[0].bottom - 1;
      return {
        count: btns.length,
        cols,
        firstRowSameTop,
        sixthNextRow,
        gridOverflow: grid.scrollWidth > grid.clientWidth + 1
      };
    });
    assert.strictEqual(chCheck.count, 28, '马太福音应有 28 章');
    assert.strictEqual(chCheck.cols, 5, `章节网格应为 5 列，实际 ${chCheck.cols}`);
    assert(chCheck.firstRowSameTop && chCheck.sixthNextRow, '前 5 章未精确排成第一行');
    assert.strictEqual(chCheck.gridOverflow, false, '章节 5 列网格出现横向溢出');

    // 选择第 5 章并再次打开「当前卷选章」验证高亮保留
    await page.locator('[data-pka="pick-ch"][data-ch="5"]').click();
    await sleep(300);
    await page.locator('#readerPinTitleBtn').click();
    await page.locator('[data-pka="enter-cur-chapters"]').click();
    await sleep(180);
    const activeCh = await page.locator('.picker-ch-btn.active').innerText();
    assert.strictEqual(activeCh.trim(), '5', '当前选中章（第 5 章）应高亮');
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'ui_picker_chapters_5col_375.png') });
    await page.click('[data-modal-close]');
    await sleep(150);

    // 验证单点正文正常呼出控制栏且功能按钮完整
    await page.evaluate(() => {
      const vp = document.querySelector('#readerSwipeViewport');
      const t = new Touch({ identifier: 2, target: vp, clientX: 180, clientY: 360, pageX: 180, pageY: 360 });
      vp.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, cancelable: true, touches: [t], targetTouches: [t], changedTouches: [t] }));
      vp.dispatchEvent(new TouchEvent('touchend', { bubbles: true, cancelable: true, touches: [], targetTouches: [], changedTouches: [t] }));
    });
    await sleep(250);
    const controlsVisible = await page.evaluate(() =>
      document.querySelector('#readerImmersiveShell').classList.contains('controls-open')
    );
    assert.strictEqual(controlsVisible, true, '单点屏幕应正常呼出控制栏');

    assert.strictEqual(errors.length, 0, `存在页面报错: ${errors.join('; ')}`);
    console.log('✓ 375x812 窄屏实测：5列书卷+标准缩写+5列选章+精简顶栏居中全部通过（0 报错）！');
    await context.close();
  } finally {
    await browser.close();
    server.close();
  }
})();
