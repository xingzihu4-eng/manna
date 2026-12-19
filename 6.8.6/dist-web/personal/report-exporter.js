/**
 * Manna 多周期读经报告生成与四格式预览/统一转发引擎 (v6.5.4)
 * - 支持周期：周报 (week) / 月报 (month) / 年报 (year) / 自定义区间 (custom)
 * - 隐私可控：默想心得 & 经文笔记默认不导出，勾选后才附带
 * - 四种纯离线格式均先「预览」，再通过统一「转发 / 分享」发出：
 *   1. 高清图片 (PNG 长图海报，Canvas 绘制)
 *   2. PDF 报告 (纯前端直接生成标准多页 A4 .pdf 二进制文件，彻底取消打印对话框)
 *   3. HTML 网页版 (自包含单文件 + 内联 SVG 图表)
 *   4. Excel (.xlsx 多工作表：周期概览 + 每日打卡明细 + 可选经文笔记)
 */
import { BOOKS, BOOK_MAP, TOTAL_CHAPTERS, todayKey, addDays, diffDays, formatRange, countRangeChapters } from './books-meta.js?v=686';
import { computePeriodProgressStats, countDayRecordChapters } from './storage.js?v=686';
import { writeXlsxWorkbook } from './vendor/mini-xlsx.js?v=686';

const WEEKDAY_CN = ['日', '一', '二', '三', '四', '五', '六'];

function escHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getReflectionStr(v2, dateStr) {
  const entry = v2 && v2.reflections ? v2.reflections[dateStr] : null;
  if (!entry) return '';
  if (typeof entry === 'string') return entry.trim();
  return String(entry.text || '').trim();
}

function getWeekdayLabel(dateStr) {
  const d = new Date(dateStr + 'T00:00:00');
  if (Number.isNaN(d.getTime())) return '';
  return '周' + WEEKDAY_CN[d.getDay()];
}

function computeLongestStreakInDates(sortedAscDates) {
  if (!sortedAscDates.length) return 0;
  let best = 1;
  let cur = 1;
  for (let i = 1; i < sortedAscDates.length; i++) {
    if (diffDays(sortedAscDates[i - 1], sortedAscDates[i]) === 1) {
      cur++;
      if (cur > best) best = cur;
    } else {
      cur = 1;
    }
  }
  return best;
}

/**
 * 构建统一读经报告数据模型
 */
export function buildReadingReportData(v1, v2, opts = {}) {
  const mode = opts.mode || 'month'; // 'week' | 'month' | 'year' | 'custom'
  const startDate = opts.startDate || todayKey();
  const endDate = opts.endDate || todayKey();
  const includeReflections = Boolean(opts.includeReflections);
  const includeNotes = Boolean(opts.includeNotes);

  const periodLabelMap = { week: '读经周报', month: '读经月报', year: '读经年报', custom: '读经报告' };
  const periodTag = periodLabelMap[mode] || '读经报告';
  const defaultTitle = opts.title && opts.title.trim()
    ? opts.title.trim()
    : `Manna ${periodTag}（${startDate} 至 ${endDate}）`;

  const allRecords = Array.isArray(v1?.records) ? v1.records : [];
  const scopedRecords = allRecords
    .filter((r) => r && r.date >= startDate && r.date <= endDate)
    .sort((a, b) => a.date.localeCompare(b.date));

  const pStats = computePeriodProgressStats(allRecords, { startDate, endDate });
  const totalStats = computePeriodProgressStats(allRecords, {});
  const totalCalendarDays = Math.max(1, diffDays(startDate, endDate) + 1);

  const recDatesAsc = scopedRecords.map((r) => r.date);
  const longestStreak = computeLongestStreakInDates(recDatesAsc);
  const avgPerReadingDay = scopedRecords.length ? (pStats.volume / scopedRecords.length).toFixed(1) : '0.0';

  const bookVolMap = new Map();
  for (const r of scopedRecords) {
    for (const rg of r.ranges || []) {
      const cnt = Math.max(0, Number(rg.end) - Number(rg.start) + 1);
      bookVolMap.set(rg.bookId, (bookVolMap.get(rg.bookId) || 0) + cnt);
    }
  }
  const topBooks = [...bookVolMap.entries()]
    .map(([bookId, chapters]) => ({
      bookId,
      name: BOOK_MAP[bookId]?.name || bookId,
      chapters
    }))
    .sort((a, b) => b.chapters - a.chapters)
    .slice(0, 5);

  let chartSeries = [];
  if (mode === 'year') {
    const yearPrefix = startDate.slice(0, 4);
    chartSeries = Array.from({ length: 12 }, (_, i) => {
      const ym = `${yearPrefix}-${String(i + 1).padStart(2, '0')}`;
      const mVol = scopedRecords
        .filter((r) => r.date.startsWith(ym))
        .reduce((s, r) => s + countDayRecordChapters(r), 0);
      return { label: `${i + 1}月`, value: mVol };
    });
  } else if (totalCalendarDays <= 31) {
    const recByDate = new Map(scopedRecords.map((r) => [r.date, countDayRecordChapters(r)]));
    for (let i = 0; i < totalCalendarDays; i++) {
      const dt = addDays(startDate, i);
      const lbl = mode === 'week' ? getWeekdayLabel(dt) : String(Number(dt.slice(8, 10)));
      chartSeries.push({ label: lbl, date: dt, value: recByDate.get(dt) || 0 });
    }
  } else {
    const mMap = new Map();
    for (const r of scopedRecords) {
      const ym = r.date.slice(0, 7);
      mMap.set(ym, (mMap.get(ym) || 0) + countDayRecordChapters(r));
    }
    chartSeries = [...mMap.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([ym, v]) => ({ label: ym.slice(2), value: v }));
  }

  const dailyRows = scopedRecords.map((r) => ({
    date: r.date,
    weekday: getWeekdayLabel(r.date),
    chaptersCount: countDayRecordChapters(r),
    rangesText: (r.ranges || []).map((rg) => formatRange(rg)).join('、'),
    reflection: includeReflections ? getReflectionStr(v2, r.date) : ''
  }));

  const notesRows = includeNotes
    ? (v2?.verseNotes || [])
        .filter((n) => {
          const d = String(n.updatedAt || n.createdAt || '').slice(0, 10);
          return !d || (d >= startDate && d <= endDate);
        })
        .map((n) => {
          const b = BOOK_MAP[n.bookId];
          const verses = Array.isArray(n.verses) && n.verses.length ? n.verses.join(',') : '1';
          return {
            date: String(n.updatedAt || n.createdAt || '').slice(0, 10),
            ref: `${b ? b.name : n.bookId} ${n.chapter}:${verses}`,
            quote: n.quote || '',
            content: n.content || ''
          };
        })
    : [];

  return {
    title: defaultTitle,
    mode,
    periodTag,
    startDate,
    endDate,
    generatedAt: todayKey(),
    includeReflections,
    includeNotes,
    metrics: {
      totalChapters: pStats.volume,
      readingDays: pStats.days,
      totalCalendarDays,
      longestStreak,
      avgPerReadingDay,
      otChapters: pStats.otVolume,
      ntChapters: pStats.ntVolume,
      allTimePercent: totalStats.percent,
      allTimeCompletedBooks: totalStats.completedBooks
    },
    topBooks,
    chartSeries,
    dailyRows,
    notesRows
  };
}

