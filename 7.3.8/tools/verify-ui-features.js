/**
 * 验证「默认昨天 + 成员改名/合并/移除 + 坚持读经天数与排序切换」全流程回归测试。
 */
const assert = require('assert');
const { chromium } = require('playwright-core');

(async () => {
  const browser = await chromium.launch({
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true
  });
  const page = await browser.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));

  try {
    await page.goto('http://localhost:8788', { waitUntil: 'load' });

    async function addMember(name) {
      await page.evaluate((n) => {
        document.querySelector('#newName').value = n;
        document.querySelector('#memberForm').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      }, name);
    }

    await addMember('浩然');
    await addMember('子琪');
    await addMember('静妹');
    await addMember('幽灵');

    // 浩然：读 1 天 150 章（诗篇全卷）
    await page.locator('button[data-a="edit"]').nth(0).click();
    await page.fill('#editRead', '诗篇');
    await page.click('button[data-a="saveEdit"]');

    // 子琪：连续坚持 3 天，每天 1 章（合计 3 天 3 章）
    for (let d = 0; d < 3; d++) {
      if (d > 0) await page.click('button[data-a="prevDay"]');
      await page.locator('button[data-a="edit"]').nth(1).click();
      await page.fill('#editRead', '太' + (d + 1));
      await page.click('button[data-a="saveEdit"]');
    }

    // 静妹登记 诗51-53，静姝登记 诗53-54 -> 将静妹改名为「静姝」测试自动合并去重（合并为 诗51-54 共 4 章！）
    await page.locator('button[data-a="edit"]').nth(2).click();
    await page.fill('#editRead', '诗51-53');
    await page.click('button[data-a="saveEdit"]');

    await addMember('静姝');
    await page.locator('button[data-a="edit"]').nth(4).click();
    await page.fill('#editRead', '诗53-54');
    await page.click('button[data-a="saveEdit"]');

    await page.locator('button[data-a="edit"]').nth(2).click();
    await page.fill('#editMemberName', '静姝');
    page.once('dialog', (d) => d.accept());
    await page.click('button[data-a="renameMember"]');

    // 移除「幽灵」成员
    await page.locator('button[data-a="edit"]').nth(2).click();
    page.once('dialog', (d) => d.accept());
    await page.click('button[data-a="removeMember"]');

    // 刷新页面验证 localStorage 数据完整性校验通过（无损坏警告）
    await page.reload({ waitUntil: 'load' });
    const notice = await page.evaluate(() => document.querySelector('#notice').textContent);
    assert.strictEqual(notice, '', '刷新后不应出现数据校验错误');

    // 切到榜单 -> 月榜，验证「按章数」与「按坚持天数」两种排序
    await page.click('button[data-tab="rank"]');
    await page.click('button[data-a="rankPeriod"][data-period="month"]');

    const byQty = await page.evaluate(() =>
      [...document.querySelectorAll('.rankitem .leader')].map((el) => el.innerText.replace(/\s+/g, ' ').trim())
    );
    await page.click('button[data-a="rankSort"][data-sort="days"]');
    const byDays = await page.evaluate(() =>
      [...document.querySelectorAll('.rankitem .leader')].map((el) => el.innerText.replace(/\s+/g, ' ').trim())
    );

    console.log('按章数排序:', byQty);
    console.log('按坚持天数排序:', byDays);

    assert.strictEqual(errs.length, 0, '不应有任何运行时错误');
    assert(byQty[0].includes('浩然') && byQty[0].includes('坚持 1 天') && byQty[0].includes('150 章'), '按章数排第 1 应为浩然');
    assert(byDays[0].includes('子琪') && byDays[0].includes('坚持 3 天') && byDays[0].includes('3 天 · 3 章'), '按坚持天数排第 1 应为子琪');
    assert(byDays.some((s) => s.includes('静姝') && s.includes('4 章')), '静妹与静姝的章节应无损去重合并为 4 章');
    assert(!byDays.some((s) => s.includes('静妹')) && !byDays.some((s) => s.includes('幽灵')), '被合并与被移除的成员不应残留');

    console.log('全部 UI 新特性验证 100% 通过！');
  } finally {
    await browser.close();
  }
})();
