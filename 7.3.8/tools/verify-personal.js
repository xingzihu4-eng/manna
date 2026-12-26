/**
 * 阶段 5：个人读经重构升级版 (personal.html) 双视口全链路端到端浏览器实测脚本
 * 覆盖视口：移动端 (390x844) + 桌面端 (1280x800)
 * 校验项：
 *   1. 旧版 tongxing-reading-v1（含 uni-app 包装结构）无损迁移与「我的记录 -> 阅读进度」合并；
 *   2. 《和合本》66 卷懒加载阅读器（创世记1、诗篇119篇176节、启示录22章、翻章、主题字号、多色划线、灵修笔记、金句分享图、全文搜索跳转）；
 *   3. 「计划」全套功能（麦琴365四轨计划、自定义计划生成器、计划->阅读器->完成任务双向同步至我的记录、落后一键追赶、TXP1_分享码共读）；
 *   4. 全程 0 Console Error、0 Page Error、0 HTTP 404。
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

function startLocalServer() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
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
    srv.listen(0, '127.0.0.1', () => {
      resolve({ server: srv, port: srv.address().port });
    });
  });
}

function bjTodayOffset(deltaDays = 0) {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

(async () => {
  const { server, port } = await startLocalServer();
  const baseUrl = `http://127.0.0.1:${port}/personal.html`;
  console.log(`[1/7] 测试静态服务已启动: ${baseUrl}`);

  const browser = await chromium.launch({
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true
  });

  const pageErrors = [];
  const consoleErrors = [];
  const badResponses = [];

  try {
    // ================= 移动端视口 (390 x 844) 全量测试 =================
    const mobileCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true
    });
    const page = await mobileCtx.newPage();

    page.on('pageerror', (err) => {
      console.error('[mobile pageerror]', err.message);
      pageErrors.push(`[mobile pageerror] ${err.message}`);
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(`[mobile console.error] ${msg.text()}`);
    });
    page.on('response', (resp) => {
      if (resp.status() >= 400) badResponses.push(`${resp.status()} ${resp.url()}`);
    });

    // 预置旧版 uni-app 包装格式的 tongxing-reading-v1 历史数据
    const yesterday = bjTodayOffset(-1);
    const twoDaysAgo = bjTodayOffset(-2);
    const legacyPayload = {
      schemaVersion: 1,
      canon: 'protestant-66',
      revision: 5,
      records: [
        {
          id: 'day-' + yesterday,
          date: yesterday,
          ranges: [{ bookId: 'GEN', start: 1, end: 3 }],
          note: '起初神创造天地，话语大有能力。',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        },
        {
          id: 'day-' + twoDaysAgo,
          date: twoDaysAgo,
          ranges: [{ bookId: 'PSA', start: 23, end: 23 }],
          note: '耶和华是我的牧者，我必不至缺乏。',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        }
      ]
    };

    await page.addInitScript((wrappedStr) => {
      if (!sessionStorage.getItem('seeded_once')) {
        localStorage.setItem('tongxing-reading-v1', wrappedStr);
        sessionStorage.setItem('seeded_once', '1');
      }
    }, JSON.stringify({ type: 'string', data: JSON.stringify(legacyPayload) }));

    await page.goto(baseUrl, { waitUntil: 'networkidle' });

    // 1. 验证旧版数据无损迁移与首页统计
    const statText = await page.locator('.stats-grid-3').innerText();
    assert(statText.includes('2'), `期望连续打卡 2 天，实际: ${statText}`);
    assert(statText.includes('4/1189'), `期望旧数据覆盖 4/1189 章，实际: ${statText}`);
    console.log('[2/7] ✓ 旧版 tongxing-reading-v1 数据无损迁移校验通过（连续 2 天，覆盖 4/1189 章）');

    // 切换到「我的记录」->「阅读进度」验证原第三栏已平滑合并
    await page.locator('.bottom-nav-btn[data-nav-tab="records"]').click();
    await page.locator('[data-act="set-rec-sub"][data-val="progress"]').click();
    const progText = await page.locator('#mainStage').innerText();
    assert(progText.includes('创世记') && progText.includes('3/50章 (6%)'), '期望创世记进度 3/50章 (6%)');
    assert(progText.includes('诗篇') && progText.includes('1/150篇 (1%)'), '期望诗篇进度 1/150篇 (1%)');
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'personal_mobile_records_progress.png') });
    console.log('[3/7] ✓ 「阅读进度」合并至「我的记录」校验通过');

    // 2. 验证内置《和合本》圣经阅读器（创世记1、诗篇119篇、启示录22章、划线、笔记、分享图、全文检索）
    await page.locator('.bottom-nav-btn[data-nav-tab="bible"]').click();
    await page.waitForSelector('.verse-item[data-verse="1"]');
    const gen1Text = await page.locator('.verse-item[data-verse="1"]').innerText();
    assert(gen1Text.includes('起初，神创造天地'), `创世记 1:1 文本异常: ${gen1Text}`);

    // 快速选卷选章 -> 诗篇 119 篇（校验 176 节完整无缺失）
    await page.locator('[data-ra="open-picker"]').first().click();
    await page.fill('#pickerSearchInput', '诗篇');
    await page.locator('[data-pka="select-book"][data-book="PSA"]').click();
    await page.locator('[data-pka="pick-ch"][data-ch="119"]').click();
    await page.waitForSelector('.verse-item[data-verse="176"]');
    const psa119Count = await page.locator('.verse-item').count();
    assert.strictEqual(psa119Count, 176, `诗篇 119 篇应为 176 节，实际 ${psa119Count}`);

    // 快速选卷选章 -> 新约 -> 启示录 22 章（校验 21 节 + 上下章翻页 + 划线 + 笔记 + 分享图）
    await page.locator('[data-ra="open-picker"]').first().click();
    await page.locator('[data-pka="set-testament"][data-val="新约"]').click();
    await page.locator('[data-pka="select-book"][data-book="REV"]').click();
    await page.locator('[data-pka="pick-ch"][data-ch="22"]').click();
    await page.waitForSelector('.verse-item[data-verse="21"]');
    const rev22Count = await page.locator('.verse-item').count();
    assert.strictEqual(rev22Count, 21, `启示录 22 章应为 21 节，实际 ${rev22Count}`);

    // 测试上一章 / 下一章切换
    await page.locator('[data-ra="prev-chapter"]').click();
    await page.waitForSelector('h2:has-text("启示录 · 第 21 章")');
    await page.locator('[data-ra="next-chapter"]').click();
    await page.waitForSelector('h2:has-text("启示录 · 第 22 章")');

    // 测试主题与字号设置（米黄护眼 -> 纸白）
    await page.locator('[data-ra="toggle-prefs"]').click();
    await page.locator('[data-ra="set-theme"][data-val="sepia"]').click();
    const curTheme = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
    assert.strictEqual(curTheme, 'sepia', '护眼米黄主题未生效');
    await page.locator('[data-ra="toggle-prefs"]').click(); // 收起设置条

    // 点击第 13 节经文添加暖金划线 + 灵修笔记 + 分享卡片
    await page.locator('.verse-item[data-verse="13"]').click();
    await page.waitForSelector('.verse-action-dock');
    await page.locator('[data-ra="apply-hl"][data-color="gold"]').click();
    const hasGoldHl = await page.locator('.verse-item[data-verse="13"]').evaluate((el) => el.classList.contains('hl-gold'));
    assert(hasGoldHl, '经文暖金划线未生效');

    await page.locator('.verse-item[data-verse="13"]').click();
    await page.locator('[data-ra="note-verses"]').click();
    await page.fill('#verseNoteInput', '主是昔在、今在、以后永在的全能者！');
    await page.click('#btnSaveVerseNote');
    await page.waitForSelector('.verse-item[data-verse="13"] .verse-note-tag');

    // 测试生成经文分享卡片
    await page.locator('.verse-item[data-verse="13"]').click();
    await page.locator('[data-ra="share-verses"]').click();
    await page.waitForSelector('#shareCardPreviewBox img.share-preview-img');
    const imgSrc = await page.locator('#shareCardPreviewBox img.share-preview-img').getAttribute('src');
    assert(imgSrc && imgSrc.startsWith('data:image/png;base64,'), '经文分享卡片 Canvas 生成失败');
    await page.click('[data-modal-close]');
    await page.locator('[data-ra="clear-sel"]').click();
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'personal_mobile_bible_reader.png') });

    // 测试全文检索（「神爱世人」 -> 跳转约翰福音 3:16）
    await page.locator('[data-ra="open-search"]').click();
    await page.fill('#bibleSearchInput', '神爱世人');
    await page.click('#bibleSearchForm button[type="submit"]');
    await page.waitForSelector('.search-hit[data-hit-book="JHN"][data-hit-ch="3"][data-hit-v="16"]');
    await page.locator('.search-hit[data-hit-book="JHN"][data-hit-ch="3"][data-hit-v="16"]').click();
    await page.waitForSelector('h2:has-text("约翰福音 · 第 3 章")');
    console.log('[4/7] ✓ 《和合本》圣经阅读器（懒加载、翻章、主题、多色划线、笔记、分享图、全文检索）全部通过');

    // 切回纸白主题拍摄清爽计划中心
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'paper'));

    // 3. 验证「计划」栏目：麦琴计划开启 + 阅读器双向同步打卡 + 自定义计划 + 落后追赶 + 分享码共读
    await page.locator('.bottom-nav-btn[data-nav-tab="plans"]').click();
    await page.locator('.sub-tab-btn[data-act="set-plan-sub"][data-val="discover"]').click();
    const mcheyneBtn = page.locator('[data-act="preview-preset"][data-tpl-id="mcheyne-365"]');
    await mcheyneBtn.scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollBy(0, 120));
    await mcheyneBtn.click();
    const previewModalText = await page.locator('.modal-body').innerText();
    assert(
      previewModalText.includes('创世记 1章') &&
      previewModalText.includes('约伯记 1章') &&
      previewModalText.includes('马太福音 1章') &&
      previewModalText.includes('诗篇 1篇'),
      `麦琴计划第 1 天四处经文预览不匹配: ${previewModalText}`
    );
    await page.click('#btnConfirmStartPreset');

    // 验证「我的计划」今日 4 处任务展示，并点击第 3 处（马太福音 1章）「去阅读 ›」
    await page.waitForSelector('[data-act="read-plan-seg"][data-idx="2"]');
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'personal_mobile_plans_mcheyne.png') });
    await page.locator('[data-act="read-plan-seg"][data-idx="2"]').click();

    // 断言已跳转至圣经阅读器《马太福音》第 1 章，且顶部跟读进度条生效
    await page.waitForSelector('.reader-plan-banner');
    const bannerTxt = await page.locator('.reader-plan-banner').innerText();
    assert(bannerTxt.includes('麦琴读经计划') && bannerTxt.includes('马太福音 1章'), `跟读横幅异常: ${bannerTxt}`);

    // 点击章末「完成本段，前往下一处」按钮，验证自动勾选计划并同步写入 tongxing-reading-v1！
    await page.locator('[data-ra="plan-finish-seg-next"]').click();
    await page.waitForSelector('h2:has-text("创世记 · 第 1 章")');

    const syncCheck = await page.evaluate(() => {
      const v1 = JSON.parse(localStorage.getItem('tongxing-reading-v1'));
      const v2 = JSON.parse(localStorage.getItem('tongxing-personal-v2'));
      return {
        v1RecordsCount: v1.records.length,
        todayRecord: v1.records[0],
        planDoneSeg: v2.plans[0].completedTasks['1:2']
      };
    });
    assert(Boolean(syncCheck.planDoneSeg), '计划任务未自动勾选');
    assert.strictEqual(syncCheck.v1RecordsCount, 3, '新完成的今日计划经文未同步合并进 tongxing-reading-v1');
    assert(
      syncCheck.todayRecord.ranges.some((r) => r.bookId === 'MAT' && r.start === 1),
      '马太福音 1 章未写入今日打卡记录'
    );
    console.log('[5/7] ✓ 计划 -> 圣经阅读器 -> 完成本章双向同步「我的记录」校验通过');

    // 测试自定义计划生成器（回溯 4 天前开始，顺便测试落后一键追赶！）
    await page.locator('.bottom-nav-btn[data-nav-tab="plans"]').click();
    await page.locator('.sub-tab-btn[data-act="set-plan-sub"][data-val="custom"]').click();
    await page.fill('#cpTitle', '四福音 30 天共读');
    await page.fill('#cpStart', bjTodayOffset(-4));
    await page.evaluate(() => {
      document.querySelector('#cpStart').dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.locator('[data-cp-scope="gospels"]').click();
    await page.locator('[data-cp-quickdays="30"]').click();
    await page.click('#btnCreateCustomPlan');

    // 断言出现「落后追赶提示」并执行「从今天起顺延重排」
    await page.waitForSelector('.catchup-banner');
    await page.locator('[data-act="open-catchup"]').click();
    await page.locator('[data-cu-mode="shift"]').click();
    const bannerCountAfter = await page.locator('.catchup-banner').count();
    assert.strictEqual(bannerCountAfter, 0, '落后一键追赶顺延后不应再有漏读横幅');

    // 测试同行分享码生成与 #join=TXP1_... 链接解析加入
    await page.locator('[data-act="share-plan-code"]').click();
    const shareCode = await page.locator('.modal-body input.form-input').inputValue();
    assert(shareCode.startsWith('TXP1_'), `分享码格式异常: ${shareCode}`);
    await page.click('[data-modal-close]');

    await page.goto(`${baseUrl}#join=${shareCode}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#btnConfirmJoinSharedPlan');
    await page.click('#btnConfirmJoinSharedPlan');
    const plansCount = await page.evaluate(() => JSON.parse(localStorage.getItem('tongxing-personal-v2')).plans.length);
    assert.strictEqual(plansCount, 3, `期望共 3 份计划，实际 ${plansCount}`);
    console.log('[6/7] ✓ 自定义计划、落后一键追赶（Catch-up）与 TXP1_ 同行共读分享码校验通过');

    await mobileCtx.close();

    // ================= 桌面端视口 (1280 x 800) 布局校验 =================
    const desktopCtx = await browser.newContext({
      viewport: { width: 1280, height: 800 }
    });
    const dPage = await desktopCtx.newPage();
    dPage.on('pageerror', (err) => pageErrors.push(`[desktop pageerror] ${err.message}`));
    dPage.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(`[desktop console.error] ${msg.text()}`);
    });
    dPage.on('response', (resp) => {
      if (resp.status() >= 400) badResponses.push(`[desktop] ${resp.status()} ${resp.url()}`);
    });

    await dPage.goto(baseUrl, { waitUntil: 'networkidle' });
    const sideNavVisible = await dPage.locator('.side-nav').isVisible();
    const bottomNavVisible = await dPage.locator('.bottom-nav').isVisible();
    assert(sideNavVisible && !bottomNavVisible, '桌面端应显示左侧导航栏并隐藏底部导航栏');

    await dPage.locator('.side-nav-btn[data-nav-tab="plans"]').click();
    await dPage.locator('.sub-tab-btn[data-act="set-plan-sub"][data-val="discover"]').click();
    await dPage.screenshot({ path: path.join(ARTIFACT_DIR, 'personal_desktop_discover.png') });
    await desktopCtx.close();

    assert.strictEqual(pageErrors.length, 0, `存在 PageError: ${pageErrors.join('; ')}`);
    assert.strictEqual(consoleErrors.length, 0, `存在 ConsoleError: ${consoleErrors.join('; ')}`);
    assert.strictEqual(badResponses.length, 0, `存在异常 HTTP 请求: ${badResponses.join('; ')}`);
    console.log('[7/7] ✓ 桌面端视口 (1280x800) 校验通过，全程 0 报错、0 404！');
  } finally {
    await browser.close();
    server.close();
  }
})();