/* ==================== 格式 1：单文件自包含 HTML 网页版（含内联 SVG 图表） ==================== */
function buildInlineSvgChart(chartSeries) {
  if (!chartSeries || !chartSeries.length) return '';
  const W = 720;
  const H = 180;
  const padL = 16;
  const padR = 16;
  const padT = 24;
  const padB = 30;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const maxVal = Math.max(1, ...chartSeries.map((c) => c.value));
  const step = plotW / chartSeries.length;
  const barW = Math.max(6, Math.min(34, step * 0.62));

  const bars = chartSeries
    .map((c, idx) => {
      const bh = c.value > 0 ? Math.max(6, Math.round((c.value / maxVal) * plotH)) : 2;
      const x = padL + idx * step + (step - barW) / 2;
      const y = padT + plotH - bh;
      const fill = c.value > 0 ? '#2c6b57' : '#e4dfd5';
      const showLbl = chartSeries.length <= 16 || idx % 2 === 0 || idx === chartSeries.length - 1;
      return `
        <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh}" rx="4" fill="${fill}"/>
        ${c.value > 0 && chartSeries.length <= 16 ? `<text x="${(x + barW / 2).toFixed(1)}" y="${(y - 5).toFixed(1)}" text-anchor="middle" font-size="11" fill="#2c6b57" font-weight="600">${c.value}</text>` : ''}
        ${showLbl ? `<text x="${(x + barW / 2).toFixed(1)}" y="${H - 10}" text-anchor="middle" font-size="10.5" fill="#6d685f">${escHtml(c.label)}</text>` : ''}
      `;
    })
    .join('');

  return `<svg viewBox="0 0 ${W} ${H}" width="100%" height="auto" xmlns="http://www.w3.org/2000/svg" style="display:block;">
    <line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" stroke="#e4dfd5" stroke-width="1"/>
    ${bars}
  </svg>`;
}

