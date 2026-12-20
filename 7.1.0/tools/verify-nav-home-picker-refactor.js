/**
 * 移动端视图全流程交互与路由验收：
 * 1. 书卷/章节选择器：顶部仅保留「卷」「章」双标签；「卷」内旧约39卷与新约27卷同页上下连排顺滑滚动；「章」保持每行5章。
 * 2. 导航与入口：底部/侧边主导航已移除「圣经」，剩余4项均匀分布；「开启一份读经计划」正下方新增圣经阅读卡片，进入后顶栏左侧可正常返回。
 * 3. 首页精简与金句联动：顶部3个快捷小按钮已删除；整卡点击今日金句直达对应书卷章节（同时校验单节与连续多节）。
 * 4. 自动滚动定位与下方连续虚点标注：自动滚至可视区居中偏上，并复用长按选中的「下方连续虚点」标注与底部操作菜单，可正常复制/取消。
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
    await sleep(250);

    // 1. 验收首页与底部导航栏
    const homeCheck = await page.evaluate(() => {
      const navBtns = [...document.querySelectorAll('.bottom-nav-inner .bottom-nav-btn')];
      const sideBtns = [...document.querySelectorAll('.side-nav-list .side-nav-btn')];
      const navTexts = navBtns.map((b) => b.innerText.trim());
      const navCols = getComputedStyle(document.querySelector('.bottom-nav-inner')).gridTemplateColumns.trim().split(/\s+/).length;

      const heroCard = document.querySelector('.hero-card');
      const oldHeroActions = document.querySelector('.hero-actions');

      // 确认「圣经阅读」卡片紧接在「开启一份读经计划」卡片正下方
      const allCards = [...document.querySelectorAll('#mainStage > .card')];
      const planIdx = allCards.findIndex((c) => c.innerText.includes('开启一份读经计划'));
      const bibleIdx = allCards.findIndex((c) => c.classList.contains('bible-entry-card'));

      return {
        navTexts,
        sideNavHasBible: sideBtns.some((b) => b.dataset.navTab === 'bible'),
        navCols,
        hasOldHeroActions: Boolean(oldHeroActions),
        heroClickable: heroCard?.dataset.act === 'jump-daily-verse',
        planIdx,
        bibleIdx
      };
    });

    assert.deepStrictEqual(homeCheck.navTexts, ['今日', '计划', '我的记录', '我的'], `底部导航项异常: ${homeCheck.navTexts}`);
    assert.strictEqual(homeCheck.sideNavHasBible, false, '侧边主导航仍残留圣经项');
    assert.strictEqual(homeCheck.navCols, 4, `底部导航列数应为 4，实际: ${homeCheck.navCols}`);
    assert.strictEqual(homeCheck.hasOldHeroActions, false, '首页顶部3个快捷小按钮未删除');
    assert.strictEqual(homeCheck.heroClickable, true, '首页今日金句大方框未设为可点击跳转');
    assert(homeCheck.planIdx >= 0 && homeCheck.bibleIdx === homeCheck.planIdx + 1, `圣经入口未位于开启读经计划正下方: planIdx=${homeCheck.planIdx}, bibleIdx=${homeCheck.bibleIdx}`);

    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'refactor_1_home_mobile.png') });

    // 2. 点击「开启一份读经计划」正下方的「打开圣经」卡片进入阅读页，校验返回按钮与选择器重构
    await page.locator('.bible-entry-card').click();
    await page.waitForSelector('#readerPaneCur .cuv-chapnum');
    await sleep(250);

    const readerHeaderCheck = await page.evaluate(() => {
      const backBtn = document.querySelector('.reader-pin-back-btn');
      const pinBtn = document.querySelector('#readerPinTitleBtn');
      const pinRect = pinBtn.getBoundingClientRect();
      const centerDiff = Math.abs((pinRect.left + pinRect.right) / 2 - window.innerWidth / 2);
      return {
        hasBackBtn: Boolean(backBtn) && backBtn.offsetWidth > 0,
        centerDiff,
        noOverlap: backBtn.getBoundingClientRect().right < pinRect.left - 4
      };
    });
    assert.strictEqual(readerHeaderCheck.hasBackBtn, true, '圣经阅读页顶部缺少返回按钮');
    assert(readerHeaderCheck.centerDiff <= 1.5, `圣经顶栏标题未居中，偏差: ${readerHeaderCheck.centerDiff}px`);
    assert.strictEqual(readerHeaderCheck.noOverlap, true, '返回按钮与顶部中间标题发生重叠');

    // 打开书卷/章节选择器
    await page.locator('#readerPinTitleBtn').click();
    await page.waitForSelector('.picker-top-tabs');
    await sleep(200);

    const pickerBooksCheck = await page.evaluate(() => {
      const topTabs = [...document.querySelectorAll('.picker-top-tabs .sub-tab-btn')].map((b) => b.innerText.trim());
      const otSec = document.querySelector('[data-testament-sec="旧约"]');
      const ntSec = document.querySelector('[data-testament-sec="新约"]');
      const otCount = otSec ? otSec.querySelectorAll('.picker-book-btn').length : 0;
      const ntCount = ntSec ? ntSec.querySelectorAll('.picker-book-btn').length : 0;
      const ntBelowOt = otSec && ntSec ? ntSec.getBoundingClientRect().top > otSec.getBoundingClientRect().bottom - 2 : false;
      const otCols = otSec ? getComputedStyle(otSec.querySelector('.picker-books-grid')).gridTemplateColumns.trim().split(/\s+/).length : 0;
      const ntCols = ntSec ? getComputedStyle(ntSec.querySelector('.picker-books-grid')).gridTemplateColumns.trim().split(/\s+/).length : 0;
      return { topTabs, otCount, ntCount, ntBelowOt, otCols, ntCols };
    });

    assert.deepStrictEqual(pickerBooksCheck.topTabs, ['卷', '章'], `选择器顶部标签应为 ['卷', '章']，实际: ${pickerBooksCheck.topTabs}`);
    assert.strictEqual(pickerBooksCheck.otCount, 39, `旧约卷数应为 39，实际: ${pickerBooksCheck.otCount}`);
    assert.strictEqual(pickerBooksCheck.ntCount, 27, `新约卷数应为 27，实际: ${pickerBooksCheck.ntCount}`);
    assert.strictEqual(pickerBooksCheck.ntBelowOt, true, '新约分组未紧接在旧约正下方');
    assert.strictEqual(pickerBooksCheck.otCols, 5, '旧约应保持每行 5 卷');
    assert.strictEqual(pickerBooksCheck.ntCols, 5, '新约应保持每行 5 卷');

    // 将弹窗滚动至旧约末尾与新约分组分隔条同屏可见处截图
    await page.evaluate(() => {
      const ntSec = document.querySelector('[data-testament-sec="新约"]');
      const modalBody = document.querySelector('.modal-body');
      if (ntSec && modalBody) {
        modalBody.scrollTop = Math.max(0, ntSec.offsetTop - 190);
      }
    });
    await sleep(180);
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'refactor_2_picker_unified_ot_nt.png') });

    // 点击顶部「章」标签，验证每行 5 章布局
    await page.locator('.picker-top-tabs [data-pka="switch-tab"][data-val="chapters"]').click();
    await page.waitForSelector('.picker-chapters-grid');
    await sleep(150);

    const pickerChaptersCheck = await page.evaluate(() => {
      const topTabs = [...document.querySelectorAll('.picker-top-tabs .sub-tab-btn')].map((b) => ({
        text: b.innerText.trim(),
        active: b.classList.contains('active')
      }));
      const chGrid = document.querySelector('.picker-chapters-grid');
      const cols = getComputedStyle(chGrid).gridTemplateColumns.trim().split(/\s+/).length;
      return { topTabs, cols };
    });
    assert.strictEqual(pickerChaptersCheck.topTabs[1].text, '章');
    assert.strictEqual(pickerChaptersCheck.topTabs[1].active, true, '「章」标签未处于选中态');
    assert.strictEqual(pickerChaptersCheck.cols, 5, '「章」标签页应保持每行 5 章');
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'refactor_3_picker_tab_chapters.png') });

    // 关闭选择器并点击圣经页顶部返回按钮回到首页
    await page.click('[data-modal-close]');
    await sleep(150);
    await page.locator('.reader-pin-back-btn').click();
    await page.waitForSelector('.hero-card-clickable');
    await sleep(180);

    // 3. 点击首页顶部「今日金句大方框」，验证直达章节 + 自动滚动至可视区 + 下方连续虚点标注
    const targetDaily = await page.evaluate(() => {
      const hero = document.querySelector('.hero-card-clickable');
      return {
        book: hero.dataset.book,
        ch: Number(hero.dataset.ch),
        vStart: Number(hero.dataset.vStart),
        vEnd: Number(hero.dataset.vEnd)
      };
    });

    await page.locator('.hero-card-clickable').click();
    await page.waitForSelector('#readerPaneCur .verse-item.selected');
    await sleep(600); // 等待平滑滚动动画落位

    const jumpCheck = await page.evaluate((expected) => {
      const pinText = document.querySelector('#readerPinTitleBtn')?.innerText.replace(/\s+/g, ' ').trim() || '';
      const selEls = [...document.querySelectorAll('#readerPaneCur .verse-item.selected')];
      const selVerses = [...new Set(selEls.map((el) => Number(el.dataset.verse)))].sort((a, b) => a - b);
      const firstTextEl = selEls[0]?.querySelector('.verse-text');
      const bgImg = firstTextEl ? getComputedStyle(firstTextEl).backgroundImage : '';
      const rect = selEls[0]?.getBoundingClientRect();
      const dockOpen = Boolean(document.querySelector('.verse-action-dock'));
      return {
        pinText,
        selVerses,
        hasDottedBg: bgImg.includes('radial-gradient'),
        topY: rect ? rect.top : -1,
        bottomY: rect ? rect.bottom : -1,
        vh: window.innerHeight,
        dockOpen
      };
    }, targetDaily);

    assert(jumpCheck.pinText.includes(`第${targetDaily.ch}`), `未跳转到目标章节: ${jumpCheck.pinText}`);
    assert(jumpCheck.selVerses.includes(targetDaily.vStart), `目标金句第 ${targetDaily.vStart} 节未自动选中: ${jumpCheck.selVerses}`);
    assert.strictEqual(jumpCheck.hasDottedBg, true, '目标金句未呈现下方连续虚点标注样式');
    assert(jumpCheck.topY >= 44 && jumpCheck.topY <= jumpCheck.vh * 0.65, `目标金句未自动滚入可视区居中偏上位置: topY=${jumpCheck.topY}`);
    assert.strictEqual(jumpCheck.dockOpen, true, '未同步唤起长按经文操作菜单');

    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'refactor_4_daily_verse_dotted_select.png') });

    // 验证取消选中后虚点正常消失，不影响后续操作
    await page.locator('[data-ra="clear-sel"]').click();
    await sleep(120);
    const remainingSel = await page.locator('#readerPaneCur .verse-item.selected').count();
    assert.strictEqual(remainingSel, 0, '点击取消后选中标注应正常清除');

    // 额外验证连续多节金句（例如 箴言 3:5-6）跳转时多节同时选中与连续虚点标注
    await page.locator('.reader-pin-back-btn').click();
    await page.waitForSelector('.hero-card-clickable');
    await page.evaluate(() => {
      const hero = document.querySelector('.hero-card-clickable');
      hero.dataset.book = 'PRO';
      hero.dataset.ch = '3';
      hero.dataset.vStart = '5';
      hero.dataset.vEnd = '6';
    });
    await page.locator('.hero-card-clickable').click();
    await page.waitForSelector('#readerPaneCur .verse-item.selected');
    await sleep(450);
    const multiSelVerses = await page.evaluate(() =>
      [...new Set([...document.querySelectorAll('#readerPaneCur .verse-item.selected')].map((e) => Number(e.dataset.verse)))].sort((a, b) => a - b)
    );
    assert.deepStrictEqual(multiSelVerses, [5, 6], `连续多节金句选中异常: ${multiSelVerses}`);

    assert.strictEqual(errors.length, 0, `存在页面报错: ${errors.join('; ')}`);
    console.log('✓ 全部 4 项重构（卷/章同页选择器、移除圣经导航+首页入口+返回键、金句整卡跳转+自动定位+下方连续虚点标注）实测通过（0 报错）！');
    await context.close();
  } finally {
    await browser.close();
    server.close();
  }
})();
