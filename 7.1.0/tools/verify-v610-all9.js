/**
 * 手机端（390x844）+ 平板竖屏（768x1024）+ 平板横屏（1024x768）全 9 项优化与修复实测验收脚本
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

function localTodayKey(offsetDays = 0) {
  const dt = new Date();
  dt.setDate(dt.getDate() + offsetDays);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function attachClipboardHook(page) {
  await page.addInitScript(() => {
    window.__copiedHistory = [];
    const origClip = navigator.clipboard;
    const mockClipboard = {
      writeText: async (text) => {
        window.__copiedHistory.push(String(text));
        if (origClip && typeof origClip.writeText === 'function') {
          try { await origClip.writeText(text); } catch {}
        }
      }
    };
    try {
      Object.defineProperty(navigator, 'clipboard', {
        value: mockClipboard,
        configurable: true
      });
    } catch {
      if (navigator.clipboard) {
        navigator.clipboard.writeText = mockClipboard.writeText;
      }
    }
  });
}

(async () => {
  const { server, port } = await startServer();
  const url = `http://127.0.0.1:${port}/personal.html`;

  const browser = await chromium.launch({
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true
  });
  const errors = [];

  try {
    // ==================== 一、手机端（390x844）全项功能测试 ====================
    const mCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true
    });
    const page = await mCtx.newPage();
    await attachClipboardHook(page);
    page.on('pageerror', (e) => errors.push(`MOBILE PAGEERROR: ${e.message}`));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(`MOBILE CONSOLE_ERR: ${m.text()}`);
    });

    await page.goto(url, { waitUntil: 'networkidle' });
    await sleep(300);

    async function assertNoOverflow(label) {
      const { sw, cw } = await page.evaluate(() => ({
        sw: document.documentElement.scrollWidth,
        cw: document.documentElement.clientWidth
      }));
      assert(sw <= cw + 1, `[${label}] 出现横向溢出: scrollWidth=${sw}, clientWidth=${cw}`);
    }

    await assertNoOverflow('手机首页');

    // ---------- 1. 自由阅读：章末非悬浮打卡按钮（严禁 fixed/sticky） ----------
    await page.locator('[data-act="continue-reading"]').click();
    await page.waitForSelector('#readerPaneCur .verses-container .verse-item');
    await sleep(250);

    const endCheckinMetrics = await page.evaluate(() => {
      const floatingPlanBar = document.querySelector('#readerPlanBarMount, .reader-plan-bottom-bar');
      const sec = document.querySelector('#readerPaneCur .chapter-end-checkin');
      const verses = document.querySelector('#readerPaneCur .verses-container');
      const style = sec ? getComputedStyle(sec) : null;
      const secRect = sec ? sec.getBoundingClientRect() : null;
      const versesRect = verses ? verses.getBoundingClientRect() : null;
      return {
        hasFloatingPlanBar: Boolean(floatingPlanBar),
        exists: Boolean(sec),
        position: style ? style.position : '',
        secTop: secRect ? secRect.top : 0,
        versesBottom: versesRect ? versesRect.bottom : 0,
        viewportH: window.innerHeight
      };
    });

    assert.strictEqual(endCheckinMetrics.hasFloatingPlanBar, false, '仍残留旧悬浮打卡底栏！');
    assert.strictEqual(endCheckinMetrics.exists, true, '自由阅读模式下章节底部未渲染打卡区域！');
    assert.strictEqual(endCheckinMetrics.position, 'static', `打卡区禁止使用 fixed/sticky，实际为: ${endCheckinMetrics.position}`);
    assert(
      endCheckinMetrics.secTop >= endCheckinMetrics.versesBottom - 2,
      `打卡区未位于最后一节经文正下方: secTop=${endCheckinMetrics.secTop}, versesBottom=${endCheckinMetrics.versesBottom}`
    );
    assert(
      endCheckinMetrics.secTop > endCheckinMetrics.viewportH - 10,
      `创世记第1章未滚动到底部就不应看到打卡按钮: secTop=${endCheckinMetrics.secTop}, viewportH=${endCheckinMetrics.viewportH}`
    );

    // 滚动到章末并打卡
    await page.evaluate(() => {
      const pane = document.querySelector('#readerPaneCur');
      pane.scrollTop = pane.scrollHeight;
    });
    await sleep(200);
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'v610_1_mobile_reader_bottom_checkin.png') });

    const checkinBtn = page.locator('#readerPaneCur [data-ra="toggle-chapter-read"]');
    assert((await checkinBtn.textContent()).includes('已阅读本章'), '未打卡前按钮应显示「已阅读本章」');
    await checkinBtn.click();
    await sleep(200);
    assert((await checkinBtn.textContent()).includes('本章已读 ✓'), '打卡后按钮应切为「本章已读 ✓」');

    // 验证不会误弹出阅读器浮层菜单
    const controlsOpenAfterCheckin = await page.evaluate(() => document.body.classList.contains('bible-controls-open'));
    assert.strictEqual(controlsOpenAfterCheckin, false, '点击章末打卡按钮不应误弹出阅读器浮层菜单');

    // 再次点击取消误点
    await checkinBtn.click();
    await sleep(200);
    assert((await checkinBtn.textContent()).includes('已阅读本章'), '再次点击应取消误点恢复「已阅读本章」');

    // 再次打卡，并验证下一章按钮存在
    await checkinBtn.click();
    await sleep(180);
    const nextBtnVisible = await page.locator('#readerPaneCur .cec-next-btn').isVisible();
    assert.strictEqual(nextBtnVisible, true, '章末打卡旁应保留「下一章」跳转按钮');
    console.log('✓ [1] 手机端自由阅读章末非悬浮打卡与取消误点验证通过');

    // ---------- 2. 行距与字间距完全拆分并独立持久化 ----------
    // 滚回顶部轻点正文唤起设置浮层
    await page.evaluate(() => {
      const pane = document.querySelector('#readerPaneCur');
      pane.scrollTop = 0;
    });
    await sleep(120);
    await page.locator('#readerPaneCur .verse-item').first().click();
    await page.waitForSelector('#readerLineHeightRange');
    await page.waitForSelector('#readerLetterSpacingRange');
    await sleep(150);

    // 独立拖动行距到 2.2，字间距到 2.5
    await page.evaluate(() => {
      const lh = document.getElementById('readerLineHeightRange');
      lh.value = '2.2';
      lh.dispatchEvent(new Event('input', { bubbles: true }));
      lh.dispatchEvent(new Event('change', { bubbles: true }));

      const ls = document.getElementById('readerLetterSpacingRange');
      ls.value = '2.5';
      ls.dispatchEvent(new Event('input', { bubbles: true }));
      ls.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await sleep(180);

    const spacingCheck1 = await page.evaluate(() => {
      const vc = document.querySelector('#readerPaneCur .verses-container');
      const v2 = JSON.parse(localStorage.getItem('tongxing-personal-v2') || '{}');
      return {
        domLh: vc.style.lineHeight,
        domLs: vc.style.letterSpacing,
        storedLh: v2.readerPrefs?.lineHeight,
        storedLs: v2.readerPrefs?.letterSpacing
      };
    });
    assert.strictEqual(spacingCheck1.domLh, '2.2', `行距实时 DOM 不匹配: ${spacingCheck1.domLh}`);
    assert.strictEqual(spacingCheck1.domLs, '2.5px', `字间距实时 DOM 不匹配: ${spacingCheck1.domLs}`);
    assert.strictEqual(spacingCheck1.storedLh, 2.2, `行距未持久化: ${spacingCheck1.storedLh}`);
    assert.strictEqual(spacingCheck1.storedLs, 2.5, `字间距未持久化: ${spacingCheck1.storedLs}`);

    // 再单独改行距至 1.6，断言字间距纹丝不动保持 2.5px
    await page.evaluate(() => {
      const lh = document.getElementById('readerLineHeightRange');
      lh.value = '1.6';
      lh.dispatchEvent(new Event('input', { bubbles: true }));
      lh.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await sleep(150);
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'v610_2_mobile_reader_spacing_split.png') });

    // 刷新页面后重进阅读页，校验各自准确恢复
    await page.reload({ waitUntil: 'networkidle' });
    await sleep(200);
    await page.locator('[data-act="continue-reading"]').click();
    await page.waitForSelector('#readerPaneCur .verses-container .verse-item');
    await sleep(180);

    const spacingAfterReload = await page.evaluate(() => {
      const vc = document.querySelector('#readerPaneCur .verses-container');
      return { domLh: vc.style.lineHeight, domLs: vc.style.letterSpacing };
    });
    assert.strictEqual(spacingAfterReload.domLh, '1.6', `刷新后行距未恢复: ${spacingAfterReload.domLh}`);
    assert.strictEqual(spacingAfterReload.domLs, '2.5px', `刷新后字间距未恢复: ${spacingAfterReload.domLs}`);
    console.log('✓ [2] 行距与字间距完全独立拆分、互不干扰且刷新持久化恢复通过');

    // 退出阅读返回首页
    await page.locator('#readerPaneCur .verse-item').first().click();
    await page.waitForSelector('#readerFloatTop [data-ra="exit-reader"]');
    await page.locator('#readerFloatTop [data-ra="exit-reader"]').click();
    await sleep(200);

    // 清除刚刚自由打卡记录，为后面纯净测试手动登记与计划同步做准备
    await page.evaluate(() => {
      localStorage.removeItem('tongxing-reading-v1');
    });
    await page.reload({ waitUntil: 'networkidle' });
    await sleep(200);

    // ---------- 4 & 5. 多计划开启与上下垂直排列 + 完整预览无截断 ----------
    await page.locator('.bottom-nav-btn[data-nav-tab="plans"]').click();
    await page.locator('.sub-tab-btn[data-act="set-plan-sub"][data-val="discover"]').click();
    await sleep(180);

    // 开启计划 1：麦琴读经 2x
    await page.locator('[data-act="preview-preset"][data-tpl-id="mcheyne-365"]').click();
    await page.waitForSelector('#presetSpeedChips');
    await page.locator('#presetSpeedChips [data-psp="2"]').click();
    await sleep(220);

    // 验证预览弹窗内单日多书卷（麦琴 2x 每天 8 卷左右）完整换行无省略截断 + 末页可完整浏览到最后一天
    const previewChecks = await page.evaluate(() => {
      const row = document.querySelector('#presetFullScheduleMount .schedule-day-row');
      const right = row?.querySelector('.schedule-day-right');
      const links = row ? [...row.querySelectorAll('.schedule-range-link')].map((el) => el.textContent.trim()) : [];
      const rs = right ? getComputedStyle(right) : null;
      return {
        linksCount: links.length,
        whiteSpace: rs?.whiteSpace,
        textOverflow: rs?.textOverflow,
        rowHeight: row ? row.getBoundingClientRect().height : 0
      };
    });
    assert(previewChecks.linksCount >= 4, `麦琴2x 单日应展示多卷章节，实际: ${previewChecks.linksCount}`);
    assert.notStrictEqual(previewChecks.whiteSpace, 'nowrap', '预览日程单日章节禁止 nowrap 截断');
    assert.notStrictEqual(previewChecks.textOverflow, 'ellipsis', '预览日程单日章节禁止 ellipsis 截断');

    // 点击分页「末页」确认能看到计划最后一天（约第 183 天）
    await page.locator('#presetFullScheduleMount [data-sv-page]').last().click();
    await sleep(150);
    const lastDayInfo = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('#presetFullScheduleMount .schedule-day-row')];
      const last = rows[rows.length - 1];
      return {
        lastDayNum: Number(last?.dataset.dayNum || 0),
        pagerText: document.querySelector('#presetFullScheduleMount .schedule-pager-info')?.textContent || ''
      };
    });
    assert(lastDayInfo.lastDayNum >= 180, `预览日程未能翻到计划末日，实际末日: ${lastDayInfo.lastDayNum}`);
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'v610_3_mobile_plan_preview_full.png') });

    await page.locator('#btnConfirmStartPreset').click();
    await sleep(220);

    // 开启计划 2：新约 90 天（1x）
    await page.locator('.sub-tab-btn[data-act="set-plan-sub"][data-val="discover"]').click();
    await sleep(150);
    await page.locator('[data-act="preview-preset"][data-tpl-id="nt-90"]').click();
    await page.waitForSelector('#btnConfirmStartPreset');
    await sleep(150);
    await page.locator('#btnConfirmStartPreset').click();
    await sleep(220);

    // 验证「计划 → 我的计划」中两张计划卡片上下垂直完整排列，互不覆盖
    const myPlansLayout = await page.evaluate(() => {
      const cards = [...document.querySelectorAll('#myPlansVerticalStack .plan-vertical-card')];
      const rects = cards.map((c) => {
        const r = c.getBoundingClientRect();
        return { id: c.dataset.planCard, top: r.top, bottom: r.bottom, height: r.height };
      });
      const hasOldWechat = Boolean(document.querySelector('[data-act="copy-plan-checkin"]'));
      const hasOldImg = Boolean(document.querySelector('[data-act="card-plan-checkin"]'));
      const genBtns = document.querySelectorAll('[data-act="generate-plan-checkin"]').length;
      return { count: cards.length, rects, hasOldWechat, hasOldImg, genBtns };
    });
    assert.strictEqual(myPlansLayout.count, 2, `我的计划应同时展示 2 个计划，实际: ${myPlansLayout.count}`);
    assert(
      myPlansLayout.rects[1].top >= myPlansLayout.rects[0].bottom - 1,
      `多个计划应上下垂直排列: card0.bottom=${myPlansLayout.rects[0].bottom}, card1.top=${myPlansLayout.rects[1].top}`
    );
    assert.strictEqual(myPlansLayout.hasOldWechat, false, '计划栏应删除旧的「复制微信接龙打卡文案」按钮');
    assert.strictEqual(myPlansLayout.hasOldImg, false, '计划栏应删除旧的「生成今日读经打卡图」按钮');
    assert.strictEqual(myPlansLayout.genBtns, 2, '每个计划卡片下方应统一替换为「生成读经打卡」按钮');
    await assertNoOverflow('手机多计划页');
    console.log('✓ [4&5&8] 多计划上下垂直排列、预览完整无截断分页浏览、删除旧接龙/图按钮替换为生成读经打卡验证通过');

    // ---------- 6. 修复「调整计划不生效」 & 新增「直接跳到第 10 天并实时更新今日计划」 ----------
    // 选取新约 90 天计划卡片（第一张，最新添加的排最前）
    const ntPlanId = myPlansLayout.rects[0].id;
    const beforeAdjustTasks = await page.evaluate((pid) => {
      const card = document.querySelector(`[data-plan-card="${pid}"]`);
      return [...card.querySelectorAll('.task-label')].map((el) => el.textContent.trim()).join('|');
    }, ntPlanId);

    // 点击「⚡ 调整计划 / 跳天」，把倍速改为 2x 并确认保存
    await page.locator(`[data-plan-card="${ntPlanId}"] [data-act="open-speed-adjust"]`).click();
    await page.waitForSelector('#midSpeedChips');
    await page.locator('#midSpeedChips [data-msp="2"]').click();
    await sleep(180);
    await page.locator('#btnConfirmApplySpeed').click();
    await sleep(220);

    const afterAdjustTasks = await page.evaluate((pid) => {
      const card = document.querySelector(`[data-plan-card="${pid}"]`);
      return [...card.querySelectorAll('.task-label')].map((el) => el.textContent.trim()).join('|');
    }, ntPlanId);
    assert.notStrictEqual(
      afterAdjustTasks,
      beforeAdjustTasks,
      `调整倍速后今日每日章节未实际重算变化！调整前=${beforeAdjustTasks}, 调整后=${afterAdjustTasks}`
    );

    // 接着执行「直接跳到第 10 天读经」，读取第 10 天原定章节，验证跳转后今日计划立刻显示第 10 天章节且第 11 天映射到明天
    const expectedDay10 = await page.evaluate((pid) => {
      const v2 = JSON.parse(localStorage.getItem('tongxing-personal-v2') || '{}');
      const p = v2.plans.find((x) => x.id === pid);
      const d10 = p.schedule[9];
      return { dayNumber: d10.dayNumber, ranges: d10.ranges };
    }, ntPlanId);

    await page.locator(`[data-plan-card="${ntPlanId}"] [data-act="open-speed-adjust"]`).click();
    await page.waitForSelector('#jumpTargetDayInp');
    await page.locator('#jumpTargetDayInp').fill('10');
    await sleep(120);
    await page.locator('#btnJumpToDayNow').click();
    await sleep(220);

    const afterJumpCheck = await page.evaluate(
      ({ pid, todayStr, tomorrowStr }) => {
        const v2 = JSON.parse(localStorage.getItem('tongxing-personal-v2') || '{}');
        const p = v2.plans.find((x) => x.id === pid);
        const card = document.querySelector(`[data-plan-card="${pid}"]`);
        return {
          d10Date: p.schedule[9]?.date,
          d11Date: p.schedule[10]?.date,
          d10Ranges: p.schedule[9]?.ranges,
          cardText: card?.textContent || '',
          todayStr,
          tomorrowStr
        };
      },
      { pid: ntPlanId, todayStr: localTodayKey(0), tomorrowStr: localTodayKey(1) }
    );
    assert.strictEqual(afterJumpCheck.d10Date, localTodayKey(0), `跳到第10天后第10天日期应映射为今天，实际: ${afterJumpCheck.d10Date}`);
    assert.strictEqual(afterJumpCheck.d11Date, localTodayKey(1), `第11天应顺延为明天，实际: ${afterJumpCheck.d11Date}`);
    assert(afterJumpCheck.cardText.includes('第 10 /'), `计划卡片应立刻切换显示第 10 天任务！`);
    assert.deepStrictEqual(afterJumpCheck.d10Ranges, expectedDay10.ranges, '第10天章节内容不应丢失');
    console.log(`✓ [6] 调整计划重新计算每日章节 (${beforeAdjustTasks} -> ${afterAdjustTasks}) & 跳到第 10 天实时刷新今日计划通过`);

    // 也验证从计划点击「去阅读 ›」进入阅读页，章末打卡生效并同步勾选计划
    await page.locator(`[data-plan-card="${ntPlanId}"] [data-act="read-plan-seg"]`).first().click();
    await page.waitForSelector('#readerPaneCur .verses-container .verse-item');
    await sleep(200);
    const planReaderPos = await page.evaluate(() => {
      const sec = document.querySelector('#readerPaneCur .chapter-end-checkin');
      return { exists: Boolean(sec), pos: sec ? getComputedStyle(sec).position : '' };
    });
    assert.strictEqual(planReaderPos.exists, true, '从计划进入阅读页，章末打卡区必须存在');
    assert.strictEqual(planReaderPos.pos, 'static', '计划阅读模式章末打卡区也严禁 fixed/sticky');
    await page.locator('#readerPaneCur .verse-item').first().click();
    await page.waitForSelector('#readerFloatTop [data-ra="exit-reader"]');
    await page.locator('#readerFloatTop [data-ra="exit-reader"]').click();
    await sleep(180);

    // ---------- 9 & 7 & 8. 五列网格手动登记 + 首页一键复制与计划栏生成读经打卡完全一致 ----------
    await page.locator('.bottom-nav-btn[data-nav-tab="today"]').click();
    await sleep(200);

    // 验证首页也垂直展示 2 个进行中计划
    const homePlansLayout = await page.evaluate(() => {
      const cards = [...document.querySelectorAll('#todayPlansStack .plan-today-card')];
      const rects = cards.map((c) => {
        const r = c.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom };
      });
      return { count: cards.length, rects };
    });
    assert.strictEqual(homePlansLayout.count, 2, `首页应垂直展示 2 个进行中计划，实际: ${homePlansLayout.count}`);
    assert(homePlansLayout.rects[1].top >= homePlansLayout.rects[0].bottom - 1, '首页多计划应上下垂直排列');

    // 打开「手动登记记录」弹窗，校验 5 列书卷网格（旧约+新约）和 5 列章节网格多选
    await page.locator('#todayCheckinCard [data-act="open-record-modal"]').click();
    await page.waitForSelector('#manualGridMount .picker-books-grid');
    await sleep(160);

    const gridCheck = await page.evaluate(() => {
      const otSec = document.querySelector('[data-manual-sec="旧约"]');
      const ntSec = document.querySelector('[data-manual-sec="新约"]');
      const grid = document.querySelector('#manualGridMount .picker-books-grid');
      const cols = getComputedStyle(grid).gridTemplateColumns.trim().split(/\s+/).length;
      return {
        hasOt: Boolean(otSec),
        hasNt: Boolean(ntSec),
        otAboveNt: otSec && ntSec ? otSec.getBoundingClientRect().bottom <= ntSec.getBoundingClientRect().top + 4 : false,
        cols
      };
    });
    assert.strictEqual(gridCheck.hasOt, true, '手动登记应展示旧约网格');
    assert.strictEqual(gridCheck.hasNt, true, '手动登记应展示新约网格');
    assert.strictEqual(gridCheck.otAboveNt, true, '旧约与新约应上下衔接排列');
    assert.strictEqual(gridCheck.cols, 5, `手动登记书卷网格应为每行 5 卷，实际: ${gridCheck.cols}`);
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'v610_4_mobile_manual_picker_5col.png') });

    // 点击「创世记」自动切到「章」5列网格，勾选 1~6 章
    await page.locator('[data-mra="select-book"][data-book="GEN"]').click();
    await page.waitForSelector('#manualGridMount .picker-chapters-grid');
    const chCols = await page.evaluate(() => {
      const g = document.querySelector('#manualGridMount .picker-chapters-grid');
      return getComputedStyle(g).gridTemplateColumns.trim().split(/\s+/).length;
    });
    assert.strictEqual(chCols, 5, `手动登记章节网格应为每行 5 章，实际: ${chCols}`);

    for (let c = 1; c <= 6; c++) {
      await page.locator(`[data-mra="toggle-ch"][data-book="GEN"][data-ch="${c}"]`).click();
    }
    // 切回「卷」选择马太福音第 7 章
    await page.locator('#manualTopTabs [data-val="books"]').click();
    await page.locator('[data-mra="select-book"][data-book="MAT"]').click();
    await page.locator('[data-mra="toggle-ch"][data-book="MAT"][data-ch="7"]').click();
    await sleep(120);

    await page.locator('#btnSaveDayRec').click();
    await sleep(220);

    // 点击首页「今日打卡」正下方「一键复制」
    await page.locator('#btnCopyTodayPlain').click();
    await sleep(160);
    const copiedHome = await page.evaluate(() => window.__copiedHistory[window.__copiedHistory.length - 1] || '');
    const toastHome = await page.locator('#appToast').textContent();
    assert.strictEqual(
      copiedHome,
      '创世记 1-6章\n马太福音 7章',
      `首页一键复制格式不符合规范！实际输出:\n${copiedHome}`
    );
    assert(toastHome.includes('已复制今日读经章节'), `Toast 提示不匹配: ${toastHome}`);
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'v610_5_mobile_home_today_checkin_multiplan.png') });

    // 切到「计划」栏，点击「生成读经打卡」，断言输出与首页 100% 逐字符一致
    await page.locator('.bottom-nav-btn[data-nav-tab="plans"]').click();
    await sleep(180);
    await page.locator('[data-act="generate-plan-checkin"]').first().click();
    await sleep(160);
    const copiedPlan = await page.evaluate(() => window.__copiedHistory[window.__copiedHistory.length - 1] || '');
    assert.strictEqual(
      copiedPlan,
      copiedHome,
      `计划栏「生成读经打卡」与首页「一键复制」格式不一致！\n首页:\n${copiedHome}\n计划:\n${copiedPlan}`
    );
    console.log(`✓ [7&8&9] 5 列网格手动登记 + 首页一键复制与计划栏生成读经打卡完全一致：\n${copiedHome}`);

    // 准备持久数据快照，带入平板视口验收
    const savedV1 = await page.evaluate(() => localStorage.getItem('tongxing-reading-v1'));
    const savedV2 = await page.evaluate(() => localStorage.getItem('tongxing-personal-v2'));

    // ==================== 二、平板竖屏（768x1024）与平板横屏（1024x768）全屏适配实测 ====================
    for (const vp of [
      { name: '平板竖屏768', width: 768, height: 1024, shotPrefix: 'v610_6_tablet768' },
      { name: '平板横屏1024', width: 1024, height: 768, shotPrefix: 'v610_7_tablet1024' }
    ]) {
      const tCtx = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        deviceScaleFactor: 2
      });
      const tPage = await tCtx.newPage();
      tPage.on('pageerror', (e) => errors.push(`${vp.name} PAGEERROR: ${e.message}`));
      tPage.on('console', (m) => {
        if (m.type() === 'error') errors.push(`${vp.name} CONSOLE_ERR: ${m.text()}`);
      });

      await tPage.addInitScript(
        ({ v1, v2 }) => {
          if (v1) localStorage.setItem('tongxing-reading-v1', v1);
          if (v2) localStorage.setItem('tongxing-personal-v2', v2);
        },
        { v1: savedV1, v2: savedV2 }
      );

      await tPage.goto(url, { waitUntil: 'networkidle' });
      await sleep(250);

      // 首页与多计划卡片宽度检测（解除手机窄条居中锁定）
      const homeW = await tPage.evaluate(() => {
        const stage = document.getElementById('mainStage');
        const card = document.querySelector('#todayCheckinCard');
        const sw = document.documentElement.scrollWidth;
        const cw = document.documentElement.clientWidth;
        return {
          cw,
          sw,
          stageW: stage ? stage.getBoundingClientRect().width : 0,
          cardW: card ? card.getBoundingClientRect().width : 0
        };
      });
      assert(homeW.sw <= homeW.cw + 1, `[${vp.name}-首页] 出现横向溢出: ${homeW.sw} > ${homeW.cw}`);
      // 在 1024px 下左侧有 236px 固定侧边栏，主舞台仍应占满剩余宽度的绝大部分；在 768px 下无侧边栏应接近全屏宽
      const expectedMinCardW = vp.width >= 960 ? (vp.width - 236) * 0.85 : vp.width * 0.86;
      assert(
        homeW.cardW >= expectedMinCardW,
        `[${vp.name}-首页] 内容卡片未舒展铺满平板宽度: cardW=${homeW.cardW}, expected>=${expectedMinCardW}`
      );
      await tPage.screenshot({ path: path.join(ARTIFACT_DIR, `${vp.shotPrefix}_home.png`) });

      // 进入圣经阅读页，验证经文正文横向铺满全屏（保留舒适页边距，无中间窄条）
      await tPage.locator('[data-act="continue-reading"]').click();
      await tPage.waitForSelector('#readerPaneCur .verses-container .verse-item');
      await sleep(220);

      const readerW = await tPage.evaluate(() => {
        const inner = document.querySelector('#readerPaneCur .reader-pane-inner');
        const verses = document.querySelector('#readerPaneCur .verses-container');
        const ir = inner.getBoundingClientRect();
        const vr = verses.getBoundingClientRect();
        return {
          vw: window.innerWidth,
          innerW: ir.width,
          versesW: vr.width,
          ratio: vr.width / window.innerWidth,
          sw: document.documentElement.scrollWidth
        };
      });
      assert(readerW.sw <= readerW.vw + 1, `[${vp.name}-阅读页] 出现横向溢出`);
      assert(
        readerW.ratio >= 0.84,
        `[${vp.name}-阅读页] 经文宽度占比过窄（疑似仍被手机 max-width 居中限制）: versesW=${readerW.versesW}, vw=${readerW.vw}, ratio=${readerW.ratio.toFixed(2)}`
      );
      await tPage.screenshot({ path: path.join(ARTIFACT_DIR, `${vp.shotPrefix}_reader.png`) });
      console.log(
        `✓ [3] ${vp.name} 适配验证通过：首页卡片宽 ${Math.round(homeW.cardW)}px，阅读正文宽 ${Math.round(readerW.versesW)}/${readerW.vw}px (${(readerW.ratio * 100).toFixed(1)}%)`
      );

      await tCtx.close();
    }

    assert.strictEqual(errors.length, 0, `运行期间出现控制台/页面异常:\n${errors.join('\n')}`);
    console.log('\n🎉 手机端 + 平板竖屏 + 平板横屏全部 9 项优化与修复自动化断言 100% 通过，零报错！');
  } finally {
    await browser.close();
    server.close();
  }
})().catch((err) => {
  console.error('❌ 验收测试失败:', err);
  process.exit(1);
});