export function buildReportHtmlDocument(report) {
  const m = report.metrics;
  const svgChart = buildInlineSvgChart(report.chartSeries);
  const topBooksHtml = report.topBooks.length
    ? report.topBooks
        .map((b) => {
          const pct = Math.max(8, Math.round((b.chapters / Math.max(1, report.topBooks[0].chapters)) * 100));
          return `
            <div class="book-bar-row">
              <span class="book-bar-name">${escHtml(b.name)}</span>
              <div class="book-bar-track"><div class="book-bar-fill" style="width:${pct}%"></div></div>
              <span class="book-bar-val">${b.chapters} 章</span>
            </div>`;
        })
        .join('')
    : '<div class="muted">本周期暂无已读记录</div>';

  const dailyTableHtml = report.dailyRows.length
    ? `<table class="data-table">
        <thead>
          <tr>
            <th style="width:120px;">日期</th>
            <th style="width:68px;">章数</th>
            <th>读经章节</th>
            ${report.includeReflections ? '<th>默想心得</th>' : ''}
          </tr>
        </thead>
        <tbody>
          ${report.dailyRows
            .map(
              (r) => `
            <tr>
              <td><strong>${escHtml(r.date)}</strong> <span class="muted">${escHtml(r.weekday)}</span></td>
              <td><span class="pill">${r.chaptersCount} 章</span></td>
              <td>${escHtml(r.rangesText)}</td>
              ${report.includeReflections ? `<td class="refl-cell">${escHtml(r.reflection || '—')}</td>` : ''}
            </tr>`
            )
            .join('')}
        </tbody>
      </table>`
    : '<div class="empty">该时间段内暂无打卡记录</div>';

  const notesHtml =
    report.includeNotes && report.notesRows.length
      ? `<section class="card">
          <h2>📝 经文灵修笔记（${report.notesRows.length} 条）</h2>
          ${report.notesRows
            .map(
              (n) => `
            <div class="note-item">
              <div class="note-head"><strong>${escHtml(n.ref)}</strong><span class="muted">${escHtml(n.date)}</span></div>
              ${n.quote ? `<div class="note-quote">“${escHtml(n.quote)}”</div>` : ''}
              <div class="note-body">${escHtml(n.content)}</div>
            </div>`
            )
            .join('')}
         </section>`
      : '';

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escHtml(report.title)}</title>
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 20px 14px 36px;
    background: #f7f4ee;
    color: #2c2925;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif;
    line-height: 1.6;
  }
  .wrap { max-width: 820px; margin: 0 auto; }
  .hero {
    background: linear-gradient(135deg, #254f42 0%, #316958 100%);
    color: #fffdf8;
    border-radius: 18px;
    padding: 22px 24px;
    margin-bottom: 14px;
  }
  .hero-tag { display: inline-block; font-size: 12px; letter-spacing: 1px; background: rgba(255,255,255,0.16); padding: 3px 10px; border-radius: 999px; margin-bottom: 8px; }
  .hero h1 { margin: 0 0 6px; font-size: 22px; line-height: 1.3; }
  .hero-sub { font-size: 13px; opacity: 0.9; }
  .kpi-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; margin-bottom: 14px; }
  .kpi-card { background: #fffdf9; border: 1px solid #e6e0d4; border-radius: 14px; padding: 12px 10px; text-align: center; }
  .kpi-num { font-size: 22px; font-weight: 800; color: #254f42; line-height: 1.2; }
  .kpi-lbl { font-size: 12px; color: #746e64; margin-top: 4px; }
  .card { background: #fffdf9; border: 1px solid #e6e0d4; border-radius: 16px; padding: 16px 18px; margin-bottom: 12px; }
  .card h2 { margin: 0 0 10px; font-size: 15.5px; color: #254f42; }
  .book-bar-row { display: flex; align-items: center; gap: 10px; margin-bottom: 8px; font-size: 13px; }
  .book-bar-name { width: 88px; font-weight: 600; flex-shrink: 0; }
  .book-bar-track { flex: 1; height: 10px; background: #ede8de; border-radius: 999px; overflow: hidden; }
  .book-bar-fill { height: 100%; background: #2c6b57; border-radius: 999px; }
  .book-bar-val { width: 52px; text-align: right; color: #6d685f; font-size: 12.5px; flex-shrink: 0; }
  .data-table { width: 100%; border-collapse: collapse; font-size: 13px; }
  .data-table th, .data-table td { border-bottom: 1px solid #ece7dd; padding: 8px 6px; text-align: left; vertical-align: top; }
  .data-table th { background: #f3efe6; color: #254f42; font-weight: 700; }
  .pill { display: inline-block; padding: 2px 7px; border-radius: 999px; background: #e8f1ed; color: #254f42; font-size: 11.5px; font-weight: 700; }
  .refl-cell { white-space: pre-wrap; color: #4a453e; font-size: 12.5px; max-width: 260px; }
  .note-item { padding: 9px 0; border-bottom: 1px solid #ece7dd; }
  .note-item:last-child { border-bottom: none; }
  .note-head { display: flex; justify-content: space-between; font-size: 13.5px; color: #254f42; }
  .note-quote { font-size: 12px; color: #746e64; margin: 4px 0; }
  .note-body { font-size: 13px; white-space: pre-wrap; }
  .muted { color: #7c766c; font-size: 12px; }
  .empty { text-align: center; padding: 22px; color: #7c766c; }
  .foot { text-align: center; font-size: 12px; color: #8c857b; margin-top: 16px; }
  @media (max-width: 600px) { .kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
</style>
</head>
<body>
  <div class="wrap">
    <header class="hero">
      <div class="hero-tag">MANNA · ${escHtml(report.periodTag)}</div>
      <h1>${escHtml(report.title)}</h1>
      <div class="hero-sub">统计周期：${escHtml(report.startDate)} 至 ${escHtml(report.endDate)} · 全本累计进度 ${escHtml(m.allTimePercent)}%（满遍 ${m.allTimeCompletedBooks}/66 卷）</div>
    </header>

    <div class="kpi-grid">
      <div class="kpi-card"><div class="kpi-num">${m.totalChapters}</div><div class="kpi-lbl">本周期共读章数</div></div>
      <div class="kpi-card"><div class="kpi-num">${m.readingDays} / ${m.totalCalendarDays}</div><div class="kpi-lbl">打卡天数</div></div>
      <div class="kpi-card"><div class="kpi-num">${m.longestStreak} 天</div><div class="kpi-lbl">最长连续打卡</div></div>
      <div class="kpi-card"><div class="kpi-num">${escHtml(m.avgPerReadingDay)}</div><div class="kpi-lbl">日均阅读章数</div></div>
    </div>

    ${svgChart ? `<section class="card"><h2>📈 周期阅读节律</h2>${svgChart}</section>` : ''}

    <section class="card">
      <h2>📚 本周期常读书卷</h2>
      ${topBooksHtml}
      <div class="muted" style="margin-top:8px;">旧约 ${m.otChapters} 章 · 新约 ${m.ntChapters} 章</div>
    </section>

    <section class="card">
      <h2>📅 每日打卡明细（共 ${report.dailyRows.length} 天）</h2>
      ${dailyTableHtml}
    </section>

    ${notesHtml}

    <footer class="foot">由 Manna 个人读经助手离线生成 · ${escHtml(report.generatedAt)}</footer>
  </div>
</body>
</html>`;
}

/* ==================== 格式 2：Excel 多工作表 (.xlsx) ==================== */
export function buildReportExcelSheets(report) {
  const m = report.metrics;
  const overviewRows = [
    ['Manna 读经报告概览', '数值'],
    ['报告标题', report.title],
    ['统计周期', `${report.startDate} 至 ${report.endDate}`],
    ['本周期共读章数', m.totalChapters],
    ['本周期打卡天数', m.readingDays],
    ['周期总日历天数', m.totalCalendarDays],
    ['最长连续打卡（天）', m.longestStreak],
    ['日均阅读章数', Number(m.avgPerReadingDay)],
    ['旧约阅读章数', m.otChapters],
    ['新约阅读章数', m.ntChapters],
    ['全本累计进度', `${m.allTimePercent}%`],
    ['满遍书卷数', `${m.allTimeCompletedBooks} / 66`],
    ['', ''],
    ['本周期常读书卷 Top 5', '阅读章数'],
    ...report.topBooks.map((b) => [b.name, b.chapters])
  ];

  const dailyHeader = report.includeReflections
    ? ['日期', '星期', '阅读章数', '读经章节', '默想心得']
    : ['日期', '星期', '阅读章数', '读经章节'];
  const dailySheetRows = [
    dailyHeader,
    ...report.dailyRows.map((r) =>
      report.includeReflections
        ? [r.date, r.weekday, r.chaptersCount, r.rangesText, r.reflection]
        : [r.date, r.weekday, r.chaptersCount, r.rangesText]
    )
  ];

  const sheets = [
    { name: '周期概览', rows: overviewRows },
    { name: '每日打卡明细', rows: dailySheetRows }
  ];

  if (report.includeNotes && report.notesRows.length) {
    sheets.push({
      name: '经文笔记',
      rows: [
        ['日期', '经文位置', '经文摘录', '灵修笔记'],
        ...report.notesRows.map((n) => [n.date, n.ref, n.quote, n.content])
      ]
    });
  }

  return sheets;
}

export function buildReportExcelBytes(report) {
  return writeXlsxWorkbook(buildReportExcelSheets(report));
}

/* ==================== Canvas 绘制公共工具 ==================== */
function drawRoundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function wrapCanvasLines(ctx, text, maxW, maxLines = 4) {
  const s = String(text || '').replace(/\r/g, '');
  const lines = [];
  for (const para of s.split('\n')) {
    let cur = '';
    for (const ch of para) {
      if (ctx.measureText(cur + ch).width > maxW && cur) {
        lines.push(cur);
        cur = ch;
        if (lines.length >= maxLines) return lines;
      } else {
        cur += ch;
      }
    }
    if (cur) lines.push(cur);
    if (lines.length >= maxLines) return lines.slice(0, maxLines);
  }
  return lines;
}

function dataUrlToUint8Array(dataUrl) {
  const base64 = String(dataUrl || '').split(',')[1] || '';
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/* ==================== 格式 3：高清 PNG 长图海报（纯 Canvas 绘制，离线极清） ==================== */
export async function renderReportPosterPng(report) {
  const W = 1080;
  const PAD = 56;
  const CW = W - PAD * 2;
  const m = report.metrics;
  const maxShowDays = 35;
  const shownDays = report.dailyRows.slice(0, maxShowDays);

  const tmpCanvas = document.createElement('canvas');
  const tctx = tmpCanvas.getContext('2d');
  tctx.font = '24px "PingFang SC","Microsoft YaHei",sans-serif';

  let listHeight = 72;
  const preparedRows = shownDays.map((r) => {
    const chLines = wrapCanvasLines(tctx, r.rangesText, CW - 270, 2);
    const reflLines = report.includeReflections && r.reflection ? wrapCanvasLines(tctx, `心得：${r.reflection}`, CW - 76, 3) : [];
    const rowH = Math.max(54, chLines.length * 32 + 20) + (reflLines.length ? reflLines.length * 30 + 14 : 0);
    listHeight += rowH + 12;
    return { ...r, chLines, reflLines, rowH };
  });
  if (report.dailyRows.length > maxShowDays) listHeight += 48;
  if (!shownDays.length) listHeight = 140;

  const hasChart = report.chartSeries && report.chartSeries.length > 0;
  const topBooksH = report.topBooks.length ? 86 + report.topBooks.length * 46 : 0;
  const H = 260 + 180 + (hasChart ? 310 : 0) + (topBooksH ? topBooksH + 28 : 0) + listHeight + 130;

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = Math.min(8000, Math.max(1100, H));
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#F7F4EE';
  ctx.fillRect(0, 0, W, canvas.height);

  let y = 44;
  drawRoundRect(ctx, PAD, y, CW, 196, 26);
  const grad = ctx.createLinearGradient(PAD, y, PAD + CW, y + 196);
  grad.addColorStop(0, '#254F42');
  grad.addColorStop(1, '#326B59');
  ctx.fillStyle = grad;
  ctx.fill();

  ctx.fillStyle = 'rgba(255,255,255,0.18)';
  drawRoundRect(ctx, PAD + 32, y + 28, 210, 36, 18);
  ctx.fill();
  ctx.fillStyle = '#FFFDF8';
  ctx.font = 'bold 20px "PingFang SC","Microsoft YaHei",sans-serif';
  ctx.fillText(`MANNA · ${report.periodTag}`, PAD + 50, y + 53);

  ctx.font = 'bold 38px "PingFang SC","Microsoft YaHei",sans-serif';
  const titleText = report.title.length > 22 ? report.title.slice(0, 22) + '…' : report.title;
  ctx.fillText(titleText, PAD + 32, y + 116);

  ctx.fillStyle = 'rgba(255,253,248,0.88)';
  ctx.font = '23px "PingFang SC","Microsoft YaHei",sans-serif';
  ctx.fillText(`${report.startDate} 至 ${report.endDate}  ·  全本累计进度 ${m.allTimePercent}%`, PAD + 32, y + 162);

  y += 224;
  const kpis = [
    [String(m.totalChapters), '共读章数'],
    [`${m.readingDays}/${m.totalCalendarDays}`, '打卡天数'],
    [`${m.longestStreak}天`, '最长连续'],
    [String(m.avgPerReadingDay), '日均章数']
  ];
  const kpiGap = 18;
  const kpiW = (CW - kpiGap * 3) / 4;
  kpis.forEach(([val, lbl], i) => {
    const kx = PAD + i * (kpiW + kpiGap);
    drawRoundRect(ctx, kx, y, kpiW, 134, 20);
    ctx.fillStyle = '#FFFDF9';
    ctx.fill();
    ctx.strokeStyle = '#E6E0D4';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.fillStyle = '#254F42';
    ctx.font = 'bold 40px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillText(val, kx + kpiW / 2, y + 66);
    ctx.fillStyle = '#756F65';
    ctx.font = '22px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillText(lbl, kx + kpiW / 2, y + 106);
  });
  ctx.textAlign = 'left';
  y += 162;

  if (hasChart) {
    drawRoundRect(ctx, PAD, y, CW, 282, 22);
    ctx.fillStyle = '#FFFDF9';
    ctx.fill();
    ctx.strokeStyle = '#E6E0D4';
    ctx.stroke();

    ctx.fillStyle = '#254F42';
    ctx.font = 'bold 28px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillText('周期阅读节律', PAD + 28, y + 48);

    const chartX = PAD + 30;
    const chartY = y + 84;
    const chartW = CW - 60;
    const chartH = 148;
    const maxV = Math.max(1, ...report.chartSeries.map((c) => c.value));
    const step = chartW / report.chartSeries.length;
    const bw = Math.max(8, Math.min(44, step * 0.58));

    ctx.strokeStyle = '#E6E0D4';
    ctx.beginPath();
    ctx.moveTo(chartX, chartY + chartH);
    ctx.lineTo(chartX + chartW, chartY + chartH);
    ctx.stroke();

    report.chartSeries.forEach((c, idx) => {
      const bh = c.value > 0 ? Math.max(8, Math.round((c.value / maxV) * chartH)) : 4;
      const bx = chartX + idx * step + (step - bw) / 2;
      const by = chartY + chartH - bh;
      drawRoundRect(ctx, bx, by, bw, bh, 5);
      ctx.fillStyle = c.value > 0 ? '#2C6B57' : '#E5DFD5';
      ctx.fill();

      ctx.textAlign = 'center';
      if (c.value > 0 && report.chartSeries.length <= 14) {
        ctx.fillStyle = '#254F42';
        ctx.font = 'bold 18px "PingFang SC","Microsoft YaHei",sans-serif';
        ctx.fillText(String(c.value), bx + bw / 2, by - 8);
      }
      if (report.chartSeries.length <= 16 || idx % 2 === 0 || idx === report.chartSeries.length - 1) {
        ctx.fillStyle = '#756F65';
        ctx.font = '18px "PingFang SC","Microsoft YaHei",sans-serif';
        ctx.fillText(c.label, bx + bw / 2, chartY + chartH + 26);
      }
    });
    ctx.textAlign = 'left';
    y += 310;
  }

  if (topBooksH > 0) {
    drawRoundRect(ctx, PAD, y, CW, topBooksH, 22);
    ctx.fillStyle = '#FFFDF9';
    ctx.fill();
    ctx.strokeStyle = '#E6E0D4';
    ctx.stroke();

    ctx.fillStyle = '#254F42';
    ctx.font = 'bold 28px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillText(`常读书卷（旧约 ${m.otChapters} 章 · 新约 ${m.ntChapters} 章）`, PAD + 28, y + 48);

    const maxBookCh = Math.max(1, report.topBooks[0].chapters);
    report.topBooks.forEach((b, i) => {
      const ry = y + 84 + i * 46;
      ctx.fillStyle = '#2C2925';
      ctx.font = 'bold 23px "PingFang SC","Microsoft YaHei",sans-serif';
      ctx.fillText(b.name, PAD + 28, ry + 18);

      const barX = PAD + 190;
      const barMaxW = CW - 310;
      drawRoundRect(ctx, barX, ry + 2, barMaxW, 18, 9);
      ctx.fillStyle = '#EDE8DE';
      ctx.fill();

      const fw = Math.max(20, Math.round((b.chapters / maxBookCh) * barMaxW));
      drawRoundRect(ctx, barX, ry + 2, fw, 18, 9);
      ctx.fillStyle = '#2C6B57';
      ctx.fill();

      ctx.textAlign = 'right';
      ctx.fillStyle = '#6D685F';
      ctx.font = '22px "PingFang SC","Microsoft YaHei",sans-serif';
      ctx.fillText(`${b.chapters} 章`, PAD + CW - 28, ry + 18);
      ctx.textAlign = 'left';
    });
    y += topBooksH + 28;
  }

  drawRoundRect(ctx, PAD, y, CW, listHeight, 22);
  ctx.fillStyle = '#FFFDF9';
  ctx.fill();
  ctx.strokeStyle = '#E6E0D4';
  ctx.stroke();

  ctx.fillStyle = '#254F42';
  ctx.font = 'bold 28px "PingFang SC","Microsoft YaHei",sans-serif';
  ctx.fillText(`每日打卡明细（共 ${report.dailyRows.length} 天）`, PAD + 28, y + 48);

  let ry = y + 74;
  if (!preparedRows.length) {
    ctx.fillStyle = '#8A8378';
    ctx.font = '24px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillText('本周期暂无打卡记录', PAD + 28, ry + 30);
  } else {
    preparedRows.forEach((r, idx) => {
      if (idx > 0) {
        ctx.strokeStyle = '#EFECE5';
        ctx.beginPath();
        ctx.moveTo(PAD + 28, ry - 6);
        ctx.lineTo(PAD + CW - 28, ry - 6);
        ctx.stroke();
      }
      ctx.fillStyle = '#2C2925';
      ctx.font = 'bold 24px "PingFang SC","Microsoft YaHei",sans-serif';
      ctx.fillText(`${r.date.slice(5)} ${r.weekday}`, PAD + 28, ry + 26);

      ctx.fillStyle = '#254F42';
      ctx.font = 'bold 22px "PingFang SC","Microsoft YaHei",sans-serif';
      ctx.fillText(`${r.chaptersCount}章`, PAD + 168, ry + 26);

      ctx.fillStyle = '#4B463F';
      ctx.font = '23px "PingFang SC","Microsoft YaHei",sans-serif';
      r.chLines.forEach((ln, li) => {
        ctx.fillText(ln, PAD + 244, ry + 26 + li * 32);
      });

      if (r.reflLines.length) {
        const reflTop = ry + Math.max(46, r.chLines.length * 32 + 16);
        ctx.fillStyle = '#6D685F';
        ctx.font = '21px "PingFang SC","Microsoft YaHei",sans-serif';
        r.reflLines.forEach((ln, li) => {
          ctx.fillText(ln, PAD + 36, reflTop + li * 30);
        });
      }
      ry += r.rowH + 12;
    });
    if (report.dailyRows.length > maxShowDays) {
      ctx.fillStyle = '#8A8378';
      ctx.font = '21px "PingFang SC","Microsoft YaHei",sans-serif';
      ctx.fillText(`… 完整 ${report.dailyRows.length} 天记录请查看 PDF / HTML / Excel 报告`, PAD + 28, ry + 20);
    }
  }

  ctx.textAlign = 'center';
  ctx.fillStyle = '#8C857B';
  ctx.font = '21px "PingFang SC","Microsoft YaHei",sans-serif';
  ctx.fillText(`Manna · 每日灵粮  |  生成于 ${report.generatedAt}`, W / 2, canvas.height - 42);
  ctx.textAlign = 'left';

  const dataUrl = canvas.toDataURL('image/png');
  const bytes = dataUrlToUint8Array(dataUrl);
  const blob = new Blob([bytes], { type: 'image/png' });
  return { dataUrl, bytes, blob, width: canvas.width, height: canvas.height };
}

/* ==================== 格式 4：纯前端多页 A4 PDF 生成器（零打印对话框、预览与导出 100% 一致） ==================== */
export function buildPdfFromJpegPages(pages) {
  if (!pages || !pages.length) {
    throw new Error('没有可写入 PDF 的页面');
  }
  const encoder = new TextEncoder();
  const chunks = [];
  let byteOffset = 0;

  const pushStr = (s) => {
    const u8 = encoder.encode(s);
    chunks.push(u8);
    byteOffset += u8.length;
  };
  const pushBytes = (u8) => {
    chunks.push(u8);
    byteOffset += u8.length;
  };

  // Standard A4 in PDF points (72 DPI): 595.28 x 841.89
  const PW = 595.28;
  const PH = 841.89;

  // Object numbering:
  // 1: Catalog, 2: Pages
  // For each page i (0..N-1):
  //   imgObj = 3 + i*3
  //   contentObj = 4 + i*3
  //   pageObj = 5 + i*3
  const totalObjs = 2 + pages.length * 3;
  const offsets = new Array(totalObjs + 1).fill(0);

  pushStr('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');

  // Obj 1: Catalog
  offsets[1] = byteOffset;
  pushStr('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  // Obj 2: Pages
  const kidsRefs = pages.map((_, i) => `${5 + i * 3} 0 R`).join(' ');
  offsets[2] = byteOffset;
  pushStr(`2 0 obj\n<< /Type /Pages /Kids [${kidsRefs}] /Count ${pages.length} >>\nendobj\n`);

  pages.forEach((pg, i) => {
    const imgId = 3 + i * 3;
    const contentId = 4 + i * 3;
    const pageId = 5 + i * 3;
    const jpg = pg.jpegBytes;

    // Image XObject (DCTDecode JPEG)
    offsets[imgId] = byteOffset;
    pushStr(
      `${imgId} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${pg.width} /Height ${pg.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>\nstream\n`
    );
    pushBytes(jpg);
    pushStr('\nendstream\nendobj\n');

    // Page Content Stream (draw full-bleed A4 image)
    const contentStr = `q\n${PW.toFixed(2)} 0 0 ${PH.toFixed(2)} 0 0 cm\n/Im0 Do\nQ\n`;
    const contentU8 = encoder.encode(contentStr);
    offsets[contentId] = byteOffset;
    pushStr(`${contentId} 0 obj\n<< /Length ${contentU8.length} >>\nstream\n`);
    pushBytes(contentU8);
    pushStr('endstream\nendobj\n');

    // Page Object
    offsets[pageId] = byteOffset;
    pushStr(
      `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PW.toFixed(2)} ${PH.toFixed(2)}] /Resources << /XObject << /Im0 ${imgId} 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`
    );
  });

  // Cross-reference table
  const xrefPos = byteOffset;
  pushStr(`xref\n0 ${totalObjs + 1}\n`);
  pushStr('0000000000 65535 f \n');
  for (let id = 1; id <= totalObjs; id++) {
    pushStr(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  }
  pushStr(`trailer\n<< /Size ${totalObjs + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`);

  const out = new Uint8Array(byteOffset);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

/**
 * 将读经报告排版渲染为多页高清 A4 Canvas 页面，并直接组装为真实 .pdf 二进制文件
 */
export async function generateReportPdfArtifact(report) {
  const W = 1240;
  const H = 1754;
  const PAD = 68;
  const CW = W - PAD * 2;
  const FOOT_Y = H - 62;
  const MAX_CONTENT_Y = H - 108;
  const m = report.metrics;
  const FONT = '"PingFang SC","Microsoft YaHei","Noto Sans SC",sans-serif';

  const canvases = [];
  let canvas = null;
  let ctx = null;
  let y = 0;

  const startNewPage = () => {
    canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    ctx = canvas.getContext('2d');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, W, H);
    canvases.push(canvas);
    y = 64;
  };

  const ensureSpace = (neededH) => {
    if (!ctx || y + neededH > MAX_CONTENT_Y) {
      startNewPage();
    }
  };

  startNewPage();

  // 第 1 页头部
  drawRoundRect(ctx, PAD, y, CW, 194, 22);
  const grad = ctx.createLinearGradient(PAD, y, PAD + CW, y + 194);
  grad.addColorStop(0, '#254F42');
  grad.addColorStop(1, '#326B59');
  ctx.fillStyle = grad;
  ctx.fill();

  ctx.fillStyle = 'rgba(255,255,255,0.18)';
  drawRoundRect(ctx, PAD + 30, y + 26, 220, 34, 17);
  ctx.fill();
  ctx.fillStyle = '#FFFDF8';
  ctx.font = `bold 20px ${FONT}`;
  ctx.fillText(`MANNA · ${report.periodTag}`, PAD + 48, y + 50);

  ctx.font = `bold 38px ${FONT}`;
  const pdfTitle = report.title.length > 26 ? report.title.slice(0, 26) + '…' : report.title;
  ctx.fillText(pdfTitle, PAD + 30, y + 114);

  ctx.fillStyle = 'rgba(255,253,248,0.9)';
  ctx.font = `23px ${FONT}`;
  ctx.fillText(`统计周期：${report.startDate} 至 ${report.endDate}  ·  全本累计进度 ${m.allTimePercent}%（满遍 ${m.allTimeCompletedBooks}/66 卷）`, PAD + 30, y + 160);
  y += 222;

  // 4 宫格 KPI
  const kpis = [
    [String(m.totalChapters), '本周期共读章数'],
    [`${m.readingDays} / ${m.totalCalendarDays}`, '打卡天数'],
    [`${m.longestStreak} 天`, '最长连续打卡'],
    [String(m.avgPerReadingDay), '日均阅读章数']
  ];
  const kpiGap = 18;
  const kpiW = (CW - kpiGap * 3) / 4;
  kpis.forEach(([val, lbl], i) => {
    const kx = PAD + i * (kpiW + kpiGap);
    drawRoundRect(ctx, kx, y, kpiW, 126, 16);
    ctx.fillStyle = '#FAF8F4';
    ctx.fill();
    ctx.strokeStyle = '#E4DDD0';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.fillStyle = '#254F42';
    ctx.font = `bold 38px ${FONT}`;
    ctx.fillText(val, kx + kpiW / 2, y + 62);
    ctx.fillStyle = '#756F65';
    ctx.font = `21px ${FONT}`;
    ctx.fillText(lbl, kx + kpiW / 2, y + 100);
  });
  ctx.textAlign = 'left';
  y += 152;

  // 周期阅读节律柱状图
  if (report.chartSeries && report.chartSeries.length > 0) {
    ensureSpace(270);
    drawRoundRect(ctx, PAD, y, CW, 254, 18);
    ctx.fillStyle = '#FAF8F4';
    ctx.fill();
    ctx.strokeStyle = '#E4DDD0';
    ctx.stroke();

    ctx.fillStyle = '#254F42';
    ctx.font = `bold 26px ${FONT}`;
    ctx.fillText('周期阅读节律', PAD + 26, y + 44);

    const chartX = PAD + 28;
    const chartY = y + 74;
    const chartW = CW - 56;
    const chartH = 132;
    const maxV = Math.max(1, ...report.chartSeries.map((c) => c.value));
    const step = chartW / report.chartSeries.length;
    const bw = Math.max(8, Math.min(42, step * 0.58));

    ctx.strokeStyle = '#DFD8CA';
    ctx.beginPath();
    ctx.moveTo(chartX, chartY + chartH);
    ctx.lineTo(chartX + chartW, chartY + chartH);
    ctx.stroke();

    report.chartSeries.forEach((c, idx) => {
      const bh = c.value > 0 ? Math.max(8, Math.round((c.value / maxV) * chartH)) : 3;
      const bx = chartX + idx * step + (step - bw) / 2;
      const by = chartY + chartH - bh;
      drawRoundRect(ctx, bx, by, bw, bh, 4);
      ctx.fillStyle = c.value > 0 ? '#2C6B57' : '#E5DFD5';
      ctx.fill();

      ctx.textAlign = 'center';
      if (c.value > 0 && report.chartSeries.length <= 16) {
        ctx.fillStyle = '#254F42';
        ctx.font = `bold 17px ${FONT}`;
        ctx.fillText(String(c.value), bx + bw / 2, by - 7);
      }
      if (report.chartSeries.length <= 18 || idx % 2 === 0 || idx === report.chartSeries.length - 1) {
        ctx.fillStyle = '#756F65';
        ctx.font = `17px ${FONT}`;
        ctx.fillText(c.label, bx + bw / 2, chartY + chartH + 24);
      }
    });
    ctx.textAlign = 'left';
    y += 276;
  }

  // 常读书卷 Top 5
  if (report.topBooks.length > 0) {
    const tbH = 74 + report.topBooks.length * 42;
    ensureSpace(tbH + 20);
    drawRoundRect(ctx, PAD, y, CW, tbH, 18);
    ctx.fillStyle = '#FAF8F4';
    ctx.fill();
    ctx.strokeStyle = '#E4DDD0';
    ctx.stroke();

    ctx.fillStyle = '#254F42';
    ctx.font = `bold 26px ${FONT}`;
    ctx.fillText(`本周期常读书卷（旧约 ${m.otChapters} 章 · 新约 ${m.ntChapters} 章）`, PAD + 26, y + 44);

    const maxBookCh = Math.max(1, report.topBooks[0].chapters);
    report.topBooks.forEach((b, i) => {
      const ry = y + 76 + i * 42;
      ctx.fillStyle = '#2C2925';
      ctx.font = `bold 22px ${FONT}`;
      ctx.fillText(b.name, PAD + 26, ry + 16);

      const barX = PAD + 190;
      const barMaxW = CW - 310;
      drawRoundRect(ctx, barX, ry + 2, barMaxW, 16, 8);
      ctx.fillStyle = '#EDE8DE';
      ctx.fill();

      const fw = Math.max(20, Math.round((b.chapters / maxBookCh) * barMaxW));
      drawRoundRect(ctx, barX, ry + 2, fw, 16, 8);
      ctx.fillStyle = '#2C6B57';
      ctx.fill();

      ctx.textAlign = 'right';
      ctx.fillStyle = '#6D685F';
      ctx.font = `21px ${FONT}`;
      ctx.fillText(`${b.chapters} 章`, PAD + CW - 26, ry + 16);
      ctx.textAlign = 'left';
    });
    y += tbH + 24;
  }

  // 每日打卡明细（完整自动分页）
  ensureSpace(92);
  ctx.fillStyle = '#254F42';
  ctx.font = `bold 27px ${FONT}`;
  ctx.fillText(`每日打卡明细（共 ${report.dailyRows.length} 天）`, PAD, y + 30);
  y += 46;

  // 表头栏
  const drawDailyHeader = () => {
    drawRoundRect(ctx, PAD, y, CW, 42, 8);
    ctx.fillStyle = '#F0ECE3';
    ctx.fill();
    ctx.fillStyle = '#254F42';
    ctx.font = `bold 20px ${FONT}`;
    ctx.fillText('日期', PAD + 18, y + 28);
    ctx.fillText('章数', PAD + 204, y + 28);
    ctx.fillText('读经章节', PAD + 292, y + 28);
    y += 50;
  };
  drawDailyHeader();

  if (!report.dailyRows.length) {
    ctx.fillStyle = '#7C766C';
    ctx.font = `22px ${FONT}`;
    ctx.fillText('本周期暂无打卡记录', PAD + 18, y + 24);
    y += 48;
  } else {
    for (const r of report.dailyRows) {
      ctx.font = `22px ${FONT}`;
      const chLines = wrapCanvasLines(ctx, r.rangesText, CW - 310, 4);
      const reflLines = report.includeReflections && r.reflection
        ? wrapCanvasLines(ctx, `默想心得：${r.reflection}`, CW - 54, 6)
        : [];
      const rowH = Math.max(46, chLines.length * 30 + 16) + (reflLines.length ? reflLines.length * 28 + 12 : 0);

      if (y + rowH > MAX_CONTENT_Y) {
        startNewPage();
        drawDailyHeader();
      }

      ctx.fillStyle = '#2C2925';
      ctx.font = `bold 21px ${FONT}`;
      ctx.fillText(`${r.date} ${r.weekday}`, PAD + 18, y + 26);

      ctx.fillStyle = '#254F42';
      ctx.font = `bold 21px ${FONT}`;
      ctx.fillText(`${r.chaptersCount} 章`, PAD + 204, y + 26);

      ctx.fillStyle = '#3F3A34';
      ctx.font = `22px ${FONT}`;
      chLines.forEach((ln, li) => {
        ctx.fillText(ln, PAD + 292, y + 26 + li * 30);
      });

      if (reflLines.length) {
        const reflY = y + Math.max(42, chLines.length * 30 + 14);
        ctx.fillStyle = '#6B655B';
        ctx.font = `20px ${FONT}`;
        reflLines.forEach((ln, li) => {
          ctx.fillText(ln, PAD + 28, reflY + li * 28);
        });
      }

      y += rowH;
      ctx.strokeStyle = '#ECE7DD';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(PAD, y - 4);
      ctx.lineTo(PAD + CW, y - 4);
      ctx.stroke();
    }
  }

  // 可选：经文笔记
  if (report.includeNotes && report.notesRows.length) {
    y += 18;
    ensureSpace(90);
    ctx.fillStyle = '#254F42';
    ctx.font = `bold 27px ${FONT}`;
    ctx.fillText(`经文灵修笔记（共 ${report.notesRows.length} 条）`, PAD, y + 30);
    y += 48;

    for (const n of report.notesRows) {
      ctx.font = `21px ${FONT}`;
      const bodyLines = wrapCanvasLines(ctx, n.content, CW - 44, 8);
      const quoteLines = n.quote ? wrapCanvasLines(ctx, `“${n.quote}”`, CW - 44, 3) : [];
      const itemH = 44 + quoteLines.length * 28 + bodyLines.length * 30 + 18;

      if (y + itemH > MAX_CONTENT_Y) {
        startNewPage();
      }

      drawRoundRect(ctx, PAD, y, CW, itemH - 10, 12);
      ctx.fillStyle = '#FAF8F4';
      ctx.fill();
      ctx.strokeStyle = '#E8E2D6';
      ctx.stroke();

      ctx.fillStyle = '#254F42';
      ctx.font = `bold 22px ${FONT}`;
      ctx.fillText(n.ref, PAD + 20, y + 32);
      ctx.textAlign = 'right';
      ctx.fillStyle = '#8A8378';
      ctx.font = `19px ${FONT}`;
      ctx.fillText(n.date || '', PAD + CW - 20, y + 32);
      ctx.textAlign = 'left';

      let ny = y + 60;
      if (quoteLines.length) {
        ctx.fillStyle = '#756F65';
        ctx.font = `20px ${FONT}`;
        quoteLines.forEach((ln) => {
          ctx.fillText(ln, PAD + 20, ny);
          ny += 28;
        });
      }
      ctx.fillStyle = '#332F2A';
      ctx.font = `21px ${FONT}`;
      bodyLines.forEach((ln) => {
        ctx.fillText(ln, PAD + 20, ny);
        ny += 30;
      });
      y += itemH;
    }
  }

  // 为每页添加页脚页码并导出 JPEG
  const totalPages = canvases.length;
  const pages = canvases.map((c, idx) => {
    const pctx = c.getContext('2d');
    pctx.fillStyle = '#8C857B';
    pctx.font = `19px ${FONT}`;
    pctx.textAlign = 'left';
    pctx.fillText(`Manna 个人读经助手 · 生成于 ${report.generatedAt}`, PAD, FOOT_Y);
    pctx.textAlign = 'right';
    pctx.fillText(`第 ${idx + 1} / ${totalPages} 页`, W - PAD, FOOT_Y);
    pctx.textAlign = 'left';

    const dataUrl = c.toDataURL('image/jpeg', 0.9);
    const jpegBytes = dataUrlToUint8Array(dataUrl);
    return { dataUrl, jpegBytes, width: W, height: H };
  });

  const pdfBytes = buildPdfFromJpegPages(pages);
  const blob = new Blob([pdfBytes], { type: 'application/pdf' });
  return { pages, pdfBytes, blob };
}

/* ==================== 统一跨端「转发 / 分享」引擎（全部 4 种格式共用） ==================== */
function uint8ToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function triggerBrowserDownload(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
    a.remove();
  }, 1500);
}

/**
 * 统一转发/分享文件（PNG / PDF / HTML / XLSX 全部走此通道）
 * 1. Android APK：直接写入本地缓存并调起原生系统转发面板（微信、QQ、邮件、文件等）
 * 2. 移动端 Web：优先使用 navigator.share({ files }) 唤起系统转发
 * 3. 桌面端降级：不支持文件转发时自动保存文件并轻提示
 */
export async function shareReportArtifact({ fileName, mimeType, bytes = null, text = null, blob = null, title = '' }) {
  // 1. Android 原生 APK 通道（与微信/系统转发面板完全一致）
  if (bytes && window.AndroidHost && typeof window.AndroidHost.exportBase64 === 'function') {
    window.AndroidHost.exportBase64(fileName, uint8ToBase64(bytes), mimeType);
    return 'native-share';
  }
  if (typeof text === 'string' && window.AndroidHost && typeof window.AndroidHost.exportFile === 'function') {
    window.AndroidHost.exportFile(fileName, text, mimeType);
    return 'native-share';
  }

  const fileBlob =
    blob ||
    (bytes ? new Blob([bytes], { type: mimeType }) : new Blob([text || ''], { type: `${mimeType};charset=utf-8` }));

  // 2. 移动端 Web 原生系统转发（navigator.share files）
  try {
    if (typeof File === 'function' && navigator.share) {
      const file = new File([fileBlob], fileName, { type: mimeType });
      if (!navigator.canShare || navigator.canShare({ files: [file] })) {
        await navigator.share({
          title: title || fileName,
          files: [file]
        });
        return 'web-share';
      }
    }
  } catch (err) {
    if (err && err.name === 'AbortError') return 'cancelled';
  }

  // 3. 桌面端不支持系统文件转发时的轻降级保存
  triggerBrowserDownload(fileBlob, fileName);
  return 'downloaded';
}

export function exportHtmlFile(htmlText, fileName) {
  if (window.AndroidHost && typeof window.AndroidHost.exportFile === 'function') {
    window.AndroidHost.exportFile(fileName, htmlText, 'text/html');
    return 'native';
  }
  triggerBrowserDownload(new Blob([htmlText], { type: 'text/html;charset=utf-8' }), fileName);
  return 'downloaded';
}

export function exportXlsxFile(uint8Bytes, fileName) {
  const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  if (window.AndroidHost && typeof window.AndroidHost.exportBase64 === 'function') {
    window.AndroidHost.exportBase64(fileName, uint8ToBase64(uint8Bytes), mime);
    return 'native';
  }
  triggerBrowserDownload(new Blob([uint8Bytes], { type: mime }), fileName);
  return 'downloaded';
}
