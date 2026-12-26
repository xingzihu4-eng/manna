/**
 * 完整日程查看器模块（支持轻量级虚拟列表与右侧快速拖动手柄：直滑到底零卡顿）
 * - 当 showAllDays 为 true 且日程超过 60 天（如 365 / 1189 / 3650 天）时，自动启用虚拟列表，
 *   仅渲染可视区域前后各 20 行，兼顾「无分页直滑到底」与低端机丝滑流畅。
 * - 支持点选某天联动跳天（selectableDay）、右侧拖动滑块快速翻阅与直接点击经文进入阅读器。
 */
import { formatRange, todayKey } from './books-meta.js?v=738';
import { computeScheduleMetrics } from './plan-engine.js?v=738';

export const VIRTUAL_THRESHOLD = 60;
export const VIRTUAL_ROW_HEIGHT = 76;
export const VIRTUAL_OVERSCAN = 24;

function defaultEscHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** 计算虚拟列表当前需要渲染的切片范围与上下占位高度（纯函数，便于单元测试） */
export function computeVirtualSlice(
  totalCount,
  scrollTop = 0,
  viewportHeight = 360,
  rowHeight = VIRTUAL_ROW_HEIGHT,
  overscan = VIRTUAL_OVERSCAN
) {
  const safeTotal = Math.max(0, Number(totalCount) || 0);
  const safeRowH = Math.max(24, Number(rowHeight) || VIRTUAL_ROW_HEIGHT);
  const safeVpH = Math.max(120, Number(viewportHeight) || 360);
  const safeScroll = Math.max(0, Number(scrollTop) || 0);
  const safeOver = Math.max(0, Number(overscan) || 0);

  if (safeTotal === 0) {
    return { start: 0, end: 0, topPad: 0, bottomPad: 0 };
  }

  const firstVisible = Math.floor(safeScroll / safeRowH);
  const visibleCount = Math.ceil(safeVpH / safeRowH) + 2;
  const start = Math.max(0, firstVisible - safeOver);
  const end = Math.min(safeTotal, firstVisible + visibleCount + safeOver);
  return {
    start,
    end,
    topPad: start * safeRowH,
    bottomPad: Math.max(0, (safeTotal - end) * safeRowH)
  };
}

/**
 * 挂载通用「完整日程」查看器（简洁预览：不含跳天/书卷筛选控件）
 */
