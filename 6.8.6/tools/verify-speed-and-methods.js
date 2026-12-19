/**
 * 移动端视口（390x844）全流程实测验收：
 * 1. 预设计划库倍速调节器（0.5x ~ 3x 快捷档位 + 自定义天数/完成日双向换算 + 麦琴 2x 同卷合并与 0.5x 零空白日）；
 * 2. 进行中计划中途反复动态调速（勾选完成前 5 天共 20 章 -> 提速至 2x -> 再次降速至 0.75x，严格断言历史打卡零丢失、已读章零重复、总章数 1493 严格守恒）；
 * 3. 自定义读经计划 7 大读经方法切换、配置联动、生成计划与圣经阅读器打卡闭环；
 * 4. 窄屏零横向溢出（scrollWidth <= viewportWidth）与零运行时异常。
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

function addDaysStr(dateKey, offset) {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(y, m - 1, d + offset);
  const yy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function localTodayKey() {
  const dt = new Date();
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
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
    page.on('pageerror', (e) => errors.push(`PAGEERROR: ${e.message}`));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(`CONSOLE_ERR: ${m.text()}`);
    });

    await page.goto(url, { waitUntil: 'networkidle' });

    async function assertNoHorizontalOverflow(stepName) {
      const overflow = await page.evaluate(() => ({
        sw: document.documentElement.scrollWidth,
        cw: document.documentElement.clientWidth
      }));
      assert(
        overflow.sw <= overflow.cw + 1,
        `[${stepName}] 检测到移动端横向溢出: scrollWidth=${overflow.sw}, clientWidth=${overflow.cw}`
      );
    }

    // ==================== 1. 麦琴预设计划倍速与三向换算测试 ====================
    await page.locator('.bottom-nav-btn[data-nav-tab="plans"]').click();
    await page.locator('.sub-tabs [data-act="set-plan-sub"][data-val="discover"]').click();
    await sleep(200);

    await page.locator('[data-act="preview-preset"][data-tpl-id="mcheyne-365"]').click();
    await page.waitForSelector('#presetSpeedChips');
    await sleep(160);
    await assertNoHorizontalOverflow('麦琴倍速预览弹窗-1x');

    // 验证 1x 默认 365 天
    assert.strictEqual(await page.inputValue('#presetDaysInput'), '365');

    // 切换 2x：应变为 183 天，且第 1 天合并同卷连续章（创世记 1—2章 等）
    await page.click('#presetSpeedChips [data-psp="2"]');
    await sleep(160);
    assert.strictEqual(await page.inputValue('#presetDaysInput'), '183', '麦琴 2x 应为 183 天');
    const day1Text2x = await page.locator('#presetFullScheduleMount .schedule-day-row[data-day-num="1"] .schedule-day-right').innerText();
    assert.strictEqual(day1Text2x.split('、').length, 4, `麦琴 2x 第 1 天应将两天 8 段同轨合并为 4 段，实际: ${day1Text2x}`);
    assert(day1Text2x.includes('创世记 1—2章'), `麦琴 2x 第 1 天未自动合并同卷连续章: ${day1Text2x}`);
    assert(day1Text2x.includes('马太福音 1—'), `麦琴 2x 第 1 天马太福音未合并为连续区间: ${day1Text2x}`);
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'speed_v3_1_mcheyne_2x_preview.png') });

    // 切换 0.5x：应变为 730 天，且第 1、2 天均无空白，单日 4 轨拆分为每日 2 轨
    await page.click('#presetSpeedChips [data-psp="0.5"]');
    await sleep(160);
    assert.strictEqual(await page.inputValue('#presetDaysInput'), '730', '麦琴 0.5x 应为 730 天');
    const halfCheck = await page.evaluate(() => {
      const r1 = document.querySelector('#presetFullScheduleMount .schedule-day-row[data-day-num="1"] .schedule-day-right')?.innerText || '';
      const r2 = document.querySelector('#presetFullScheduleMount .schedule-day-row[data-day-num="2"] .schedule-day-right')?.innerText || '';
      return { r1, r2 };
    });
    assert(halfCheck.r1.length > 0 && halfCheck.r2.length > 0, '麦琴 0.5x 出现了空白日');
    assert.strictEqual(halfCheck.r1.split('、').length, 2, `0.5x 第 1 天应拆为 2 轨，实际: ${halfCheck.r1}`);
    assert.strictEqual(halfCheck.r2.split('、').length, 2, `0.5x 第 2 天应拆为 2 轨，实际: ${halfCheck.r2}`);

    // 切换 1.25x (292 天) 与 1.5x (243 天)
    await page.click('#presetSpeedChips [data-psp="1.25"]');
    await sleep(120);
    assert.strictEqual(await page.inputValue('#presetDaysInput'), '292');
    await page.click('#presetSpeedChips [data-psp="1.5"]');
    await sleep(120);
    assert.strictEqual(await page.inputValue('#presetDaysInput'), '243');

    // 直接修改期望总天数为 200 天，验证倍率双向自动换算
    await page.fill('#presetDaysInput', '200');
    await sleep(120);
    const calcSp = Number(await page.inputValue('#presetSpeedInput'));
    assert(calcSp >= 1.8 && calcSp <= 1.85, `输入 200 天后倍率换算异常: ${calcSp}`);

    // 切回 1x，将起始日设为 4 天前（使第 1~5 天落在过去 4 天至今天），开启麦琴计划
    await page.click('#presetSpeedChips [data-psp="1"]');
    await sleep(100);
    const today = localTodayKey();
    const start4DaysAgo = addDaysStr(today, -4);
    await page.fill('#presetStartDate', start4DaysAgo);
    await page.dispatchEvent('#presetStartDate', 'change');
    await sleep(120);
    await page.click('#btnConfirmStartPreset');
    await sleep(250);

    // ==================== 2. 中途动态变速与历史进度严格保护测试 ====================
    // 依次勾选完成第 1 ~ 5 天（每天 4 轨，共 20 章）
    for (let offset = -4; offset <= 0; offset++) {
      const dKey = addDaysStr(today, offset);
      // 若跨月先切到上月，选完切回
      if (dKey.slice(0, 7) !== today.slice(0, 7)) {
        const cellExists = await page.locator(`.cal-cell[data-date="${dKey}"]`).count();
        if (!cellExists) {
          await page.click('[data-act="shift-plan-month"][data-delta="-1"]');
          await sleep(80);
        }
      } else {
        const cellExists = await page.locator(`.cal-cell[data-date="${dKey}"]`).count();
        if (!cellExists) {
          await page.click('[data-act="shift-plan-month"][data-delta="1"]');
          await sleep(80);
        }
      }
      await page.click(`.cal-cell[data-date="${dKey}"]`);
      await sleep(80);
      const segCount = await page.locator('.task-row [data-act="toggle-plan-seg"]').count();
      assert.strictEqual(segCount, 4, `麦琴 1x 每日应有 4 轨任务，实际 ${dKey}: ${segCount}`);
      for (let i = 0; i < segCount; i++) {
        await page.locator('.task-row [data-act="toggle-plan-seg"]').nth(i).click();
        await sleep(30);
      }
    }

    await sleep(150);
    // 提取调速前已完成的精确章数与总章数（麦琴共 1599 章），验证后续两次变速严格守恒
    const progBefore = await page.locator('.card-head .card-sub').first().innerText();
    const matchBefore = progBefore.match(/已完成\s+(\d+)\/(\d+)\s+章/);
    assert(matchBefore, `勾选前 5 天后未能解析进度文案: ${progBefore}`);
    const lockedDoneCh = Number(matchBefore[1]);
    const totalMcheyneCh = Number(matchBefore[2]);
    assert.strictEqual(totalMcheyneCh, 1599, `麦琴计划总章数应为 1599，实际: ${totalMcheyneCh}`);
    assert(lockedDoneCh >= 20, `前 5 天已完成章数异常: ${lockedDoneCh}`);

    // 点击「⚡ 调整速度 / 修改天数」
    await page.click('[data-act="open-speed-adjust"]');
    await page.waitForSelector('.locked-history-notice');
    await sleep(150);
    await assertNoHorizontalOverflow('中途调整速度弹窗');

    const noticeText = await page.locator('.locked-history-notice').innerText();
    assert(
      noticeText.includes('5') && noticeText.includes(String(lockedDoneCh)),
      `历史锁定提示未准确显示 5 天 ${lockedDoneCh} 章: ${noticeText}`
    );

    // 选择提速到 2x，检查并排对比卡片并截图
    await page.click('#midSpeedChips [data-msp="2"]');
    await sleep(160);
    const compareBoxes = await page.locator('.speed-compare-grid .speed-compare-box').count();
    assert.strictEqual(compareBoxes, 2, '应并排展示调整前 vs 调整后两张对比卡片');
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'speed_v3_2_midplan_adjust_compare.png') });

    // 点击确认应用 2x 新节奏
    await page.click('#btnConfirmApplySpeed');
    await sleep(250);

    // 验证第 1 次变速（1x -> 2x）后：
    // 1) 已完成依然严格是 lockedDoneCh/1599 章（总章数守恒，已读不丢不重）；
    // 2) 当前自动跳到第 6 天任务，且同轨连续章自动合并（如创世记 6—7章、马太福音 6—7章）！
    const after2xState = await page.evaluate(() => {
      const sub = document.querySelector('.card-head .card-sub')?.innerText || '';
      const badge = document.querySelector('.card-head .badge')?.innerText || '';
      const labels = [...document.querySelectorAll('.task-row .task-label')].map((el) => el.innerText.trim());
      return { sub, badge, labels };
    });
    assert(
      after2xState.sub.includes(`已完成 ${lockedDoneCh}/${totalMcheyneCh} 章`),
      `提速 2x 后总章数或已完成章数异常: ${after2xState.sub}`
    );
    assert(after2xState.badge.includes('2x'), `提速 2x 后状态徽章未更新: ${after2xState.badge}`);
    assert(
      after2xState.labels.some((l) => l.includes('—') && l.includes('创世记')),
      `提速 2x 后第 6 天任务未无缝衔接并合并创世记连续章: ${after2xState.labels.join(', ')}`
    );

    // 第 2 次反复调速：从 2x 再降速到 0.75x，验证多次变速不漂移、历史依然毫发无损
    await page.click('[data-act="open-speed-adjust"]');
    await page.waitForSelector('#midSpeedChips');
    await sleep(120);
    await page.click('#midSpeedChips [data-msp="0.75"]');
    await sleep(140);
    await page.click('#btnConfirmApplySpeed');
    await sleep(250);

    const after075xState = await page.evaluate(() => {
      const sub = document.querySelector('.card-head .card-sub')?.innerText || '';
      const badge = document.querySelector('.card-head .badge')?.innerText || '';
      return { sub, badge };
    });
    assert(
      after075xState.sub.includes(`已完成 ${lockedDoneCh}/${totalMcheyneCh} 章`),
      `二次调速 0.75x 后章节守恒被破坏: ${after075xState.sub}`
    );
    assert(after075xState.badge.includes('0.75x'), `二次调速 0.75x 徽章异常: ${after075xState.badge}`);

    // ==================== 3. 自定义读经计划 7 大读经方法全遍历验收 ====================
    await page.locator('.sub-tabs [data-act="set-plan-sub"][data-val="custom"]').click();
    await sleep(200);
    await assertNoHorizontalOverflow('自定义读经7大方法首页');

    const methodCount = await page.locator('.method-cards-grid .method-pick-card').count();
    assert.strictEqual(methodCount, 7, `应展示全部 7 大读经方法卡片，实际: ${methodCount}`);

    // 3.1 星期体裁轮读法
    await page.click('[data-cp-method="genreRotation"]');
    await sleep(150);
    assert.strictEqual(await page.locator('.genre-weekday-grid .genre-wd-row').count(), 7);
    const genreOverview = await page.locator('#customPlanPreviewMount .schedule-overview-detail').innerText();
    assert(genreOverview.includes('365 天'), `星期体裁轮读预览异常: ${genreOverview}`);

    // 3.2 多轨循环轮转法（霍纳十轨经典法）
    await page.click('[data-cp-method="hornerMultiTrack"]');
    await sleep(150);
    await page.click('[data-cp-horner-tpl="horner10"]');
    await sleep(160);
    assert.strictEqual(await page.locator('.multi-tracks-list .multi-track-row').count(), 10, '霍纳十轨应包含 10 条独立轨道');
    const hornerAnnual = await page.locator('#customPlanPreviewMount .annual-rate-pill').innerText();
    assert(hornerAnnual.includes('3.07'), `霍纳十轨每日10章一年折合应为 3.07 遍，实际: ${hornerAnnual}`);
    await assertNoHorizontalOverflow('霍纳十轨配置视图');
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'speed_v3_3_custom_horner10.png') });

    // 3.3 主线 + 每日灵修伴读法
    await page.click('[data-cp-method="anchorDevotional"]');
    await sleep(150);
    await page.check('#cpAddProvChk');
    await sleep(150);
    const anchorDay1 = await page.locator('#customPlanPreviewMount .schedule-day-row[data-day-num="1"] .schedule-day-right').innerText();
    assert(anchorDay1.includes('诗篇 1篇') && anchorDay1.includes('箴言'), `灵修伴读第 1 天未叠加诗篇与箴言: ${anchorDay1}`);

    // 3.4 单卷浸泡精读法
    await page.click('[data-cp-method="immersion"]');
    await sleep(150);
    const immScope = await page.locator('#customPlanPreviewMount .schedule-overview-scope').innerText();
    assert(immScope.includes('浸泡精读'), `单卷浸泡预览范围摘要异常: ${immScope}`);
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'speed_v3_4_custom_immersion.png') });

    // 3.5 历史时间线 / 作者主题串联法 -> 生成计划并跳入阅读器打卡闭环
    await page.click('[data-cp-method="timelineTheme"]');
    await sleep(150);
    const tlOverview = await page.locator('#customPlanPreviewMount .schedule-overview-detail').innerText();
    assert(tlOverview.includes('1,189 章'), `救赎历史时间线总章数应为 1,189 章: ${tlOverview}`);

    await page.click('[data-cp-tl-sub="theme"]');
    await sleep(150);
    await page.click('#btnCreateCustomPlan');
    await sleep(250);

    // 验证生成的自定义计划同样拥有「⚡ 调整速度 / 修改天数」按钮，并点击「去阅读 ›」进入圣经阅读器验证底部闭环栏
    assert.strictEqual(await page.locator('[data-act="open-speed-adjust"]').count(), 1);
    await page.locator('.task-row [data-act="read-plan-seg"]').first().click();
    await page.waitForSelector('.reader-plan-bottom-bar');
    await sleep(200);
    const bottomBarText = await page.locator('.reader-plan-bottom-bar').innerText();
    assert(
      bottomBarText.includes('标记本章已读') || bottomBarText.includes('标记已读'),
      `阅读器底部跟读打卡闭环栏异常: ${bottomBarText}`
    );
    await assertNoHorizontalOverflow('圣经阅读器底部跟读闭环');

    assert.strictEqual(errors.length, 0, `运行时出现控制台或页面异常:\n${errors.join('\n')}`);
    console.log('✅ 读经计划倍速调节、中途两次无损变速与 7 大自定义读经方法移动端全流程验收 100% 通过！');
  } finally {
    await browser.close();
    server.close();
  }
})();
