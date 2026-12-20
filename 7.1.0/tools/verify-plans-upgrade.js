/**
 * 移动端视图（390x844）全项验收读经计划 5 大升级：
 * 1. 四大节奏分层预设计划库 + 四维核心标签（总天数/日均负荷/预计耗时/一年折合遍数）；
 * 2. 1189 天长计划虚拟滚动完整预览（不卡顿）、按第 X 天跳转、按书卷名「罗马书」搜索过滤；
 * 3. 自定义多遍配置：旧约×1 + 新约×2 + 诗篇×3 实时联动总章数(1749)、年度折合(1.47遍/年)与完整日程；
 * 4. 恩典漏读顺延生效 + 阅读页底部「标记本章已读 · 下一章」闭环联动。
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

    // 1. 进入「计划 -> 发现计划库」，验证四大分层与四维卡片标签
    await page.locator('.bottom-nav-btn[data-nav-tab="plans"]').click();
    await page.locator('.sub-tabs [data-act="set-plan-sub"][data-val="discover"]').click();
    await sleep(200);

    const discoverCheck = await page.evaluate(() => {
      const cats = [...document.querySelectorAll('.picker-cats .picker-cat-btn')].map((b) => b.innerText.trim());
      const firstCardMetrics = [...document.querySelectorAll('.catalog-card:first-child .plan-metric-chip .pm-lbl')].map(
        (el) => el.innerText.trim()
      );
      return { cats, firstCardMetrics, cardCount: document.querySelectorAll('.catalog-card').length };
    });
    assert.deepStrictEqual(discoverCheck.cats, ['全部', '经典一年', '每日一章', '短期冲刺', '轻松留白']);
    assert.deepStrictEqual(discoverCheck.firstCardMetrics, ['总天数', '日均负荷', '预计耗时', '一年折合']);
    assert(discoverCheck.cardCount >= 16, `预设计划数量不足: ${discoverCheck.cardCount}`);
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'plan_v2_1_discover_mobile.png') });

    // 2. 打开「每日一章读全本圣经（1189 天）」完整预览，测试虚拟滚动性能、跳至第 1000 天与搜「罗马书」
    await page.locator('[data-act="set-catalog-cat"][data-val="每日一章"]').click();
    await sleep(120);
    await page.locator('[data-act="preview-preset"][data-tpl-id="daily-1-all"]').click();
    await page.waitForSelector('#presetFullScheduleMount .schedule-vlist-viewport');
    await sleep(180);

    const vlistCheck = await page.evaluate(() => ({
      domRows: document.querySelectorAll('#presetFullScheduleMount .schedule-day-row').length,
      overviewText: document.querySelector('#presetFullScheduleMount .schedule-overview-detail')?.innerText || ''
    }));
    assert(vlistCheck.domRows > 0 && vlistCheck.domRows <= 35, `1189 天虚拟滚动 DOM 数量异常: ${vlistCheck.domRows}`);
    assert(vlistCheck.overviewText.includes('1,189 章') && vlistCheck.overviewText.includes('0.31 遍'), `概览指标异常: ${vlistCheck.overviewText}`);

    // 跳转第 1000 天
    await page.fill('#presetFullScheduleMount [data-sv="jump-inp"]', '1000');
    await page.click('#presetFullScheduleMount [data-sv="jump-btn"]');
    await sleep(180);
    const hasDay1000 = await page.locator('#presetFullScheduleMount .schedule-day-row[data-day-num="1000"]').count();
    assert.strictEqual(hasDay1000, 1, '未能快速跳转至第 1000 天');

    // 按书卷名搜索「罗马书」
    await page.fill('#presetFullScheduleMount [data-sv="book-inp"]', '罗马书');
    await sleep(150);
    const romRows = await page.locator('#presetFullScheduleMount .schedule-day-row').count();
    assert.strictEqual(romRows, 16, `罗马书应精确筛选出 16 天，实际: ${romRows}`);
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'plan_v2_2_full_preview_search.png') });
    await page.click('[data-modal-close]');
    await sleep(120);

    // 3. 测试「自定义生成」：旧约×1 + 新约×2 + 诗篇×3 实时联动总章数(1749)与年度遍数(1.47遍/年)
    await page.locator('.sub-tabs [data-act="set-plan-sub"][data-val="custom"]').click();
    await sleep(200);

    // 先点「旧约×1 新约×2 诗篇×2」一键预设，再展开单卷把诗篇 +1 变成 3 遍
    await page.locator('[data-cp-preset="mcheyneLike"]').click();
    await sleep(150);
    await page.locator('[data-cp-toggle-books="1"]').click();
    await sleep(150);
    await page.locator('[data-cp-bk-step="PSA"][data-delta="1"]').click();
    await sleep(200);

    const customCheck = await page.evaluate(() => ({
      annualPill: document.querySelector('#customPlanPreviewMount .annual-rate-pill')?.innerText || '',
      detail: document.querySelector('#customPlanPreviewMount .schedule-overview-detail')?.innerText || '',
      scope: document.querySelector('#customPlanPreviewMount .schedule-overview-scope')?.innerText || '',
      day1Text: document.querySelector('#customPlanPreviewMount .schedule-day-row[data-day-num="1"]')?.innerText || ''
    }));
    assert(customCheck.detail.includes('1,749 章'), `自定义总章数应为 1,749 章，实际: ${customCheck.detail}`);
    assert(customCheck.annualPill.includes('1.47'), `一年折合应为 1.47 遍，实际: ${customCheck.annualPill}`);
    assert(customCheck.scope.includes('旧约 1 遍') && customCheck.scope.includes('诗篇 3 遍') && customCheck.scope.includes('新约 2 遍'), `摘要异常: ${customCheck.scope}`);
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'plan_v2_3_custom_multi_rounds.png') });

    // 4. 开启一个从 5 天前开始的 365 天预设计划，验证恩典顺延 + 跳入阅读页底部打卡闭环
    await page.locator('.sub-tabs [data-act="set-plan-sub"][data-val="discover"]').click();
    await page.locator('[data-act="set-catalog-cat"][data-val="经典一年"]').click();
    await page.locator('[data-act="preview-preset"][data-tpl-id="canonical-365"]').click();
    await page.waitForSelector('#presetStartDate');
    await page.fill('#presetStartDate', '2026-12-01');
    await page.click('#btnConfirmStartPreset');
    await sleep(250);

    // 验证出现温和恩典横幅且含「顺延后续日程（推荐）」与「直接跳到今日进度」
    const bannerBtns = await page.evaluate(() =>
      [...document.querySelectorAll('.catchup-banner button')].map((b) => b.innerText.trim())
    );
    assert(bannerBtns.some((t) => t.includes('顺延后续日程')), `缺少顺延按钮: ${bannerBtns}`);
    assert(bannerBtns.some((t) => t.includes('直接跳到今日进度')), `缺少跳到今日按钮: ${bannerBtns}`);

    // 点击「顺延后续日程（推荐）」后横幅消失
    await page.locator('[data-act="quick-catchup-shift"]').click();
    await sleep(200);
    const bannerAfterShift = await page.locator('.catchup-banner').count();
    assert.strictEqual(bannerAfterShift, 0, '点击顺延后逾期提示应消失');

    // 点击今日任务「去阅读 ›」跳入圣经正文，验证底部常驻跟读打卡联动栏
    await page.locator('[data-act="read-plan-seg"]').first().click();
    await page.waitForSelector('.reader-plan-bottom-bar');
    await sleep(300);

    const barBefore = await page.locator('.reader-plan-bottom-bar').innerText();
    assert(barBefore.includes('标记本章已读'), `底部跟读栏文案异常: ${barBefore}`);
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'plan_v2_4_reader_bottom_loop.png') });

    // 点击「标记本章已读 · 下一章 ›」，验证自动翻到第 2 章
    await page.locator('.reader-plan-bottom-bar [data-ra="plan-step-next"]').click();
    await sleep(300);
    const pinAfterStep = await page.locator('#readerPinTitleBtn').innerText();
    assert(pinAfterStep.includes('第2章'), `点击下一章后应翻至第 2 章，实际: ${pinAfterStep}`);

    assert.strictEqual(errors.length, 0, `存在页面报错: ${errors.join('; ')}`);
    console.log('✓ 读经计划 5 大升级（4分层+4标签、1189天虚拟预览与书卷搜索、多遍自定义+年度折合、恩典顺延、阅读底部闭环）全部通过（0 报错）！');
    await context.close();
  } finally {
    await browser.close();
    server.close();
  }
})();