export function mountFullScheduleViewer(containerEl, opts = {}) {
  if (!containerEl) return;
  const {
    schedule = [],
    completedTasks = null,
    isStartedPlan = false,
    planId = '',
    scopeSummary = '',
    viewportHeight = 360,
    onBeforeJump = null,
    showAllDays = false,
    allowSetToday = true,
    showExternalRemarks = false,
    selectableDay = false,
    selectedDayNumber = 0,
    onSelectDay = null,
    onSetToday = null,
    onReadPlan = null,
    onReadFree = null,
    escHtml = defaultEscHtml
  } = opts;

  if (!schedule.length) {
    containerEl.innerHTML = '<div class="empty-box">暂无日程数据</div>';
    return;
  }

  const today = todayKey();
  const metrics = computeScheduleMetrics(schedule);
  const totalDays = schedule.length;
  const PAGE_SIZE = 30;
  const effectiveVpHeight = Math.max(260, viewportHeight);

  const enrichedDays = schedule.map((dayItem) => {
    const rangeLabels = dayItem.ranges.map((r) => formatRange(r));
    let allDone = false;
    if (completedTasks) {
      allDone =
        dayItem.ranges.length > 0 &&
        dayItem.ranges.every((_, idx) => {
          const v = completedTasks[`${dayItem.dayNumber}:${idx}`];
          return Boolean(v) && v !== 'skipped';
        });
    }
    return {
      ...dayItem,
      rangeLabels,
      isToday: isStartedPlan && dayItem.date === today,
      allDone
    };
  });

  const todayIdx = enrichedDays.findIndex((d) => d.date === today);

  containerEl.innerHTML = `
    <div class="schedule-overview-box">
      <div class="schedule-overview-head">
        <span class="annual-rate-pill">✨ 一年约读 <strong>${metrics.annualText}</strong> 遍全本圣经</span>
        <span class="schedule-date-span">${metrics.startDate} 至 ${metrics.endDate}</span>
      </div>
      <div class="schedule-overview-detail">${escHtml(metrics.summaryLine)}</div>
      <div class="schedule-overview-sub">预计每日阅读耗时：约 ${metrics.estMinutes} 分钟/天</div>
      ${scopeSummary ? `<div class="schedule-overview-scope">📖 ${escHtml(scopeSummary)}</div>` : ''}
    </div>

    <div class="schedule-quickbar">
      <span class="schedule-count-tip" data-sv="count-tip">完整日程：共 ${totalDays} 天（第 1 ～ ${totalDays} 天）</span>
    </div>

    <div class="schedule-vlist-wrap">
      <div class="schedule-vlist-viewport" data-sv="viewport" style="max-height:${effectiveVpHeight}px;">
        <div class="schedule-days-list" data-sv="list"></div>
      </div>
      <div class="schedule-fast-scrubber" data-sv="scrubber" title="按住上下拖动快速翻阅日程" aria-label="按住上下拖动快速翻阅日程">
        <div class="schedule-fast-track" data-sv="track">
          <div class="schedule-fast-thumb" data-sv="thumb">
            <span class="schedule-fast-grip"></span>
          </div>
        </div>
      </div>
    </div>
    <div class="schedule-pager" data-sv="pager"></div>
  `;

  const viewport = containerEl.querySelector('[data-sv="viewport"]');
  const listEl = containerEl.querySelector('[data-sv="list"]');
  const scrubberEl = containerEl.querySelector('[data-sv="scrubber"]');
  const trackEl = containerEl.querySelector('[data-sv="track"]');
  const thumbEl = containerEl.querySelector('[data-sv="thumb"]');
  const bubbleEl = containerEl.querySelector('[data-sv="bubble"]');
  const pagerEl = containerEl.querySelector('[data-sv="pager"]');

  let curPage = 1;
  let highlightDayNum = selectableDay && selectedDayNumber > 0
    ? selectedDayNumber
    : (isStartedPlan && todayIdx >= 0 ? todayIdx + 1 : 0);

  let lastVirtStart = -1;
  let lastVirtEnd = -1;
  let virtRaf = 0;

  function isVirtualMode() {
    return showAllDays && enrichedDays.length > VIRTUAL_THRESHOLD;
  }

  function renderRowHtml(item) {
    const rangesHtml = item.ranges.length
      ? item.ranges
          .map((r, rIdx) => {
            const label = escHtml(item.rangeLabels[rIdx]);
            if (isStartedPlan && planId) {
              return `<button type="button" class="schedule-range-link" data-sv-read="plan" data-day="${item.dayNumber}" data-idx="${rIdx}">${label}</button>`;
            }
            return `<button type="button" class="schedule-range-link" data-sv-read="free" data-book="${r.bookId}" data-ch="${r.start}">${label}</button>`;
          })
          .join('')
      : '<span class="schedule-rest-tag" style="color:var(--muted);font-size:12.5px;">自由默想 / 复习日</span>';

    const cls = [
      'schedule-day-row',
      item.isToday ? 'is-today' : '',
      item.allDone ? 'is-done' : '',
      highlightDayNum === item.dayNumber ? 'is-hl' : '',
      selectableDay ? 'is-selectable' : '',
      selectableDay && highlightDayNum === item.dayNumber ? 'is-selected-jump' : ''
    ]
      .filter(Boolean)
      .join(' ');

    const setTodayBtnHtml =
      allowSetToday && isStartedPlan && planId && !item.isToday
        ? `<button type="button" class="schedule-set-today-btn" data-sv-set-today="${item.dayNumber}">设为今日</button>`
        : '';

    const remarkText = showExternalRemarks && typeof item.remark === 'string' ? item.remark.trim() : '';
    const remarkHtml = remarkText
      ? `<div class="plan-day-remark schedule-day-remark"><span class="plan-day-remark-tag">备注</span><div class="plan-day-remark-text">${escHtml(remarkText)}</div></div>`
      : '';

    return `
      <div class="${cls}" data-day-num="${item.dayNumber}">
        <div class="schedule-day-head">
          <div class="schedule-day-left">
            <strong class="schedule-day-num">第 ${item.dayNumber} 天</strong>
            <span class="schedule-day-date">(${item.date})</span>
            ${item.isToday ? '<span class="schedule-today-tag">今日</span>' : ''}
            ${item.allDone ? '<span class="schedule-done-tag">✓ 已完成</span>' : ''}
          </div>
          ${setTodayBtnHtml}
        </div>
        <div class="schedule-day-right">${rangesHtml}</div>
        ${remarkHtml}
      </div>
    `;
  }

  let cachedVpH = effectiveVpHeight;
  let cachedTrackH = Math.max(180, effectiveVpHeight - 16);
  let pagerInitialized = false;

  function renderVirtualSlice(force = false) {
    const len = enrichedDays.length;
    if (!len) {
      listEl.innerHTML = '<div class="empty-box" style="padding:28px 12px;">暂无日程数据</div>';
      pagerEl.innerHTML = '';
      return;
    }
    if (force || !cachedVpH) {
      cachedVpH = viewport.clientHeight || effectiveVpHeight;
    }
    const { start, end, topPad, bottomPad } = computeVirtualSlice(
      len,
      viewport.scrollTop,
      cachedVpH,
      VIRTUAL_ROW_HEIGHT,
      VIRTUAL_OVERSCAN
    );
    // 仅当滚动跨越安全缓冲带（或到达首尾边界）时才重建 DOM，大幅降低滑动掉帧
    const nearEdge = (start === 0 && lastVirtStart !== 0) || (end === len && lastVirtEnd !== len);
    if (!force && !nearEdge && lastVirtStart >= 0 && Math.abs(start - lastVirtStart) < 6 && Math.abs(end - lastVirtEnd) < 6) {
      return;
    }
    lastVirtStart = start;
    lastVirtEnd = end;

    const sliceHtml = enrichedDays.slice(start, end).map(renderRowHtml).join('');
    listEl.innerHTML = `
      <div class="schedule-vlist-spacer" style="height:${topPad}px" aria-hidden="true"></div>
      ${sliceHtml}
      <div class="schedule-vlist-spacer" style="height:${bottomPad}px" aria-hidden="true"></div>
    `;
    if (!pagerInitialized || force) {
      pagerInitialized = true;
      pagerEl.innerHTML = `
        <span class="schedule-pager-info">
          完整日程直滑浏览 · 共 ${len} 天（拖动右侧滑块可快速翻阅）
        </span>
      `;
    }
    syncScrubberThumb(force);
  }

  function renderPage(scrollToHighlight = false) {
    const len = enrichedDays.length;
    if (!len) {
      listEl.innerHTML = '<div class="empty-box" style="padding:28px 12px;">暂无日程数据</div>';
      pagerEl.innerHTML = '';
      return;
    }

    if (isVirtualMode()) {
      if (scrollToHighlight && highlightDayNum) {
        const hlIdx = enrichedDays.findIndex((d) => d.dayNumber === highlightDayNum);
        if (hlIdx >= 0) {
          const vpH = viewport.clientHeight || effectiveVpHeight;
          viewport.scrollTop = Math.max(0, hlIdx * VIRTUAL_ROW_HEIGHT - Math.floor(vpH / 2) + Math.floor(VIRTUAL_ROW_HEIGHT / 2));
        }
      } else {
        viewport.scrollTop = 0;
      }
      renderVirtualSlice(true);
      return;
    }

    const effectivePageSize = showAllDays ? Math.max(len, 1) : PAGE_SIZE;
    const totalPages = Math.max(1, Math.ceil(len / effectivePageSize));
    curPage = Math.max(1, Math.min(totalPages, curPage));
    const startIdx = (curPage - 1) * effectivePageSize;
    const endIdx = Math.min(len, startIdx + effectivePageSize);
    const slice = enrichedDays.slice(startIdx, endIdx);

    listEl.innerHTML = slice.map(renderRowHtml).join('');

    pagerEl.innerHTML = `
      <span class="schedule-pager-info">
        ${totalPages > 1 ? `第 ${curPage} / ${totalPages} 页 · ` : ''}显示第 ${startIdx + 1}～${endIdx} 天（共 ${len} 天）
      </span>
      ${
        totalPages > 1
          ? `<div class="schedule-pager-btns">
              <button type="button" class="btn btn-sm btn-outline" data-sv-page="1" ${curPage <= 1 ? 'disabled' : ''}>首页</button>
              <button type="button" class="btn btn-sm btn-outline" data-sv-page="${curPage - 1}" ${curPage <= 1 ? 'disabled' : ''}>‹ 上一页</button>
              <button type="button" class="btn btn-sm btn-outline" data-sv-page="${curPage + 1}" ${curPage >= totalPages ? 'disabled' : ''}>下一页 ›</button>
              <button type="button" class="btn btn-sm btn-outline" data-sv-page="${totalPages}" ${curPage >= totalPages ? 'disabled' : ''}>末页</button>
             </div>`
          : ''
      }
    `;

    if (scrollToHighlight && highlightDayNum) {
      const rowEl = listEl.querySelector(`[data-day-num="${highlightDayNum}"]`);
      if (rowEl) {
        try { rowEl.scrollIntoView({ block: 'center' }); } catch { rowEl.scrollIntoView(); }
      }
    } else {
      viewport.scrollTop = 0;
    }
    requestAnimationFrame(syncScrubberThumb);
  }

  function syncScrubberThumb(refreshLayout = false) {
    if (!scrubberEl || !trackEl || !thumbEl) return;
    if (refreshLayout || !cachedVpH) cachedVpH = viewport.clientHeight || effectiveVpHeight;
    if (refreshLayout || !cachedTrackH) cachedTrackH = trackEl.clientHeight || Math.max(180, effectiveVpHeight - 16);
    const scrollH = isVirtualMode() ? enrichedDays.length * VIRTUAL_ROW_HEIGHT : viewport.scrollHeight;
    const maxScroll = Math.max(0, scrollH - cachedVpH);
    if (maxScroll <= 16 || enrichedDays.length <= 5) {
      scrubberEl.classList.add('is-hidden');
      return;
    }
    scrubberEl.classList.remove('is-hidden');
    const trackH = cachedTrackH;
    const thumbH = Math.max(40, Math.min(72, Math.round((cachedVpH / Math.max(scrollH, 1)) * trackH)));
    const ratio = Math.max(0, Math.min(1, viewport.scrollTop / maxScroll));
    const topPx = Math.round(ratio * Math.max(0, trackH - thumbH));
    thumbEl.style.height = `${thumbH}px`;
    thumbEl.style.transform = `translate3d(0, ${topPx}px, 0)`;
    // 滑杆旁不显示「第几天」气泡，保持拖动切换日程简洁顺滑
  }

  let scrubRaf = 0;
  function scrubToClientY(clientY) {
    if (!trackEl) return;
    const rect = trackEl.getBoundingClientRect();
    if (rect.height <= 0) return;
    cachedTrackH = rect.height;
    const ratio = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    const scrollH = isVirtualMode() ? enrichedDays.length * VIRTUAL_ROW_HEIGHT : viewport.scrollHeight;
    const maxScroll = Math.max(0, scrollH - (cachedVpH || viewport.clientHeight || effectiveVpHeight));
    viewport.scrollTop = Math.round(ratio * maxScroll);
    syncScrubberThumb(false);
    if (isVirtualMode() && !scrubRaf) {
      scrubRaf = requestAnimationFrame(() => {
        scrubRaf = 0;
        renderVirtualSlice(false);
      });
    }
  }

  if (scrubberEl) {
    let dragging = false;
    const onMove = (clientY) => {
      if (!dragging) return;
      scrubToClientY(clientY);
    };
    const stopDrag = () => {
      if (!dragging) return;
      dragging = false;
      scrubberEl.classList.remove('is-dragging');
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', stopDrag);
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('touchend', stopDrag);
      window.removeEventListener('touchcancel', stopDrag);
    };
    const onMouseMove = (e) => {
      e.preventDefault();
      onMove(e.clientY);
    };
    const onTouchMove = (e) => {
      if (!e.touches || !e.touches.length) return;
      e.preventDefault();
      onMove(e.touches[0].clientY);
    };

    scrubberEl.addEventListener('mousedown', (e) => {
      e.preventDefault();
      dragging = true;
      scrubberEl.classList.add('is-dragging');
      scrubToClientY(e.clientY);
      window.addEventListener('mousemove', onMouseMove);
      window.addEventListener('mouseup', stopDrag);
    });
    scrubberEl.addEventListener(
      'touchstart',
      (e) => {
        if (!e.touches || !e.touches.length) return;
        e.preventDefault();
        dragging = true;
        scrubberEl.classList.add('is-dragging');
        scrubToClientY(e.touches[0].clientY);
        window.addEventListener('touchmove', onTouchMove, { passive: false });
        window.addEventListener('touchend', stopDrag);
        window.addEventListener('touchcancel', stopDrag);
      },
      { passive: false }
    );
  }

  viewport.addEventListener(
    'scroll',
    () => {
      if (virtRaf) return;
      virtRaf = requestAnimationFrame(() => {
        virtRaf = 0;
        if (isVirtualMode()) renderVirtualSlice(false);
        syncScrubberThumb(false);
      });
    },
    { passive: true }
  );

  function jumpToIndex(idx, targetDayNumber) {
    if (idx < 0 || idx >= enrichedDays.length) return;
    highlightDayNum = targetDayNumber;
    if (isVirtualMode()) {
      const vpH = viewport.clientHeight || effectiveVpHeight;
      viewport.scrollTop = Math.max(0, idx * VIRTUAL_ROW_HEIGHT - Math.floor(vpH / 2) + Math.floor(VIRTUAL_ROW_HEIGHT / 2));
      renderVirtualSlice(true);
      return;
    }
    const effSize = showAllDays ? Math.max(enrichedDays.length, 1) : PAGE_SIZE;
    curPage = Math.floor(idx / effSize) + 1;
    renderPage(true);
  }

  containerEl.addEventListener('click', (ev) => {
    const pageBtn = ev.target.closest('[data-sv-page]');
    if (pageBtn && !pageBtn.disabled) {
      curPage = Number(pageBtn.dataset.svPage) || 1;
      renderPage(false);
      return;
    }

    const setTodayBtn = ev.target.closest('[data-sv-set-today]');
    if (setTodayBtn && isStartedPlan && planId) {
      const targetDay = Number(setTodayBtn.dataset.svSetToday);
      if (onBeforeJump) onBeforeJump();
      if (typeof onSetToday === 'function') onSetToday(planId, targetDay);
      return;
    }

    if (selectableDay) {
      const rowEl = ev.target.closest('.schedule-day-row[data-day-num]');
      if (rowEl && !ev.target.closest('[data-sv-set-today]')) {
        const pickedDay = Number(rowEl.dataset.dayNum);
        if (pickedDay > 0) {
          highlightDayNum = pickedDay;
          listEl.querySelectorAll('.schedule-day-row').forEach((r) => {
            const isMatch = Number(r.dataset.dayNum) === pickedDay;
            r.classList.toggle('is-hl', isMatch);
            r.classList.toggle('is-selected-jump', isMatch);
          });
          if (typeof onSelectDay === 'function') onSelectDay(pickedDay);
          return;
        }
      }
    }

    const readBtn = ev.target.closest('[data-sv-read]');
    if (readBtn) {
      if (onBeforeJump) onBeforeJump();
      if (readBtn.dataset.svRead === 'plan' && planId) {
        const dayNum = Number(readBtn.dataset.day);
        const rIdx = Number(readBtn.dataset.idx);
        if (typeof onReadPlan === 'function') onReadPlan(planId, dayNum, rIdx);
      } else if (typeof onReadFree === 'function') {
        onReadFree(readBtn.dataset.book, Number(readBtn.dataset.ch) || 1);
      }
    }
  });

  if (selectableDay && highlightDayNum > 0) {
    const idx = enrichedDays.findIndex((d) => d.dayNumber === highlightDayNum);
    if (idx >= 0) jumpToIndex(idx, highlightDayNum);
    else renderPage(false);
  } else if (isStartedPlan && todayIdx >= 0) {
    jumpToIndex(todayIdx, todayIdx + 1);
  } else {
    renderPage(false);
  }

  return {
    selectDay(dayNum, scroll = true) {
      const idx = enrichedDays.findIndex((d) => d.dayNumber === dayNum);
      if (idx >= 0) {
        highlightDayNum = dayNum;
        if (isVirtualMode()) {
          if (scroll) {
            const vpH = viewport.clientHeight || effectiveVpHeight;
            viewport.scrollTop = Math.max(0, idx * VIRTUAL_ROW_HEIGHT - Math.floor(vpH / 2) + Math.floor(VIRTUAL_ROW_HEIGHT / 2));
          }
          renderVirtualSlice(true);
        } else {
          const effSize = showAllDays ? Math.max(enrichedDays.length, 1) : PAGE_SIZE;
          curPage = Math.floor(idx / effSize) + 1;
          renderPage(scroll);
        }
      }
    }
  };
}
