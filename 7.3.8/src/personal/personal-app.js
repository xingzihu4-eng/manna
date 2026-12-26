/**
 * 同行读经 · 个人版 Web App / PWA 主控制器
 * 统一编排五大主栏目：今日 | 圣经 | 计划 | 记录（打卡流水 + 66卷阅读进度 + 划线笔记） | 我的
 */
import {
  BOOKS,
  BOOK_MAP,
  OT_CATEGORIES,
  NT_CATEGORIES,
  TOTAL_CHAPTERS,
  todayKey,
  addDays,
  formatFullDate,
  formatShortDate,
  formatRange,
  formatPlainChaptersCopyText,
  normalizeRanges,
  countRangeChapters,
  matchBookQuery
} from './books-meta.js?v=738';
import {
  HIGHLIGHT_COLORS,
  loadAllState,
  persistV2,
  saveDayRecord,
  mergeRangesIntoDay,
  removeChapterFromDay,
  deleteDayRecord,
  computeReadingStats,
  computePeriodProgressStats,
  countDayRecordChapters,
  shouldShowBackupReminder,
  exportFullBackup,
  importFullBackup
} from './storage.js?v=738';
import { loadBibleIndex, loadChapter, countCachedBooks, cacheEntireBibleOffline } from './bible-db.js?v=738';
import { ScrollLockManager } from './scroll-lock.js?v=738';
import { PLAN_CATALOG, PLAN_CATALOG_MAP, PLAN_CATEGORIES, planMatchesCategory } from './plan-catalog.js?v=738';
import {
  SPEED_PRESETS,
  CUSTOM_METHODS_META,
  GENRE_POOL,
  DEFAULT_WEEKDAY_GENRES,
  HORNER_PRESET_TEMPLATES,
  TRACK_SCOPE_OPTIONS,
  AUTHOR_THEME_BUNDLES,
  CUSTOM_SCOPE_GROUPS,
  buildWeightMapFromIndex,
  computeScheduleMetrics,
  getPresetTemplateMetrics,
  buildScaledPresetPreview,
  previewMidPlanSpeedChange,
  jumpPlanToDay,
  createPresetPlanInstance,
  normalizeBookCounts,
  generateCustomSchedule,
  createCustomPlanInstance,
  isExternalImportPlan,
  canPlanShowRemarks,
  evaluatePlanProgress,
  pausePlanInstance,
  resumePausedPlan,
  applyCatchUp,
  encodePlanQrCode,
  encodePlanShareCode,
  encodeRecordShareCode,
  isRecordShareCode,
  decodePlanShareCode,
  getPlanShareSummary,
  findDuplicatePlan,
  generateReminderIcs
} from './plan-engine.js?v=738';
import {
  renderPlanQrPoster,
  decodePlanQrFromFile,
  scanQrFromVideoFrame,
  saveQrPosterToAlbum,
  shareQrPosterImage
} from './qr-share.js?v=738';
import { createReaderController, escHtml, compactVerseNums } from './reader-view.js?v=738';
import { initStatusBarMetrics, setReaderImmersiveState } from './immersive-bar.js?v=738';
import { createBooksController } from './books-view.js?v=738';
import { loadBooksLocalState, getBookTextHighlightGroups, getBookBookmarks, removeBookBookmark } from './books-library.js?v=738';
import { mountFullScheduleViewer as mountScheduleViewerModule } from './schedule-viewer.js?v=738';
import {
  loadSpreadsheetForImport,
  analyzeExcelSheet,
  parseBibleRangesFromText,
  buildPlanFromExcelItems
} from './excel-plan-importer.js?v=738';
import {
  buildReadingReportData,
  buildReportHtmlDocument,
  buildReportExcelSheets,
  buildReportExcelBytes,
  renderReportPosterPng,
  generateReportPdfArtifact,
  shareReportArtifact
} from './report-exporter.js?v=738';

const DAILY_DEVOTIONAL_VERSES = [
  { text: '你的话是我脚前的灯，是我路上的光。', ref: '诗篇 119:105', bookId: 'PSA', ch: 119, vStart: 105, vEnd: 105 },
  { text: '惟喜爱耶和华的律法，昼夜思想，这人便为有福！', ref: '诗篇 1:2', bookId: 'PSA', ch: 1, vStart: 2, vEnd: 2 },
  { text: '你要专心仰赖耶和华，不可倚靠自己的聪明，在你一切所行的事上都要认定他，他必指引你的路。', ref: '箴言 3:5-6', bookId: 'PRO', ch: 3, vStart: 5, vEnd: 6 },
  { text: '这律法书不可离开你的口，总要昼夜思想，好使你谨守遵行这书上所写的一切话。如此，你的道路就可以亨通，凡事顺利。', ref: '约书亚记 1:8', bookId: 'JOS', ch: 1, vStart: 8, vEnd: 8 },
  { text: '圣经都是　神所默示的，于教训、督责、使人归正、教导人学义都是有益的，叫属　神的人得以完全，预备行各样的善事。', ref: '提摩太后书 3:16-17', bookId: '2TI', ch: 3, vStart: 16, vEnd: 17 },
  { text: '草必枯干，花必凋残，惟有我们　神的话必永远立定。', ref: '以赛亚书 40:8', bookId: 'ISA', ch: 40, vStart: 8, vEnd: 8 },
  { text: '你们要尝尝主恩的滋味，便知道他是美善；投靠他的人有福了！', ref: '诗篇 34:8', bookId: 'PSA', ch: 34, vStart: 8, vEnd: 8 }
];

const WEEKDAY_NAMES = ['一', '二', '三', '四', '五', '六', '日'];

function getMondayOfDate(dStr) {
  const dow = new Date(dStr + 'T12:00:00Z').getUTCDay();
  return addDays(dStr, -((dow + 6) % 7));
}

/** 计算指定年月 YYYY-MM 的日历网格（周日为首列） */
function buildMonthGrid(ymStr) {
  const [y, m] = ymStr.split('-').map(Number);
  const firstDow = new Date(Date.UTC(y, m - 1, 1)).getUTCDay(); // 0=周日 .. 6=周六
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cells = [];
  for (let i = 0; i < firstDow; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) {
    cells.push(`${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
  }
  return { year: y, month: m, cells };
}

function shiftMonth(ymStr, delta) {
  const [y, m] = ymStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
}

async function copyText(text) {
  if (window.AndroidHost && typeof window.AndroidHost.copyText === 'function') {
    window.AndroidHost.copyText(text);
    return true;
  }
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {}
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.left = '-9999px';
  ta.style.top = '0';
  ta.style.opacity = '0';
  ta.style.fontSize = '16px';
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  try {
    ta.setSelectionRange(0, text.length);
  } catch {}
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {}
  ta.remove();
  return ok;
}

(function bootstrapApp() {
  const loaded = loadAllState();
  const appState = {
    v1: loaded.v1,
    v2: loaded.v2,
    v1Error: loaded.v1Error,
    activeTab: 'today', // 'today' | 'bible' | 'plans' | 'records' | 'settings'
    // 计划页子状态（多计划各自独立维护选中日期、月历月份与日历展开态）
    planSubTab: 'my', // 'my' | 'discover' | 'custom' | 'together'
    planCatalogCat: '全部',
    planCalMonth: todayKey().slice(0, 7),
    planSelectedDate: todayKey(),
    planSelectedDates: {},
    planCalMonths: {},
    expandedPlanCals: {},
    planStripScrollLeft: {},
    // 自定义计划表单草稿（覆盖全部 7 大读经方法）
    customDraft: {
      customMethod: '', // '' (未选) | 'sequential' | 'dualTrack' | 'genreRotation' | 'hornerMultiTrack' | 'anchorDevotional' | 'immersion' | 'timelineTheme'
      title: '我的专属读经计划',
      startDate: todayKey(),
      bookCounts: Object.fromEntries(BOOKS.map((b) => [b.id, 1])),
      mode: 'byDays',
      targetDays: 365,
      dailyChapters: 4,
      weekdays: [1, 2, 3, 4, 5, 6, 7],
      orderMode: 'alternating',
      booksExpanded: false,
      booksFilter: 'all',
      // 方法 ③：星期体裁轮读法
      weekdayGenres: { ...DEFAULT_WEEKDAY_GENRES },
      genreChaptersPerDay: 2,
      genreTotalDays: 365,
      // 方法 ④：多轨循环轮转法（默认霍纳十轨）
      hornerPresetKey: 'horner10',
      multiTracks: JSON.parse(JSON.stringify(HORNER_PRESET_TEMPLATES.horner10.tracks)),
      hornerStopMode: 'fixedDays', // 'fixedDays' | 'rounds'
      hornerDays: 365,
      hornerRounds: 1,
      // 方法 ⑤：主线 + 每日灵修伴读法
      addDailyPsalm: true,
      dailyPsalmCount: 1,
      addDailyProverbs: true,
      proverbsMode: 'byDate', // 'byDate' | 'sequential'
      // 方法 ⑥：单卷浸泡精读法
      immersionMode: 'byRounds', // 'byRounds' | 'byDays'
      immersionList: [
        { bookId: 'JHN', rounds: 5, days: 21 },
        { bookId: 'ROM', rounds: 5, days: 30 },
        { bookId: 'EPH', rounds: 7, days: 14 }
      ],
      immersionDailyChapters: 3,
      wholeShortBookDaily: true,
      // 方法 ⑦：历史时间线 / 作者主题串联法
      timelineSubMode: 'timeline', // 'timeline' | 'theme'
      themeBookQueue: ['LUK', 'ACT', 'JHN', '1JN', '2JN', '3JN', 'REV']
    },
    // 记录页子状态（合并原「我的记录」+ 原第三栏「阅读进度」+「划线与笔记」）
    recordSubTab: 'log', // 'log' | 'progress'
    settingsSubTab: 'main', // 'main' (主页面) | 'reflections' (读经心得页) | 'settings' (设置与备份页)
    todayPlanViewDate: todayKey(),
    todayPlanDayIndex: {},
    recordCalMonth: todayKey().slice(0, 7),
    recordSelectedDate: todayKey(),
    progressFilter: 'all', // 'all' | '旧约' | '新约' | 'unread' | 'done'
    progressRangeMode: 'all', // 'all' | 'week' | 'month' | 'year' | 'custom'
    progressTestamentView: '', // '' | '旧约' | '新约'
    progressMonthSelectedDate: todayKey(),
    progressWeekSelectedDate: todayKey(),
    progressWeekStart: getMondayOfDate(todayKey()),
    progressMonth: todayKey().slice(0, 7),
    progressYear: Number(todayKey().slice(0, 4)),
    progressCustomStart: todayKey().slice(0, 7) + '-01',
    progressCustomEnd: todayKey(),
    expandedBookId: '',

    reflectionsSearchQuery: '',
    reflectionsMonthFilter: '',
    customMethodsExpanded: false,
    lastRenderedTab: '',
    // 缓存统计与字数索引
    cachedBooksCount: 0,
    cachingBusy: false,
    cachingProgressText: '',
    weightMap: null
  };

  // 应用初始主题（并同步通知 Android 原生状态栏变色与深浅色图标切换）
  function applyThemeToDom(theme) {
    const valid = ['paper', 'warmpaper', 'sepia', 'night'].includes(theme) ? theme : 'paper';
    document.documentElement.setAttribute('data-theme', valid);
    const barColors = { paper: '#f6f5f0', warmpaper: '#FBF7EC', sepia: '#efe6d5', night: '#141a17' };
    const barHex = barColors[valid] || '#FBF7EC';
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', barHex);
    }
    if (window.AndroidHost && typeof window.AndroidHost.setStatusBar === 'function') {
      try {
        window.AndroidHost.setStatusBar(barHex, valid !== 'night');
      } catch {}
    }
  }
  applyThemeToDom(appState.v2.readerPrefs.theme);

  // 异步加载字数索引与离线缓存统计
  loadBibleIndex().then((idx) => {
    if (idx) appState.weightMap = buildWeightMapFromIndex(idx);
  });
  countCachedBooks().then((cnt) => {
    appState.cachedBooksCount = cnt;
    if (appState.activeTab === 'settings') renderActiveView();
  });

  // 轻提示 Toast
  let toastTimer = null;
  function showToast(msg) {
    let el = document.getElementById('appToast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'appToast';
      el.className = 'toast-container';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.style.opacity = '1';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.style.opacity = '0';
    }, 2300);
  }

  // 通用弹窗控制器（v6.8.4：统一接入全局引用计数滚动锁，彻底杜绝弹窗/子页滚动穿透）
  let activeModalOnClose = null;
  let modalScrollLocked = false;
  function openModal({ title, bodyHtml, footHtml = '', footerHtml = '', onMount = null, onClose = null }) {
    const finalFootHtml = footHtml || footerHtml;
    closeModal();
    activeModalOnClose = typeof onClose === 'function' ? onClose : null;
    const mask = document.createElement('div');
    mask.className = 'modal-mask';
    mask.id = 'globalModalMask';
    mask.innerHTML = `
      <div class="modal-panel" role="dialog" aria-modal="true" aria-label="${escHtml(title)}">
        <div class="modal-head">
          <h3>${escHtml(title)}</h3>
          <button type="button" class="icon-btn" style="width:30px;height:30px;" data-modal-close aria-label="关闭弹窗">✕</button>
        </div>
        <div class="modal-body">${bodyHtml}</div>
        ${finalFootHtml ? `<div class="modal-foot">${finalFootHtml}</div>` : ''}
      </div>
    `;
    const openedAt = performance.now();
    mask.addEventListener('click', (ev) => {
      const targetEl = ev.target && ev.target.nodeType === 1 ? ev.target : ev.target?.parentElement;
      if (targetEl?.closest?.('[data-modal-close]')) {
        closeModal();
        return;
      }
      if (ev.target === mask) {
        // 防止移动端 touchend 同步打开弹窗后，10~50ms 内补发的合成 click 穿透命中遮罩导致弹窗秒关
        if (performance.now() - openedAt < 380) return;
        closeModal();
      }
    });
    document.body.appendChild(mask);
    if (!modalScrollLocked) {
      ScrollLockManager.lock();
      modalScrollLocked = true;
    }
    ScrollLockManager.bindTouchGuard(mask, '.picker-swipe-pane, .modal-body');
    if (onMount) onMount(mask.querySelector('.modal-panel'));
  }

  function closeModal() {
    if (activeModalOnClose) {
      const fn = activeModalOnClose;
      activeModalOnClose = null;
      try {
        fn();
      } catch {
        // ignore cleanup error
      }
    }
    const existing = document.getElementById('globalModalMask');
    if (existing) existing.remove();
    if (modalScrollLocked) {
      modalScrollLocked = false;
      ScrollLockManager.unlock();
    }
  }

  // 更新 V2 状态并持久化
  function updateV2(updater, opts = {}) {
    const next = typeof updater === 'function' ? updater(appState.v2) : updater;
    appState.v2 = persistV2(next);
    if (!opts.silent && appState.activeTab !== 'bible') {
      renderActiveView();
    }
  }

  function setTheme(theme) {
    applyThemeToDom(theme);
    updateV2((v2) => ({
      ...v2,
      readerPrefs: { ...v2.readerPrefs, theme }
    }), { silent: true });
    syncThemePills();
  }

  function syncThemePills() {
    const cur = appState.v2.readerPrefs.theme;
    document.querySelectorAll('[data-global-theme]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.globalTheme === cur);
    });
  }

  /** 检查今天是否已有读经打卡记录（至少 1 章） */
  function hasReadToday() {
    const today = todayKey();
    const rec = appState.v1.records.find((r) => r.date === today);
    return Boolean(rec && countDayRecordChapters(rec) > 0);
  }

  /** 将今日已读状态与提醒时间同步到手机系统日历（v6.3.0：今日读完自动跳过今晚，从明天起继续每日提醒） */
  function syncNativeReminderState(requestPermIfMissing = false) {
    if (!window.AndroidHost || typeof window.AndroidHost.syncCalendarReminder !== 'function') return;
    const readDate = hasReadToday() ? todayKey() : '';
    const rem = appState.v2.reminder || {};
    const [hhStr, mmStr] = String(rem.time || '20:00').split(':');
    const hh = Number(hhStr);
    const mm = Number(mmStr);
    try {
      window.AndroidHost.syncCalendarReminder(
        Boolean(rem.enabled),
        Number.isFinite(hh) ? hh : 20,
        Number.isFinite(mm) ? mm : 0,
        readDate,
        Boolean(requestPermIfMissing)
      );
    } catch {}
  }

  /** 判断当前是否为苹果端（iOS / iPadOS，含桌面模式 Safari）；Android APK 恒返回 false */
  function isAppleIosDevice() {
    if (typeof navigator === 'undefined') return false;
    if (typeof window !== 'undefined' && window.AndroidHost) return false;
    const ua = navigator.userAgent || '';
    return /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }

  /** 网页端前台横幅提示（仅非 APK、非 iOS 浏览器打开页面时使用） */
  let reminderBannerTimer = null;
  function showInAppReminderPopup(title, body) {
    if (isAppleIosDevice()) return;
    let banner = document.getElementById('inAppReminderBanner');
    if (banner) banner.remove();
    banner = document.createElement('div');
    banner.id = 'inAppReminderBanner';
    banner.className = 'inapp-reminder-banner';
    banner.innerHTML = `
      <div class="inapp-reminder-icon">📖</div>
      <div class="inapp-reminder-body">
        <div class="inapp-reminder-title">${escHtml(title)}</div>
        <div class="inapp-reminder-desc">${escHtml(body)}</div>
      </div>
      <div class="inapp-reminder-actions">
        <button type="button" class="btn btn-sm btn-primary" data-rem-go>去读经</button>
        <button type="button" class="icon-btn" style="width:28px;height:28px;" data-rem-close aria-label="关闭提醒">✕</button>
      </div>
    `;
    document.body.appendChild(banner);
    requestAnimationFrame(() => banner.classList.add('is-visible'));
    const dismiss = () => {
      banner.classList.remove('is-visible');
      setTimeout(() => banner.remove(), 220);
    };
    banner.querySelector('[data-rem-close]')?.addEventListener('click', dismiss);
    banner.querySelector('[data-rem-go]')?.addEventListener('click', () => {
      dismiss();
      navigateTab('today');
    });
    clearTimeout(reminderBannerTimer);
    reminderBannerTimer = setTimeout(dismiss, 8000);
  }

  function getReminderStatusText(enabled, timeVal) {
    if (!enabled) return '当前已关闭（打开开关后会自动写入手机系统日历）';
    if (window.AndroidHost && typeof window.AndroidHost.getCalendarReminderStatus === 'function') {
      try {
        const nativeMsg = String(window.AndroidHost.getCalendarReminderStatus() || '').trim();
        if (nativeMsg) return nativeMsg;
      } catch {}
    }
    return hasReadToday()
      ? `已连接系统日历 · 今日已读，今晚免打扰（明天 ${timeVal} 继续）`
      : `已连接系统日历 · 每日 ${timeVal} 准点提醒（今日未读）`;
  }

  /** 通用每日读经提醒设置卡片（v6.3.0：紧凑时间方框 + 手机系统日历动态同步，默认关闭；v7.1.6：iOS 端完全隐藏） */
  function renderDailyReminderCardHtml() {
    if (isAppleIosDevice()) return '';
    const rem = appState.v2.reminder || {};
    const timeVal = /^\d{2}:\d{2}$/.test(String(rem.time || '')) ? String(rem.time) : '20:00';
    const enabled = Boolean(rem.enabled);
    const isApk = Boolean(window.AndroidHost);
    const statusText = getReminderStatusText(enabled, timeVal);

    let bgHealthHtml = '';
    if (isApk && enabled) {
      let calPermOk = true;
      try {
        if (typeof window.AndroidHost.hasCalendarPermission === 'function') {
          calPermOk = Boolean(window.AndroidHost.hasCalendarPermission());
        }
      } catch {}
      if (calPermOk) {
        bgHealthHtml = `
          <div class="reminder-bg-health">
            <div class="reminder-bg-title">📅 已接管至手机系统日历</div>
            <div class="reminder-bg-sub">断网、划掉后台或重启手机都会准时提醒；今天读完经打卡后会自动跳过今晚，从明天起继续每日提醒。如需更换铃声，可在手机「系统日历」通知设置中自定义。</div>
            <div class="reminder-bg-chips">
              <button type="button" class="bg-check-chip ok" data-act="open-system-calendar">
                📅 在系统日历中查看 ›
              </button>
              <button type="button" class="bg-check-chip ok" data-act="resync-calendar-reminder">
                ↻ 立即重新同步
              </button>
            </div>
          </div>
        `;
      } else {
        bgHealthHtml = `
          <div class="reminder-bg-health">
            <div class="reminder-bg-title">⚠ 需要授予日历权限</div>
            <div class="reminder-bg-sub">授予日历读写权限后，App 才能把提醒写入手机系统日历，并在今日读完后自动跳过今晚提醒。</div>
            <div class="reminder-bg-chips">
              <button type="button" class="bg-check-chip warn" data-act="request-calendar-perm">
                ⚠ 立即授权日历权限 ›
              </button>
              <button type="button" class="bg-check-chip warn" data-act="open-app-settings">
                去系统设置开启 ›
              </button>
            </div>
          </div>
        `;
      }
    } else if (!isApk && enabled) {
      bgHealthHtml = `
        <div class="reminder-bg-health">
          <div class="reminder-bg-title">系统日历提醒说明</div>
          <div class="reminder-bg-sub">当前为网页版，仅在打开页面时弹出横幅提醒；安装 Android APK 后将自动写入手机系统日历，实现离线、划掉后台也能准时提醒。</div>
        </div>
      `;
    }

    return `
      <div class="card reminder-main-card" data-reminder-card>
        <div class="card-head" style="margin-bottom:8px;">
          <div>
            <h3 class="card-title">每日读经日历提醒</h3>
            <div class="card-sub" style="margin-top:3px;">
              默认关闭。开启后自动同步到手机系统日历；今日读完打卡后自动跳过今晚，不打扰。
            </div>
          </div>
          <button type="button" class="btn btn-sm ${enabled ? 'btn-primary' : 'btn-outline'}" data-act="toggle-daily-reminder" data-rem-toggle-btn>
            ${enabled ? '✓ 已开启' : '已关闭 · 点击开启'}
          </button>
        </div>
        <div class="reminder-status-pill ${enabled ? 'is-on' : ''}" data-rem-status-pill>${escHtml(statusText)}</div>

        <div class="reminder-entry-list">
          <button type="button" class="reminder-entry-box" data-act="open-reminder-time-modal">
            <span class="reminder-entry-label">⏰ 提醒时间</span>
            <span class="reminder-entry-val">
              <strong>${escHtml(timeVal)}</strong>
              <span class="reminder-entry-arrow">›</span>
            </span>
          </button>
        </div>

        ${bgHealthHtml}
      </div>
    `;
  }

  /** 弹出「选择提醒时间」循环双列滑轮弹窗（取消 / 确定） */
  function openReminderTimePickerModal() {
    if (isAppleIosDevice()) return;
    const rem = appState.v2.reminder || {};
    const curTime = /^\d{2}:\d{2}$/.test(String(rem.time || '')) ? String(rem.time) : '20:00';
    let [selHour, selMin] = curTime.split(':').map((n) => Number(n) || 0);

    const buildWheelItems = (count, unit) => {
      const out = [];
      for (let cycle = 0; cycle < 3; cycle++) {
        for (let i = 0; i < count; i++) {
          const label = String(i).padStart(2, '0');
          out.push(`<div class="wheel-item" data-val="${i}">${label}<span>${unit}</span></div>`);
        }
      }
      return out.join('');
    };

    openModal({
      title: '设置提醒时间',
      bodyHtml: `
        <div class="card-sub" style="text-align:center;margin-bottom:8px;">左列滑动选小时 · 右列滑动选分钟（首尾循环）</div>
        <div class="time-wheel-picker" data-modal-time-wheel>
          <div class="time-wheel-highlight" aria-hidden="true"></div>
          <div class="time-wheel-col" data-wheel-col="hour" aria-label="调整小时">
            ${buildWheelItems(24, '时')}
          </div>
          <div class="time-wheel-colon" aria-hidden="true">:</div>
          <div class="time-wheel-col" data-wheel-col="minute" aria-label="调整分钟">
            ${buildWheelItems(60, '分')}
          </div>
        </div>
      `,
      footHtml: `
        <button type="button" class="btn btn-outline" data-modal-close>取消</button>
        <button type="button" class="btn btn-primary" id="btnConfirmReminderTime">确定</button>
      `,
      onMount(panel) {
        const ITEM_H = 40;
        const hourCol = panel.querySelector('[data-wheel-col="hour"]');
        const minCol = panel.querySelector('[data-wheel-col="minute"]');
        if (!hourCol || !minCol) return;

        const updateHighlight = (colEl) => {
          const centerIdx = Math.round(colEl.scrollTop / ITEM_H);
          colEl.querySelectorAll('.wheel-item').forEach((el, idx) => {
            el.classList.toggle('is-active', idx === centerIdx);
          });
        };

        const setupWheel = (colEl, count, initVal, isHour) => {
          let snapTimer = null;
          let jumping = false;
          colEl.scrollTop = (count + initVal) * ITEM_H;
          updateHighlight(colEl);

          colEl.addEventListener(
            'scroll',
            () => {
              if (jumping) return;
              const rawTop = colEl.scrollTop;
              const rawIdx = Math.round(rawTop / ITEM_H);
              if (rawIdx < count * 0.5) {
                jumping = true;
                colEl.style.scrollSnapType = 'none';
                colEl.scrollTop = rawTop + count * ITEM_H;
                requestAnimationFrame(() => {
                  colEl.style.scrollSnapType = '';
                  jumping = false;
                });
              } else if (rawIdx >= count * 2.5) {
                jumping = true;
                colEl.style.scrollSnapType = 'none';
                colEl.scrollTop = rawTop - count * ITEM_H;
                requestAnimationFrame(() => {
                  colEl.style.scrollSnapType = '';
                  jumping = false;
                });
              }

              const curIdx = Math.round(colEl.scrollTop / ITEM_H);
              const val = ((curIdx % count) + count) % count;
              if (isHour) selHour = val;
              else selMin = val;
              updateHighlight(colEl);

              clearTimeout(snapTimer);
              snapTimer = setTimeout(() => {
                const targetTop = Math.round(colEl.scrollTop / ITEM_H) * ITEM_H;
                if (Math.abs(colEl.scrollTop - targetTop) > 1) {
                  colEl.scrollTo({ top: targetTop, behavior: 'smooth' });
                }
              }, 110);
            },
            { passive: true }
          );

          colEl.addEventListener('click', (ev) => {
            const itemEl = ev.target.closest('.wheel-item');
            if (!itemEl) return;
            const items = Array.from(colEl.querySelectorAll('.wheel-item'));
            const idx = items.indexOf(itemEl);
            if (idx >= 0) {
              colEl.scrollTo({ top: idx * ITEM_H, behavior: 'smooth' });
              const val = ((idx % count) + count) % count;
              if (isHour) selHour = val;
              else selMin = val;
            }
          });
        };

        setupWheel(hourCol, 24, selHour, true);
        setupWheel(minCol, 60, selMin, false);

        const confirmBtn = panel.querySelector('#btnConfirmReminderTime');
        if (confirmBtn) {
          confirmBtn.onclick = () => {
            const hh = String(selHour).padStart(2, '0');
            const mm = String(selMin).padStart(2, '0');
            const nextTime = `${hh}:${mm}`;
            const wasEnabled = Boolean(appState.v2.reminder?.enabled);
            updateV2((v2) => ({
              ...v2,
              reminder: { ...v2.reminder, time: nextTime, lastNotifiedDate: '' }
            }));
            if (wasEnabled) {
              syncNativeReminderState(true);
            }
            closeModal();
            showToast(wasEnabled ? `已同步系统日历提醒时间为 ${nextTime}` : `提醒时间已设为 ${nextTime}（打开开关后生效）`);
          };
        }
      }
    });
  }

  /** 将已读章节增量合并写入 `我的记录` (tongxing-reading-v1) */
  function recordChaptersRead(ranges, targetDate = todayKey(), noteText = '') {
    const safeDate = targetDate <= todayKey() ? targetDate : todayKey();
    appState.v1 = mergeRangesIntoDay(appState.v1, safeDate, ranges, noteText);
    syncNativeReminderState(false);
  }

  /**
   * 扫描所有进行中的读经计划：若某计划在目标日（或当前跟读日）中有任务段已被 targetDate 已读记录完整覆盖，自动同步勾选该段。
   */
  function syncActivePlansWithReadRecords(targetDate = todayKey(), planContext = null) {
    const rec = appState.v1.records.find((r) => r.date === targetDate);
    if (!rec || !rec.ranges.length) return [];

    const readChapterSet = new Set();
    for (const r of rec.ranges) {
      for (let c = r.start; c <= r.end; c++) {
        readChapterSet.add(`${r.bookId}:${c}`);
      }
    }

    const syncedTitles = [];
    let anyChanged = false;

    const nextPlans = appState.v2.plans.map((p) => {
      if (p.status !== 'active') return p;
      const evalInfo = evaluatePlanProgress(p, targetDate);
      const candidateEntries = [];
      if (evalInfo.todayEntry) candidateEntries.push(evalInfo.todayEntry);
      if (evalInfo.nextPendingEntry && evalInfo.nextPendingEntry.dayNumber !== evalInfo.todayEntry?.dayNumber) {
        candidateEntries.push(evalInfo.nextPendingEntry);
      }
      if (planContext && planContext.planId === p.id) {
        const ctxDay = p.schedule.find((d) => d.dayNumber === Number(planContext.dayNumber));
        if (ctxDay && !candidateEntries.some((x) => x.dayNumber === ctxDay.dayNumber)) {
          candidateEntries.push({
            dayNumber: ctxDay.dayNumber,
            segs: ctxDay.ranges.map((range, idx) => ({
              key: `${ctxDay.dayNumber}:${idx}`,
              range,
              done: Boolean(p.completedTasks?.[`${ctxDay.dayNumber}:${idx}`]) && p.completedTasks?.[`${ctxDay.dayNumber}:${idx}`] !== 'skipped'
            }))
          });
        }
      }

      let planChanged = false;
      const nextCompleted = { ...(p.completedTasks || {}) };
      for (const entry of candidateEntries) {
        for (const seg of entry.segs) {
          if (seg.done) continue;
          let allCovered = true;
          for (let c = seg.range.start; c <= seg.range.end; c++) {
            if (!readChapterSet.has(`${seg.range.bookId}:${c}`)) {
              allCovered = false;
              break;
            }
          }
          if (allCovered) {
            nextCompleted[seg.key] = targetDate;
            planChanged = true;
          }
        }
      }

      if (!planChanged) return p;
      anyChanged = true;
      syncedTitles.push(p.title);
      const totalSegs = p.schedule.reduce((s, d) => s + d.ranges.length, 0);
      const realDoneSegs = Object.values(nextCompleted).filter((v) => Boolean(v) && v !== 'skipped').length;
      const nextStatus = totalSegs > 0 && realDoneSegs >= totalSegs ? 'completed' : p.status;
      return { ...p, completedTasks: nextCompleted, status: nextStatus };
    });

    if (anyChanged) {
      updateV2((v2) => ({ ...v2, plans: nextPlans }), { silent: true });
    }
    return syncedTitles;
  }

  /**
   * 阅读页章节底部「已阅读本章 / 本章已读 ✓」统一切换打卡逻辑（自由阅读与计划阅读完全一致）：
   * - 未读 -> 记入今日已读与总记录，并自动勾选匹配的进行中读经计划任务段；
   * - 已读 -> 支持再次点击取消误点，撤回今日该章记录及今天刚同步勾选的计划段。
   */
  function toggleChapterReadToday(bookId, chapter, planContext = null) {
    const today = todayKey();
    const chNum = Number(chapter);
    const todayRec = appState.v1.records.find((r) => r.date === today);
    const alreadyRead = Boolean(
      todayRec && todayRec.ranges.some((r) => r.bookId === bookId && chNum >= r.start && chNum <= r.end)
    );

    if (!alreadyRead) {
      recordChaptersRead([{ bookId, start: chNum, end: chNum }], today);
      const syncedPlans = syncActivePlansWithReadRecords(today, planContext);
      if (appState.activeTab !== 'bible') renderActiveView();
      return { isRead: true, syncedPlans };
    }

    // 取消误点：从今日记录中精准移除该章，并撤回今日勾选的关联计划段
    appState.v1 = removeChapterFromDay(appState.v1, today, bookId, chNum);
    syncNativeReminderState(false);
    let planChanged = false;
    const nextPlans = appState.v2.plans.map((p) => {
      const completed = { ...(p.completedTasks || {}) };
      let changed = false;
      for (const dayItem of p.schedule || []) {
        dayItem.ranges.forEach((r, idx) => {
          const k = `${dayItem.dayNumber}:${idx}`;
          if (completed[k] === today && r.bookId === bookId && chNum >= r.start && chNum <= r.end) {
            delete completed[k];
            changed = true;
          }
        });
      }
      if (!changed) return p;
      planChanged = true;
      return {
        ...p,
        completedTasks: completed,
        status: p.status === 'completed' ? 'active' : p.status
      };
    });
    if (planChanged) {
      updateV2((v2) => ({ ...v2, plans: nextPlans }), { silent: true });
    }
    if (appState.activeTab !== 'bible') renderActiveView();
    return { isRead: false, syncedPlans: [] };
  }

  /**
   * 统一获取「今日读经打卡纯章节文本」（第 7 点首页一键复制 & 第 8 点计划栏生成读经打卡严格复用此函数）：
   * - 优先输出今日已打卡的全部章节（每章一行，仅「书卷名 + 章节」，绝不带序号与任何多余文案）；
   * - 若今日尚未打卡且指定了某计划（在计划栏点击），回退输出该计划今天的读经章节，格式完全一致。
   */
  function getTodayPlainCheckinText(fallbackPlanId = '') {
    const today = todayKey();
    const todayRec = appState.v1.records.find((r) => r.date === today);
    if (todayRec && todayRec.ranges.length > 0) {
      return formatPlainChaptersCopyText(todayRec.ranges);
    }
    if (fallbackPlanId) {
      const plan = appState.v2.plans.find((p) => p.id === fallbackPlanId);
      if (plan) {
        const evalInfo = evaluatePlanProgress(plan, today);
        const entry = evalInfo.todayEntry || evalInfo.todayOrFuturePendingEntry || evalInfo.nextPendingEntry;
        if (entry && entry.segs.length) {
          return formatPlainChaptersCopyText(entry.segs.map((s) => s.range));
        }
      }
    }
    return '';
  }

  /** 执行「跳到指定第 X 天作为今日读经」并立刻持久化刷新页面 */
  function applyJumpPlanToDay(planId, targetDayNumber) {
    const plan = appState.v2.plans.find((p) => p.id === planId);
    if (!plan) return false;
    const today = todayKey();
    const safeDay = Math.max(1, Math.min(plan.schedule.length, Math.round(Number(targetDayNumber) || 1)));
    const updated = jumpPlanToDay(plan, safeDay, today);

    updateV2(
      (v2) => ({
        ...v2,
        plans: v2.plans.map((p) => (p.id === plan.id ? updated : p))
      }),
      { silent: true }
    );
    appState.planSelectedDate = today;
    appState.planCalMonth = today.slice(0, 7);
    appState.planSelectedDates[plan.id] = today;
    appState.planCalMonths[plan.id] = today.slice(0, 7);
    delete appState.todayPlanDayIndex[plan.id];
    renderActiveView();
    const targetDayObj = updated.schedule[safeDay - 1];
    const desc = targetDayObj ? targetDayObj.ranges.map((r) => formatRange(r)).join('、') : '';
    showToast(`⏩ 已跳至第 ${safeDay} 天作为今日读经${desc ? `：${desc}` : ''}`);
    return true;
  }

  /**
   * 勾选或取消某读经计划中的单段任务，勾选时自动同步写入 `我的记录` 与 66 卷阅读进度！
   */
  function completePlanSegment(planId, dayNumber, rangeIdx, forceDone = null) {
    const plan = appState.v2.plans.find((p) => p.id === planId);
    if (!plan) return;
    const dayObj = plan.schedule.find((d) => d.dayNumber === Number(dayNumber));
    if (!dayObj || !dayObj.ranges[rangeIdx]) return;

    const key = `${dayObj.dayNumber}:${rangeIdx}`;
    const curVal = plan.completedTasks?.[key];
    const currentlyDone = Boolean(curVal) && curVal !== 'skipped';
    const nextDone = forceDone !== null ? Boolean(forceDone) : !currentlyDone;
    const today = todayKey();
    const recordDate = today;

    updateV2((v2) => ({
      ...v2,
      plans: v2.plans.map((p) => {
        if (p.id !== planId) return p;
        const nextCompleted = { ...(p.completedTasks || {}) };
        if (nextDone) nextCompleted[key] = today;
        else delete nextCompleted[key];

        // 检查整份计划是否全部完成
        const totalSegs = p.schedule.reduce((s, d) => s + d.ranges.length, 0);
        const doneSegs = Object.values(nextCompleted).filter((v) => Boolean(v) && v !== 'skipped').length;
        const nextStatus = totalSegs > 0 && doneSegs >= totalSegs ? 'completed' : p.status === 'completed' ? 'active' : p.status;
        return { ...p, completedTasks: nextCompleted, status: nextStatus };
      })
    }), { silent: true });

    if (nextDone) {
      recordChaptersRead([dayObj.ranges[rangeIdx]], recordDate);
    }

    if (appState.activeTab !== 'bible') {
      renderActiveView();
    }
  }

  let lastNonBibleTab = 'today';

  /** 检查某章今日是否已读 */
  function isChapterReadToday(bookId, chapter) {
    const today = todayKey();
    const chNum = Number(chapter);
    const todayRec = appState.v1.records.find((r) => r.date === today);
    if (!todayRec || !Array.isArray(todayRec.ranges)) return false;
    return todayRec.ranges.some((r) => r.bookId === bookId && chNum >= r.start && chNum <= r.end);
  }

  /** 获取某计划分段中今日第一未读章（中断退出后再次进入时精准续接，绝不重置回起始章） */
  function getFirstUnreadChapterInRange(range) {
    if (!range) return 1;
    for (let c = range.start; c <= range.end; c++) {
      if (!isChapterReadToday(range.bookId, c)) return c;
    }
    return range.start;
  }

  /** 计算某计划在「今日」卡片默认应展示的日程索引（优先今日及以后第一个未完成日，回退待读日/今日/第0天） */
  function getDefaultTodayPlanIndex(plan, evalInfo, today = todayKey()) {
    if (!plan || !Array.isArray(plan.schedule) || !plan.schedule.length) return 0;
    const defaultEntry =
      evalInfo?.todayEntry || evalInfo?.nextPendingEntry || evalInfo?.todayOrFuturePendingEntry;
    if (defaultEntry) {
      const idx = plan.schedule.findIndex((d) => d.dayNumber === defaultEntry.dayNumber);
      if (idx >= 0) return idx;
    }
    const todayMatchIdx = plan.schedule.findIndex((d) => d.date === today);
    return todayMatchIdx >= 0 ? todayMatchIdx : 0;
  }

  // 初始化圣经阅读器控制器
  /** 查找除当前计划外，今日（不含明天及未来）仍有未完成任务的进行中计划 */
  function findNextUnfinishedPlanSegment(excludePlanId = '') {
    const today = todayKey();
    const activePlans = appState.v2.plans.filter((p) => p.status === 'active' && p.id !== excludePlanId);
    for (const plan of activePlans) {
      if (!Array.isArray(plan.schedule) || !plan.schedule.length) continue;
      const evalInfo = evaluatePlanProgress(plan, today);
      // 仅检查「今天」实际排期，若该计划今日已完成（即使明天有排期）也不应误导跳转
      const entry = evalInfo.todayEntry;
      if (!entry) continue;
      const unfinishedSeg = entry.segs.find((s) => !s.done);
      if (unfinishedSeg && unfinishedSeg.range) {
        const nextCh = getFirstUnreadChapterInRange(unfinishedSeg.range);
        const focusV =
          nextCh === unfinishedSeg.range.start && Number.isInteger(unfinishedSeg.range.vStart)
            ? unfinishedSeg.range.vStart
            : 0;
        return {
          planId: plan.id,
          planTitle: plan.title,
          dayNumber: unfinishedSeg.dayNumber,
          rangeIdx: unfinishedSeg.rangeIdx,
          bookId: unfinishedSeg.range.bookId,
          chapter: nextCh,
          focusVerse: focusV
        };
      }
    }
    return null;
  }

  /** 确保指定计划分段已勾选完成（用于「已完成退出」/「继续阅读下一个计划」兜底） */
  function ensurePlanSegmentCompleted(planContext) {
    if (!planContext || !planContext.planId) return;
    const key = `${planContext.dayNumber}:${planContext.rangeIdx}`;
    const targetPlan = appState.v2.plans.find((p) => p.id === planContext.planId);
    if (!targetPlan) return;
    if (targetPlan.completedTasks && targetPlan.completedTasks[key] && targetPlan.completedTasks[key] !== 'skipped') {
      return;
    }
    const nowIso = new Date().toISOString();
    updateV2(
      (v2) => ({
        ...v2,
        plans: v2.plans.map((p) =>
          p.id === planContext.planId
            ? { ...p, completedTasks: { ...(p.completedTasks || {}), [key]: nowIso } }
            : p
        )
      }),
      { silent: true }
    );
  }

  const readerCtrl = createReaderController({
    getState: () => appState,
    updateV2,
    setTheme,
    recordChaptersRead,
    isChapterReadToday,
    toggleChapterReadToday,
    completePlanSegment,
    findNextUnfinishedPlanSegment,
    ensurePlanSegmentCompleted,
    navigateTab,
    exitReader: () => navigateTab(lastNonBibleTab || 'today', null, { preserveState: true }),
    showToast,
    openModal,
    closeModal
  });

  const booksCtrl = createBooksController({
    getV2: () => appState.v2,
    updateV2,
    setTheme,
    navigateTab,
    showToast,
    openModal,
    closeModal
  });

  /** 切换栏目时将该栏目重置为初始状态 */
  function resetTabInitialState(tabId) {
    const td = todayKey();
    if (tabId === 'today') {
      appState.todayPlanViewDate = td;
      appState.todayPlanDayIndex = {};
    } else if (tabId === 'plans') {
      appState.planSubTab = 'my';
      appState.planSelectedDate = td;
      appState.planCalMonth = td.slice(0, 7);
      appState.planSelectedDates = {};
      appState.planCalMonths = {};
      appState.expandedPlanCals = {};
      appState.planCatalogCat = '全部';
      appState.customMethodsExpanded = false;
    } else if (tabId === 'records') {
      appState.recordSubTab = 'log';
      appState.recordCalMonth = td.slice(0, 7);
      appState.recordSelectedDate = td;
      appState.progressFilter = 'all';
      appState.progressRangeMode = 'all';
      appState.progressTestamentView = '';
      appState.progressMonthSelectedDate = td;
      appState.progressWeekSelectedDate = td;
      appState.progressWeekStart = getMondayOfDate(td);
      appState.progressMonth = td.slice(0, 7);
      appState.progressYear = Number(td.slice(0, 4));
      appState.expandedBookId = '';

    } else if (tabId === 'settings') {
      appState.reflectionsSearchQuery = '';
      appState.reflectionsMonthFilter = '';
    }
  }

  /** 切换顶层主栏目 */
  function navigateTab(tabId, readerJumpOpts = null, navOpts = {}) {
    if (appState.activeTab === 'books' && tabId !== 'books') {
      booksCtrl.resetToLibrary();
      booksCtrl.unmount();
    }
    if (appState.activeTab !== 'bible' && tabId === 'bible') {
      lastNonBibleTab = appState.activeTab;
    }
    if (tabId !== 'bible' && !navOpts.preserveState) {
      resetTabInitialState(tabId);
      if (tabId === 'books') {
        booksCtrl.resetToLibrary();
      }
    }
    appState.activeTab = tabId;
    document.body.classList.toggle('bible-immersive', tabId === 'bible');
    const curTheme = appState.v2?.readerPrefs?.theme || 'warmpaper';
    if (tabId === 'bible') {
      setReaderImmersiveState({ active: true, controlsOpen: false, theme: curTheme });
    } else {
      document.body.classList.remove('bible-controls-open');
      if (tabId !== 'books') {
        setReaderImmersiveState({ active: false, controlsOpen: false, theme: curTheme });
      }
    }
    document.querySelectorAll('[data-nav-tab]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.navTab === tabId);
    });
    const stage = document.getElementById('mainStage');
    if (stage) {
      stage.classList.toggle('reader-mode', tabId === 'bible');
    }
    renderActiveView({ skipAutoOpen: Boolean(tabId === 'bible' && readerJumpOpts) });
    if (tabId === 'bible' && readerJumpOpts) {
      readerCtrl.openChapter(readerJumpOpts.bookId, readerJumpOpts.chapter, readerJumpOpts);
    } else if (tabId !== 'bible') {
      window.scrollTo(0, 0);
    }
  }

  /** 获取当前选中的计划（若无则自动回退到第一个 active 计划或第一个计划） */
  function getCurrentPlan() {
    const plans = appState.v2.plans;
    if (!plans.length) return null;
    return (
      plans.find((p) => p.id === appState.v2.activePlanId) ||
      plans.find((p) => p.status === 'active') ||
      plans[0]
    );
  }

  /* ==================== 手动登记读经记录弹窗（复用圣经 5 列「卷 + 章」网格交互） ==================== */
  function openRecordEditorModal(dateStr = todayKey()) {
    // 若首页「默想」输入框正处于编辑中，打开弹窗前立即落盘确保双向实时同步
    const liveHomeRefl = document.getElementById('todayReflectionInput');
    if (liveHomeRefl) {
      saveReflectionText(todayKey(), liveHomeRefl.value);
    }
    let draftDate = dateStr <= todayKey() ? dateStr : todayKey();
    let draftNote = '';
    let selectedMap = new Map(); // bookId -> Set<chapterNumber>
    let modalTab = 'books'; // 'books' | 'chapters'
    let targetBookId = appState.v2.lastRead?.bookId || 'GEN';
    let pickerQuery = '';
    let pickerOtCat = '全部旧约';
    let pickerNtCat = '全部新约';

    function loadExistingIntoDraft(dStr) {
      selectedMap = new Map();
      const matchRec = appState.v1.records.find((r) => r.date === dStr);
      draftNote = getReflectionText(dStr);
      if (matchRec && Array.isArray(matchRec.ranges)) {
        for (const rng of matchRec.ranges) {
          if (!BOOK_MAP[rng.bookId]) continue;
          if (!selectedMap.has(rng.bookId)) selectedMap.set(rng.bookId, new Set());
          const set = selectedMap.get(rng.bookId);
          for (let c = rng.start; c <= rng.end; c++) set.add(c);
        }
        if (matchRec.ranges[0]?.bookId && BOOK_MAP[matchRec.ranges[0].bookId]) {
          targetBookId = matchRec.ranges[0].bookId;
        }
      }
      return matchRec || null;
    }

    let currentExisting = loadExistingIntoDraft(draftDate);
    let rangeAnchor = null; // { bookId, chapter } | null

    /** 将选中的章节映射规范化为正典有序区间数组 */
    function getSelectedRanges() {
      const out = [];
      for (const b of BOOKS) {
        const set = selectedMap.get(b.id);
        if (!set || !set.size) continue;
        const sorted = [...set].sort((x, y) => x - y);
        for (const ch of sorted) {
          const last = out[out.length - 1];
          if (last && last.bookId === b.id && last.end === ch - 1) {
            last.end = ch;
          } else {
            out.push({ bookId: b.id, start: ch, end: ch });
          }
        }
      }
      return out;
    }

    function getTotalSelectedChapters() {
      let total = 0;
      for (const set of selectedMap.values()) total += set.size;
      return total;
    }

    function buildBooksGridHtml() {
      const q = pickerQuery.trim();
      const otBooks = BOOKS.filter((b) => {
        if (b.testament !== '旧约') return false;
        if (q) return matchBookQuery(b, q);
        return pickerOtCat.startsWith('全部') ? true : b.category === pickerOtCat;
      });
      const ntBooks = BOOKS.filter((b) => {
        if (b.testament !== '新约') return false;
        if (q) return matchBookQuery(b, q);
        return pickerNtCat.startsWith('全部') ? true : b.category === pickerNtCat;
      });

      if (q && !otBooks.length && !ntBooks.length) {
        return '<div class="empty-box" style="padding:20px;">未找到匹配的书卷</div>';
      }

      const renderCards = (list) =>
        list
          .map((b) => {
            const selCnt = selectedMap.get(b.id)?.size || 0;
            const isCur = b.id === targetBookId;
            return `
              <button type="button" class="picker-book-btn ${selCnt > 0 || isCur ? 'active' : ''}" data-mra="select-book" data-book="${b.id}" title="${escHtml(b.name)}（共 ${b.chapters} ${b.unit}）">
                ${selCnt > 0 ? `<span class="picker-book-sel-badge">${selCnt}</span>` : ''}
                <strong class="picker-book-abbr">${escHtml(b.abbr)}</strong>
                <span class="picker-book-name">${escHtml(b.name)}</span>
                <span class="picker-book-count">共${b.chapters}${b.unit}</span>
              </button>`;
          })
          .join('');

      const otHtml =
        !q || otBooks.length
          ? `
            <div class="picker-testament-section" data-manual-sec="旧约">
              <div class="picker-testament-divider">
                <span class="picker-testament-badge">旧约</span>
                <span class="picker-testament-meta">${q ? `匹配 ${otBooks.length} 卷` : '共 39 卷'}</span>
              </div>
              ${
                q
                  ? ''
                  : `<div class="picker-cats">
                      ${OT_CATEGORIES.map(
                        (c) => `<button type="button" class="picker-cat-btn ${pickerOtCat === c ? 'active' : ''}" data-mra="set-ot-cat" data-val="${c}">${c}</button>`
                      ).join('')}
                     </div>`
              }
              <div class="picker-books-grid">${renderCards(otBooks)}</div>
            </div>`
          : '';

      const ntHtml =
        !q || ntBooks.length
          ? `
            <div class="picker-testament-section picker-testament-nt" data-manual-sec="新约">
              <div class="picker-testament-divider">
                <span class="picker-testament-badge">新约</span>
                <span class="picker-testament-meta">${q ? `匹配 ${ntBooks.length} 卷` : '共 27 卷'}</span>
              </div>
              ${
                q
                  ? ''
                  : `<div class="picker-cats">
                      ${NT_CATEGORIES.map(
                        (c) => `<button type="button" class="picker-cat-btn ${pickerNtCat === c ? 'active' : ''}" data-mra="set-nt-cat" data-val="${c}">${c}</button>`
                      ).join('')}
                     </div>`
              }
              <div class="picker-books-grid">${renderCards(ntBooks)}</div>
            </div>`
          : '';

      return otHtml + ntHtml;
    }

    function buildChaptersGridHtml() {
      const targetBook = BOOK_MAP[targetBookId] || BOOK_MAP.GEN;
      const curSet = selectedMap.get(targetBook.id) || new Set();
      const chButtons = Array.from({ length: targetBook.chapters }, (_, idx) => {
        const c = idx + 1;
        const isSel = curSet.has(c);
        const isAnchor = rangeAnchor && rangeAnchor.bookId === targetBook.id && rangeAnchor.chapter === c;
        return `<button type="button" class="picker-ch-btn ${isSel ? 'active' : ''} ${isAnchor ? 'is-anchor' : ''}" data-mra="toggle-ch" data-book="${targetBook.id}" data-ch="${c}">${c}</button>`;
      }).join('');

      return `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
          <div>
            <strong style="font-size:15px;color:var(--ink);">《${escHtml(targetBook.name)}》</strong>
            <span class="card-sub" style="margin-left:6px;">已选 ${curSet.size} / ${targetBook.chapters} ${targetBook.unit}</span>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button type="button" class="btn btn-sm btn-soft" data-mra="select-all-book" data-book="${targetBook.id}">本卷全选</button>
            ${
              curSet.size > 0
                ? `<button type="button" class="btn btn-sm btn-outline" data-mra="clear-book" data-book="${targetBook.id}">清空本卷</button>`
                : ''
            }
            <button type="button" class="btn btn-sm btn-outline" data-mra="switch-tab" data-val="books">‹ 换其他卷</button>
          </div>
        </div>
        <div class="manual-ch-hint">点击起始章与结束章自动连选，点击已选章节可单独取消</div>
        <div class="picker-chapters-grid">${chButtons}</div>
      `;
    }

    function buildSummaryHtml() {
      const ranges = getSelectedRanges();
      const totalCh = getTotalSelectedChapters();
      return `
        <div class="manual-selected-summary">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <span style="font-size:13px;font-weight:700;color:var(--ink);">
              已选章节汇总：<span style="color:var(--primary);">${totalCh}</span> 章
            </span>
            ${
              totalCh > 0
                ? '<button type="button" class="btn btn-sm btn-outline" style="padding:3px 9px;font-size:12px;" data-mra="clear-all">全部清空</button>'
                : '<span class="card-sub">点击上方书卷与章节自由单选或多选</span>'
            }
          </div>
          ${
            ranges.length
              ? `<div class="manual-selected-chips">
                  ${ranges
                    .map(
                      (r) => `
                    <span class="manual-sel-chip">
                      <span>${escHtml(formatRange(r))}</span>
                      <button type="button" class="manual-sel-chip-del" data-mra="remove-range" data-book="${r.bookId}" data-start="${r.start}" data-end="${r.end}" aria-label="移除 ${escHtml(formatRange(r))}">×</button>
                    </span>`
                    )
                    .join('')}
                 </div>`
              : ''
          }
        </div>
      `;
    }

    openModal({
      title: currentExisting ? `手动登记读经记录（编辑 ${draftDate}）` : '手动登记读经记录',
      bodyHtml: `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
          <label class="form-label" for="recDateInput" style="margin:0;">登记日期</label>
          <input type="date" id="recDateInput" class="form-input" style="width:auto;min-width:160px;padding:6px 10px;" max="${todayKey()}" value="${escHtml(draftDate)}">
        </div>

        <div class="sub-tabs picker-top-tabs" id="manualTopTabs" style="margin-bottom:10px;">
          <button type="button" class="sub-tab-btn active" data-mra="switch-tab" data-val="books">卷</button>
          <button type="button" class="sub-tab-btn" data-mra="switch-tab" data-val="chapters">章</button>
        </div>

        <div id="manualSearchRow" style="margin-bottom:10px;">
          <input type="search" id="manualBookSearch" class="form-input" style="padding:8px 12px;" placeholder="搜索书卷名或简称（如：创、诗、马太、罗马）" value="">
        </div>

        <div id="manualGridMount"></div>
        <div id="manualSummaryMount"></div>

        <div class="form-group" style="margin:12px 0 0;">
          <label class="form-label" for="recNoteInput">默想 / 读经心得（选填）</label>
          <textarea id="recNoteInput" class="form-textarea" rows="3" maxlength="8000" placeholder="记录这一天的默想或读经心得…">${escHtml(draftNote)}</textarea>
        </div>
      `,
      footHtml: `
        <button type="button" class="btn btn-danger" id="btnDeleteDayRec" style="${currentExisting ? '' : 'display:none;'}">删除当日记录</button>
        <button type="button" class="btn btn-outline" data-modal-close>取消</button>
        <button type="button" class="btn btn-primary" id="btnSaveDayRec">确认登记</button>
      `,
      onMount(panel) {
        const dateInp = panel.querySelector('#recDateInput');
        const noteInp = panel.querySelector('#recNoteInput');
        const topTabs = panel.querySelector('#manualTopTabs');
        const searchRow = panel.querySelector('#manualSearchRow');
        const searchInp = panel.querySelector('#manualBookSearch');
        const gridMount = panel.querySelector('#manualGridMount');
        const summaryMount = panel.querySelector('#manualSummaryMount');
        const delDayBtn = panel.querySelector('#btnDeleteDayRec');
        const saveBtn = panel.querySelector('#btnSaveDayRec');

        function renderModalContent() {
          const targetBook = BOOK_MAP[targetBookId] || BOOK_MAP.GEN;
          topTabs.querySelectorAll('[data-mra="switch-tab"]').forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.val === modalTab);
            if (btn.dataset.val === 'chapters') {
              btn.textContent = `章（${targetBook.name}）`;
            } else {
              btn.textContent = '卷';
            }
          });
          searchRow.style.display = modalTab === 'books' ? 'block' : 'none';
          gridMount.innerHTML = modalTab === 'books' ? buildBooksGridHtml() : buildChaptersGridHtml();
          summaryMount.innerHTML = buildSummaryHtml();
          const totalCh = getTotalSelectedChapters();
          saveBtn.textContent = totalCh > 0 ? `确认登记（${totalCh}章）` : '确认登记';
          if (delDayBtn) {
            delDayBtn.style.display = currentExisting ? '' : 'none';
          }
        }

        dateInp.onchange = () => {
          draftDate = dateInp.value || todayKey();
          rangeAnchor = null;
          currentExisting = loadExistingIntoDraft(draftDate);
          noteInp.value = draftNote;
          renderModalContent();
        };

        searchInp.oninput = () => {
          pickerQuery = searchInp.value;
          if (modalTab === 'books') {
            gridMount.innerHTML = buildBooksGridHtml();
          }
        };

        panel.onclick = (ev) => {
          const btn = ev.target.closest('[data-mra]');
          if (!btn) return;
          const act = btn.dataset.mra;

          if (act === 'switch-tab') {
            rangeAnchor = null;
            modalTab = btn.dataset.val === 'chapters' ? 'chapters' : 'books';
            renderModalContent();
          } else if (act === 'set-ot-cat') {
            pickerOtCat = btn.dataset.val;
            gridMount.innerHTML = buildBooksGridHtml();
          } else if (act === 'set-nt-cat') {
            pickerNtCat = btn.dataset.val;
            gridMount.innerHTML = buildBooksGridHtml();
          } else if (act === 'select-book') {
            const bid = btn.dataset.book;
            if (!BOOK_MAP[bid]) return;
            targetBookId = bid;
            rangeAnchor = null;
            // 单章书卷选卷切入章网格时顺便默认勾选第 1 章方便一次确认
            if (BOOK_MAP[bid].chapters === 1 && !(selectedMap.get(bid)?.size > 0)) {
              selectedMap.set(bid, new Set([1]));
            }
            modalTab = 'chapters';
            renderModalContent();
          } else if (act === 'toggle-ch') {
            const bid = btn.dataset.book;
            const ch = Number(btn.dataset.ch);
            if (!BOOK_MAP[bid] || !ch) return;
            if (!selectedMap.has(bid)) selectedMap.set(bid, new Set());
            const set = selectedMap.get(bid);
            if (set.has(ch)) {
              set.delete(ch);
              if (!set.size) selectedMap.delete(bid);
              rangeAnchor = null;
            } else if (rangeAnchor && rangeAnchor.bookId === bid) {
              const s = Math.min(rangeAnchor.chapter, ch);
              const e = Math.max(rangeAnchor.chapter, ch);
              for (let c = s; c <= e; c++) set.add(c);
              rangeAnchor = null;
            } else {
              set.add(ch);
              rangeAnchor = { bookId: bid, chapter: ch };
            }
            renderModalContent();
          } else if (act === 'select-all-book') {
            const b = BOOK_MAP[btn.dataset.book];
            if (!b) return;
            const set = new Set();
            for (let c = 1; c <= b.chapters; c++) set.add(c);
            selectedMap.set(b.id, set);
            rangeAnchor = null;
            renderModalContent();
          } else if (act === 'clear-book') {
            selectedMap.delete(btn.dataset.book);
            rangeAnchor = null;
            renderModalContent();
          } else if (act === 'clear-all') {
            selectedMap.clear();
            rangeAnchor = null;
            renderModalContent();
          } else if (act === 'remove-range') {
            const bid = btn.dataset.book;
            const s = Number(btn.dataset.start);
            const e = Number(btn.dataset.end);
            const set = selectedMap.get(bid);
            if (set) {
              for (let c = s; c <= e; c++) set.delete(c);
              if (!set.size) selectedMap.delete(bid);
            }
            rangeAnchor = null;
            renderModalContent();
          }
        };

        if (delDayBtn) {
          delDayBtn.onclick = () => {
            if (!currentExisting) return;
            const delDate = currentExisting.date;
            appState.v1 = deleteDayRecord(appState.v1, delDate);
            syncNativeReminderState(false);
            closeModal();
            renderActiveView();
            showToast(`已删除 ${delDate} 的读经记录`);
          };
        }

        saveBtn.onclick = () => {
          const ranges = getSelectedRanges();
          if (!ranges.length) {
            showToast('请先在网格中至少选择 1 章经文');
            return;
          }
          try {
            const saveDate = dateInp.value || todayKey();
            appState.v1 = saveDayRecord(appState.v1, {
              date: saveDate,
              ranges,
              note: ''
            });
            saveReflectionText(saveDate, noteInp ? noteInp.value : '');
            syncNativeReminderState(false);
            const syncedPlans = syncActivePlansWithReadRecords(saveDate);
            appState.recordSelectedDate = saveDate;
            appState.recordCalMonth = saveDate.slice(0, 7);
            closeModal();
            renderActiveView();
            const syncMsg = syncedPlans.length ? `（已同步勾选《${syncedPlans[0]}》）` : '';
            showToast(`✓ 已登记 ${countRangeChapters(ranges)} 章读经记录${syncMsg}`);
          } catch (err) {
            showToast(err.message || '保存失败');
          }
        };

        renderModalContent();
      }
    });
  }

  /** 将读经记录中的书卷与章节渲染为可点击直跳阅读器的简洁胶囊列表（单章直跳、多章范围可精确选章，严格映射 66 卷与有效章号） */
  function renderClickableRangesHtml(ranges) {
    if (!Array.isArray(ranges) || !ranges.length) return '';
    return `<div class="record-ranges-list">${ranges
      .map((r) => {
        const book = BOOK_MAP[r.bookId];
        const maxCh = book ? book.chapters : 150;
        const startCh = Math.max(1, Math.min(maxCh, Number(r.start) || 1));
        const endCh = Math.max(startCh, Math.min(maxCh, Number(r.end) || startCh));
        const label = formatRange(r);
        if (endCh > startCh) {
          return `<button type="button" class="record-range-chip" data-act="jump-record-range" data-book="${escHtml(r.bookId)}" data-start="${startCh}" data-end="${endCh}" title="点击选择并阅读 ${escHtml(label)}">${escHtml(label)} ▾</button>`;
        }
        return `<button type="button" class="record-range-chip" data-act="jump-verse" data-book="${escHtml(r.bookId)}" data-ch="${startCh}" data-v="0" title="点击阅读 ${escHtml(label)}">${escHtml(label)}</button>`;
      })
      .join('')}</div>`;
  }

  /** 多章读经记录（如 创世记 1-3章）弹出极简章号选择卡，点任意章直接跳入阅读器 */
  function openRecordRangeJumpModal(bookId, startCh, endCh) {
    const book = BOOK_MAP[bookId];
    if (!book) return;
    const s = Math.max(1, Math.min(book.chapters, Number(startCh) || 1));
    const e = Math.max(s, Math.min(book.chapters, Number(endCh) || s));
    if (s === e) {
      navigateTab('bible', { bookId: book.id, chapter: s, focusVerse: 0, planContext: null });
      return;
    }
    const btnsHtml = Array.from({ length: e - s + 1 }, (_, i) => {
      const ch = s + i;
      return `<button type="button" class="picker-ch-btn" data-jump-range-ch="${ch}">${ch}${book.unit}</button>`;
    }).join('');
    openModal({
      title: `选择阅读章节 · ${book.name}`,
      bodyHtml: `
        <div class="card-sub" style="margin-bottom:10px;">点击以下任意章节直接进入圣经阅读：</div>
        <div class="picker-chapters-grid">${btnsHtml}</div>
      `,
      footHtml: `
        <button type="button" class="btn btn-outline" data-modal-close>取消</button>
        <button type="button" class="btn btn-primary" id="btnJumpRangeStart">从第 ${s} ${book.unit}开始阅读</button>
      `,
      onMount(panel) {
        panel.querySelectorAll('[data-jump-range-ch]').forEach((btn) => {
          btn.onclick = () => {
            const targetCh = Number(btn.dataset.jumpRangeCh) || s;
            closeModal();
            navigateTab('bible', { bookId: book.id, chapter: targetCh, focusVerse: 0, planContext: null });
          };
        });
        const startBtn = panel.querySelector('#btnJumpRangeStart');
        if (startBtn) {
          startBtn.onclick = () => {
            closeModal();
            navigateTab('bible', { bookId: book.id, chapter: s, focusVerse: 0, planContext: null });
          };
        }
      }
    });
  }

  /** 统一暂停 / 恢复读经计划（v7.1.6：暂停时冻结进度记录 pausedAt；恢复时将未读排期从今日起整体顺延） */
  function togglePausePlan(planId) {
    const plan = appState.v2.plans.find((p) => p.id === planId);
    if (!plan) return null;
    const today = todayKey();
    const isResuming = plan.status === 'paused';
    const nextPlan = isResuming ? resumePausedPlan(plan, today) : pausePlanInstance(plan, today);
    updateV2(
      (v2) => ({
        ...v2,
        plans: v2.plans.map((p) => (p.id === planId ? nextPlan : p))
      }),
      { silent: true }
    );
    if (isResuming) {
      appState.planSelectedDate = today;
      appState.planCalMonth = today.slice(0, 7);
      appState.planSelectedDates[planId] = today;
      appState.planCalMonths[planId] = today.slice(0, 7);
      delete appState.todayPlanDayIndex[planId];
    }
    renderActiveView();
    showToast(
      isResuming
        ? `▶ 已恢复《${plan.title}》，未读排期已顺延自今日起衔接`
        : `⏸ 已暂停《${plan.title}》（进度已冻结，恢复后自动顺延）`
    );
    return nextPlan;
  }

  /** 仅针对允许展示备注的计划渲染每日备注（外部导入计划 & 发现计划库中的「史考基圣经救赎史」及纲要读经专题） */
  function renderExternalPlanRemarkHtml(plan, remark) {
    if (!canPlanShowRemarks(plan)) return '';
    const text = typeof remark === 'string' ? remark.replace(/\r\n?/g, '\n').trim() : '';
    if (!text) return '';
    return `
      <div class="plan-day-remark">
        <span class="plan-day-remark-tag">备注</span>
        <div class="plan-day-remark-text">${escHtml(text)}</div>
      </div>
    `;
  }

  /**
   * 智能计算读经计划的「实际待读起点」（v7.1.6）：
   * - 若计划执行过「跳转天数」（jumpedStartDay > 0），扫描起点强制不早于调整后的那一天，彻底忽略跳天前的历史天数与旧打卡；
   * - 否则若用户从中间某天开始读（如第 31 天开始并读完 31-34 天，今天第 38 天），
   *   自动以首次有打卡记录的那天（第 31 天）为起点，跳过前面未读天数，精准命中第 35 天；
   * - 若计划尚未开始打卡，则优先定位今天未读排期，绝不误跳回第 1 天。
   */
  function resolveSmartPendingForPlan(plan, evalInfo, today) {
    const entries = (plan?.schedule || [])
      .map((d) => evalInfo.byDate.get(d.date))
      .filter(Boolean);

    const jumpedDayNum = Number(plan?.jumpedStartDay) || 0;
    const jumpedStartIdx =
      jumpedDayNum > 0
        ? entries.findIndex((e) => Number(e.dayNumber) >= jumpedDayNum)
        : -1;

    if (jumpedStartIdx >= 0) {
      let pendingPastEntry = null;
      for (let i = jumpedStartIdx; i < entries.length; i++) {
        const e = entries[i];
        if (e.date >= today) break;
        if (!e.allResolved) {
          pendingPastEntry = e;
          break;
        }
      }

      let jumpTargetEntry = null;
      for (let i = jumpedStartIdx; i < entries.length; i++) {
        const e = entries[i];
        if (e.date > today) break;
        if (!e.allResolved) {
          jumpTargetEntry = e;
          break;
        }
      }
      if (!jumpTargetEntry) {
        for (let i = jumpedStartIdx; i < entries.length; i++) {
          const e = entries[i];
          if (e.date >= today && !e.allDone) {
            jumpTargetEntry = e;
            break;
          }
        }
      }
      if (!jumpTargetEntry) {
        jumpTargetEntry =
          (evalInfo.todayEntry && Number(evalInfo.todayEntry.dayNumber) >= jumpedDayNum ? evalInfo.todayEntry : null) ||
          entries[jumpedStartIdx] ||
          entries[entries.length - 1] ||
          null;
      }

      return { firstReadIdx: jumpedStartIdx, pendingPastEntry, jumpTargetEntry };
    }

    const firstReadIdx = entries.findIndex((e) => e.doneCount > 0 || e.allDone);

    let pendingPastEntry = null;
    if (firstReadIdx >= 0) {
      for (let i = firstReadIdx; i < entries.length; i++) {
        const e = entries[i];
        if (e.date >= today) break;
        if (!e.allResolved) {
          pendingPastEntry = e;
          break;
        }
      }
    }

    let jumpTargetEntry = null;
    if (firstReadIdx >= 0) {
      for (let i = firstReadIdx; i < entries.length; i++) {
        const e = entries[i];
        if (e.date > today) break;
        if (!e.allResolved) {
          jumpTargetEntry = e;
          break;
        }
      }
      if (!jumpTargetEntry) {
        jumpTargetEntry = evalInfo.todayEntry || evalInfo.todayOrFuturePendingEntry || entries[entries.length - 1] || null;
      }
    } else {
      jumpTargetEntry =
        (evalInfo.todayEntry && !evalInfo.todayEntry.allDone ? evalInfo.todayEntry : null) ||
        evalInfo.todayOrFuturePendingEntry ||
        evalInfo.todayEntry ||
        evalInfo.nextPendingEntry ||
        null;
    }

    return { firstReadIdx, pendingPastEntry, jumpTargetEntry };
  }

  /* ==================== 视图 1：「今日」首页 ==================== */
  function renderTodayView(stage) {
    const today = todayKey();
    const stats = computeReadingStats(appState.v1.records, today);
    const daySeed = Math.floor(Date.parse(today + 'T00:00:00Z') / 86400000);
    const dailyVerse = DAILY_DEVOTIONAL_VERSES[Math.abs(daySeed) % DAILY_DEVOTIONAL_VERSES.length];
    const lastBook = BOOK_MAP[appState.v2.lastRead?.bookId] || BOOK_MAP.GEN;
    const lastCh = appState.v2.lastRead?.chapter || 1;
    const todayRec = appState.v1.records.find((r) => r.date === today);
    const todayChaptersCount = todayRec ? countRangeChapters(todayRec.ranges) : 0;

    // 本周 7 天圆环（周日至周六为一周，周日在最左列）
    const TODAY_WEEK_LABELS = ['日', '一', '二', '三', '四', '五', '六'];
    const todayDow = new Date(today + 'T00:00:00').getDay();
    const sundayWeekStart = addDays(today, -todayDow);
    const recDateSet = new Set(appState.v1.records.map((r) => r.date));
    const weekCirclesHtml = Array.from({ length: 7 }, (_, i) => {
      const d = addDays(sundayWeekStart, i);
      const done = recDateSet.has(d);
      const isToday = d === today;
      return `
        <div class="week-dot-item ${isToday ? 'is-today' : ''}">
          <span class="week-dow">周${TODAY_WEEK_LABELS[i]}</span>
          <div class="week-circle ${done ? 'done' : ''}">${done ? '✓' : Number(d.slice(8, 10))}</div>
        </div>
      `;
    }).join('');

    // 今日打卡模块 + 正下方明显「一键复制」（极简纯章节分行格式）
    const todayCheckinCardHtml = `
      <div class="card" id="todayCheckinCard">
        <div class="card-head" style="margin-bottom:6px;align-items:center;">
          <h3 class="card-title">今日打卡</h3>
          <span class="badge ${todayRec ? '' : 'badge-muted'}">${todayRec ? `已读 ${todayChaptersCount} 章` : '待打卡'}</span>
        </div>
        ${
          todayRec
            ? `<div class="today-checkin-preview">${renderClickableRangesHtml(todayRec.ranges)}</div>`
            : ''
        }
        <div class="today-checkin-copy-bar">
          <button type="button" class="btn btn-primary" data-act="copy-today-plain" id="btnCopyTodayPlain">
            📋 一键复制
          </button>
          <button type="button" class="btn btn-outline" data-act="open-record-modal" data-date="${today}">
            ${todayRec ? '✎ 手动登记 / 编辑' : '＋ 手动登记记录'}
          </button>
        </div>
      </div>
    `;


    // 紧接「今日打卡」正下方的精简「默想」输入卡片（隐藏外围多余文字与按钮，底层静默自动保存，严禁污染一键复制）
    const todayReflectionVal = getReflectionText(today);
    const todayReflectionCardHtml = `
      <div class="card reflection-card reflection-card-compact" id="todayReflectionCard">
        <textarea id="todayReflectionInput" class="reflection-textarea reflection-textarea-compact" rows="1"
                  aria-label="今日读经默想"
                  placeholder="记录今天的读经心得...">${escHtml(todayReflectionVal)}</textarea>
      </div>
    `;

    // 若跨天进入新的一天，重置今日计划查看索引以便自动定位到首个未打卡日程
    if (appState.todayPlanViewDate !== today) {
      appState.todayPlanViewDate = today;
      appState.todayPlanDayIndex = {};
    }

    // 多个进行中的读经计划按上下垂直顺序依次完整展示（支持左滑提前读明天 + 跨天自动定位首个未打卡章节；移除调整/跳天入口）
    const activePlans = appState.v2.plans.filter((p) => p.status === 'active');
    let planQuickHtml = '';
    if (activePlans.length > 0) {
      const planCardsHtml = activePlans
        .map((plan) => {
          const evalInfo = evaluatePlanProgress(plan, today);
          const totalSched = plan.schedule.length;
          // 默认优先停留在「今天」的计划排期（即使今日已全部读完也不自动跳到明天），若今天无排期再回退待读日程
          const defaultEntry = evalInfo.todayEntry || evalInfo.nextPendingEntry || evalInfo.todayOrFuturePendingEntry;
          const defaultIdx = defaultEntry
            ? Math.max(0, plan.schedule.findIndex((d) => d.dayNumber === defaultEntry.dayNumber))
            : 0;

          if (typeof appState.todayPlanDayIndex[plan.id] !== 'number') {
            appState.todayPlanDayIndex[plan.id] = defaultIdx;
          }
          const viewIdx = Math.max(0, Math.min(Math.max(0, totalSched - 1), appState.todayPlanDayIndex[plan.id]));
          appState.todayPlanDayIndex[plan.id] = viewIdx;

          const viewScheduleItem = plan.schedule[viewIdx];
          const viewEntry = viewScheduleItem ? evalInfo.byDate.get(viewScheduleItem.date) : null;
          const todayIdx = evalInfo.todayEntry
            ? Math.max(0, plan.schedule.findIndex((d) => d.dayNumber === evalInfo.todayEntry.dayNumber))
            : defaultIdx;
          const isViewingToday = Boolean(
            viewEntry && (evalInfo.todayEntry ? viewEntry.dayNumber === evalInfo.todayEntry.dayNumber : viewIdx === defaultIdx)
          );
          const { pendingPastEntry } = resolveSmartPendingForPlan(plan, evalInfo, today);
          const pendingPastIdx = pendingPastEntry
            ? plan.schedule.findIndex((d) => d.dayNumber === pendingPastEntry.dayNumber)
            : -1;
          const isViewingPendingPast = Boolean(pendingPastIdx >= 0 && viewIdx === pendingPastIdx);

          return `
            <div class="card plan-today-card" data-today-plan-id="${plan.id}" data-view-idx="${viewIdx}" data-total-days="${totalSched}">
              <div class="card-head plan-today-card-head">
                <div class="plan-today-head-wrap">
                  <div class="plan-today-title-row">
                    <div class="plan-today-title-main">
                      <button type="button" class="card-title plan-title-jump-btn"
                              data-act="read-plan-title"
                              data-plan-id="${plan.id}"
                              data-day="${viewEntry ? viewEntry.dayNumber : ''}"
                              aria-label="点击直接进入${escHtml(plan.title)}圣经阅读">
                        <span class="plan-title-jump-text">${escHtml(plan.title)}</span>
                      </button>
                      <span class="badge">${evalInfo.speedLabel}</span>
                    </div>
                    <div class="plan-today-quick-pills">
                      ${
                        pendingPastIdx >= 0
                          ? `<button type="button" class="plan-quick-pill ${isViewingPendingPast ? 'is-current' : 'is-pending'}"
                                     data-act="reset-today-plan-day" data-plan-id="${plan.id}" data-target-idx="${pendingPastIdx}"
                                     aria-label="切换到历史未读计划">待读</button>`
                          : ''
                      }
                      <button type="button" class="plan-quick-pill ${isViewingToday ? 'is-current' : 'is-action'}"
                              data-act="reset-today-plan-day" data-plan-id="${plan.id}" data-target-idx="${todayIdx}"
                              aria-label="${isViewingToday ? '当前为今日读经计划' : '一键切回今日读经计划'}">今日</button>
                    </div>
                  </div>
                  <div class="card-sub plan-today-progress-sub">已完成 ${evalInfo.percent}% · 第 ${evalInfo.completedDaysCount}/${evalInfo.totalDays} 天 · 连续 ${evalInfo.streak} 天</div>
                </div>
              </div>
              ${
                viewEntry
                  ? `<div class="plan-swipe-body" data-plan-swipe-body="${plan.id}">
                      <div class="task-list">
                        ${viewEntry.segs
                          .map(
                            (seg) => `
                          <div class="task-row ${seg.done ? 'done' : ''}" data-act="read-plan-seg" data-plan-id="${plan.id}" data-day="${seg.dayNumber}" data-idx="${seg.rangeIdx}">
                            <button type="button" class="task-check-btn" data-act="toggle-plan-seg" data-plan-id="${plan.id}" data-day="${seg.dayNumber}" data-idx="${seg.rangeIdx}" aria-label="${seg.done ? '取消打卡' : '勾选打卡'}">
                              <span class="task-check ${seg.done ? 'checked' : ''}">✓</span>
                            </button>
                            <button type="button" class="task-open-label" data-act="read-plan-seg" data-plan-id="${plan.id}" data-day="${seg.dayNumber}" data-idx="${seg.rangeIdx}">
                              <span class="task-label">${escHtml(seg.label)}</span>
                            </button>
                            <button type="button" class="btn btn-sm ${seg.done ? 'btn-outline' : 'btn-primary'}"
                                    data-act="read-plan-seg" data-plan-id="${plan.id}" data-day="${seg.dayNumber}" data-idx="${seg.rangeIdx}">
                              ${seg.done ? '重温' : '去阅读 ›'}
                            </button>
                          </div>`
                          )
                          .join('')}
                      </div>
                      ${renderExternalPlanRemarkHtml(plan, viewEntry.remark)}
                      ${totalSched > 1 ? '<div class="plan-swipe-hint">← 向左滑动提前读明天 · 向右滑动回看前一天 →</div>' : ''}
                    </div>`
                  : `<div class="empty-box" style="padding:14px;">🎉 本计划任务已全部完成！</div>`
              }
            </div>
          `;
        })
        .join('');

      planQuickHtml = `
        <div style="display:flex;justify-content:space-between;align-items:center;margin:2px 2px 10px;gap:8px;flex-wrap:wrap;">
          <span style="font-size:13.5px;font-weight:700;color:var(--ink-secondary);">进行中的读经计划（${activePlans.length} 个）</span>
        </div>
        <div class="plans-vertical-stack" id="todayPlansStack" style="margin-bottom:14px;">
          ${planCardsHtml}
        </div>
      `;
    } else {
      planQuickHtml = `
        <div class="card" style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
          <div>
            <h3 class="card-title">🌱 开启一份读经计划</h3>
            <div class="card-sub">支持同时开启多个计划上下并列跟读，内置史考基圣经救赎史、麦琴、罗伯茨、以琳读经计划及自由定制计划</div>
          </div>
          <button type="button" class="btn btn-primary" data-act="go-discover-plans">挑选读经计划 ›</button>
        </div>
      `;
    }

    const vStart = dailyVerse.vStart ?? dailyVerse.v ?? 1;
    const vEnd = dailyVerse.vEnd ?? vStart;

    const todayBibleFabHtml = `
      <button type="button" id="todayBibleFab" class="today-bible-fab" data-act="continue-reading"
              aria-label="打开圣经阅读"
              title="打开圣经（上次读到：${escHtml(lastBook.name)} 第${lastCh}${lastBook.unit}）">
        <svg class="today-bible-fab-icon" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 4h7a4 4 0 0 1 4 4v13a3 3 0 0 0-3-3H2z"/><path d="M22 4h-7a4 4 0 0 0-4 4v13a3 3 0 0 1 3-3h8z"/></svg>
        <span class="today-bible-fab-label">读经</span>
      </button>
    `;

    stage.innerHTML = `
      <div class="today-compact-view">
      ${appState.v1Error ? `<div class="catchup-banner" style="color:var(--danger);">${escHtml(appState.v1Error)}</div>` : ''}
      <div class="card hero-card hero-card-clickable" role="button" tabindex="0"
           data-act="jump-daily-verse"
           data-book="${dailyVerse.bookId}"
           data-ch="${dailyVerse.ch}"
           data-v-start="${vStart}"
           data-v-end="${vEnd}"
           aria-label="点击阅读今日金句原章：${escHtml(dailyVerse.ref)}">
        <div class="hero-top-meta">
          <span class="hero-date">${formatFullDate(today)}</span>
          <span class="hero-tap-hint">点击读原章 ›</span>
        </div>
        <h2 class="hero-greeting">${todayRec ? '今日已与主话语相遇' : '愿神的话语今日光照你'}</h2>
        <p class="hero-verse">“${escHtml(dailyVerse.text)}” —— ${escHtml(dailyVerse.ref)}</p>
      </div>

      ${todayCheckinCardHtml}

      ${todayReflectionCardHtml}

      ${planQuickHtml}

      <div class="card week-rhythm-card">
        <div class="card-head">
          <h3 class="card-title">本周读经节律</h3>
        </div>
        <div class="week-strip">${weekCirclesHtml}</div>
      </div>
      </div>
      ${todayBibleFabHtml}
    `;


    // 绑定首页精简「默想」输入框自动撑高 + 500ms 防抖静默自动保存（无外围状态/按钮干扰）
    const reflInput = stage.querySelector('#todayReflectionInput');
    if (reflInput) {
      const autoResizeRefl = () => {
        reflInput.style.height = 'auto';
        reflInput.style.height = Math.min(180, Math.max(40, reflInput.scrollHeight)) + 'px';
      };
      autoResizeRefl();
      let reflTimer = null;
      const flushSave = () => {
        if (reflTimer) {
          clearTimeout(reflTimer);
          reflTimer = null;
        }
        saveReflectionText(today, reflInput.value);
      };
      reflInput.addEventListener('input', () => {
        autoResizeRefl();
        if (reflTimer) clearTimeout(reflTimer);
        reflTimer = setTimeout(flushSave, 500);
      });
      reflInput.addEventListener('blur', flushSave);
    }

    // 绑定「今日读经计划」卡片水平左滑提前读明天 / 右滑回看手势（自动区分垂直滚动防误触）
    stage.querySelectorAll('.plan-today-card').forEach((cardEl) => {
      const pid = cardEl.dataset.todayPlanId;
      const bodyEl = cardEl.querySelector('[data-plan-swipe-body]');
      if (!pid || !bodyEl) return;
      let sx = 0;
      let sy = 0;
      let startTs = 0;
      let lastDx = 0;
      let isHoriz = null;

      bodyEl.addEventListener('touchstart', (ev) => {
        const t = ev.touches[0];
        if (!t) return;
        sx = t.clientX;
        sy = t.clientY;
        startTs = Date.now();
        lastDx = 0;
        isHoriz = null;
        bodyEl.style.transition = 'none';
      }, { passive: true });

      bodyEl.addEventListener('touchmove', (ev) => {
        const t = ev.touches[0];
        if (!t) return;
        const dx = t.clientX - sx;
        const dy = t.clientY - sy;
        if (isHoriz === null && Math.hypot(dx, dy) > 8) {
          isHoriz = Math.abs(dx) > Math.abs(dy) * 1.15;
        }
        if (isHoriz) {
          lastDx = dx;
          const clamped = Math.max(-110, Math.min(110, dx * 0.68));
          bodyEl.style.transform = `translate3d(${clamped}px, 0, 0)`;
        }
      }, { passive: true });

      const finishSwipe = (endX) => {
        bodyEl.style.transition = 'transform 0.14s cubic-bezier(0.22, 1, 0.36, 1)';
        bodyEl.style.transform = '';
        const dx = typeof endX === 'number' ? endX - sx : lastDx;
        const elapsed = Math.max(1, Date.now() - startTs);
        const velocity = Math.abs(dx) / elapsed;
        if (isHoriz && (Math.abs(dx) >= 34 || (Math.abs(dx) >= 18 && velocity >= 0.32))) {
          const planObj = appState.v2.plans.find((p) => p.id === pid);
          if (planObj && planObj.schedule.length > 1) {
            const curIdx = appState.todayPlanDayIndex[pid] || 0;
            const delta = dx < 0 ? 1 : -1;
            const nextIdx = Math.max(0, Math.min(planObj.schedule.length - 1, curIdx + delta));
            if (nextIdx !== curIdx) {
              appState.todayPlanDayIndex[pid] = nextIdx;
              renderTodayView(stage);
            }
          }
        }
        isHoriz = null;
      };

      bodyEl.addEventListener('touchend', (ev) => {
        const t = ev.changedTouches[0];
        finishSwipe(t ? t.clientX : sx + lastDx);
      }, { passive: true });
      bodyEl.addEventListener('touchcancel', () => finishSwipe(sx), { passive: true });
    });
  }

  /* ==================== 视图 3：「计划」综合读经计划中心 ==================== */
  function renderPlansView(stage) {
    const subTabsHtml = `
      <div class="page-header" style="margin-bottom:12px;">
        <div>
          <div class="page-eyebrow">READING PLANS</div>
          <h2 class="page-title">读经计划</h2>
        </div>
      </div>
      <div class="sub-tabs">
        <button type="button" class="sub-tab-btn ${appState.planSubTab === 'my' ? 'active' : ''}" data-act="set-plan-sub" data-val="my">
          我的计划${appState.v2.plans.length ? ` (${appState.v2.plans.length})` : ''}
        </button>
        <button type="button" class="sub-tab-btn ${appState.planSubTab === 'discover' ? 'active' : ''}" data-act="set-plan-sub" data-val="discover">
          发现计划库
        </button>
        <button type="button" class="sub-tab-btn ${appState.planSubTab === 'custom' ? 'active' : ''}" data-act="set-plan-sub" data-val="custom">
          自定义生成
        </button>
        <button type="button" class="sub-tab-btn ${appState.planSubTab === 'together' ? 'active' : ''}" data-act="set-plan-sub" data-val="together">
          同行共读
        </button>
      </div>
    `;

    if (appState.planSubTab === 'discover') {
      stage.innerHTML = subTabsHtml + renderDiscoverPlansHtml();
      return;
    }
    if (appState.planSubTab === 'custom') {
      stage.innerHTML = subTabsHtml + renderCustomPlanGeneratorHtml();
      bindCustomPlanFormEvents(stage);
      return;
    }
    if (appState.planSubTab === 'together') {
      stage.innerHTML = subTabsHtml + renderTogetherAndReminderHtml();
      return;
    }

    // 默认子视图：我的计划 (my) — 多个计划按上下垂直顺序依次完整排列展示
    const plans = appState.v2.plans;
    if (!plans.length) {
      stage.innerHTML = `
        ${subTabsHtml}
        <div class="card empty-box" style="padding:44px 20px;">
          <div style="font-size:36px;margin-bottom:8px;">📖</div>
          <h3 style="margin:0 0 8px;color:var(--ink);">尚未加入任何读经计划</h3>
          <p style="max-width:460px;margin:0 auto 18px;font-size:14px;">
            你可以同时开启多套经典预设计划（麦琴读经、一年通读、新约 90 天等）上下并列跟读，也可以自由定制专属排期，或输入小组同行分享码。
          </p>
          <div style="display:flex;justify-content:center;gap:10px;flex-wrap:wrap;">
            <button type="button" class="btn btn-primary" data-act="set-plan-sub" data-val="discover">浏览经典计划库</button>
            <button type="button" class="btn btn-soft" data-act="set-plan-sub" data-val="custom">自定义生成计划</button>
            <button type="button" class="btn btn-outline" data-act="set-plan-sub" data-val="together">输入同行分享码</button>
          </div>
        </div>
      `;
      return;
    }

    const today = todayKey();
    const activeCount = plans.filter((p) => p.status === 'active').length;
    // 进行中的排在前面，暂停/已完成的依次排在下面
    const orderedPlans = [
      ...plans.filter((p) => p.status === 'active'),
      ...plans.filter((p) => p.status !== 'active')
    ];

    const topActionBarHtml = `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px;">
        <div class="card-sub" style="font-weight:600;">
          进行中 ${activeCount} 个 · 全部计划 ${plans.length} 个
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn btn-sm btn-primary" data-act="set-plan-sub" data-val="discover">＋ 添加新计划</button>
          <button type="button" class="btn btn-sm btn-soft" data-act="set-plan-sub" data-val="custom">✨ 自定义计划</button>
          <button type="button" class="btn btn-sm btn-outline" data-act="open-excel-import-modal">📥 导入 Excel</button>
        </div>
      </div>
    `;

    const verticalCardsHtml = orderedPlans
      .map((plan) => {
        const evalInfo = evaluatePlanProgress(plan, today);
        const pausedDefaultDate = plan.status === 'paused'
          ? (evalInfo.nextPendingEntry?.date || plan.pausedAt || today)
          : today;
        const selDate = appState.planSelectedDates[plan.id] || pausedDefaultDate;
        const selectedEntry = evalInfo.byDate.get(selDate) || (selDate === pausedDefaultDate ? evalInfo.nextPendingEntry : null);
        const calExpanded = appState.expandedPlanCals[plan.id] !== false;
        const selYmLabel = `${Number(selDate.slice(0, 4))}年${Number(selDate.slice(5, 7))}月`;

        let calSectionHtml = '';
        if (calExpanded) {
          // 构建按天连续横向滑动时间轴（覆盖计划起止或今天前后范围，原生惯性滚动零卡顿）
          const minBound = evalInfo.startDate && evalInfo.startDate < addDays(today, -14) ? evalInfo.startDate : addDays(today, -14);
          const maxBound = evalInfo.endDate && evalInfo.endDate > addDays(today, 30) ? evalInfo.endDate : addDays(today, 30);
          let stripStart = minBound;
          let stripEnd = maxBound;
          const totalSpan = Math.max(1, Math.round((new Date(stripEnd + 'T00:00:00') - new Date(stripStart + 'T00:00:00')) / 86400000) + 1);
          if (totalSpan > 400) {
            stripStart = addDays(selDate, -180);
            stripEnd = addDays(selDate, 180);
          }
          const wdCn = ['日', '一', '二', '三', '四', '五', '六'];
          const pills = [];
          let cur = stripStart;
          let guard = 0;
          while (cur <= stripEnd && guard < 420) {
            const dObj = new Date(cur + 'T00:00:00');
            const wd = wdCn[dObj.getDay()];
            const dayNum = Number(cur.slice(8, 10));
            const monthTag = dayNum === 1 || guard === 0 ? `${Number(cur.slice(5, 7))}月` : '';
            const dayEntry = evalInfo.byDate.get(cur);
            let stateCls = '';
            if (dayEntry) {
              if (dayEntry.allDone) stateCls = 'done';
              else if (dayEntry.partial) stateCls = 'partial';
              else if (cur < today && plan.status !== 'paused') stateCls = 'missed';
            }
            pills.push(`
              <button type="button"
                      class="plan-day-pill ${stateCls} ${cur === today ? 'is-today' : ''} ${cur === selDate ? 'is-selected' : ''}"
                      data-act="pick-plan-date" data-plan-id="${plan.id}" data-date="${cur}">
                <span class="plan-day-wd">${monthTag || wd}</span>
                <span class="plan-day-num">${dayNum}</span>
                <span class="plan-day-dot ${dayEntry ? 'has-task' : ''}"></span>
              </button>
            `);
            cur = addDays(cur, 1);
            guard++;
          }

          calSectionHtml = `
            <div class="plan-day-strip-wrap">
              <div class="plan-day-strip-head">
                <span class="plan-day-strip-month">${selYmLabel} · 按天左右滑动</span>
                <button type="button" class="plan-day-today-btn" data-act="pick-plan-date" data-plan-id="${plan.id}" data-date="${today}">回到今天</button>
              </div>
              <div class="plan-day-strip-track" data-plan-day-strip="${plan.id}" data-target-date="${escHtml(selDate)}">
                ${pills.join('')}
              </div>
            </div>
          `;
        }

        return `
          <div class="card plan-vertical-card" data-plan-card="${plan.id}">
            ${
              evalInfo.missedDays.length > 0 && plan.status === 'active'
                ? `<div class="catchup-banner" style="margin-bottom:12px;">
                    <div style="flex:1;min-width:210px;font-size:13px;">
                      <strong>🌱 恩典节奏提醒：</strong>今天之前有 <strong>${evalInfo.missedDays.length}</strong> 个计划日尚未读完，可随时顺延或直接跳到今日进度：
                    </div>
                    <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
                      <button type="button" class="btn btn-sm btn-primary" data-act="quick-catchup-shift" data-plan-id="${plan.id}">顺延后续日程</button>
                      <button type="button" class="btn btn-sm btn-outline" data-act="quick-catchup-jump-today" data-plan-id="${plan.id}">直接跳到今日进度</button>
                      <button type="button" class="btn btn-sm btn-soft" data-act="open-catchup" data-plan-id="${plan.id}">更多</button>
                    </div>
                   </div>`
                : ''
            }

            <div class="card-head" style="flex-wrap:wrap;gap:8px;">
              <div>
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <h3 class="card-title">${escHtml(plan.title)}</h3>
                  <span class="badge ${plan.status === 'paused' ? 'badge-muted' : ''}">
                    ${plan.status === 'completed' ? '🎉 已圆满读完' : plan.status === 'paused' ? '已暂停（恢复顺延）' : `进行中 · ${evalInfo.speedLabel}`}
                  </span>
                  <span class="badge badge-gold">约 ${evalInfo.annualText} 遍/年</span>
                </div>
                <div class="card-sub" style="margin-top:4px;">
                  ${evalInfo.startDate} 至 ${evalInfo.endDate} · 已完成 ${evalInfo.doneChapters}/${evalInfo.totalChapters} 章（${evalInfo.percent}%）· 连续完成 ${evalInfo.streak} 天
                </div>
              </div>
              <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                ${
                  !evalInfo.isFinished
                    ? `<button type="button" class="btn btn-sm btn-primary" data-act="open-speed-adjust" data-plan-id="${plan.id}">⚡ 调整计划 / 跳天</button>`
                    : ''
                }
                <button type="button" class="btn btn-sm btn-soft" data-act="open-plan-full-schedule" data-plan-id="${plan.id}">📋 完整日程 (${evalInfo.totalDays}天)</button>
                <button type="button" class="btn btn-sm btn-outline" data-act="toggle-plan-cal" data-plan-id="${plan.id}">${calExpanded ? '收起日历' : '📅 日历'}</button>
                <button type="button" class="btn btn-sm btn-outline" data-act="manage-plan" data-plan-id="${plan.id}">⚙️ 管理</button>
              </div>
            </div>

            <div class="progress-track" style="height:9px;margin-bottom:14px;">
              <div class="progress-fill" style="width:${evalInfo.percent}%"></div>
            </div>

            ${calSectionHtml}

            ${
              selectedEntry
                ? `
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;flex-wrap:wrap;gap:8px;">
                  <div style="font-weight:700;font-size:15px;">
                    第 ${selectedEntry.dayNumber} / ${evalInfo.totalDays} 天任务
                    <span class="card-sub" style="font-weight:400;margin-left:6px;">（排期日：${formatShortDate(selectedEntry.date, today)}）</span>
                  </div>
                  ${
                    selDate !== today
                      ? `<button type="button" class="btn btn-sm btn-outline" data-act="pick-plan-date" data-plan-id="${plan.id}" data-date="${today}">回到今天</button>`
                      : ''
                  }
                </div>
                <div class="task-list">
                  ${selectedEntry.segs
                    .map(
                      (seg) => `
                    <div class="task-row ${seg.done ? 'done' : ''}" data-act="read-plan-seg" data-plan-id="${plan.id}" data-day="${seg.dayNumber}" data-idx="${seg.rangeIdx}">
                      <button type="button" class="task-check-btn" data-act="toggle-plan-seg" data-plan-id="${plan.id}" data-day="${seg.dayNumber}" data-idx="${seg.rangeIdx}" aria-label="${seg.done ? '取消打卡' : '勾选打卡'}">
                        <span class="task-check ${seg.done ? 'checked' : ''}">✓</span>
                      </button>
                      <button type="button" class="task-open-label" data-act="read-plan-seg" data-plan-id="${plan.id}" data-day="${seg.dayNumber}" data-idx="${seg.rangeIdx}">
                        <span class="task-label">${escHtml(seg.label)}</span>
                      </button>
                      <button type="button" class="btn btn-sm ${seg.done ? 'btn-outline' : 'btn-primary'}"
                              data-act="read-plan-seg" data-plan-id="${plan.id}" data-day="${seg.dayNumber}" data-idx="${seg.rangeIdx}">
                        ${seg.done ? '重温' : '去阅读 ›'}
                      </button>
                    </div>`
                    )
                    .join('')}
                </div>
                ${renderExternalPlanRemarkHtml(plan, selectedEntry.remark)}
              `
                : `
                <div class="empty-box" style="padding:16px;">
                  <div>${selDate} 当天无排期或已完成全部排期</div>
                  <button type="button" class="btn btn-sm btn-soft" style="margin-top:8px;" data-act="pick-plan-date" data-plan-id="${plan.id}" data-date="${today}">查看今日 / 下一待读任务</button>
                </div>
              `
            }



          </div>
        `;
      })
      .join('');

    stage.innerHTML = `
      ${subTabsHtml}
      ${topActionBarHtml}
      <div class="plans-vertical-stack" id="myPlansVerticalStack">
        ${verticalCardsHtml}
      </div>
    `;

    // 初始化「我的计划」按天连续滑动时间轴：居中定位今天/已选日期，纯原生惯性滚动零 JS 拦截
    stage.querySelectorAll('[data-plan-day-strip]').forEach((track) => {
      const pid = track.dataset.planDayStrip;
      if (!pid) return;
      const savedLeft = appState.planStripScrollLeft[pid];
      if (typeof savedLeft === 'number') {
        track.scrollLeft = savedLeft;
      } else {
        const targetEl = track.querySelector('.plan-day-pill.is-selected') || track.querySelector('.plan-day-pill.is-today');
        if (targetEl) {
          const centerLeft = Math.max(0, targetEl.offsetLeft - track.clientWidth / 2 + targetEl.offsetWidth / 2);
          track.scrollLeft = centerLeft;
          appState.planStripScrollLeft[pid] = centerLeft;
        }
      }
      track.addEventListener('scroll', () => {
        appState.planStripScrollLeft[pid] = track.scrollLeft;
      }, { passive: true });
    });
  }

  /**
   * 完整日程预览器（解除单日截断 + 解除天数截断）：
   * - 每一天自然换行完整显示全部书卷与章节，绝不使用单行省略或固定高度截断；
   * - 采用每页 30 天的流畅分页支持从第 1 天到最后一天完整浏览，支持输入天数/日期/书卷名精准定位；
   * - 对已开启的计划，每一天均提供「设为今日」快捷按钮，一键跳到该天作为今日读经任务。
   */
  function mountFullScheduleViewer(containerEl, opts = {}) {
    return mountScheduleViewerModule(containerEl, {
      ...opts,
      escHtml,
      matchBookQuery,
      showToast,
      onSetToday(pid, targetDay) {
        applyJumpPlanToDay(pid, targetDay);
      },
      onReadPlan(pid, dayNum, rIdx) {
        const planObj = appState.v2.plans.find((p) => p.id === pid);
        const dObj = planObj?.schedule.find((x) => x.dayNumber === dayNum);
        const rng = dObj?.ranges[rIdx];
        if (planObj && rng) {
          const targetCh = getFirstUnreadChapterInRange(rng);
          const focusV = targetCh === rng.start && Number.isInteger(rng.vStart) ? rng.vStart : 0;
          navigateTab('bible', {
            bookId: rng.bookId,
            chapter: targetCh,
            focusVerse: focusV,
            planContext: { planId: planObj.id, dayNumber: dayNum, rangeIdx: rIdx }
          });
        }
      },
      onReadFree(bookId, chapter) {
        navigateTab('bible', {
          bookId,
          chapter: Number(chapter) || 1,
          planContext: null
        });
      }
    });
  }

  /** 弹窗查看某个已开启计划的完整 1～N 天日程表 */
  function openPlanFullScheduleModal(planId) {
    const plan = appState.v2.plans.find((p) => p.id === planId);
    if (!plan) return;
    openModal({
      title: `完整读经日程 · ${plan.title}`,
      bodyHtml: `<div id="planFullScheduleMount"></div>`,
      footHtml: `<button type="button" class="btn btn-primary" data-modal-close>关闭</button>`,
      onMount(panel) {
        mountFullScheduleViewer(panel.querySelector('#planFullScheduleMount'), {
          schedule: plan.schedule,
          completedTasks: plan.completedTasks,
          isStartedPlan: true,
          planId: plan.id,
          showAllDays: true,
          allowSetToday: appState.activeTab !== 'today',
          showExternalRemarks: canPlanShowRemarks(plan),
          viewportHeight: 340,
          onBeforeJump: () => closeModal()
        });
      }
    });
  }

  /** 渲染「发现计划库」（支持多分类挂接，如史考基同步显示在「经典一年」与「纲要读经」中） */
  function renderDiscoverPlansHtml() {
    const today = todayKey();
    if (!PLAN_CATEGORIES.includes(appState.planCatalogCat)) appState.planCatalogCat = '全部';
    const list = PLAN_CATALOG.filter((p) => planMatchesCategory(p, appState.planCatalogCat));
    return `
      <div class="picker-cats" style="margin-bottom:14px;">
        ${PLAN_CATEGORIES.map(
          (c) =>
            `<button type="button" class="picker-cat-btn ${appState.planCatalogCat === c ? 'active' : ''}" data-act="set-catalog-cat" data-val="${c}">${c}</button>`
        ).join('')}
      </div>
      <div class="catalog-grid">
        ${list
          .map((tpl) => {
            const m = getPresetTemplateMetrics(tpl, today);
            const catLabel = Array.isArray(tpl.categories) && tpl.categories.length > 1
              ? tpl.categories.join(' · ')
              : tpl.category;
            return `
          <div class="catalog-card">
            <div>
              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                <span class="badge">${escHtml(catLabel)}</span>
                <span class="badge badge-gold">${escHtml(tpl.badge)}</span>
              </div>
              <h4>${escHtml(tpl.title)}</h4>
              <p>${escHtml(tpl.subtitle)}</p>
            </div>
            <div>
              <div class="plan-metrics-grid">
                <div class="plan-metric-chip">
                  <span class="pm-lbl">总天数</span>
                  <strong>${m.calendarDays} 天${m.hasRestDays ? `<small> (${m.readingDays}读经日)</small>` : ''}</strong>
                </div>
                <div class="plan-metric-chip">
                  <span class="pm-lbl">日均负荷</span>
                  <strong>约 ${m.avgPerReadingDay} 章/天</strong>
                </div>
                <div class="plan-metric-chip">
                  <span class="pm-lbl">预计耗时</span>
                  <strong>约 ${m.estMinutes} 分钟/天</strong>
                </div>
                <div class="plan-metric-chip is-accent">
                  <span class="pm-lbl">一年折合</span>
                  <strong>约 ${m.annualText} 遍/年</strong>
                </div>
              </div>
              <button type="button" class="btn btn-primary btn-block" style="margin-top:10px;" data-act="preview-preset" data-tpl-id="${tpl.id}">
                预览完整排期并开启
              </button>
            </div>
          </div>`;
          })
          .join('')}
      </div>
    `;
  }

  /** 弹窗完整预览某套预设计划（新增倍速/天数/完成日期三向调节器 + 弹性起始日与周读天数 + 完整虚拟滚动日程） */
  function openPresetPreviewModal(tplId) {
    const tpl = PLAN_CATALOG_MAP[tplId];
    if (!tpl) return;

    let draftStart = todayKey();
    let draftWeekdays = [1, 2, 3, 4, 5, 6, 7];
    let speedState = { driveBy: 'speed', speed: 1, calendarDays: 0, endDate: '' };
    const baseReadingDaysCache = tpl.buildReadingDays(appState.weightMap);

    openModal({
      title: tpl.title,
      bodyHtml: `
        <p style="margin:0 0 10px;color:var(--ink-secondary);font-size:13.5px;">${escHtml(tpl.subtitle)}</p>

        <div class="speed-control-panel">
          <div class="speed-panel-head">
            <span class="form-label" style="margin:0;">⚡ 节奏 / 倍率调节（调倍率时天数不变、章节数改变；改天数或日期可调周期）</span>
            <span class="badge badge-gold" id="presetActiveSpeedBadge">1x（原速）</span>
          </div>
          <div class="speed-preset-chips" id="presetSpeedChips">
            ${SPEED_PRESETS.map(
              (sp) =>
                `<button type="button" class="prefs-chip ${sp === 1 ? 'active' : ''}" data-psp="${sp}">${sp === 1 ? '1x（原速）' : `${sp}x`}</button>`
            ).join('')}
          </div>
          <div class="speed-inputs-3col">
            <div>
              <label class="form-label" for="presetSpeedInput">自定义倍率 (x)</label>
              <input type="number" id="presetSpeedInput" class="form-input" step="0.05" min="0.1" max="20" value="1">
            </div>
            <div>
              <label class="form-label" for="presetDaysInput">期望总天数</label>
              <input type="number" id="presetDaysInput" class="form-input" min="1" max="5000" value="${tpl.totalDays}">
            </div>
            <div>
              <label class="form-label" for="presetEndInput">期望完成日期</label>
              <input type="date" id="presetEndInput" class="form-input">
            </div>
          </div>
        </div>

        <div class="preset-config-grid">
          <div class="form-group" style="margin-bottom:6px;">
            <label class="form-label" for="presetStartDate">开始日期</label>
            <input type="date" id="presetStartDate" class="form-input" value="${draftStart}">
          </div>
        </div>
        <div id="presetFullScheduleMount"></div>
      `,
      footHtml: `
        <button type="button" class="btn btn-outline" data-modal-close>再看看</button>
        <button type="button" class="btn btn-primary" id="btnConfirmStartPreset">按此节奏开启计划</button>
      `,
      onMount(panel) {
        const startInp = panel.querySelector('#presetStartDate');
        const speedInp = panel.querySelector('#presetSpeedInput');
        const daysInp = panel.querySelector('#presetDaysInput');
        const endInp = panel.querySelector('#presetEndInput');
        const speedChips = panel.querySelector('#presetSpeedChips');
        const speedBadge = panel.querySelector('#presetActiveSpeedBadge');
        const wdWrap = panel.querySelector('#presetWdPresets');
        const mountBox = panel.querySelector('#presetFullScheduleMount');

        let latestBuilt = null;

        function refreshPreview(syncActiveInput = 'all') {
          latestBuilt = buildScaledPresetPreview(
            tpl,
            {
              startDate: draftStart,
              weekdays: draftWeekdays,
              baseReadingDaysCache,
              ...speedState
            },
            appState.weightMap
          );

          speedBadge.textContent = latestBuilt.effectiveSpeed === 1 ? '1x（原速）' : latestBuilt.speedLabel;
          speedChips.querySelectorAll('[data-psp]').forEach((btn) => {
            btn.classList.toggle('active', Math.abs(Number(btn.dataset.psp) - latestBuilt.effectiveSpeed) < 0.02);
          });

          if (syncActiveInput !== 'speed') speedInp.value = String(latestBuilt.effectiveSpeed);
          if (syncActiveInput !== 'days') daysInp.value = String(latestBuilt.calendarDays);
          if (syncActiveInput !== 'end') endInp.value = latestBuilt.endDate;

          const scopeSummaryText =
            speedState.driveBy === 'speed' && latestBuilt.effectiveSpeed !== 1
              ? `原计划 ${(tpl.totalChapters || 0).toLocaleString()} 章 → 调整后共 ${latestBuilt.metrics.totalChapters.toLocaleString()} 章（日均 ${latestBuilt.metrics.avgPerReadingDay} 章 · 天数不变 ${latestBuilt.calendarDays} 天 · 当前倍率 ${latestBuilt.speedLabel}）`
              : `${tpl.scopeText} · 共 ${latestBuilt.metrics.totalChapters.toLocaleString()} 章 · 日均 ${latestBuilt.metrics.avgPerReadingDay} 章 · 当前倍率 ${latestBuilt.speedLabel}`;

          mountFullScheduleViewer(mountBox, {
            schedule: latestBuilt.schedule,
            isStartedPlan: false,
            showAllDays: true,
            showExternalRemarks: Boolean(tpl.hasRemarks),
            scopeSummary: scopeSummaryText,
            viewportHeight: 235,
            onBeforeJump: () => closeModal()
          });
        }

        speedChips.onclick = (ev) => {
          const btn = ev.target.closest('[data-psp]');
          if (!btn) return;
          speedState = { driveBy: 'speed', speed: Number(btn.dataset.psp) };
          refreshPreview('all');
        };

        speedInp.oninput = () => {
          const v = Number(speedInp.value);
          if (Number.isFinite(v) && v >= 0.1) {
            speedState = { driveBy: 'speed', speed: v };
            refreshPreview('speed');
          }
        };

        daysInp.oninput = () => {
          const v = Number(daysInp.value);
          if (Number.isFinite(v) && v >= 1) {
            speedState = { driveBy: 'calendarDays', calendarDays: Math.round(v) };
            refreshPreview('days');
          }
        };

        endInp.onchange = () => {
          if (endInp.value && endInp.value >= draftStart) {
            speedState = { driveBy: 'endDate', endDate: endInp.value };
            refreshPreview('end');
          }
        };

        startInp.onchange = () => {
          draftStart = startInp.value || todayKey();
          refreshPreview('all');
        };

        if (wdWrap) {
          wdWrap.onclick = () => {};
        }

        panel.querySelector('#btnConfirmStartPreset').onclick = () => {
          const instance = createPresetPlanInstance(
            tpl.id,
            draftStart,
            appState.weightMap,
            '',
            draftWeekdays,
            speedState
          );
          updateV2(
            (v2) => ({
              ...v2,
              plans: [instance, ...v2.plans],
              activePlanId: instance.id
            }),
            { silent: true }
          );
          appState.planSubTab = 'my';
          const td = todayKey();
          appState.planSelectedDate = td;
          appState.planCalMonth = td.slice(0, 7);
          appState.planSelectedDates[instance.id] = td;
          appState.planCalMonths[instance.id] = td.slice(0, 7);
          closeModal();
          renderActiveView();
          showToast(`已按 ${instance.speed}x 节奏开启《${instance.title}》`);
        };

        refreshPreview('all');
      }
    });
  }

  /**
   * 实行中途随时「调整计划 / 跳到某一天读经」弹窗：
   * - 顶部支持「直接跳到第 X 天作为今日读经」，同步更新基准日期映射并立刻刷新今日计划；
   * - 下方支持修改倍速、剩余天数、期望每日章数、目标结束日、生效起始日与每周读经日；
   * - 确认保存时真正基于剩余未读内容重新生成每日章节数组、持久化覆盖并立刻刷新界面。
   */
  function openPlanSpeedAdjustModal(planId) {
    const plan = appState.v2.plans.find((p) => p.id === planId);
    if (!plan) return;
    const today = todayKey();
    const curEval = evaluatePlanProgress(plan, today);
    const defaultJumpDay = curEval.todayEntry?.dayNumber || curEval.nextPendingEntry?.dayNumber || 1;
    const draftWeekdays = [1, 2, 3, 4, 5, 6, 7];
    let adjustOpts = { driveBy: 'speed', speed: Number(plan.speed) || 1 };

    let initialRes;
    try {
      initialRes = previewMidPlanSpeedChange(plan, { ...adjustOpts, weekdays: draftWeekdays }, today, appState.weightMap);
    } catch (err) {
      showToast(err.message || '当前计划无需调整速度');
      return;
    }

    let draftStartDate = initialRes.resumeStartDate;
    let speedModified = false;
    let selectedJumpDay = defaultJumpDay;
    let jumpDayTouched = false;

    function formatDayPreviewText(scheduleList, dayNum) {
      const total = scheduleList.length;
      const safeD = Math.max(1, Math.min(total, Math.round(Number(dayNum) || 1)));
      const dObj = scheduleList[safeD - 1];
      if (!dObj) return '未找到对应日程';
      const chapters = dObj.ranges.length ? dObj.ranges.map((r) => formatRange(r)).join('、') : '自由默想 / 复习日';
      return `已选第 ${safeD} 天章节：${chapters}（点击右下角「确认应用新计划」后生效）`;
    }

    openModal({
      title: `调整计划 / 跳到指定天 · ${plan.title}`,
      bodyHtml: `
        <div class="locked-history-notice">
          🔒 <strong>历史进度安全保护：</strong>已完成的 <strong>${initialRes.lockedDaysCount}</strong> 个打卡日（共 <strong>${initialRes.lockedChapters}</strong> 章）已锁定保留；调整倍率时剩余天数与结束日期保持不变，仅按倍率重算每日阅读章节数。
        </div>

        <div class="speed-control-panel">
          <div class="speed-panel-head">
            <span class="form-label" style="margin:0;">⚡ 修改倍率 / 每日章数 / 天数 / 起始日（调倍率天数不变、章节数改变）</span>
            <span class="badge badge-gold" id="midActiveSpeedBadge">${initialRes.after.speedLabel}</span>
          </div>
          <div class="speed-preset-chips" id="midSpeedChips">
            ${SPEED_PRESETS.map(
              (sp) =>
                `<button type="button" class="prefs-chip ${Math.abs(sp - initialRes.after.speed) < 0.02 ? 'active' : ''}" data-msp="${sp}">${sp === 1 ? '1x（原速）' : `${sp}x`}</button>`
            ).join('')}
          </div>
          <div class="speed-inputs-4col">
            <div>
              <label class="form-label" for="midSpeedInp">新倍率 (x)</label>
              <input type="number" id="midSpeedInp" class="form-input" step="0.05" min="0.1" max="20" value="${initialRes.after.speed}">
            </div>
            <div>
              <label class="form-label" for="midRemDaysInp">剩余总天数</label>
              <input type="number" id="midRemDaysInp" class="form-input" min="1" max="5000" value="${initialRes.after.remainingCalendarDays}">
            </div>
            <div>
              <label class="form-label" for="midDailyChInp">期望每日章数</label>
              <input type="number" id="midDailyChInp" class="form-input" step="0.5" min="0.1" max="80" value="${initialRes.after.avgPerReadingDay}">
            </div>
            <div>
              <label class="form-label" for="midEndDateInp">新目标结束日</label>
              <input type="date" id="midEndDateInp" class="form-input" value="${initialRes.after.endDate}">
            </div>
          </div>
          <div style="display:flex;align-items:center;justify-content:flex-start;flex-wrap:wrap;gap:8px;margin-top:10px;">
            <div style="display:flex;align-items:center;gap:6px;">
              <label class="card-sub" for="midStartDateInp" style="white-space:nowrap;">生效起始日：</label>
              <input type="date" id="midStartDateInp" class="form-input" style="width:auto;padding:5px 8px;font-size:13px;" value="${draftStartDate}">
            </div>
          </div>
        </div>

        <div id="midCompareCardsMount"></div>

        <div class="jump-day-panel" id="midJumpDayPanel" style="margin-top:12px;">
          <div style="font-weight:700;font-size:14px;color:var(--primary);">⏩ 直接跳到某一天读经（可输入天数或直接点击下方完整日程选中）</div>
          <div class="jump-day-row">
            <span style="font-size:13px;">跳到第</span>
            <input type="number" id="jumpTargetDayInp" class="form-input" style="width:92px;padding:6px 10px;" min="1" max="${plan.schedule.length}" value="${defaultJumpDay}">
            <span style="font-size:13px;" id="jumpTotalDaysText">天（共 ${plan.schedule.length} 天）</span>
          </div>
          <div class="jump-day-preview-tip" id="jumpDayPreviewTip">${escHtml(formatDayPreviewText(plan.schedule, defaultJumpDay))}</div>
        </div>

        <div style="font-weight:700;font-size:13px;margin:10px 0 6px;color:var(--ink-secondary);">
          完整日程（点击任意一天即可选中作为跳转目标，点右下角「确认应用新计划」生效）：
        </div>
        <div id="midNewScheduleMount"></div>
      `,
      footHtml: `
        <button type="button" class="btn btn-outline" data-modal-close>取消</button>
        <button type="button" class="btn btn-primary" id="btnConfirmApplySpeed">✓ 确认应用新计划</button>
      `,
      onMount(panel) {
        const jumpInp = panel.querySelector('#jumpTargetDayInp');
        const jumpTotalText = panel.querySelector('#jumpTotalDaysText');
        const jumpTip = panel.querySelector('#jumpDayPreviewTip');

        const speedChips = panel.querySelector('#midSpeedChips');
        const speedBadge = panel.querySelector('#midActiveSpeedBadge');
        const speedInp = panel.querySelector('#midSpeedInp');
        const remDaysInp = panel.querySelector('#midRemDaysInp');
        const dailyChInp = panel.querySelector('#midDailyChInp');
        const endDateInp = panel.querySelector('#midEndDateInp');
        const startDateInp = panel.querySelector('#midStartDateInp');
        const compareMount = panel.querySelector('#midCompareCardsMount');
        const schedMount = panel.querySelector('#midNewScheduleMount');

        let latestRes = initialRes;
        let schedViewer = null;

        function getActivePreviewSchedule() {
          return speedModified ? latestRes.nextPlan.schedule : plan.schedule;
        }

        function syncJumpSelection(dayNum, fromScheduleClick = false) {
          const sched = getActivePreviewSchedule();
          const safeD = Math.max(1, Math.min(sched.length, Math.round(Number(dayNum) || 1)));
          selectedJumpDay = safeD;
          jumpDayTouched = true;
          jumpInp.max = String(sched.length);
          jumpInp.value = String(safeD);
          if (jumpTotalText) jumpTotalText.textContent = `天（共 ${sched.length} 天）`;
          jumpTip.textContent = formatDayPreviewText(sched, safeD);
          if (!fromScheduleClick && schedViewer) {
            schedViewer.selectDay(safeD, true);
          }
        }

        jumpInp.oninput = () => {
          const v = Number(jumpInp.value);
          if (Number.isFinite(v) && v >= 1) {
            syncJumpSelection(v, false);
          }
        };

        function computeLatest() {
          return previewMidPlanSpeedChange(
            plan,
            {
              ...adjustOpts,
              weekdays: draftWeekdays,
              startDate: draftStartDate
            },
            today,
            appState.weightMap
          );
        }

        function refreshMidPreview(syncSource = 'all') {
          latestRes = computeLatest();
          const { before, after } = latestRes;

          speedBadge.textContent = after.speed === 1 ? '1x（原速）' : after.speedLabel;
          speedChips.querySelectorAll('[data-msp]').forEach((b) => {
            b.classList.toggle('active', Math.abs(Number(b.dataset.msp) - after.speed) < 0.02);
          });

          if (syncSource !== 'speed') speedInp.value = String(after.speed);
          if (syncSource !== 'days') remDaysInp.value = String(after.remainingCalendarDays);
          if (syncSource !== 'daily') dailyChInp.value = String(after.avgPerReadingDay);
          if (syncSource !== 'end') endDateInp.value = after.endDate;

          compareMount.innerHTML = `
            <div class="speed-compare-grid">
              <div class="speed-compare-box">
                <div class="scb-title">调整前（${escHtml(before.speedLabel)}）</div>
                <div class="scb-row"><span>剩余天数</span><strong>${before.remainingCalendarDays} 天</strong></div>
                <div class="scb-row"><span>剩余章节</span><strong>${before.remainingChapters.toLocaleString()} 章</strong></div>
                <div class="scb-row"><span>日均章数</span><strong>约 ${before.avgPerReadingDay} 章/天</strong></div>
                <div class="scb-row"><span>预计耗时</span><strong>约 ${before.estMinutes} 分钟/天</strong></div>
                <div class="scb-row"><span>预计完成</span><strong>${before.endDate}</strong></div>
                <div class="scb-row"><span>一年折合</span><strong>约 ${before.annualText} 遍/年</strong></div>
              </div>
              <div class="speed-compare-box is-after">
                <div class="scb-title">调整后（${escHtml(after.speedLabel)}）</div>
                <div class="scb-row"><span>剩余天数</span><strong>${after.remainingCalendarDays} 天</strong></div>
                <div class="scb-row"><span>剩余章节</span><strong>${after.remainingChapters.toLocaleString()} 章</strong></div>
                <div class="scb-row"><span>日均章数</span><strong>约 ${after.avgPerReadingDay} 章/天</strong></div>
                <div class="scb-row"><span>预计耗时</span><strong>约 ${after.estMinutes} 分钟/天</strong></div>
                <div class="scb-row"><span>预计完成</span><strong>${after.endDate}</strong></div>
                <div class="scb-row"><span>一年折合</span><strong>约 ${after.annualText} 遍/年</strong></div>
              </div>
            </div>
          `;

          const previewSched = getActivePreviewSchedule();
          selectedJumpDay = Math.max(1, Math.min(previewSched.length, selectedJumpDay));
          jumpInp.max = String(previewSched.length);
          jumpInp.value = String(selectedJumpDay);
          if (jumpTotalText) jumpTotalText.textContent = `天（共 ${previewSched.length} 天）`;
          jumpTip.textContent = formatDayPreviewText(previewSched, selectedJumpDay);

          schedViewer = mountFullScheduleViewer(schedMount, {
            schedule: previewSched,
            completedTasks: speedModified ? latestRes.nextPlan.completedTasks : plan.completedTasks,
            isStartedPlan: false,
            showAllDays: true,
            allowSetToday: false,
            showExternalRemarks: canPlanShowRemarks(plan),
            selectableDay: true,
            selectedDayNumber: selectedJumpDay,
            onSelectDay: (pickedDay) => {
              syncJumpSelection(pickedDay, true);
            },
            scopeSummary: speedModified
              ? `剩余 ${after.remainingChapters.toLocaleString()} 章（日均 ${after.avgPerReadingDay} 章） · 剩余 ${after.remainingCalendarDays} 天 · 新倍率 ${after.speedLabel}（从 ${latestRes.resumeStartDate} 起重排）`
              : `当前完整排期（共 ${previewSched.length} 天 · 点击任意一天即可设为跳转目标）`,
            viewportHeight: 240
          });
        }

        speedChips.onclick = (ev) => {
          const btn = ev.target.closest('[data-msp]');
          if (!btn) return;
          speedModified = true;
          adjustOpts = { driveBy: 'speed', speed: Number(btn.dataset.msp) };
          refreshMidPreview('all');
        };

        speedInp.oninput = () => {
          const v = Number(speedInp.value);
          if (Number.isFinite(v) && v >= 0.1) {
            speedModified = true;
            adjustOpts = { driveBy: 'speed', speed: v };
            refreshMidPreview('speed');
          }
        };

        remDaysInp.oninput = () => {
          const v = Number(remDaysInp.value);
          if (Number.isFinite(v) && v >= 1) {
            speedModified = true;
            adjustOpts = { driveBy: 'remainingDays', remainingDays: Math.round(v) };
            refreshMidPreview('days');
          }
        };

        dailyChInp.oninput = () => {
          const v = Number(dailyChInp.value);
          if (Number.isFinite(v) && v >= 0.1) {
            speedModified = true;
            adjustOpts = { driveBy: 'dailyChapters', dailyChapters: v };
            refreshMidPreview('daily');
          }
        };

        endDateInp.onchange = () => {
          if (endDateInp.value && endDateInp.value >= draftStartDate) {
            speedModified = true;
            adjustOpts = { driveBy: 'endDate', endDate: endDateInp.value };
            refreshMidPreview('end');
          }
        };

        startDateInp.onchange = () => {
          if (startDateInp.value && /^\d{4}-\d{2}-\d{2}$/.test(startDateInp.value)) {
            speedModified = true;
            draftStartDate = startDateInp.value;
            refreshMidPreview('all');
          }
        };

        panel.querySelector('#btnConfirmApplySpeed').onclick = () => {
          let finalPlan = plan;
          let toastMsg = '';

          if (speedModified) {
            const finalRes = computeLatest();
            finalPlan = finalRes.nextPlan;
            toastMsg = `⚡ 已重新生成每日章节并应用 ${finalRes.after.speedLabel}（预计 ${finalRes.after.endDate} 完成）`;
          }

          const targetJump = Math.max(1, Math.min(finalPlan.schedule.length, Math.round(Number(jumpInp.value) || selectedJumpDay || 1)));
          const shouldJump = jumpDayTouched || targetJump !== defaultJumpDay;
          if (shouldJump) {
            finalPlan = jumpPlanToDay(finalPlan, targetJump, today);
            toastMsg = speedModified
              ? `✓ 已应用新计划并跳转至第 ${targetJump} 天作为今日读经！`
              : `⏩ 已跳转至第 ${targetJump} 天作为今日读经！`;
          } else if (!speedModified) {
            const finalRes = computeLatest();
            finalPlan = finalRes.nextPlan;
            toastMsg = `✓ 已确认应用计划（当前第 ${targetJump} 天）`;
          }

          updateV2(
            (v2) => ({
              ...v2,
              plans: v2.plans.map((p) => (p.id === plan.id ? finalPlan : p))
            }),
            { silent: true }
          );

          const focusDate = shouldJump ? today : (draftStartDate || today);
          appState.planSelectedDate = focusDate;
          appState.planCalMonth = focusDate.slice(0, 7);
          appState.planSelectedDates[plan.id] = focusDate;
          appState.planCalMonths[plan.id] = focusDate.slice(0, 7);
          delete appState.todayPlanDayIndex[plan.id];

          closeModal();
          renderActiveView();
          showToast(toastMsg);
        };

        refreshMidPreview('all');
      }
    });
  }

  /** 计算某分类下所有书卷当前的遍数展示文案（如 "2 遍" 或 "1~3 遍"） */
  function getGroupCountBadge(groupFilter, counts) {
    const list = BOOKS.filter(groupFilter);
    const vals = list.map((b) => counts[b.id] || 0);
    const minV = Math.min(...vals);
    const maxV = Math.max(...vals);
    if (minV === maxV) return { minV, maxV, label: `${minV} 遍` };
    return { minV, maxV, label: `${minV}~${maxV} 遍` };
  }

  /** 渲染「自定义读经计划生成器」（覆盖全部 7 大读经方法 + 实时年度折合遍数 + 完整每一天虚拟滚动预览） */
  function renderCustomPlanGeneratorHtml() {
    const d = appState.customDraft;
    if (!d.bookCounts) d.bookCounts = normalizeBookCounts(d);
    const method = d.customMethod || '';

    // 首界面先「选择读经方法」，选定后再展示对应的参数配置与日程预览
    if (!method) {
      return `
        <div class="card" id="customPlanFormCard">
          <h3 class="card-title" style="margin-bottom:6px;">✨ 选择读经方法</h3>
          <p class="card-sub" style="margin:0 0 14px;">请先选择一种适合你的读经方法，选定后即可进一步设置节奏并实时预览完整日程</p>
          <div class="method-cards-grid">
            ${CUSTOM_METHODS_META.map(
              (m) => `
              <button type="button" class="method-pick-card" data-cp-method="${m.id}">
                <div class="mpc-top">
                  <span class="mpc-badge">${escHtml(m.badge)}</span>
                  <strong>${escHtml(m.title)}</strong>
                </div>
                <div class="mpc-desc">${escHtml(m.desc)}</div>
              </button>
            `
            ).join('')}
          </div>
        </div>
      `;
    }
    const counts = d.bookCounts;

    // 复用块 A：书卷分类与单卷 0~10 遍步进器
    function renderBookMultiRoundsPickerHtml() {
      const selectedBooksCount = BOOKS.filter((b) => (counts[b.id] || 0) > 0).length;
      const totalSelectedChapters = BOOKS.reduce((sum, b) => sum + b.chapters * (counts[b.id] || 0), 0);
      const visibleBooks = BOOKS.filter((b) => {
        if (d.booksFilter === '旧约') return b.testament === '旧约';
        if (d.booksFilter === '新约') return b.testament === '新约';
        if (d.booksFilter === 'selected') return (counts[b.id] || 0) > 0;
        return true;
      });
      return `
        <div class="form-group">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;margin-bottom:8px;">
            <label class="form-label" style="margin:0;">
              书卷范围与遍数（已选 ${selectedBooksCount} 卷 · 共 ${totalSelectedChapters.toLocaleString()} 章）
            </label>
            <div style="display:flex;gap:5px;flex-wrap:wrap;">
              <button type="button" class="btn btn-sm btn-soft" data-cp-preset="all1">全本 ×1</button>
              <button type="button" class="btn btn-sm btn-soft" data-cp-preset="mcheyneLike">旧约×1 新约×2 诗篇×2</button>
              <button type="button" class="btn btn-sm btn-outline" data-cp-preset="nt1">仅新约 ×1</button>
              <button type="button" class="btn btn-sm btn-outline" data-cp-preset="otNoPsaPro">旧约(不含诗箴)</button>
              <button type="button" class="btn btn-sm btn-outline" data-cp-preset="gospels3">四福音×3 罗马书×4</button>
              <button type="button" class="btn btn-sm btn-outline" data-cp-preset="clear">清空</button>
            </div>
          </div>
          <div class="scope-group-grid">
            ${CUSTOM_SCOPE_GROUPS.map((g) => {
              const st = getGroupCountBadge(g.filter, counts);
              return `
                <div class="scope-group-card ${st.maxV > 0 ? 'active' : ''}">
                  <div class="scope-group-info">
                    <strong>${escHtml(g.label)}</strong>
                    <span>${escHtml(g.sub)}</span>
                  </div>
                  <div class="count-stepper">
                    <button type="button" class="step-btn" data-cp-grp-step="${g.id}" data-delta="-1">−</button>
                    <span class="step-val ${st.maxV >= 2 ? 'multi' : ''}">${st.label}</span>
                    <button type="button" class="step-btn" data-cp-grp-step="${g.id}" data-delta="1">＋</button>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </div>
        <div class="form-group">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:8px;">
            <button type="button" class="btn btn-sm btn-outline" data-cp-toggle-books="1">
              ${d.booksExpanded ? '▾ 收起 66 卷单卷独立遍数列表' : '▸ 展开 66 卷列表，对任意单卷独立设 0～10 遍'}
            </button>
            ${
              d.booksExpanded
                ? `<div style="display:flex;gap:5px;flex-wrap:wrap;">
                    ${[
                      ['all', '全部66卷'],
                      ['旧约', '旧约39卷'],
                      ['新约', '新约27卷'],
                      ['selected', `已选(${selectedBooksCount})`]
                    ]
                      .map(
                        ([val, lbl]) =>
                          `<button type="button" class="prefs-chip ${d.booksFilter === val ? 'active' : ''}" data-cp-bfilter="${val}">${lbl}</button>`
                      )
                      .join('')}
                   </div>`
                : ''
            }
          </div>
          ${
            d.booksExpanded
              ? `<div class="book-stepper-grid">
                  ${visibleBooks
                    .map((b) => {
                      const c = counts[b.id] || 0;
                      return `
                        <div class="book-stepper-row ${c > 0 ? 'active' : ''} ${c >= 2 ? 'multi' : ''}">
                          <div class="bsr-meta">
                            <strong>${escHtml(b.name)}</strong>
                            <span>${b.chapters}${b.unit}</span>
                          </div>
                          <div class="count-stepper sm">
                            <button type="button" class="step-btn" data-cp-bk-step="${b.id}" data-delta="-1">−</button>
                            <span class="step-val">${c}遍</span>
                            <button type="button" class="step-btn" data-cp-bk-step="${b.id}" data-delta="1">＋</button>
                          </div>
                        </div>
                      `;
                    })
                    .join('')}
                 </div>`
              : ''
          }
        </div>
      `;
    }

    // 复用块 B：天数倒推 / 每日章数正推 + 每周读经日
    function renderPaceAndWeekdaysHtml(includeModeToggle = true, includeWeekdays = true) {
      return `
        ${
          includeModeToggle
            ? `<div class="form-group">
                <label class="form-label">规划方式</label>
                <div style="display:flex;gap:8px;margin-bottom:10px;flex-wrap:wrap;">
                  <button type="button" class="prefs-chip ${d.mode === 'byDays' ? 'active' : ''}" data-cp-mode="byDays">按目标总天数倒推</button>
                  <button type="button" class="prefs-chip ${d.mode === 'byDaily' ? 'active' : ''}" data-cp-mode="byDaily">按每日章数正推</button>
                </div>
                ${
                  d.mode === 'byDays'
                    ? `<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
                        <span>期望总天数：</span>
                        <input type="number" id="cpTargetDays" class="form-input" style="width:105px;" min="1" max="5000" value="${d.targetDays}">
                        <div style="display:flex;gap:5px;flex-wrap:wrap;">
                          ${[30, 90, 100, 180, 365]
                            .map((n) => `<button type="button" class="btn btn-sm btn-outline" data-cp-quickdays="${n}">${n}天</button>`)
                            .join('')}
                        </div>
                       </div>`
                    : `<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
                        <span>期望每天阅读：</span>
                        <input type="number" id="cpDailyCh" class="form-input" style="width:105px;" min="1" max="50" value="${d.dailyChapters}">
                        <span class="card-sub">章 / 读经日</span>
                        <div style="display:flex;gap:5px;flex-wrap:wrap;">
                          ${[1, 3, 5, 10]
                            .map((n) => `<button type="button" class="btn btn-sm btn-outline" data-cp-quickdaily="${n}">${n}章/天</button>`)
                            .join('')}
                        </div>
                       </div>`
                }
               </div>`
            : ''
        }

      `;
    }

    // 根据当前选中的读经方法构建专属面板
    let methodConfigHtml = '';

    if (method === 'sequential' || method === 'dualTrack') {
      methodConfigHtml = `
        ${renderBookMultiRoundsPickerHtml()}
        ${renderPaceAndWeekdaysHtml(true, true)}
      `;
    } else if (method === 'genreRotation') {
      const wg = { ...DEFAULT_WEEKDAY_GENRES, ...(d.weekdayGenres || {}) };
      methodConfigHtml = `
        <div class="form-group">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;margin-bottom:8px;">
            <label class="form-label" style="margin:0;">周一至周日体裁映射（每条体裁线各自保持整卷连续不打断）</label>
            <button type="button" class="btn btn-sm btn-soft" data-cp-genre-reset="1">恢复经典七日体裁模板</button>
          </div>
          <div class="genre-weekday-grid">
            ${WEEKDAY_NAMES.map((lbl, idx) => {
              const wd = idx + 1;
              const curG = wg[wd] || 'rest';
              const opts = GENRE_POOL.map(
                (g) => `<option value="${g.id}" ${g.id === curG ? 'selected' : ''}>${escHtml(g.label)}</option>`
              ).join('');
              return `
                <div class="genre-wd-row">
                  <strong class="genre-wd-tag">周${lbl}</strong>
                  <select class="form-select" data-cp-genre-wd="${wd}" style="padding:7px 10px;font-size:13px;">${opts}</select>
                </div>
              `;
            }).join('')}
          </div>
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px;margin-bottom:12px;">
          <div class="form-group" style="margin:0;">
            <label class="form-label" for="cpGenreChPerDay">每个读经日阅读章数</label>
            <input type="number" id="cpGenreChPerDay" class="form-input" min="1" max="20" value="${d.genreChaptersPerDay || 2}">
          </div>
          <div class="form-group" style="margin:0;">
            <label class="form-label" for="cpGenreTotalDays">计划持续总天数（自然日）</label>
            <input type="number" id="cpGenreTotalDays" class="form-input" min="7" max="3650" value="${d.genreTotalDays || 365}">
          </div>
        </div>
      `;
    } else if (method === 'hornerMultiTrack') {
      const tracks = Array.isArray(d.multiTracks) ? d.multiTracks : HORNER_PRESET_TEMPLATES.horner10.tracks;
      methodConfigHtml = `
        <div class="form-group">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;margin-bottom:8px;">
            <label class="form-label" style="margin:0;">多轨循环配置（当前 ${tracks.length} 条独立轨道，最大支持 10 轨）</label>
            <div style="display:flex;gap:5px;flex-wrap:wrap;">
              <button type="button" class="btn btn-sm btn-soft" data-cp-horner-tpl="horner10">导入霍纳十轨经典法</button>
              <button type="button" class="btn btn-sm btn-outline" data-cp-horner-tpl="compact4">精简四轨</button>
              <button type="button" class="btn btn-sm btn-outline" data-cp-horner-tpl="compact3">轻量三轨</button>
            </div>
          </div>
          <div class="multi-tracks-list">
            ${tracks
              .map((tr, tIdx) => {
                const totalCh = (tr.bookIds || []).reduce((s, id) => s + (BOOK_MAP[id]?.chapters || 0), 0);
                const firstBid = tr.bookIds?.[0] || 'MAT';
                const scopeOpts = TRACK_SCOPE_OPTIONS.map((opt) => {
                  const match = JSON.stringify(opt.bookIds) === JSON.stringify(tr.bookIds);
                  return `<option value="scope:${opt.id}" ${match ? 'selected' : ''}>[分类] ${escHtml(opt.label)}</option>`;
                }).join('');
                const singleBookOpts = BOOKS.map((b) => {
                  const isSingleMatch = tr.bookIds?.length === 1 && tr.bookIds[0] === b.id;
                  return `<option value="book:${b.id}" ${isSingleMatch ? 'selected' : ''}>[单卷] ${escHtml(b.name)} (${b.chapters}${b.unit})</option>`;
                }).join('');
                const hasPresetMatch =
                  TRACK_SCOPE_OPTIONS.some((opt) => JSON.stringify(opt.bookIds) === JSON.stringify(tr.bookIds)) ||
                  tr.bookIds?.length === 1;
                const customLabel = !hasPresetMatch
                  ? `<option value="keep" selected>${escHtml(tr.name || `轨道${tIdx + 1}`)} (${tr.bookIds?.length || 0}卷 · ${totalCh}章)</option>`
                  : '';

                return `
                  <div class="multi-track-row">
                    <span class="mt-badge">轨 ${tIdx + 1}</span>
                    <select class="form-select mt-scope-sel" data-cp-mt-scope="${tIdx}" style="flex:1;min-width:85px;padding:6px 8px;font-size:12.5px;">
                      ${customLabel}
                      ${scopeOpts}
                      ${singleBookOpts}
                    </select>
                    <div class="count-stepper sm">
                      <button type="button" class="step-btn" data-cp-mt-ch="${tIdx}" data-delta="-1">−</button>
                      <span class="step-val">${tr.chaptersPerDay || 1}章/天</span>
                      <button type="button" class="step-btn" data-cp-mt-ch="${tIdx}" data-delta="1">＋</button>
                    </div>
                    ${
                      tracks.length > 2
                        ? `<button type="button" class="btn btn-sm btn-danger" style="padding:4px 8px;" data-cp-mt-del="${tIdx}">✕</button>`
                        : ''
                    }
                  </div>
                `;
              })
              .join('')}
          </div>
          ${
            tracks.length < 10
              ? `<button type="button" class="btn btn-sm btn-outline" style="margin-top:8px;" data-cp-mt-add="1">＋ 新增一条轨道（${tracks.length}/10）</button>`
              : ''
          }
        </div>

        <div class="form-group">
          <label class="form-label">轨道结束方式</label>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
            <button type="button" class="prefs-chip ${d.hornerStopMode !== 'rounds' ? 'active' : ''}" data-cp-hstop="fixedDays">固定天数循环（短轨读完自动从头无缝循环）</button>
            <button type="button" class="prefs-chip ${d.hornerStopMode === 'rounds' ? 'active' : ''}" data-cp-hstop="rounds">全部轨道各读满指定遍数后结束</button>
          </div>
          ${
            d.hornerStopMode !== 'rounds'
              ? `<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
                  <span>循环持续读经日数：</span>
                  <input type="number" id="cpHornerDays" class="form-input" style="width:105px;" min="1" max="3650" value="${d.hornerDays || 365}">
                  <div style="display:flex;gap:5px;">
                    ${[90, 180, 365]
                      .map((n) => `<button type="button" class="btn btn-sm btn-outline" data-cp-hquickdays="${n}">${n}天</button>`)
                      .join('')}
                  </div>
                 </div>`
              : `<div style="display:flex;align-items:center;gap:10px;">
                  <span>各轨道目标读满遍数：</span>
                  <input type="number" id="cpHornerRounds" class="form-input" style="width:95px;" min="1" max="10" value="${d.hornerRounds || 1}">
                  <span class="card-sub">遍</span>
                 </div>`
          }
        </div>
        ${renderPaceAndWeekdaysHtml(false, true)}
      `;
    } else if (method === 'anchorDevotional') {
      methodConfigHtml = `
        <div class="anchor-addons-box">
          <div style="font-weight:700;font-size:14px;color:var(--primary);margin-bottom:8px;">⚓ 每日灵修伴读叠加（在主线经文之外每日自动附带）</div>
          <div class="anchor-addon-row">
            <label style="display:flex;align-items:center;gap:8px;font-weight:600;cursor:pointer;">
              <input type="checkbox" id="cpAddPsalmChk" ${d.addDailyPsalm !== false ? 'checked' : ''}>
              <span>＋ 每日诗篇（读完 150 篇自动从第 1 篇循环）</span>
            </label>
            ${
              d.addDailyPsalm !== false
                ? `<div class="count-stepper sm">
                    <button type="button" class="step-btn" data-cp-psalm-step="-1">−</button>
                    <span class="step-val">${d.dailyPsalmCount || 1}篇/天</span>
                    <button type="button" class="step-btn" data-cp-psalm-step="1">＋</button>
                   </div>`
                : ''
            }
          </div>
          <div class="anchor-addon-row" style="margin-top:8px;">
            <label style="display:flex;align-items:center;gap:8px;font-weight:600;cursor:pointer;">
              <input type="checkbox" id="cpAddProvChk" ${d.addDailyProverbs ? 'checked' : ''}>
              <span>＋ 每日箴言（共 31 章智慧格言）</span>
            </label>
            ${
              d.addDailyProverbs
                ? `<div style="display:flex;gap:5px;flex-wrap:wrap;">
                    <button type="button" class="prefs-chip ${d.proverbsMode !== 'sequential' ? 'active' : ''}" data-cp-prov-mode="byDate">按公历 1–31 号对应章</button>
                    <button type="button" class="prefs-chip ${d.proverbsMode === 'sequential' ? 'active' : ''}" data-cp-prov-mode="sequential">按顺序每天 1 章循环</button>
                   </div>`
                : ''
            }
          </div>
        </div>
        ${renderBookMultiRoundsPickerHtml()}
        ${renderPaceAndWeekdaysHtml(true, true)}
      `;
    } else if (method === 'immersion') {
      const immList = Array.isArray(d.immersionList) ? d.immersionList : [];
      const isByDays = d.immersionMode === 'byDays';
      methodConfigHtml = `
        <div class="form-group">
          <label class="form-label">浸泡计量方式（严格读透第 1 卷设定目标后才进入下一卷）</label>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
            <button type="button" class="prefs-chip ${!isByDays ? 'active' : ''}" data-cp-imm-mode="byRounds">按连续精读遍数（如每卷连续读 5～10 遍）</button>
            <button type="button" class="prefs-chip ${isByDays ? 'active' : ''}" data-cp-imm-mode="byDays">按连续浸泡天数（如连续 30 天只读罗马书）</button>
          </div>

          <div class="multi-tracks-list">
            ${immList
              .map((it, idx) => {
                const bk = BOOK_MAP[it.bookId] || BOOK_MAP.JHN;
                return `
                  <div class="multi-track-row">
                    <span class="mt-badge">#${idx + 1}</span>
                    <strong style="flex:1;font-size:13.5px;">《${escHtml(bk.name)}》 <small style="color:var(--muted);font-weight:400;">(${bk.chapters}${bk.unit})</small></strong>
                    <div class="count-stepper sm">
                      <button type="button" class="step-btn" data-cp-imm-step="${idx}" data-delta="-1">−</button>
                      <span class="step-val">${isByDays ? `${it.days || 30}天` : `${it.rounds || 5}遍`}</span>
                      <button type="button" class="step-btn" data-cp-imm-step="${idx}" data-delta="1">＋</button>
                    </div>
                    <button type="button" class="btn btn-sm btn-outline" style="padding:4px 7px;" data-cp-imm-move="${idx}" data-dir="-1" ${idx === 0 ? 'disabled' : ''}>↑</button>
                    <button type="button" class="btn btn-sm btn-outline" style="padding:4px 7px;" data-cp-imm-move="${idx}" data-dir="1" ${idx === immList.length - 1 ? 'disabled' : ''}>↓</button>
                    <button type="button" class="btn btn-sm btn-danger" style="padding:4px 8px;" data-cp-imm-del="${idx}">✕</button>
                  </div>
                `;
              })
              .join('')}
          </div>

          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:10px;">
            <select id="cpImmAddSelect" class="form-select" style="flex:1;min-width:160px;padding:7px 10px;font-size:13px;">
              ${BOOKS.map((b) => `<option value="${b.id}">${b.testament} · ${escHtml(b.name)}（共${b.chapters}${b.unit}）</option>`).join('')}
            </select>
            <button type="button" class="btn btn-sm btn-soft" data-cp-imm-add="1">＋ 加入浸泡书卷</button>
          </div>
          <div style="display:flex;gap:5px;flex-wrap:wrap;margin-top:8px;">
            <span class="card-sub" style="align-self:center;">热门精读推荐：</span>
            ${['JHN', 'ROM', 'EPH', 'PHP', 'HEB', '1JN', 'GEN']
              .map((id) => `<button type="button" class="prefs-chip" style="padding:3px 8px;font-size:12px;" data-cp-imm-quick="${id}">＋ ${BOOK_MAP[id].name}</button>`)
              .join('')}
          </div>
        </div>

        <div class="form-group" style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;">
          <div style="display:flex;align-items:center;gap:8px;">
            <span>长卷每日浸泡章数：</span>
            <input type="number" id="cpImmDailyCh" class="form-input" style="width:90px;" min="1" max="30" value="${d.immersionDailyChapters || 3}">
            <span class="card-sub">章/天</span>
          </div>
          <label style="display:flex;align-items:center;gap:6px;font-size:13px;cursor:pointer;">
            <input type="checkbox" id="cpImmWholeShortChk" ${d.wholeShortBookDaily !== false ? 'checked' : ''}>
            <span>短书信（≤6章，如以弗所/腓立比书）每日整卷通读 1 遍</span>
          </label>
        </div>
        ${renderPaceAndWeekdaysHtml(false, true)}
      `;
    } else if (method === 'timelineTheme') {
      const isTheme = d.timelineSubMode === 'theme';
      const queue = Array.isArray(d.themeBookQueue) ? d.themeBookQueue : [];
      methodConfigHtml = `
        <div class="form-group">
          <label class="form-label">串联模式选择</label>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
            <button type="button" class="prefs-chip ${!isTheme ? 'active' : ''}" data-cp-tl-sub="timeline">⏳ 圣经救赎历史时间线（全书66卷背景穿插）</button>
            <button type="button" class="prefs-chip ${isTheme ? 'active' : ''}" data-cp-tl-sub="theme">📚 作者 / 主题打包连读（支持自由调序）</button>
          </div>
          ${
            !isTheme
              ? `<div class="card-sub" style="padding:10px 12px;background:var(--card-subtle);border-radius:10px;">
                  已按救赎历史事件发生先后编排全书 1,189 章：将《约伯记》置于族长时期、大卫《诗篇》穿插于撒母耳记与历代志、大小先知书穿插于列王纪年代、保罗书信穿插于《使徒行传》宣教旅程中。
                 </div>`
              : `
                <div style="margin-bottom:10px;">
                  <div class="card-sub" style="margin-bottom:6px;">点击下方常用作者/主题包一键加入（或清空重配）：</div>
                  <div style="display:flex;gap:6px;flex-wrap:wrap;">
                    ${AUTHOR_THEME_BUNDLES.map(
                      (bd) =>
                        `<button type="button" class="btn btn-sm btn-soft" data-cp-bundle="${bd.id}" title="${escHtml(bd.sub)}">＋ ${escHtml(bd.label)}</button>`
                    ).join('')}
                    <button type="button" class="btn btn-sm btn-outline" data-cp-bundle="clear">清空队列</button>
                  </div>
                </div>
                <div class="multi-tracks-list" style="max-height:220px;overflow-y:auto;">
                  ${
                    queue.length
                      ? queue
                          .map((bid, idx) => {
                            const b = BOOK_MAP[bid];
                            return `
                            <div class="multi-track-row">
                              <span class="mt-badge">${idx + 1}</span>
                              <strong style="flex:1;font-size:13px;">${escHtml(b.name)} <small style="color:var(--muted);font-weight:400;">(${b.category} · ${b.chapters}${b.unit})</small></strong>
                              <button type="button" class="btn btn-sm btn-outline" style="padding:3px 7px;" data-cp-q-move="${idx}" data-dir="-1" ${idx === 0 ? 'disabled' : ''}>↑</button>
                              <button type="button" class="btn btn-sm btn-outline" style="padding:3px 7px;" data-cp-q-move="${idx}" data-dir="1" ${idx === queue.length - 1 ? 'disabled' : ''}>↓</button>
                              <button type="button" class="btn btn-sm btn-danger" style="padding:3px 8px;" data-cp-q-del="${idx}">✕</button>
                            </div>
                          `;
                          })
                          .join('')
                      : '<div class="empty-box" style="padding:14px;">请点击上方主题包或下方下拉框添加书卷</div>'
                  }
                </div>
                <div style="display:flex;gap:8px;margin-top:8px;">
                  <select id="cpThemeAddBookSel" class="form-select" style="flex:1;padding:7px 10px;font-size:13px;">
                    ${BOOKS.map((b) => `<option value="${b.id}">${b.testament} · ${escHtml(b.name)} (${b.chapters}${b.unit})</option>`).join('')}
                  </select>
                  <button type="button" class="btn btn-sm btn-outline" data-cp-q-add="1">＋ 添加单卷</button>
                </div>
              `
          }
        </div>
        ${renderPaceAndWeekdaysHtml(true, true)}
      `;
    }

    return `
      <div class="card" id="customPlanFormCard">
        <h3 class="card-title" style="margin-bottom:6px;">✨ 自定义读经计划生成器</h3>
        <p class="card-sub" style="margin:0 0 12px;">选择最契合你生命季节的读经方法，所有方法均支持全日程完整预览、年度折合换算与实行中途随时调速</p>

        <!-- 顶部：渐进式读经方法选择器（默认收起仅显当前方法，点击可展开全部 7 种） -->
        ${(() => {
          const curM = CUSTOM_METHODS_META.find((x) => x.id === method) || CUSTOM_METHODS_META[0];
          return `
            <div class="method-picker-collapsed">
              <div class="mpc-current-info">
                <span class="mpc-badge">${escHtml(curM.badge)}</span>
                <div>
                  <strong>${escHtml(curM.title)}</strong>
                  <div class="mpc-desc" style="margin-top:2px;">${escHtml(curM.desc)}</div>
                </div>
              </div>
              <button type="button" class="btn btn-sm btn-outline" data-act="reset-custom-method">
                ‹ 重选读经方法
              </button>
            </div>
          `;
        })()}
        ${
          appState.customMethodsExpanded
            ? `<div class="method-cards-grid" style="margin-top:10px;">
                ${CUSTOM_METHODS_META.map(
                  (m) => `
                  <button type="button" class="method-pick-card ${method === m.id ? 'active' : ''}" data-cp-method="${m.id}">
                    <div class="mpc-top">
                      <span class="mpc-badge">${escHtml(m.badge)}</span>
                      <strong>${escHtml(m.title)}</strong>
                    </div>
                    <div class="mpc-desc">${escHtml(m.desc)}</div>
                  </button>
                `
                ).join('')}
              </div>`
            : ''
        }

        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px;margin-top:14px;">
          <div class="form-group" style="margin-bottom:8px;">
            <label class="form-label" for="cpTitle">计划名称</label>
            <input type="text" id="cpTitle" class="form-input" maxlength="40" value="${escHtml(d.title)}">
          </div>
          <div class="form-group" style="margin-bottom:8px;">
            <label class="form-label" for="cpStart">开始日期（今天 / 过去 / 未来）</label>
            <input type="date" id="cpStart" class="form-input" value="${escHtml(d.startDate)}">
          </div>
        </div>

        ${methodConfigHtml}

        <!-- 底部统一：实时年度换算与完整 1～N 天虚拟滚动日程预览 -->
        <div class="card custom-preview-shell" id="customPlanPreviewMount"></div>

        <button type="button" class="btn btn-primary btn-block" id="btnCreateCustomPlan" style="padding:12px;">
          ✓ 生成并加入「我的计划」
        </button>
      </div>
    `;
  }

  function bindCustomPlanFormEvents(stage) {
    const card = stage.querySelector('#customPlanFormCard');
    if (!card) return;
    const d = appState.customDraft;
    if (!d.bookCounts) d.bookCounts = normalizeBookCounts(d);

    const previewMount = card.querySelector('#customPlanPreviewMount');
    function mountLiveCustomPreview() {
      if (!previewMount || !d.customMethod) return;
      if (!previewMount) return;
      try {
        const prev = generateCustomSchedule(d, appState.weightMap);
        mountFullScheduleViewer(previewMount, {
          schedule: prev.schedule,
          isStartedPlan: false,
          showAllDays: true,
          scopeSummary: prev.scopeSummary,
          viewportHeight: 320
        });
      } catch (e) {
        previewMount.innerHTML = `<div class="empty-box" style="color:var(--danger);padding:20px;">${escHtml(e.message)}</div>`;
      }
    }
    let customPrevTimer = null;
    function scheduleLiveCustomPreview() {
      clearTimeout(customPrevTimer);
      customPrevTimer = setTimeout(() => mountLiveCustomPreview(), 120);
    }
    mountLiveCustomPreview();

    const titleInp = card.querySelector('#cpTitle');
    const startInp = card.querySelector('#cpStart');
    const daysInp = card.querySelector('#cpTargetDays');
    const dailyInp = card.querySelector('#cpDailyCh');
    const genreChInp = card.querySelector('#cpGenreChPerDay');
    const genreDaysInp = card.querySelector('#cpGenreTotalDays');
    const hornerDaysInp = card.querySelector('#cpHornerDays');
    const hornerRoundsInp = card.querySelector('#cpHornerRounds');
    const immDailyInp = card.querySelector('#cpImmDailyCh');
    const immWholeChk = card.querySelector('#cpImmWholeShortChk');
    const addPsalmChk = card.querySelector('#cpAddPsalmChk');
    const addProvChk = card.querySelector('#cpAddProvChk');

    if (titleInp) titleInp.oninput = () => { d.title = titleInp.value; };
    if (startInp) startInp.onchange = () => { d.startDate = startInp.value || todayKey(); mountLiveCustomPreview(); };
    if (daysInp) {
      daysInp.oninput = () => {
        const v = Number(daysInp.value);
        if (Number.isFinite(v) && v >= 1) { d.targetDays = Math.min(5000, Math.round(v)); scheduleLiveCustomPreview(); }
      };
    }
    if (dailyInp) {
      dailyInp.oninput = () => {
        const v = Number(dailyInp.value);
        if (Number.isFinite(v) && v >= 1) { d.dailyChapters = Math.min(50, Math.round(v)); scheduleLiveCustomPreview(); }
      };
    }
    if (genreChInp) {
      genreChInp.oninput = () => {
        const v = Number(genreChInp.value);
        if (Number.isFinite(v) && v >= 1) { d.genreChaptersPerDay = Math.min(20, Math.round(v)); scheduleLiveCustomPreview(); }
      };
    }
    if (genreDaysInp) {
      genreDaysInp.oninput = () => {
        const v = Number(genreDaysInp.value);
        if (Number.isFinite(v) && v >= 7) { d.genreTotalDays = Math.min(3650, Math.round(v)); scheduleLiveCustomPreview(); }
      };
    }
    if (hornerDaysInp) {
      hornerDaysInp.oninput = () => {
        const v = Number(hornerDaysInp.value);
        if (Number.isFinite(v) && v >= 1) { d.hornerDays = Math.min(3650, Math.round(v)); scheduleLiveCustomPreview(); }
      };
    }
    if (hornerRoundsInp) {
      hornerRoundsInp.oninput = () => {
        const v = Number(hornerRoundsInp.value);
        if (Number.isFinite(v) && v >= 1) { d.hornerRounds = Math.min(10, Math.round(v)); scheduleLiveCustomPreview(); }
      };
    }
    if (immDailyInp) {
      immDailyInp.oninput = () => {
        const v = Number(immDailyInp.value);
        if (Number.isFinite(v) && v >= 1) { d.immersionDailyChapters = Math.min(30, Math.round(v)); scheduleLiveCustomPreview(); }
      };
    }
    if (immWholeChk) {
      immWholeChk.onchange = () => { d.wholeShortBookDaily = immWholeChk.checked; mountLiveCustomPreview(); };
    }
    if (addPsalmChk) {
      addPsalmChk.onchange = () => { d.addDailyPsalm = addPsalmChk.checked; renderActiveView(); };
    }
    if (addProvChk) {
      addProvChk.onchange = () => { d.addDailyProverbs = addProvChk.checked; renderActiveView(); };
    }

    card.onchange = (ev) => {
      const genreSel = ev.target.closest('[data-cp-genre-wd]');
      if (genreSel) {
        const wd = Number(genreSel.dataset.cpGenreWd);
        d.weekdayGenres = { ...DEFAULT_WEEKDAY_GENRES, ...(d.weekdayGenres || {}), [wd]: genreSel.value };
        mountLiveCustomPreview();
        return;
      }

      const mtScopeSel = ev.target.closest('[data-cp-mt-scope]');
      if (mtScopeSel) {
        const tIdx = Number(mtScopeSel.dataset.cpMtScope);
        const val = mtScopeSel.value;
        if (val.startsWith('scope:')) {
          const opt = TRACK_SCOPE_OPTIONS.find((o) => o.id === val.slice(6));
          if (opt && d.multiTracks[tIdx]) {
            d.multiTracks[tIdx].name = opt.label.split(' ')[0];
            d.multiTracks[tIdx].bookIds = [...opt.bookIds];
          }
        } else if (val.startsWith('book:')) {
          const bid = val.slice(5);
          if (BOOK_MAP[bid] && d.multiTracks[tIdx]) {
            d.multiTracks[tIdx].name = BOOK_MAP[bid].name;
            d.multiTracks[tIdx].bookIds = [bid];
          }
        }
        renderActiveView();
      }
    };

    card.onclick = (ev) => {
      const methodBtn = ev.target.closest('[data-cp-method]');
      if (methodBtn) {
        const nextM = methodBtn.dataset.cpMethod;
        d.customMethod = nextM;
        appState.customMethodsExpanded = false;
        if (nextM === 'sequential') d.orderMode = 'canonical';
        if (nextM === 'dualTrack') d.orderMode = 'alternating';
        const meta = CUSTOM_METHODS_META.find((m) => m.id === nextM);
        if (meta && (!d.title || d.title.startsWith('我的') || CUSTOM_METHODS_META.some((m) => d.title.includes(m.title)))) {
          d.title = `我的${meta.title}`;
        }
        renderActiveView();
        return;
      }

      const presetBtn = ev.target.closest('[data-cp-preset]');
      if (presetBtn) {
        const key = presetBtn.dataset.cpPreset;
        const next = Object.fromEntries(BOOKS.map((b) => [b.id, 0]));
        if (key === 'all1') {
          BOOKS.forEach((b) => { next[b.id] = 1; });
        } else if (key === 'mcheyneLike') {
          BOOKS.forEach((b) => { next[b.id] = b.testament === '旧约' ? 1 : 2; });
          next.PSA = 2;
        } else if (key === 'nt1') {
          BOOKS.slice(39).forEach((b) => { next[b.id] = 1; });
        } else if (key === 'otNoPsaPro') {
          BOOKS.slice(0, 39).forEach((b) => { if (b.id !== 'PSA' && b.id !== 'PRO') next[b.id] = 1; });
        } else if (key === 'gospels3') {
          ['MAT', 'MRK', 'LUK', 'JHN'].forEach((id) => { next[id] = 3; });
          next.ROM = 4;
        }
        d.bookCounts = next;
        renderActiveView();
        return;
      }

      if (ev.target.closest('[data-cp-genre-reset]')) {
        d.weekdayGenres = { ...DEFAULT_WEEKDAY_GENRES };
        renderActiveView();
        return;
      }

      const hornerTplBtn = ev.target.closest('[data-cp-horner-tpl]');
      if (hornerTplBtn) {
        const tpl = HORNER_PRESET_TEMPLATES[hornerTplBtn.dataset.cpHornerTpl];
        if (tpl) {
          d.multiTracks = JSON.parse(JSON.stringify(tpl.tracks));
          renderActiveView();
        }
        return;
      }

      const mtChBtn = ev.target.closest('[data-cp-mt-ch]');
      if (mtChBtn) {
        const idx = Number(mtChBtn.dataset.cpMtCh);
        const delta = Number(mtChBtn.dataset.delta);
        if (d.multiTracks[idx]) {
          d.multiTracks[idx].chaptersPerDay = Math.max(1, Math.min(15, (d.multiTracks[idx].chaptersPerDay || 1) + delta));
          renderActiveView();
        }
        return;
      }

      const mtDelBtn = ev.target.closest('[data-cp-mt-del]');
      if (mtDelBtn) {
        const idx = Number(mtDelBtn.dataset.cpMtDel);
        if (d.multiTracks.length > 2) {
          d.multiTracks.splice(idx, 1);
          renderActiveView();
        }
        return;
      }

      if (ev.target.closest('[data-cp-mt-add]')) {
        if (d.multiTracks.length < 10) {
          d.multiTracks.push({ name: '诗篇', bookIds: ['PSA'], chaptersPerDay: 1 });
          renderActiveView();
        }
        return;
      }

      const hStopBtn = ev.target.closest('[data-cp-hstop]');
      if (hStopBtn) {
        d.hornerStopMode = hStopBtn.dataset.cpHstop;
        renderActiveView();
        return;
      }

      const hQuickDaysBtn = ev.target.closest('[data-cp-hquickdays]');
      if (hQuickDaysBtn) {
        d.hornerDays = Number(hQuickDaysBtn.dataset.cpHquickdays);
        renderActiveView();
        return;
      }

      const psalmStepBtn = ev.target.closest('[data-cp-psalm-step]');
      if (psalmStepBtn) {
        const delta = Number(psalmStepBtn.dataset.cpPsalmStep);
        d.dailyPsalmCount = Math.max(1, Math.min(10, (d.dailyPsalmCount || 1) + delta));
        renderActiveView();
        return;
      }

      const provModeBtn = ev.target.closest('[data-cp-prov-mode]');
      if (provModeBtn) {
        d.proverbsMode = provModeBtn.dataset.cpProvMode;
        renderActiveView();
        return;
      }

      const immModeBtn = ev.target.closest('[data-cp-imm-mode]');
      if (immModeBtn) {
        d.immersionMode = immModeBtn.dataset.cpImmMode;
        renderActiveView();
        return;
      }

      const immStepBtn = ev.target.closest('[data-cp-imm-step]');
      if (immStepBtn) {
        const idx = Number(immStepBtn.dataset.cpImmStep);
        const delta = Number(immStepBtn.dataset.delta);
        const item = d.immersionList[idx];
        if (item) {
          if (d.immersionMode === 'byDays') {
            item.days = Math.max(1, Math.min(365, (item.days || 30) + delta * 5));
          } else {
            item.rounds = Math.max(1, Math.min(30, (item.rounds || 5) + delta));
          }
          renderActiveView();
        }
        return;
      }

      const immMoveBtn = ev.target.closest('[data-cp-imm-move]');
      if (immMoveBtn) {
        const idx = Number(immMoveBtn.dataset.cpImmMove);
        const dir = Number(immMoveBtn.dataset.dir);
        const target = idx + dir;
        if (target >= 0 && target < d.immersionList.length) {
          const tmp = d.immersionList[idx];
          d.immersionList[idx] = d.immersionList[target];
          d.immersionList[target] = tmp;
          renderActiveView();
        }
        return;
      }

      const immDelBtn = ev.target.closest('[data-cp-imm-del]');
      if (immDelBtn) {
        d.immersionList.splice(Number(immDelBtn.dataset.cpImmDel), 1);
        renderActiveView();
        return;
      }

      if (ev.target.closest('[data-cp-imm-add]')) {
        const sel = card.querySelector('#cpImmAddSelect');
        const bid = sel?.value || 'JHN';
        d.immersionList.push({ bookId: bid, rounds: 5, days: 21 });
        renderActiveView();
        return;
      }

      const immQuickBtn = ev.target.closest('[data-cp-imm-quick]');
      if (immQuickBtn) {
        const bid = immQuickBtn.dataset.cpImmQuick;
        if (!d.immersionList.some((x) => x.bookId === bid)) {
          d.immersionList.push({ bookId: bid, rounds: 5, days: 21 });
          renderActiveView();
        }
        return;
      }

      const tlSubBtn = ev.target.closest('[data-cp-tl-sub]');
      if (tlSubBtn) {
        d.timelineSubMode = tlSubBtn.dataset.cpTlSub;
        renderActiveView();
        return;
      }

      const bundleBtn = ev.target.closest('[data-cp-bundle]');
      if (bundleBtn) {
        const bid = bundleBtn.dataset.cpBundle;
        if (bid === 'clear') {
          d.themeBookQueue = [];
        } else {
          const bObj = AUTHOR_THEME_BUNDLES.find((x) => x.id === bid);
          if (bObj) {
            const existing = new Set(d.themeBookQueue);
            for (const id of bObj.bookIds) {
              if (!existing.has(id)) {
                d.themeBookQueue.push(id);
                existing.add(id);
              }
            }
          }
        }
        renderActiveView();
        return;
      }

      const qMoveBtn = ev.target.closest('[data-cp-q-move]');
      if (qMoveBtn) {
        const idx = Number(qMoveBtn.dataset.cpQMove);
        const dir = Number(qMoveBtn.dataset.dir);
        const target = idx + dir;
        if (target >= 0 && target < d.themeBookQueue.length) {
          const tmp = d.themeBookQueue[idx];
          d.themeBookQueue[idx] = d.themeBookQueue[target];
          d.themeBookQueue[target] = tmp;
          renderActiveView();
        }
        return;
      }

      const qDelBtn = ev.target.closest('[data-cp-q-del]');
      if (qDelBtn) {
        d.themeBookQueue.splice(Number(qDelBtn.dataset.cpQDel), 1);
        renderActiveView();
        return;
      }

      if (ev.target.closest('[data-cp-q-add]')) {
        const sel = card.querySelector('#cpThemeAddBookSel');
        const bid = sel?.value;
        if (bid && !d.themeBookQueue.includes(bid)) {
          d.themeBookQueue.push(bid);
          renderActiveView();
        }
        return;
      }

      const grpStepBtn = ev.target.closest('[data-cp-grp-step]');
      if (grpStepBtn) {
        const g = CUSTOM_SCOPE_GROUPS.find((x) => x.id === grpStepBtn.dataset.cpGrpStep);
        const delta = Number(grpStepBtn.dataset.delta);
        if (g) {
          const targetBooks = BOOKS.filter(g.filter);
          const vals = targetBooks.map((b) => d.bookCounts[b.id] || 0);
          const base = delta > 0 ? Math.min(...vals) : Math.max(...vals);
          const nextVal = Math.max(0, Math.min(10, base + delta));
          targetBooks.forEach((b) => { d.bookCounts[b.id] = nextVal; });
          renderActiveView();
        }
        return;
      }

      const bkStepBtn = ev.target.closest('[data-cp-bk-step]');
      if (bkStepBtn) {
        const bid = bkStepBtn.dataset.cpBkStep;
        const delta = Number(bkStepBtn.dataset.delta);
        const cur = d.bookCounts[bid] || 0;
        d.bookCounts[bid] = Math.max(0, Math.min(10, cur + delta));
        renderActiveView();
        return;
      }

      if (ev.target.closest('[data-cp-toggle-books]')) {
        d.booksExpanded = !d.booksExpanded;
        renderActiveView();
        return;
      }

      const bfBtn = ev.target.closest('[data-cp-bfilter]');
      if (bfBtn) {
        d.booksFilter = bfBtn.dataset.cpBfilter;
        renderActiveView();
        return;
      }

      const modeBtn = ev.target.closest('[data-cp-mode]');
      if (modeBtn) {
        d.mode = modeBtn.dataset.cpMode;
        renderActiveView();
        return;
      }

      const qdBtn = ev.target.closest('[data-cp-quickdays]');
      if (qdBtn) {
        d.targetDays = Number(qdBtn.dataset.cpQuickdays);
        renderActiveView();
        return;
      }

      const qDailyBtn = ev.target.closest('[data-cp-quickdaily]');
      if (qDailyBtn) {
        d.dailyChapters = Number(qDailyBtn.dataset.cpQuickdaily);
        renderActiveView();
        return;
      }

      const wdPresetBtn = ev.target.closest('[data-cp-wdpreset]');
      if (wdPresetBtn) {
        d.weekdays = wdPresetBtn.dataset.cpWdpreset.split(',').map(Number);
        renderActiveView();
        return;
      }

      const wdBtn = ev.target.closest('[data-cp-wd]');
      if (wdBtn) {
        const wd = Number(wdBtn.dataset.cpWd);
        if (d.weekdays.includes(wd)) {
          if (d.weekdays.length > 1) d.weekdays = d.weekdays.filter((x) => x !== wd);
        } else {
          d.weekdays = [...d.weekdays, wd].sort();
        }
        renderActiveView();
        return;
      }

      if (ev.target.closest('#btnCreateCustomPlan')) {
        try {
          const plan = createCustomPlanInstance(d, appState.weightMap);
          updateV2(
            (v2) => ({
              ...v2,
              plans: [plan, ...v2.plans],
              activePlanId: plan.id
            }),
            { silent: true }
          );
          appState.planSubTab = 'my';
          const td = todayKey();
          appState.planSelectedDate = td;
          appState.planCalMonth = td.slice(0, 7);
          appState.planSelectedDates[plan.id] = td;
          appState.planCalMonths[plan.id] = td.slice(0, 7);
          renderActiveView();
          showToast(`已创建并开启《${plan.title}》`);
        } catch (err) {
          showToast(err.message || '请检查计划配置');
        }
      }
    };
  }

  /** 渲染「同行共读」（顶部统一展示 4 种导入方式 + 共享二维码与记录分享） */
  function renderTogetherAndReminderHtml() {
    const plans = appState.v2.plans;
    const defaultShareId = (plans.find((p) => p.id === appState.v2.activePlanId) || plans[0])?.id || '';
    return `
      <div class="card">
        <h3 class="card-title" style="margin-bottom:6px;">📥 导入读经计划</h3>
        <p class="card-sub" style="margin:0 0 12px;">
          支持全屏扫一扫（内置相册选图）、导入 Excel 表格或粘贴同行分享码，纯本地离线一键生成完整读经计划：
        </p>
        <input type="file" id="planQrAlbumFileInput" accept="image/*" style="display:none;">
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
          <button type="button" class="btn btn-primary" data-act="scan-plan-qr-camera" id="btnScanPlanQrCamera">
            📷 扫一扫二维码
          </button>
          <button type="button" class="btn btn-soft" data-act="open-excel-import-modal">
            📊 导入 Excel 表格
          </button>
        </div>
        <div id="qrImportStatusBox" style="display:none;margin-top:10px;padding:10px 12px;border-radius:10px;font-size:13px;"></div>
        <div class="together-paste-divider">
          <div class="card-sub" style="margin:0 0 8px;font-weight:600;color:var(--ink);">🔑 粘贴同行分享码导入</div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <input type="text" id="joinShareCodeInput" class="form-input" style="flex:1;min-width:200px;"
                   placeholder="粘贴同行分享码">
            <button type="button" class="btn btn-soft" data-act="parse-join-code">解析并加入计划</button>
          </div>
        </div>
      </div>

      ${
        plans.length
          ? `<div class="card">
              <h3 class="card-title" style="margin-bottom:6px;">📤 生成读经计划共享二维码</h3>
              <p class="card-sub" style="margin:0 0 12px;">生成高清二维码分享卡片保存至相册，发到微信群或好友即可扫码同步完全一致的每日日程：</p>
              ${
                plans.length > 1
                  ? `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;">
                      <select id="qrSharePlanSelect" class="form-input" style="flex:1;min-width:200px;">
                        ${plans
                          .map(
                            (p) => `<option value="${escHtml(p.id)}" ${p.id === defaultShareId ? 'selected' : ''}>${escHtml(p.title)}（${p.startDate} · ${p.schedule.length}天）</option>`
                          )
                          .join('')}
                      </select>
                      <button type="button" class="btn btn-primary" data-act="share-selected-plan-qr">📷 生成共享二维码</button>
                    </div>`
                  : ''
              }
              <div style="display:flex;flex-direction:column;gap:8px;">
                ${plans
                  .map(
                    (p) => `
                  <div style="padding:10px 12px;border-radius:11px;background:var(--card-subtle);display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
                    <div>
                      <strong>${escHtml(p.title)}</strong>
                      <div class="card-sub">开始日期：${p.startDate} · 共 ${p.schedule.length} 个读经日</div>
                    </div>
                    <div style="display:flex;gap:6px;flex-wrap:wrap;">
                      <button type="button" class="btn btn-sm btn-primary" data-act="share-plan-qr" data-plan-id="${p.id}">📷 生成共享二维码</button>
                      <button type="button" class="btn btn-sm btn-outline" data-act="share-plan-code" data-plan-id="${p.id}">文字口令</button>
                    </div>
                  </div>`
                  )
                  .join('')}
              </div>
             </div>`
          : `<div class="card">
              <h3 class="card-title" style="margin-bottom:6px;">📤 生成读经计划共享二维码</h3>
              <p class="card-sub" style="margin:0;">你还没有进行中的读经计划。先在「经典计划库」或「自定义计划」开启一份计划，即可生成共享二维码邀请弟兄姊妹同行共读。</p>
            </div>`
      }

      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;">
          <div style="flex:1;min-width:200px;">
            <h3 class="card-title" style="margin-bottom:6px;">📅 分享我的读经记录（按日期范围）</h3>
            <p class="card-sub" style="margin:0;">
              自由选择任意起止日期，将自己的每日读经章节打包生成共享二维码或口令；接收方导入后可直接作为完整读经计划使用（自动跳过私人默想心得）。
            </p>
          </div>
          <button type="button" class="btn btn-primary" data-act="open-share-records-modal">📤 分享我的读经记录</button>
        </div>
      </div>
    `;
  }

  /** 打开全屏沉浸式「扫一扫」界面（铺满整个视口 + 内置「从相册选择二维码」+ 自动释放相机） */
  function openCameraQrScannerModal() {
    const existing = document.getElementById('qrFullscreenOverlay');
    if (existing) existing.remove();

    let mediaStream = null;
    let scanTimer = null;
    let stopped = false;
    let lastInvalidNoticeAt = 0;
    const workCanvas = document.createElement('canvas');
    const prevBodyOverflow = document.body.style.overflow;

    const stopCamera = () => {
      stopped = true;
      if (scanTimer) {
        clearInterval(scanTimer);
        scanTimer = null;
      }
      if (mediaStream) {
        try {
          mediaStream.getTracks().forEach((t) => t.stop());
        } catch {
          // ignore
        }
        mediaStream = null;
      }
    };

    const overlay = document.createElement('div');
    overlay.id = 'qrFullscreenOverlay';
    overlay.className = 'qr-fullscreen-overlay';
    overlay.innerHTML = `
      <video id="qrCameraVideo" class="qr-fullscreen-video" autoplay playsinline muted></video>
      <div class="qr-fullscreen-hud">
        <div class="qr-fs-topbar">
          <button type="button" class="qr-fs-close-btn" id="btnCloseFullscreenQr" aria-label="关闭扫一扫">‹ 返回</button>
          <span class="qr-fs-title">扫一扫</span>
          <span style="width:64px;"></span>
        </div>
        <div class="qr-fs-center">
          <div class="qr-fs-frame">
            <span class="qr-corner tl"></span>
            <span class="qr-corner tr"></span>
            <span class="qr-corner bl"></span>
            <span class="qr-corner br"></span>
            <div class="qr-scan-line"></div>
          </div>
          <div id="qrCameraStatusText" class="qr-fs-status">⏳ 正在启动摄像头，请允许相机权限…</div>
        </div>
        <div class="qr-fs-bottom">
          <input type="file" id="qrFullscreenAlbumInput" accept="image/*" style="display:none;">
          <button type="button" class="qr-fs-album-btn" id="btnFullscreenQrAlbum">🖼️ 从相册选择二维码</button>
        </div>
      </div>
    `;

    const onKeyDown = (ev) => {
      if (ev.key === 'Escape') closeScanner();
    };

    const closeScanner = () => {
      stopCamera();
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = prevBodyOverflow;
      if (overlay.parentNode) { overlay.remove(); ScrollLockManager.unlock(); }
    };

    document.body.style.overflow = 'hidden';
    document.body.appendChild(overlay);
    ScrollLockManager.lock();
    ScrollLockManager.bindTouchGuard(overlay, '');
    document.addEventListener('keydown', onKeyDown);

    const videoEl = overlay.querySelector('#qrCameraVideo');
    const statusEl = overlay.querySelector('#qrCameraStatusText');
    const closeBtn = overlay.querySelector('#btnCloseFullscreenQr');
    const albumBtn = overlay.querySelector('#btnFullscreenQrAlbum');
    const albumInput = overlay.querySelector('#qrFullscreenAlbumInput');

    if (closeBtn) closeBtn.onclick = closeScanner;

    if (albumBtn && albumInput) {
      albumBtn.onclick = () => {
        albumInput.value = '';
        albumInput.click();
      };
      albumInput.onchange = async () => {
        const file = albumInput.files?.[0];
        if (!file) return;
        closeScanner();
        await handleAlbumQrFileSelected(file);
      };
    }

    const setStatus = (msg, isError = false) => {
      if (!statusEl) return;
      statusEl.textContent = msg;
      statusEl.classList.toggle('is-error', isError);
    };

    (async () => {
      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        setStatus('当前环境不支持直接调用摄像头，可点击下方「从相册选择二维码」导入', true);
        return;
      }

      try {
        try {
          mediaStream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
            audio: false
          });
        } catch {
          mediaStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        }

        if (stopped) {
          stopCamera();
          return;
        }

        videoEl.srcObject = mediaStream;
        await videoEl.play().catch(() => {});
        setStatus('将读经计划二维码放入框内，即可自动扫描');

        scanTimer = setInterval(() => {
          if (stopped || !videoEl || videoEl.readyState < 2) return;
          try {
            const rawText = scanQrFromVideoFrame(videoEl, workCanvas);
            if (!rawText) return;
            const trimmed = String(rawText).trim();
            if (!/TXDJ[12]:[A-Za-z0-9+$_-]+/.test(trimmed) && !/TXP1_[A-Za-z0-9_-]+/.test(trimmed)) {
              const now = Date.now();
              if (now - lastInvalidNoticeAt > 2000) {
                lastInvalidNoticeAt = now;
                setStatus('该二维码不是有效的读经计划码，请对准同行读经计划码重试', true);
              }
              return;
            }
            decodePlanShareCode(trimmed, appState.weightMap);
            closeScanner();
            openJoinCodeConfirmModal(trimmed, { source: 'scan' });
          } catch (err) {
            const now = Date.now();
            if (now - lastInvalidNoticeAt > 2000) {
              lastInvalidNoticeAt = now;
              setStatus(err?.message || '二维码识别失败，请调整距离重试', true);
            }
          }
        }, 180);
      } catch (err) {
        const msg =
          err && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError')
            ? '未获得相机权限，可前往系统设置开启，或点下方「从相册选择二维码」导入'
            : '未能打开摄像头，可点击下方「从相册选择二维码」导入';
        setStatus(msg, true);
      }
    })();
  }

  /** 处理相册选中的二维码图片文件 */
  async function handleAlbumQrFileSelected(file) {
    if (!file) return;
    const statusBox = document.getElementById('qrImportStatusBox');
    const setStatus = (msg, kind = 'info') => {
      if (!statusBox) return;
      statusBox.style.display = 'block';
      if (kind === 'error') {
        statusBox.style.background = 'rgba(196, 69, 54, 0.1)';
        statusBox.style.color = '#9f2f24';
        statusBox.style.border = '1px solid rgba(196, 69, 54, 0.25)';
      } else {
        statusBox.style.background = 'var(--primary-soft)';
        statusBox.style.color = 'var(--primary)';
        statusBox.style.border = '1px solid var(--border)';
      }
      statusBox.textContent = msg;
    };

    setStatus('⏳ 正在识别二维码...', 'info');
    try {
      const res = await decodePlanQrFromFile(file);
      if (!res.ok) {
        const errMsg = res.message || '未在图片中检测到二维码，请确认图片清晰完整';
        setStatus('❌ ' + errMsg, 'error');
        showToast(errMsg);
        return;
      }
      // 校验是否为有效的读经计划码
      const rawData = String(res.data || '').trim();
      if (!/TXDJ[12]:[A-Za-z0-9+$_-]+/.test(rawData) && !/TXP1_[A-Za-z0-9_-]+/.test(rawData)) {
        const msg = '该二维码不是有效的读经计划码';
        setStatus('❌ ' + msg, 'error');
        showToast(msg);
        return;
      }
      // 预解析确认数据完好
      decodePlanShareCode(rawData, appState.weightMap);
      if (statusBox) statusBox.style.display = 'none';
      openJoinCodeConfirmModal(rawData, { source: 'qr' });
    } catch (err) {
      const msg = err && err.message ? err.message : '识别失败，请确认图片清晰完整';
      setStatus('❌ ' + msg, 'error');
      showToast(msg);
    }
  }

  /** 打开「生成共享二维码」高清海报弹窗 */
  async function openSharePlanQrModal(planId) {
    const plans = appState.v2.plans;
    if (!plans.length) {
      showToast('请先开启至少一个读经计划');
      return;
    }
    let currentPlan = plans.find((p) => p.id === planId) || plans[0];
    let currentPoster = null;

    openModal({
      title: '读经计划共享二维码',
      bodyHtml: `
        ${
          plans.length > 1
            ? `<div class="form-group" style="margin-bottom:10px;">
                <label class="form-label" for="modalQrPlanPicker">切换要共享的计划</label>
                <select id="modalQrPlanPicker" class="form-input">
                  ${plans
                    .map(
                      (p) => `<option value="${escHtml(p.id)}" ${p.id === currentPlan.id ? 'selected' : ''}>${escHtml(p.title)}（${p.startDate}）</option>`
                    )
                    .join('')}
                </select>
              </div>`
            : ''
        }
        <div id="qrPosterStage" style="text-align:center;min-height:260px;display:flex;flex-direction:column;align-items:center;justify-content:center;">
          <div class="card-sub">正在生成高清共享二维码卡片…</div>
        </div>
        <div style="text-align:center;margin-top:8px;font-size:12px;color:var(--ink-muted);">
          点击下方按钮保存到相册，或长按上方图片直接保存发送给微信好友 / 小组群
        </div>
      `,
      footHtml: `
        <button type="button" class="btn btn-outline" data-modal-close>关闭</button>
        <button type="button" class="btn btn-soft" id="btnShareQrPoster" disabled>转发好友</button>
        <button type="button" class="btn btn-primary" id="btnSaveQrPosterAlbum" disabled>保存二维码图片到相册</button>
      `,
      onMount(panel) {
        const stageEl = panel.querySelector('#qrPosterStage');
        const saveBtn = panel.querySelector('#btnSaveQrPosterAlbum');
        const shareBtn = panel.querySelector('#btnShareQrPoster');
        const pickerEl = panel.querySelector('#modalQrPlanPicker');

        const renderForPlan = async (plan) => {
          currentPlan = plan;
          currentPoster = null;
          if (saveBtn) saveBtn.disabled = true;
          if (shareBtn) shareBtn.disabled = true;
          if (stageEl) {
            stageEl.innerHTML = '<div class="card-sub">正在生成高清共享二维码卡片…</div>';
          }
          try {
            const qrPayload = encodePlanQrCode(plan);
            const summary = getPlanShareSummary(plan);
            const poster = await renderPlanQrPoster(summary, qrPayload);
            currentPoster = poster;
            if (stageEl) {
              stageEl.innerHTML = `
                <img src="${poster.dataUrl}"
                     alt="${escHtml(plan.title)} 共享二维码"
                     style="width:100%;max-width:340px;height:auto;border-radius:16px;box-shadow:0 8px 24px rgba(46,42,39,0.12);border:1px solid var(--border);display:block;margin:0 auto;-webkit-touch-callout:default;">
              `;
            }
            if (saveBtn) saveBtn.disabled = false;
            if (shareBtn) shareBtn.disabled = false;
          } catch (err) {
            if (stageEl) {
              stageEl.innerHTML = `<div style="color:#9f2f24;font-size:13px;">二维码生成失败：${escHtml(err?.message || '未知错误')}</div>`;
            }
          }
        };

        if (pickerEl) {
          pickerEl.onchange = () => {
            const nextPlan = plans.find((p) => p.id === pickerEl.value);
            if (nextPlan) renderForPlan(nextPlan);
          };
        }

        if (saveBtn) {
          saveBtn.onclick = async () => {
            if (!currentPoster) return;
            const safeTitle = String(currentPlan.title || '读经计划').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 24);
            const fileName = `同行读经_计划码_${safeTitle}_${currentPlan.startDate}.png`;
            const mode = await saveQrPosterToAlbum(currentPoster.blob, currentPoster.dataUrl, fileName);
            if (mode === 'gallery') {
              showToast('已保存高清二维码卡片至系统相册（Pictures/同行读经）');
            } else if (mode === 'downloaded') {
              showToast('已下载高清二维码卡片 PNG，可直接发微信或导入');
            }
          };
        }

        if (shareBtn) {
          shareBtn.onclick = async () => {
            if (!currentPoster) return;
            const safeTitle = String(currentPlan.title || '读经计划').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 24);
            const fileName = `同行读经_计划码_${safeTitle}_${currentPlan.startDate}.png`;
            await shareQrPosterImage(currentPoster.blob, currentPoster.dataUrl, fileName);
          };
        }

        renderForPlan(currentPlan);
      }
    });
  }

  /** 打开「同行分享码（文字口令）」生成弹窗 */
  function openSharePlanModal(planId) {
    const plan = appState.v2.plans.find((p) => p.id === planId);
    if (!plan) return;
    const code = encodePlanQrCode(plan);
    const baseUrl = window.location.href.split('#')[0];
    const shareUrl = `${baseUrl}#join=${encodeURIComponent(code)}`;
    const inviteMsg = `📖 邀请你与我同行共读《${plan.title}》（${plan.startDate} 开始，共 ${plan.schedule.length} 个读经日）！\n🔑 在「计划 → 同行共读」粘贴分享码即可一键同步：${code}\n👉 网页版也可点此直达：${shareUrl}`;

    openModal({
      title: '同行共读文字分享码',
      bodyHtml: `
        <p class="card-sub" style="margin:0 0 10px;">将下方分享码或邀请口令发到微信小组群，弟兄姊妹粘贴即可同步加入同一份计划（无需连同一局域网）：</p>
        <div class="form-group">
          <label class="form-label">专属紧凑分享码</label>
          <input type="text" class="form-input" readonly value="${escHtml(code)}" onclick="this.select()">
        </div>
        <div class="form-group" style="margin-bottom:0;">
          <label class="form-label">微信群邀请口令</label>
          <textarea class="form-textarea" rows="4" readonly onclick="this.select()">${escHtml(inviteMsg)}</textarea>
        </div>
      `,
      footHtml: `
        <button type="button" class="btn btn-outline" data-modal-close>关闭</button>
        <button type="button" class="btn btn-primary" id="btnCopyInviteMsg">复制微信邀请口令</button>
      `,
      onMount(panel) {
        panel.querySelector('#btnCopyInviteMsg').onclick = async () => {
          await copyText(inviteMsg);
          closeModal();
          showToast('已复制同行邀请口令，快去发给弟兄姊妹吧！');
        };
      }
    });
  }



  /** 外部 Excel / CSV 智能导入读经计划弹窗（v6.5.3：第一栏序号、第二栏章节 + 直接示例 + 自动排期可逐日修改） */
  function openExcelImportPlanModal() {
    let loadedSheets = [];
    let currentSheetIdx = 0;
    let currentAnalysis = null;
    let editedItems = [];
    let fileBaseName = '';
    let showAllRows = false;

    const sampleTableHtml = `
      <div class="excel-sample-box">
        <div class="excel-sample-title">📋 表格格式示例（第一栏序号，第二栏章节，第三栏备注选填）</div>
        <table class="excel-sample-table">
          <thead>
            <tr><th style="width:52px;">序号</th><th>章节</th><th>备注（选填）</th></tr>
          </thead>
          <tbody>
            <tr><td>1</td><td>创世记 1-3章、诗篇 1篇</td><td>起初神创造天地，留意每章反复出现的“神看着是好的”</td></tr>
            <tr><td>2</td><td>创世记 4-6章、诗篇 2篇</td><td>思想神对人的恩典与警戒</td></tr>
            <tr><td>3</td><td>创7-9; 诗3</td><td></td></tr>
            <tr><td>4</td><td>马太福音 1-2章</td><td>新约开篇，可对照旧约弥赛亚预言</td></tr>
          </tbody>
        </table>
        <div class="card-sub" style="margin-top:6px;">
          支持 <code>.xlsx</code> / <code>.csv</code>，兼容 66 卷全称与简称；第 3 栏「备注 / 说明 / 导读 / 提示」选填，仅外部导入计划展示且留空不占位。
        </div>
      </div>
    `;

    openModal({
      title: '📊 导入 Excel 表格生成读经计划',
      bodyHtml: `
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:10px;">
          <input type="file" id="excelPlanFileInput" accept=".xlsx,.csv,.tsv,.txt,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" style="display:none;">
          <button type="button" class="btn btn-primary" id="btnPickExcelPlanFile">📂 选择 Excel / CSV 文件</button>
          <span class="card-sub" id="excelPickedFileHint">纯离线识别，不上传任何文件</span>
        </div>
        <div id="excelImportWorkArea">
          ${sampleTableHtml}
        </div>
      `,
      footHtml: `
        <button type="button" class="btn btn-outline" data-modal-close>取消</button>
        <button type="button" class="btn btn-primary" id="btnConfirmExcelPlan" disabled>确认生成读经计划</button>
      `,
      onMount(panel) {
        const fileInp = panel.querySelector('#excelPlanFileInput');
        const pickBtn = panel.querySelector('#btnPickExcelPlanFile');
        const fileHint = panel.querySelector('#excelPickedFileHint');
        const workArea = panel.querySelector('#excelImportWorkArea');
        const confirmBtn = panel.querySelector('#btnConfirmExcelPlan');

        if (pickBtn && fileInp) {
          pickBtn.onclick = () => {
            fileInp.value = '';
            fileInp.click();
          };
        }

        const renderWorkArea = (opts = {}) => {
          const sheet = loadedSheets[currentSheetIdx];
          if (!sheet) return;
          try {
            currentAnalysis = analyzeExcelSheet(sheet.rows, opts);
          } catch (err) {
            workArea.innerHTML = `<div style="color:#9f2f24;font-size:13px;padding:12px;">${escHtml(err?.message || '解析失败')}</div>${sampleTableHtml}`;
            confirmBtn.disabled = true;
            return;
          }
          // 自动滤掉纯空白/休息行，保留有效行与待核对行供用户直接编辑排期与备注
          editedItems = currentAnalysis.items
            .filter((it) => it.status !== 'blank')
            .map((it) => ({
              ...it,
              remark: typeof it.remark === 'string' ? it.remark : '',
              inputText: it.status === 'ok' ? it.ranges.map((r) => formatRange(r)).join('、') : it.rawText
            }));
          showAllRows = false;

          const defaultStart = currentAnalysis.firstParsedDate || todayKey();
          const defaultName = fileBaseName || `${sheet.name} 读经计划`;

          const sheetSelectHtml =
            loadedSheets.length > 1
              ? `<div class="form-group" style="margin-bottom:8px;">
                  <label class="form-label" for="excelSheetSel">工作表</label>
                  <select id="excelSheetSel" class="form-select">
                    ${loadedSheets.map((s, idx) => `<option value="${idx}" ${idx === currentSheetIdx ? 'selected' : ''}>${escHtml(s.name)}（${s.rows.length} 行）</option>`).join('')}
                  </select>
                </div>`
              : '';

          workArea.innerHTML = `
            ${sheetSelectHtml}
            <div style="display:grid;grid-template-columns:minmax(0,1.3fr) minmax(0,1fr);gap:8px;margin-bottom:8px;">
              <div class="form-group" style="margin-bottom:0;">
                <label class="form-label" for="excelPlanTitleInp">计划名称</label>
                <input type="text" id="excelPlanTitleInp" class="form-input" maxlength="40" value="${escHtml(defaultName)}">
              </div>
              <div class="form-group" style="margin-bottom:0;">
                <label class="form-label" for="excelPlanStartInp">开始日期</label>
                <input type="date" id="excelPlanStartInp" class="form-input" value="${escHtml(defaultStart)}">
              </div>
            </div>
            <details class="excel-advanced-box">
              <summary>⚙️ 调整列对应关系 / 查看格式示例</summary>
              <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;margin-top:8px;">
                <div class="form-group" style="margin-bottom:0;">
                  <label class="form-label" for="excelSeqColSel">序号列（第一栏）</label>
                  <select id="excelSeqColSel" class="form-select">
                    <option value="-1" ${currentAnalysis.seqCol < 0 ? 'selected' : ''}>无序号列（按行顺序）</option>
                    ${currentAnalysis.colHeaders.map((h, i) => `<option value="${i}" ${i === currentAnalysis.seqCol ? 'selected' : ''}>${escHtml(h)}</option>`).join('')}
                  </select>
                </div>
                <div class="form-group" style="margin-bottom:0;">
                  <label class="form-label" for="excelReadingColSel">章节列（第二栏）</label>
                  <select id="excelReadingColSel" class="form-select">
                    ${currentAnalysis.colHeaders.map((h, i) => `<option value="${i}" ${i === currentAnalysis.readingCol ? 'selected' : ''}>${escHtml(h)}</option>`).join('')}
                  </select>
                </div>
                <div class="form-group" style="margin-bottom:0;">
                  <label class="form-label" for="excelRemarkColSel">备注列（第三栏）</label>
                  <select id="excelRemarkColSel" class="form-select">
                    <option value="-1" ${currentAnalysis.remarkCol < 0 ? 'selected' : ''}>无备注列</option>
                    ${currentAnalysis.colHeaders.map((h, i) => `<option value="${i}" ${i === currentAnalysis.remarkCol ? 'selected' : ''}>${escHtml(h)}</option>`).join('')}
                  </select>
                </div>
              </div>
              <div style="margin-top:8px;">${sampleTableHtml}</div>
            </details>
            <div id="excelSummaryBar" style="padding:9px 11px;border-radius:10px;background:var(--primary-soft);color:var(--primary);font-size:13px;margin-bottom:8px;"></div>
            <div id="excelRowsPreview" class="excel-preview-list"></div>
            <div style="margin-top:8px;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
              <button type="button" class="btn btn-sm btn-soft" id="btnAddExcelDay">＋ 新增一天</button>
              <span class="card-sub">点击任意输入框即可直接修改当天章节</span>
            </div>
          `;

          const startInp = workArea.querySelector('#excelPlanStartInp');

          const updatePreviewList = () => {
            const validItems = editedItems.filter((it) => it.ranges.length > 0);
            const errItems = editedItems.filter((it) => it.status === 'error' || it.status === 'warn');
            const totalCh = validItems.reduce((s, it) => s + countRangeChapters(it.ranges), 0);
            const baseStart = startInp && /^\d{4}-\d{2}-\d{2}$/.test(startInp.value) ? startInp.value : todayKey();
            const sumBar = workArea.querySelector('#excelSummaryBar');
            const listBox = workArea.querySelector('#excelRowsPreview');

            const remarkDaysCount = validItems.filter((it) => String(it.remark || '').trim() !== '').length;
            if (sumBar) {
              sumBar.innerHTML = `已自动排好 <strong>${validItems.length}</strong> 天计划 · 共 <strong>${totalCh}</strong> 章${
                remarkDaysCount ? ` · 含 <strong>${remarkDaysCount}</strong> 天备注` : ''
              }${
                errItems.length
                  ? ` · <span style="color:#b45309;"><strong>${errItems.length}</strong> 行需核对</span>`
                  : ' · 可直接修改任意一天章节或备注'
              }`;
            }
            if (confirmBtn) confirmBtn.disabled = validItems.length === 0;
            if (!listBox) return;

            const limit = showAllRows ? editedItems.length : 150;
            const visibleItems = editedItems.slice(0, limit);
            let dayCursor = 0;

            listBox.innerHTML =
              visibleItems
                .map((it, idx) => {
                  const hasValid = it.ranges.length > 0;
                  const dayNum = hasValid ? ++dayCursor : null;
                  const scheduledDate = dayNum ? addDays(baseStart, dayNum - 1) : '';
                  const shortDate = scheduledDate ? scheduledDate.slice(5) : '';
                  const isErr = it.status === 'error' || it.status === 'warn';
                  return `
                    <div class="excel-edit-row ${isErr ? 'excel-row-error' : ''}">
                      <div class="excel-edit-row-main">
                        <div class="excel-day-badge">
                          <strong>${dayNum ? `第${dayNum}天` : '待填'}</strong>
                          ${shortDate ? `<span>${escHtml(shortDate)}</span>` : ''}
                        </div>
                        <input type="text" class="form-input excel-edit-inp" data-excel-edit-idx="${idx}"
                               value="${escHtml(it.inputText ?? it.rawText ?? '')}"
                               placeholder="如：创世记 1-3章、诗篇 1篇">
                        <button type="button" class="excel-row-del-btn" data-excel-del-idx="${idx}" title="删除这一天" aria-label="删除这一天">✕</button>
                      </div>
                      <div class="excel-edit-remark-row">
                        <textarea rows="1" class="form-input excel-remark-inp" data-excel-remark-idx="${idx}"
                                  placeholder="备注（选填，留空不展示）">${escHtml(it.remark || '')}</textarea>
                      </div>
                      ${isErr && it.errorMsg ? `<div class="excel-row-warn-text">${escHtml(it.errorMsg)}</div>` : ''}
                    </div>`;
                })
                .join('') +
              (editedItems.length > limit
                ? `<div style="text-align:center;padding:8px;">
                     <button type="button" class="btn btn-sm btn-outline" id="btnExpandAllExcelRows">展开全部 ${editedItems.length} 天</button>
                   </div>`
                : '');

            listBox.querySelectorAll('[data-excel-edit-idx]').forEach((inp) => {
              inp.onchange = () => {
                const i = Number(inp.dataset.excelEditIdx);
                const val = inp.value.trim();
                const parsed = parseBibleRangesFromText(val);
                editedItems[i].rawText = val;
                editedItems[i].inputText = parsed.ranges.length > 0 && parsed.warnings.length === 0
                  ? parsed.ranges.map((r) => formatRange(r)).join('、')
                  : val;
                editedItems[i].ranges = parsed.ranges;
                if (!val) {
                  editedItems[i].status = 'error';
                  editedItems[i].errorMsg = '章节为空（可填写章节或点右侧 ✕ 删除）';
                } else if (parsed.warnings.length && !parsed.ranges.length) {
                  editedItems[i].status = 'error';
                  editedItems[i].errorMsg = parsed.warnings.join('；');
                } else if (parsed.warnings.length) {
                  editedItems[i].status = 'warn';
                  editedItems[i].errorMsg = parsed.warnings.join('；');
                } else {
                  editedItems[i].status = 'ok';
                  editedItems[i].errorMsg = '';
                }
                updatePreviewList();
              };
            });

            listBox.querySelectorAll('[data-excel-remark-idx]').forEach((ta) => {
              ta.oninput = () => {
                const i = Number(ta.dataset.excelRemarkIdx);
                if (i >= 0 && i < editedItems.length) {
                  editedItems[i].remark = ta.value;
                }
              };
            });

            listBox.querySelectorAll('[data-excel-del-idx]').forEach((btn) => {
              btn.onclick = () => {
                const i = Number(btn.dataset.excelDelIdx);
                if (i >= 0 && i < editedItems.length) {
                  editedItems.splice(i, 1);
                  updatePreviewList();
                }
              };
            });

            const expandBtn = listBox.querySelector('#btnExpandAllExcelRows');
            if (expandBtn) {
              expandBtn.onclick = () => {
                showAllRows = true;
                updatePreviewList();
              };
            }
          };

          updatePreviewList();

          if (startInp) {
            startInp.onchange = () => updatePreviewList();
          }

          const addBtn = workArea.querySelector('#btnAddExcelDay');
          if (addBtn) {
            addBtn.onclick = () => {
              editedItems.push({
                rowIndex: editedItems.length + 1,
                rawSeq: String(editedItems.length + 1),
                seqNum: editedItems.length + 1,
                parsedDate: '',
                rawText: '',
                remark: '',
                inputText: '',
                ranges: [],
                status: 'error',
                errorMsg: '请输入当天读经章节（如：马太福音 1-2章）'
              });
              showAllRows = true;
              updatePreviewList();
              const listBox = workArea.querySelector('#excelRowsPreview');
              if (listBox) {
                listBox.scrollTop = listBox.scrollHeight;
                const lastInp = listBox.querySelector(`[data-excel-edit-idx="${editedItems.length - 1}"]`);
                if (lastInp) lastInp.focus();
              }
            };
          }

          const sheetSel = workArea.querySelector('#excelSheetSel');
          const seqSel = workArea.querySelector('#excelSeqColSel');
          const readSel = workArea.querySelector('#excelReadingColSel');
          const remarkSel = workArea.querySelector('#excelRemarkColSel');
          const triggerColReload = () => {
            renderWorkArea({
              seqCol: Number(seqSel.value),
              readingCol: Number(readSel.value),
              remarkCol: remarkSel ? Number(remarkSel.value) : -1
            });
          };
          if (sheetSel) {
            sheetSel.onchange = () => {
              currentSheetIdx = Number(sheetSel.value) || 0;
              renderWorkArea();
            };
          }
          if (seqSel) seqSel.onchange = triggerColReload;
          if (readSel) readSel.onchange = triggerColReload;
          if (remarkSel) remarkSel.onchange = triggerColReload;
        };

        if (fileInp) {
          fileInp.onchange = async () => {
            const file = fileInp.files?.[0];
            if (!file) return;
            fileBaseName = String(file.name || '').replace(/\.[^.]+$/, '').slice(0, 36);
            if (fileHint) fileHint.textContent = `已选：${file.name}`;
            workArea.innerHTML = '<div class="empty-box" style="padding:16px;">正在离线解析并自动排期…</div>';
            try {
              const res = await loadSpreadsheetForImport(file);
              loadedSheets = res.sheets || [];
              currentSheetIdx = 0;
              renderWorkArea();
            } catch (err) {
              workArea.innerHTML = `<div style="color:#9f2f24;font-size:13px;padding:12px;">${escHtml(err?.message || '文件解析失败')}</div>${sampleTableHtml}`;
              confirmBtn.disabled = true;
            }
          };
        }

        if (confirmBtn) {
          confirmBtn.onclick = () => {
            try {
              const titleInp = workArea.querySelector('#excelPlanTitleInp');
              const startInp = workArea.querySelector('#excelPlanStartInp');
              const plan = buildPlanFromExcelItems({
                title: titleInp ? titleInp.value : 'Excel 导入读经计划',
                startDate: startInp ? startInp.value : todayKey(),
                items: editedItems,
                skipBlankDays: true
              });
              updateV2((v2) => ({
                ...v2,
                plans: [...v2.plans, plan],
                activePlanId: plan.id
              }));
              closeModal();
              appState.planSubTab = 'my';
              navigateTab('plans');
              showToast(`已成功导入《${plan.title}》（共 ${plan.schedule.length} 天）`);
            } catch (err) {
              showToast(err?.message || '生成计划失败');
            }
          };
        }
      }
    });
  }

  /** 统一阅读报告预览与转发弹窗（全部 4 种格式先完整预览，再统一调起系统转发/分享，零打印对话框；退出统一返回 4 种格式选择页） */
  function openReportPreviewModal({ title, fileName, mimeType, bytes = null, text = null, blob = null, previewHtml, onMountPreview = null, onBack = null }) {
    let didReturn = false;
    const triggerBack = () => {
      if (didReturn) return;
      didReturn = true;
      if (typeof onBack === 'function') {
        setTimeout(() => onBack(), 0);
      }
    };
    openModal({
      title,
      bodyHtml: `
        <div class="report-preview-stage" id="reportPreviewStage">${previewHtml}</div>
      `,
      footHtml: `
        <button type="button" class="btn btn-outline" id="btnReportPreviewBack">‹ 返回选择格式</button>
        <button type="button" class="btn btn-primary" id="btnReportPreviewShare">📤 转发 / 分享</button>
      `,
      onClose: triggerBack,
      onMount(panel) {
        const backBtn = panel.querySelector('#btnReportPreviewBack');
        const shareBtn = panel.querySelector('#btnReportPreviewShare');
        if (typeof onMountPreview === 'function') {
          onMountPreview(panel);
        }
        if (backBtn) {
          backBtn.onclick = () => {
            closeModal();
          };
        }
        if (shareBtn) {
          shareBtn.onclick = async () => {
            shareBtn.disabled = true;
            const prevTxt = shareBtn.textContent;
            shareBtn.textContent = '正在调起转发…';
            try {
              const modeRes = await shareReportArtifact({
                fileName,
                mimeType,
                bytes,
                text,
                blob,
                title
              });
              if (modeRes === 'native-share' || modeRes === 'web-share') {
                showToast('已调起系统转发面板');
              } else if (modeRes === 'downloaded') {
                showToast(`当前浏览器不支持系统转发，已为你保存 ${fileName}`);
              }
            } catch (err) {
              showToast(err?.message || '转发失败，请稍后重试');
            } finally {
              shareBtn.disabled = false;
              shareBtn.textContent = prevTxt;
            }
          };
        }
      }
    });
  }

  /** 多周期读经报告导出弹窗（周/月/年/自定义 × 4 种格式全部先预览再统一转发；退出预览自动回到本页）（v6.5.6） */
  function openExportReportModal(savedState = null) {
    const today = todayKey();
    const curYear = Number(today.slice(0, 4));
    const curMonth = today.slice(0, 7);

    let mode = savedState?.mode || 'month';
    let titleEdited = Boolean(savedState?.titleEdited);

    const getMonthEnd = (ym) => {
      const [y, m] = ym.split('-').map(Number);
      const last = new Date(y, m, 0).getDate();
      return `${ym}-${String(last).padStart(2, '0')}`;
    };

    const yearOpts = [];
    for (let y = curYear + 1; y >= Math.max(2018, curYear - 8); y--) {
      yearOpts.push(`<option value="${y}" ${y === curYear ? 'selected' : ''}>${y}年</option>`);
    }

    openModal({
      title: '📊 导出读经报告',
      bodyHtml: `
        <div class="picker-cats" id="reportModeTabs" style="margin-bottom:10px;">
          <button type="button" class="picker-cat-btn" data-rep-mode="week">周报</button>
          <button type="button" class="picker-cat-btn active" data-rep-mode="month">月报</button>
          <button type="button" class="picker-cat-btn" data-rep-mode="year">年报</button>
          <button type="button" class="picker-cat-btn" data-rep-mode="custom">自定义</button>
        </div>

        <div id="repPeriodPickWeek" style="display:none;margin-bottom:10px;">
          <label class="form-label" for="repWeekDateInp">选择目标周内任意一天</label>
          <input type="date" id="repWeekDateInp" class="form-input" value="${today}">
        </div>
        <div id="repPeriodPickMonth" style="margin-bottom:10px;">
          <label class="form-label" for="repMonthInp">选择月份</label>
          <input type="month" id="repMonthInp" class="form-input" value="${curMonth}">
        </div>
        <div id="repPeriodPickYear" style="display:none;margin-bottom:10px;">
          <label class="form-label" for="repYearSel">选择年份</label>
          <select id="repYearSel" class="form-select">${yearOpts.join('')}</select>
        </div>
        <div id="repPeriodPickCustom" style="display:none;margin-bottom:10px;">
          <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;">
            <div>
              <label class="form-label" for="repCustomStartInp">开始日期</label>
              <input type="date" id="repCustomStartInp" class="form-input" value="${curMonth}-01">
            </div>
            <div>
              <label class="form-label" for="repCustomEndInp">结束日期</label>
              <input type="date" id="repCustomEndInp" class="form-input" value="${today}">
            </div>
          </div>
        </div>

        <div class="form-group" style="margin-bottom:10px;">
          <label class="form-label" for="repTitleInp">报告标题</label>
          <input type="text" id="repTitleInp" class="form-input" maxlength="50" value="Manna 读经月报 · ${curYear}年${Number(curMonth.slice(5, 7))}月">
        </div>

        <div style="display:flex;flex-direction:column;gap:6px;margin-bottom:12px;">
          <label style="display:flex;align-items:center;gap:8px;padding:7px 10px;border-radius:9px;background:var(--card-subtle);cursor:pointer;font-size:13px;">
            <input type="checkbox" id="repIncludeReflChk">
            <span>附带每日「默想 / 读经心得」（默认不勾选以保护隐私）</span>
          </label>
          <label style="display:flex;align-items:center;gap:8px;padding:7px 10px;border-radius:9px;background:var(--card-subtle);cursor:pointer;font-size:13px;">
            <input type="checkbox" id="repIncludeNotesChk">
            <span>附带本周期「经文灵修笔记」</span>
          </label>
        </div>

        <div id="repLiveSummaryBox" style="padding:10px 12px;border-radius:10px;background:var(--primary-soft);color:var(--primary);font-size:13px;margin-bottom:12px;"></div>

        <div class="card-sub" style="margin-bottom:8px;">点击下方任意格式先打开完整预览，确认后再一键转发：</div>
        <div class="report-export-grid">
          <button type="button" class="btn btn-primary" id="btnExportRepPng">🖼️ 高清图片 (PNG)</button>
          <button type="button" class="btn btn-soft" id="btnExportRepPdf">📄 PDF 报告</button>
          <button type="button" class="btn btn-outline" id="btnExportRepHtml">🌐 HTML 网页版</button>
          <button type="button" class="btn btn-outline" id="btnExportRepXlsx">📗 Excel (.xlsx)</button>
        </div>
      `,
      footHtml: `<button type="button" class="btn btn-outline" data-modal-close>关闭</button>`,
      onMount(panel) {
        const tabs = panel.querySelectorAll('[data-rep-mode]');
        const pickWeek = panel.querySelector('#repPeriodPickWeek');
        const pickMonth = panel.querySelector('#repPeriodPickMonth');
        const pickYear = panel.querySelector('#repPeriodPickYear');
        const pickCustom = panel.querySelector('#repPeriodPickCustom');
        const weekInp = panel.querySelector('#repWeekDateInp');
        const monthInp = panel.querySelector('#repMonthInp');
        const yearSel = panel.querySelector('#repYearSel');
        const customStart = panel.querySelector('#repCustomStartInp');
        const customEnd = panel.querySelector('#repCustomEndInp');
        const titleInp = panel.querySelector('#repTitleInp');
        const reflChk = panel.querySelector('#repIncludeReflChk');
        const notesChk = panel.querySelector('#repIncludeNotesChk');
        const sumBox = panel.querySelector('#repLiveSummaryBox');

        titleInp.addEventListener('input', () => { titleEdited = true; });

        const computeBounds = () => {
          if (mode === 'week') {
            const base = weekInp.value || today;
            const ws = getMondayOfDate(base);
            const we = addDays(ws, 6);
            return { startDate: ws, endDate: we, autoTitle: `Manna 读经周报（${ws.slice(5)}～${we.slice(5)}）` };
          }
          if (mode === 'month') {
            const ym = monthInp.value || curMonth;
            return { startDate: `${ym}-01`, endDate: getMonthEnd(ym), autoTitle: `Manna 读经月报 · ${ym.slice(0, 4)}年${Number(ym.slice(5, 7))}月` };
          }
          if (mode === 'year') {
            const yr = yearSel.value || String(curYear);
            return { startDate: `${yr}-01-01`, endDate: `${yr}-12-31`, autoTitle: `Manna ${yr} 年度读经报告` };
          }
          const cs = customStart.value || `${curMonth}-01`;
          const ce = customEnd.value || today;
          return { startDate: cs, endDate: ce, autoTitle: `Manna 读经报告（${cs} 至 ${ce}）` };
        };

        const buildCurrentReport = () => {
          const { startDate, endDate, autoTitle } = computeBounds();
          if (startDate > endDate) throw new Error('开始日期不能晚于结束日期');
          return buildReadingReportData(appState.v1, appState.v2, {
            mode,
            startDate,
            endDate,
            title: (titleInp.value || '').trim() || autoTitle,
            includeReflections: reflChk.checked,
            includeNotes: notesChk.checked
          });
        };

        const refreshSummary = () => {
          const { startDate, endDate, autoTitle } = computeBounds();
          if (!titleEdited) titleInp.value = autoTitle;
          if (startDate > endDate) {
            sumBox.innerHTML = '开始日期不能晚于结束日期，请重新选择。';
            return;
          }
          const rep = buildCurrentReport();
          const m = rep.metrics;
          sumBox.innerHTML = `周期 <strong>${rep.startDate} 至 ${rep.endDate}</strong>：共读 <strong>${m.totalChapters}</strong> 章 · 打卡 <strong>${m.readingDays}/${m.totalCalendarDays}</strong> 天 · 最长连续 <strong>${m.longestStreak}</strong> 天 · 日均 <strong>${m.avgPerReadingDay}</strong> 章`;
        };

        tabs.forEach((btn) => {
          btn.onclick = () => {
            mode = btn.dataset.repMode;
            tabs.forEach((b) => b.classList.toggle('active', b === btn));
            pickWeek.style.display = mode === 'week' ? 'block' : 'none';
            pickMonth.style.display = mode === 'month' ? 'block' : 'none';
            pickYear.style.display = mode === 'year' ? 'block' : 'none';
            pickCustom.style.display = mode === 'custom' ? 'block' : 'none';
            refreshSummary();
          };
        });

        // 若从报告预览页返回，自动恢复刚才选中的周期与勾选项
        if (savedState) {
          if (savedState.weekDate && weekInp) weekInp.value = savedState.weekDate;
          if (savedState.monthVal && monthInp) monthInp.value = savedState.monthVal;
          if (savedState.yearVal && yearSel) yearSel.value = savedState.yearVal;
          if (savedState.customStart && customStart) customStart.value = savedState.customStart;
          if (savedState.customEnd && customEnd) customEnd.value = savedState.customEnd;
          if (savedState.title && titleInp) titleInp.value = savedState.title;
          if (reflChk) reflChk.checked = Boolean(savedState.includeReflections);
          if (notesChk) notesChk.checked = Boolean(savedState.includeNotes);
          tabs.forEach((b) => b.classList.toggle('active', b.dataset.repMode === mode));
          pickWeek.style.display = mode === 'week' ? 'block' : 'none';
          pickMonth.style.display = mode === 'month' ? 'block' : 'none';
          pickYear.style.display = mode === 'year' ? 'block' : 'none';
          pickCustom.style.display = mode === 'custom' ? 'block' : 'none';
        }

        const captureFormState = () => ({
          mode,
          titleEdited,
          title: titleInp?.value || '',
          weekDate: weekInp?.value || today,
          monthVal: monthInp?.value || curMonth,
          yearVal: yearSel?.value || String(curYear),
          customStart: customStart?.value || `${curMonth}-01`,
          customEnd: customEnd?.value || today,
          includeReflections: Boolean(reflChk?.checked),
          includeNotes: Boolean(notesChk?.checked)
        });

        [weekInp, monthInp, yearSel, customStart, customEnd, reflChk, notesChk].forEach((el) => {
          if (el) el.onchange = refreshSummary;
        });
        refreshSummary();

        const safeFileStem = (rep) =>
          String(rep.title || 'Manna读经报告').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 36);

        // 1. 高清图片 (PNG) -> 先打开成品长图预览，再点「转发 / 分享」
        const pngBtn = panel.querySelector('#btnExportRepPng');
        pngBtn.onclick = async () => {
          try {
            const rep = buildCurrentReport();
            pngBtn.disabled = true;
            pngBtn.textContent = '生成预览中…';
            const poster = await renderReportPosterPng(rep);
            const fileName = `${safeFileStem(rep)}.png`;
            const savedSnapshot = captureFormState();
            closeModal();
            openReportPreviewModal({
              title: '🖼️ 预览 · 高清图片报告',
              fileName,
              mimeType: 'image/png',
              bytes: poster.bytes,
              blob: poster.blob,
              previewHtml: `
                <div class="report-preview-scroll">
                  <img src="${poster.dataUrl}" alt="${escHtml(rep.title)}" class="report-preview-img">
                </div>
              `,
              onBack: () => openExportReportModal(savedSnapshot)
            });
          } catch (err) {
            showToast(err?.message || '生成高清图片预览失败');
            pngBtn.disabled = false;
            pngBtn.textContent = '🖼️ 高清图片 (PNG)';
          }
        };

        // 2. PDF 报告 -> 纯客户端生成多页 A4 .pdf 文件，先预览真实分页效果，再点「转发 / 分享」（零打印）
        const pdfBtn = panel.querySelector('#btnExportRepPdf');
        pdfBtn.onclick = async () => {
          try {
            const rep = buildCurrentReport();
            pdfBtn.disabled = true;
            pdfBtn.textContent = '生成 PDF 中…';
            const pdfArt = await generateReportPdfArtifact(rep);
            const fileName = `${safeFileStem(rep)}.pdf`;
            const savedSnapshot = captureFormState();
            const pagesHtml = pdfArt.pages
              .map(
                (pg, idx) => `
                  <div class="report-pdf-page-card">
                    <div class="report-pdf-page-badge">第 ${idx + 1} / ${pdfArt.pages.length} 页 · A4</div>
                    <img src="${pg.dataUrl}" alt="PDF 第 ${idx + 1} 页" class="report-preview-img">
                  </div>`
              )
              .join('');
            closeModal();
            openReportPreviewModal({
              title: `📄 预览 · PDF 报告（共 ${pdfArt.pages.length} 页）`,
              fileName,
              mimeType: 'application/pdf',
              bytes: pdfArt.pdfBytes,
              blob: pdfArt.blob,
              previewHtml: `<div class="report-preview-scroll report-pdf-pages-list">${pagesHtml}</div>`,
              onBack: () => openExportReportModal(savedSnapshot)
            });
          } catch (err) {
            showToast(err?.message || '生成 PDF 预览失败');
            pdfBtn.disabled = false;
            pdfBtn.textContent = '📄 PDF 报告';
          }
        };

        // 3. HTML 网页版 -> 先在预览窗口完整呈现渲染页面，再点「转发 / 分享」
        panel.querySelector('#btnExportRepHtml').onclick = () => {
          try {
            const rep = buildCurrentReport();
            const html = buildReportHtmlDocument(rep);
            const fileName = `${safeFileStem(rep)}.html`;
            const savedSnapshot = captureFormState();
            closeModal();
            openReportPreviewModal({
              title: '🌐 预览 · HTML 网页版报告',
              fileName,
              mimeType: 'text/html',
              text: html,
              previewHtml: `<iframe id="reportHtmlPreviewFrame" class="report-preview-iframe" sandbox="allow-same-origin" title="HTML 报告预览"></iframe>`,
              onMountPreview(previewPanel) {
                const frame = previewPanel.querySelector('#reportHtmlPreviewFrame');
                if (frame) frame.srcdoc = html;
              },
              onBack: () => openExportReportModal(savedSnapshot)
            });
          } catch (err) {
            showToast(err?.message || '生成 HTML 预览失败');
          }
        };

        // 4. Excel (.xlsx) -> 先以多工作表标签完整预览数据，再点「转发 / 分享」
        panel.querySelector('#btnExportRepXlsx').onclick = () => {
          try {
            const rep = buildCurrentReport();
            const sheets = buildReportExcelSheets(rep);
            const bytes = buildReportExcelBytes(rep);
            const fileName = `${safeFileStem(rep)}.xlsx`;
            const savedSnapshot = captureFormState();
            const tabsHtml = sheets
              .map((sh, i) => `<button type="button" class="picker-cat-btn ${i === 0 ? 'active' : ''}" data-xlsx-tab="${i}">${escHtml(sh.name)}</button>`)
              .join('');
            const renderSheetTable = (sheet) => {
              const rows = sheet.rows || [];
              if (!rows.length) return '<div class="empty-box">该工作表暂无数据</div>';
              const head = rows[0] || [];
              const body = rows.slice(1);
              return `
                <div class="report-xlsx-table-wrap">
                  <table class="excel-sample-table">
                    <thead><tr>${head.map((c) => `<th>${escHtml(c)}</th>`).join('')}</tr></thead>
                    <tbody>
                      ${body
                        .map((r) => `<tr>${r.map((c) => `<td>${escHtml(c)}</td>`).join('')}</tr>`)
                        .join('')}
                    </tbody>
                  </table>
                </div>`;
            };
            closeModal();
            openReportPreviewModal({
              title: '📗 预览 · Excel (.xlsx) 报告',
              fileName,
              mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
              bytes,
              previewHtml: `
                <div class="picker-cats" id="xlsxPreviewTabs" style="margin-bottom:8px;">${tabsHtml}</div>
                <div id="xlsxPreviewTableBox" class="report-preview-scroll">${renderSheetTable(sheets[0])}</div>
              `,
              onMountPreview(previewPanel) {
                const tabBtns = previewPanel.querySelectorAll('[data-xlsx-tab]');
                const box = previewPanel.querySelector('#xlsxPreviewTableBox');
                tabBtns.forEach((b) => {
                  b.onclick = () => {
                    const idx = Number(b.dataset.xlsxTab) || 0;
                    tabBtns.forEach((x) => x.classList.toggle('active', x === b));
                    if (box && sheets[idx]) box.innerHTML = renderSheetTable(sheets[idx]);
                  };
                });
              },
              onBack: () => openExportReportModal(savedSnapshot)
            });
          } catch (err) {
            showToast(err?.message || '生成 Excel 预览失败');
          }
        };
      }
    });
  }

  /** 按日期范围将「自己的每日读经记录」打包为标准读经计划（TXDJ2 二维码海报 + 文本口令，严格过滤个人默想心得） */
  function openShareRecordsModal() {
    const allRecs = [...(appState.v1.records || [])]
      .filter((r) => r && r.date && Array.isArray(r.ranges) && r.ranges.length > 0)
      .sort((a, b) => a.date.localeCompare(b.date));

    if (!allRecs.length) {
      showToast('还没有可分享的读经章节记录，先完成至少一天打卡再来分享吧');
      return;
    }

    const latestDate = allRecs[allRecs.length - 1].date;
    const earliestDate = allRecs[0].date;
    const defaultStart = allRecs.length > 14 ? allRecs[allRecs.length - 14].date : earliestDate;
    const fmtMD = (d) => (d && d.length >= 10 ? `${d.slice(5, 7)}.${d.slice(8, 10)}` : d);
    const defaultTitle = (s, e) => `读经记录分享 (${fmtMD(s)}-${fmtMD(e)})`;

    const buildRangeEntries = (startDate, endDate, skipBlank) => {
      if (!startDate || !endDate || startDate > endDate) {
        return { entries: [], totalChapters: 0, blankDays: 0 };
      }
      const inRange = allRecs.filter((r) => r.date >= startDate && r.date <= endDate);
      if (!inRange.length) return { entries: [], totalChapters: 0, blankDays: 0 };
      const baseDate = inRange[0].date;
      const daysBetween = (a, b) => {
        const da = new Date(a + 'T00:00:00');
        const db = new Date(b + 'T00:00:00');
        return Math.round((db - da) / 86400000);
      };
      const spanCalendarDays = daysBetween(startDate, endDate) + 1;
      const blankDays = Math.max(0, spanCalendarDays - inRange.length);
      let totalChapters = 0;
      const entries = inRange.map((r, idx) => {
        // 严格只保留书卷与章节，绝不夹带 note 或 reflections 私人心得
        const cleanRanges = r.ranges.map((x) => ({ bookId: x.bookId, start: x.start, end: x.end }));
        totalChapters += countRangeChapters(cleanRanges);
        return {
          origDate: r.date,
          offset: skipBlank ? idx : daysBetween(baseDate, r.date),
          ranges: cleanRanges
        };
      });
      return { entries, totalChapters, blankDays };
    };

    openModal({
      title: '分享我的读经记录',
      bodyHtml: `
        <p class="card-sub" style="margin:0 0 12px;">
          选择起止日期后，将每日书卷章节打包为标准读经计划（接收方导入即可跟读、跳天、调速）。<strong>🔒 隐私保护：绝不包含任何个人默想与读经心得。</strong>
        </p>
        <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin-bottom:10px;">
          <div class="form-group" style="margin-bottom:0;">
            <label class="form-label" for="shareRecStartDate">开始日期</label>
            <input type="date" id="shareRecStartDate" class="form-input" value="${defaultStart}" min="${earliestDate}" max="${latestDate}">
          </div>
          <div class="form-group" style="margin-bottom:0;">
            <label class="form-label" for="shareRecEndDate">结束日期</label>
            <input type="date" id="shareRecEndDate" class="form-input" value="${latestDate}" min="${earliestDate}" max="${latestDate}">
          </div>
        </div>
        <div class="form-group" style="margin-bottom:10px;">
          <label class="form-label" for="shareRecPlanTitle">共享计划名称</label>
          <input type="text" id="shareRecPlanTitle" class="form-input" maxlength="40" value="${escHtml(defaultTitle(defaultStart, latestDate))}">
        </div>
        <label style="display:flex;align-items:center;gap:8px;padding:8px 10px;border-radius:10px;background:var(--card-subtle);cursor:pointer;font-size:13px;margin-bottom:12px;">
          <input type="checkbox" id="shareRecSkipBlank" checked>
          <span>自动跳过未读空白天（将有效打卡日连续编排为第 1 天、第 2 天…）</span>
        </label>
        <div id="shareRecPreviewBox"></div>
      `,
      footHtml: `
        <button type="button" class="btn btn-outline" id="btnCopyShareRecCode">📋 复制分享口令</button>
        <button type="button" class="btn btn-primary" id="btnGenShareRecQr">📷 生成共享二维码</button>
      `,
      onMount(panel) {
        const startInp = panel.querySelector('#shareRecStartDate');
        const endInp = panel.querySelector('#shareRecEndDate');
        const titleInp = panel.querySelector('#shareRecPlanTitle');
        const skipChk = panel.querySelector('#shareRecSkipBlank');
        const previewBox = panel.querySelector('#shareRecPreviewBox');
        const btnCopy = panel.querySelector('#btnCopyShareRecCode');
        const btnQr = panel.querySelector('#btnGenShareRecQr');
        let titleEdited = false;

        if (titleInp) {
          titleInp.addEventListener('input', () => {
            titleEdited = true;
          });
        }

        const getCurrentBuild = () => {
          const s = startInp.value;
          const e = endInp.value;
          const skip = skipChk.checked;
          const title = (titleInp.value || '').trim() || defaultTitle(s, e);
          const built = buildRangeEntries(s, e, skip);
          return { s, e, skip, title, ...built };
        };

        const renderPreview = () => {
          const s = startInp.value;
          const e = endInp.value;
          if (!titleEdited && s && e && s <= e) {
            titleInp.value = defaultTitle(s, e);
          }
          const { entries, totalChapters, blankDays, skip } = getCurrentBuild();
          const hasData = entries.length > 0;
          if (btnCopy) btnCopy.disabled = !hasData;
          if (btnQr) btnQr.disabled = !hasData;

          if (!s || !e || s > e) {
            previewBox.innerHTML = '<div class="empty-box" style="padding:14px;">开始日期不能晚于结束日期，请重新选择。</div>';
            return;
          }
          if (!hasData) {
            previewBox.innerHTML = '<div class="empty-box" style="padding:14px;">该日期范围内暂无打卡章节记录。</div>';
            return;
          }

          previewBox.innerHTML = `
            <div style="padding:10px 12px;border-radius:10px;background:var(--primary-soft);font-size:13px;color:var(--primary);margin-bottom:8px;">
              共 <strong>${entries.length}</strong> 个有效读经日 · <strong>${totalChapters}</strong> 章${
                blankDays > 0 ? `（${skip ? `已自动跳过 ${blankDays} 个未读空白天` : `保留 ${blankDays} 天日历间隔`}）` : ''
              }
            </div>
            <div class="share-rec-preview-list">
              ${entries
                .map(
                  (en, i) => `
                <div style="font-size:13px;padding:6px 10px;border-radius:8px;background:var(--card-subtle);margin-bottom:5px;display:flex;justify-content:space-between;gap:10px;">
                  <span style="white-space:nowrap;">第 ${i + 1} 天 <span style="color:var(--muted);font-size:12px;">(${en.origDate})</span></span>
                  <span style="text-align:right;">${en.ranges.map((r) => escHtml(formatRange(r))).join('、')}</span>
                </div>`
                )
                .join('')}
            </div>
          `;
        };

        startInp.onchange = renderPreview;
        endInp.onchange = renderPreview;
        skipChk.onchange = renderPreview;
        renderPreview();

        const buildEncodedCode = () => {
          const { entries, skip, title } = getCurrentBuild();
          return {
            title,
            code: encodeRecordShareCode({
              title,
              dayEntries: entries.map((en) => ({ offset: en.offset, ranges: en.ranges })),
              preserveGaps: !skip
            })
          };
        };

        if (btnCopy) {
          btnCopy.onclick = async () => {
            try {
              const { code } = buildEncodedCode();
              await copyText(code);
              showToast('已复制读经记录分享口令，接收方在「同行共读」粘贴即可导入');
            } catch (err) {
              showToast(err?.message || '生成分享口令失败');
            }
          };
        }

        if (btnQr) {
          btnQr.onclick = () => {
            try {
              const { code, title } = buildEncodedCode();
              const decodedPreview = decodePlanShareCode(code, appState.weightMap, { startDateOverride: todayKey() });
              const summary = getPlanShareSummary(decodedPreview);
              closeModal();
              openRecordShareQrPosterModal(code, summary, title);
            } catch (err) {
              showToast(err?.message || '生成二维码失败');
            }
          };
        }
      }
    });
  }

  /** 展示「读经记录分享计划」高清二维码海报弹窗（同步提供一键复制分享口令兜底） */
  function openRecordShareQrPosterModal(qrCode, summary, title) {
    let currentPoster = null;
    openModal({
      title: '读经记录共享二维码',
      bodyHtml: `
        <div id="recQrPosterStage" style="min-height:260px;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:10px;">
          <div class="card-sub">正在生成高清共享二维码卡片…</div>
        </div>
        <div style="text-align:center;margin-top:8px;font-size:12px;color:var(--ink-muted);">
          仅包含每日书卷章节，绝不含个人默想 · 如记录天数较多也可点击左下角「复制分享口令」备用
        </div>
      `,
      footHtml: `
        <button type="button" class="btn btn-outline" id="btnCopyRecQrFallbackCode">📋 复制分享口令</button>
        <button type="button" class="btn btn-soft" id="btnShareRecQrPoster" disabled>转发好友</button>
        <button type="button" class="btn btn-primary" id="btnSaveRecQrPoster" disabled>保存二维码到相册</button>
      `,
      async onMount(panel) {
        const stageEl = panel.querySelector('#recQrPosterStage');
        const saveBtn = panel.querySelector('#btnSaveRecQrPoster');
        const shareBtn = panel.querySelector('#btnShareRecQrPoster');
        const copyBtn = panel.querySelector('#btnCopyRecQrFallbackCode');

        if (copyBtn) {
          copyBtn.onclick = async () => {
            await copyText(qrCode);
            showToast('已复制分享口令，可在「同行共读」粘贴导入');
          };
        }

        try {
          const poster = await renderPlanQrPoster(summary, qrCode);
          currentPoster = poster;
          if (stageEl) {
            stageEl.innerHTML = `
              <img src="${poster.dataUrl}"
                   alt="${escHtml(title)} 共享二维码"
                   style="width:100%;max-width:340px;height:auto;border-radius:16px;box-shadow:0 8px 24px rgba(46,42,39,0.12);border:1px solid var(--border);display:block;margin:0 auto;-webkit-touch-callout:default;">
            `;
          }
          if (saveBtn) saveBtn.disabled = false;
          if (shareBtn) shareBtn.disabled = false;
        } catch (err) {
          if (stageEl) {
            stageEl.innerHTML = `<div style="color:#9f2f24;font-size:13px;text-align:center;">
              所选日期记录较长导致二维码超出容量，请点击左下角「复制分享口令」直接发送给好友导入。
            </div>`;
          }
        }

        if (saveBtn) {
          saveBtn.onclick = async () => {
            if (!currentPoster) return;
            const safeTitle = String(title || '读经记录').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 24);
            const fileName = `同行读经_记录分享_${safeTitle}.png`;
            const mode = await saveQrPosterToAlbum(currentPoster.blob, currentPoster.dataUrl, fileName);
            if (mode === 'gallery') {
              showToast('已保存高清二维码卡片至系统相册（Pictures/同行读经）');
            } else if (mode === 'downloaded') {
              showToast('已下载高清二维码卡片 PNG，可直接发微信或导入');
            }
          };
        }

        if (shareBtn) {
          shareBtn.onclick = async () => {
            if (!currentPoster) return;
            const safeTitle = String(title || '读经记录').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 24);
            const fileName = `同行读经_记录分享_${safeTitle}.png`;
            await shareQrPosterImage(currentPoster.blob, currentPoster.dataUrl, fileName);
          };
        }
      }
    });
  }

  /** 解析二维码/分享码并弹出「确认添加共享计划」预览弹窗（支持 TXDJ1/TXP1 与 TXDJ2 读经记录分享计划） */
  function openJoinCodeConfirmModal(rawCode, opts = {}) {
    try {
      const today = todayKey();
      const isRecShare = isRecordShareCode(rawCode);
      const origPlan = decodePlanShareCode(rawCode, appState.weightMap, isRecShare ? { startDateOverride: today } : {});
      const origStartDate = origPlan.startDate || today;
      const canSwitchToday = !isRecShare && origStartDate !== today;

      let startMode = 'sync'; // 'sync' | 'today'
      let currentPreview = origPlan;

      const buildPreviewContentHtml = (plan) => {
        const summary = getPlanShareSummary(plan);
        const dup = findDuplicatePlan(plan, appState.v2.plans);
        const previewDays = isRecShare ? plan.schedule : plan.schedule.slice(0, 5);
        return `
          <div class="card" style="background:var(--primary-soft);border-color:var(--primary);margin-bottom:12px;">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px;">
              <div style="font-size:16px;font-weight:700;color:var(--primary);">《${escHtml(summary.title)}》</div>
              <span class="badge">${escHtml(summary.modeTag)}</span>
            </div>
            <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px 12px;font-size:13px;color:var(--ink-secondary);">
              <div>起止日期：<strong>${summary.startDate} 至 ${summary.endDate}</strong></div>
              <div>总读经日：<strong>${summary.totalDays} 天</strong></div>
              <div>总阅读章数：<strong>${summary.totalChapters} 章</strong>（日均 ${summary.avgChaptersPerDay} 章）</div>
              <div>年度折合：<strong>约 ${summary.annualText} 遍/年</strong></div>
            </div>
          </div>
          ${
            dup
              ? `<div style="padding:10px 12px;border-radius:10px;background:rgba(217,119,6,0.12);border:1px solid rgba(217,119,6,0.35);color:#92400e;font-size:13px;margin-bottom:12px;">
                  ⚠️ 你的计划列表中已存在配置与起始日期完全相同的计划《${escHtml(dup.title)}》（${dup.startDate} 开始）。如确需再添加一份，请点击下方「仍要添加」；否则请点击「取消」。
                </div>`
              : ''
          }
          <div style="font-weight:600;font-size:13px;margin-bottom:6px;">${isRecShare ? `完整每日章节预览（共 ${plan.schedule.length} 天）：` : '前 5 天日程预览：'}</div>
          <div class="share-rec-preview-list">
          ${previewDays
            .map(
              (d) => `
            <div style="font-size:13px;padding:6px 10px;border-radius:8px;background:var(--card-subtle);margin-bottom:5px;">
              <div style="display:flex;justify-content:space-between;gap:10px;">
                <span style="white-space:nowrap;">第 ${d.dayNumber} 天（${d.date}）</span>
                <span style="text-align:right;">${d.ranges.map((r) => escHtml(formatRange(r))).join('、')}</span>
              </div>
              ${canPlanShowRemarks(plan) && d.remark ? `<div style="margin-top:4px;font-size:12px;color:var(--ink-secondary);">备注：${escHtml(d.remark)}</div>` : ''}
            </div>`
            )
            .join('')}
          </div>
        `;
      };

      const initDup = findDuplicatePlan(origPlan, appState.v2.plans);

      openModal({
        title: '确认添加共享计划',
        bodyHtml: `
          ${
            isRecShare
              ? `<div class="form-group" style="margin-bottom:12px;">
                  <label class="form-label" for="qrJoinCustomStartDate">起始日期（默认从今天开始，可自由修改）</label>
                  <input type="date" id="qrJoinCustomStartDate" class="form-input" value="${today}">
                </div>`
              : canSwitchToday
              ? `<div class="form-group" style="margin-bottom:12px;">
                  <label class="form-label" style="margin-bottom:6px;">选择起始日期</label>
                  <div style="display:flex;flex-direction:column;gap:6px;">
                    <label style="display:flex;align-items:center;gap:8px;padding:8px 10px;border-radius:9px;background:var(--card-subtle);cursor:pointer;font-size:13px;">
                      <input type="radio" name="qrJoinStartMode" value="sync" checked>
                      <span>保持与分享者一致（<strong>${origStartDate}</strong> 开始，每天进度完全同步）</span>
                    </label>
                    <label style="display:flex;align-items:center;gap:8px;padding:8px 10px;border-radius:9px;background:var(--card-subtle);cursor:pointer;font-size:13px;">
                      <input type="radio" name="qrJoinStartMode" value="today">
                      <span>改为从今天开始（<strong>${today}</strong> 开始）</span>
                    </label>
                  </div>
                </div>`
              : ''
          }
          <div id="joinPreviewDynamicArea">
            ${buildPreviewContentHtml(origPlan)}
          </div>
        `,
        footHtml: `
          <button type="button" class="btn btn-outline" data-modal-close>取消</button>
          <button type="button" class="btn btn-primary" id="btnConfirmJoinSharedPlan">${initDup ? '仍要添加' : '确认添加计划'}</button>
        `,
        onMount(panel) {
          const dynArea = panel.querySelector('#joinPreviewDynamicArea');
          const confirmBtn = panel.querySelector('#btnConfirmJoinSharedPlan');
          const customDateInput = panel.querySelector('#qrJoinCustomStartDate');

          if (customDateInput) {
            customDateInput.onchange = () => {
              const nextDate = customDateInput.value || today;
              currentPreview = decodePlanShareCode(rawCode, appState.weightMap, {
                startDateOverride: nextDate
              });
              if (dynArea) dynArea.innerHTML = buildPreviewContentHtml(currentPreview);
              const dupNow = findDuplicatePlan(currentPreview, appState.v2.plans);
              if (confirmBtn) confirmBtn.textContent = dupNow ? '仍要添加' : '确认添加计划';
            };
          }

          panel.querySelectorAll('input[name="qrJoinStartMode"]').forEach((radio) => {
            radio.onchange = () => {
              startMode = radio.value;
              currentPreview = decodePlanShareCode(rawCode, appState.weightMap, {
                startDateOverride: startMode === 'today' ? today : origStartDate
              });
              if (dynArea) dynArea.innerHTML = buildPreviewContentHtml(currentPreview);
              const dupNow = findDuplicatePlan(currentPreview, appState.v2.plans);
              if (confirmBtn) confirmBtn.textContent = dupNow ? '仍要添加' : '确认添加计划';
            };
          });

          confirmBtn.onclick = () => {
            // 分配全新唯一本地 ID，绝不覆盖现有计划或历史记录
            const freshPlan = {
              ...currentPreview,
              id: 'plan_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
              createdAt: new Date().toISOString()
            };
            updateV2(
              (v2) => ({
                ...v2,
                plans: [freshPlan, ...v2.plans],
                activePlanId: freshPlan.id
              }),
              { silent: true }
            );
            if (window.location.hash.startsWith('#join=')) {
              history.replaceState(null, '', window.location.pathname + window.location.search);
            }
            closeModal();
            appState.planSubTab = 'my';
            navigateTab('plans');
            showToast(`已成功添加共享计划《${freshPlan.title}》！`);
          };
        }
      });
    } catch (err) {
      showToast(err.message || '该二维码不是有效的读经计划码');
    }
  }

  /** 打开「落后一键追赶」弹窗 */
  function openCatchUpModal(planId) {
    const plan = appState.v2.plans.find((p) => p.id === planId);
    if (!plan) return;
    const evalInfo = evaluatePlanProgress(plan, todayKey());

    openModal({
      title: `落后一键追赶 · ${plan.title}`,
      bodyHtml: `
        <p style="margin:0 0 14px;font-size:14px;color:var(--ink-secondary);">
          当前有 <strong>${evalInfo.missedDays.length}</strong> 个历史计划日尚未完成。请选择最适合你当下节奏的调整方式：
        </p>
        <div style="display:flex;flex-direction:column;gap:10px;">
          <button type="button" class="card" style="text-align:left;margin:0;cursor:pointer;border-color:var(--primary);" data-cu-mode="shift">
            <div style="font-weight:700;color:var(--primary);margin-bottom:3px;">🌱 方式一：顺延后续日程（推荐）</div>
            <div class="card-sub">保留所有已完成记录，将未读完的那几天原封不动顺延到从今天开始，每日阅读量不增加。</div>
          </button>
          <button type="button" class="card" style="text-align:left;margin:0;cursor:pointer;" data-cu-mode="jumpToday">
            <div style="font-weight:700;margin-bottom:3px;">✨ 方式二：直接跳到今日进度</div>
            <div class="card-sub">温和归档过往未读日期（不虚报已读章数，日后仍可随时补读），今天轻装直接读今日排期。</div>
          </button>
          <button type="button" class="card" style="text-align:left;margin:0;cursor:pointer;" data-cu-mode="redistribute">
            <div style="font-weight:700;margin-bottom:3px;">⚖️ 方式三：将未读经文均摊到剩余日期</div>
            <div class="card-sub">保持原计划结束周期尽量不变，把漏读章节均匀分摊到接下来的读经日中。</div>
          </button>
          <button type="button" class="card" style="text-align:left;margin:0;cursor:pointer;" data-cu-mode="markCaughtUp">
            <div style="font-weight:700;margin-bottom:3px;">✓ 方式四：线下已读完，一键补齐历史勾选</div>
            <div class="card-sub">如果你其实已经在纸本圣经读完了只是忘记打卡，将今天之前的排期全部标记为已完成。</div>
          </button>
        </div>
      `,
      onMount(panel) {
        panel.onclick = (ev) => {
          const btn = ev.target.closest('[data-cu-mode]');
          if (!btn) return;
          const mode = btn.dataset.cuMode;
          const updated = applyCatchUp(plan, mode, todayKey(), appState.weightMap);
          updateV2((v2) => ({
            ...v2,
            plans: v2.plans.map((p) => (p.id === plan.id ? updated : p))
          }), { silent: true });
          const td = todayKey();
          appState.planSelectedDate = td;
          appState.planCalMonth = td.slice(0, 7);
          appState.planSelectedDates[plan.id] = td;
          appState.planCalMonths[plan.id] = td.slice(0, 7);
          closeModal();
          renderActiveView();
          showToast(mode === 'shift' ? '已从今天起顺延重排计划！' : mode === 'redistribute' ? '已将未读章节重新均匀分摊！' : '已补齐历史未勾选任务！');
        };
      }
    });
  }

  /** 打开「计划管理（改名、暂停/恢复、重置、删除）」弹窗 */
  function openPlanManageModal(planId) {
    const plan = appState.v2.plans.find((p) => p.id === planId);
    if (!plan) return;

    openModal({
      title: '管理读经计划',
      bodyHtml: `
        <div class="form-group">
          <label class="form-label" for="editPlanTitleInp">修改计划名称</label>
          <div style="display:flex;gap:8px;">
            <input type="text" id="editPlanTitleInp" class="form-input" maxlength="40" value="${escHtml(plan.title)}">
            <button type="button" class="btn btn-primary" id="btnSavePlanTitle">保存名称</button>
          </div>
        </div>
        <div style="display:flex;flex-direction:column;gap:10px;margin-top:16px;padding-top:14px;border-top:1px solid var(--border);">
          <button type="button" class="btn btn-outline btn-block" id="btnTogglePausePlan">
            ${plan.status === 'paused' ? '▶ 恢复进行此计划（未读排期自动顺延）' : '⏸ 暂停此计划（进度冻结，恢复后自动顺延）'}
          </button>
          <button type="button" class="btn btn-outline btn-block" id="btnResetPlanProg">
            ↺ 重置本计划勾选进度（不影响「我的记录」历史流水）
          </button>
          <button type="button" class="btn btn-danger btn-block" id="btnDeletePlan">
            🗑️ 退出并删除此计划
          </button>
        </div>
      `,
      onMount(panel) {
        panel.querySelector('#btnSavePlanTitle').onclick = () => {
          const nextTitle = panel.querySelector('#editPlanTitleInp').value.trim();
          if (!nextTitle) return;
          updateV2((v2) => ({
            ...v2,
            plans: v2.plans.map((p) => (p.id === plan.id ? { ...p, title: nextTitle } : p))
          }));
          closeModal();
          showToast('已更新计划名称');
        };

        panel.querySelector('#btnTogglePausePlan').onclick = () => {
          closeModal();
          togglePausePlan(plan.id);
        };

        panel.querySelector('#btnResetPlanProg').onclick = () => {
          updateV2((v2) => ({
            ...v2,
            plans: v2.plans.map((p) => {
              if (p.id !== plan.id) return p;
              const nextP = { ...p, completedTasks: {}, status: 'active' };
              delete nextP.pausedAt;
              delete nextP.jumpedStartDay;
              return nextP;
            })
          }));
          delete appState.todayPlanDayIndex[plan.id];
          closeModal();
          showToast('已重置该计划勾选进度');
        };

        panel.querySelector('#btnDeletePlan').onclick = () => {
          updateV2((v2) => {
            const remain = v2.plans.filter((p) => p.id !== plan.id);
            return {
              ...v2,
              plans: remain,
              activePlanId: remain[0]?.id || ''
            };
          });
          closeModal();
          showToast(`已移除计划《${plan.title}》`);
        };
      }
    });
  }


  /* ==================== 默想 / 读经心得 辅助函数 (v6.4.3) ==================== */
  function getReflectionText(dateStr) {
    if (!dateStr || !appState.v2 || !appState.v2.reflections) return '';
    const entry = appState.v2.reflections[dateStr];
    if (!entry) return '';
    if (typeof entry === 'string') return entry;
    return String(entry.text || '');
  }

  function saveReflectionText(dateStr, rawText) {
    if (!dateStr) return;
    const text = String(rawText || '');
    const trimmed = text.trim();
    const nextMap = { ...(appState.v2.reflections || {}) };
    if (trimmed) {
      nextMap[dateStr] = { text, updatedAt: new Date().toISOString() };
    } else {
      delete nextMap[dateStr];
    }
    appState.v2 = { ...appState.v2, reflections: nextMap };
    persistV2(appState.v2);
  }

  /** 在读经章节记录正下方渲染默认折叠的「读经心得」入口（无心得时不显示占位） */
  function renderCollapsibleReflectionHtml(dateStr) {
    const text = getReflectionText(dateStr).trim();
    if (!text) return '';
    return `
      <div class="reflection-fold-wrap">
        <button type="button" class="reflection-fold-btn" data-act="toggle-reflection-fold" aria-expanded="false">
          <span>📖 读经心得</span>
          <span class="reflection-fold-arrow">▾</span>
        </button>
        <div class="reflection-fold-body" style="display:none;">
          <div class="reflection-fold-text">${escHtml(text)}</div>
          <div class="reflection-fold-actions">
            <button type="button" class="btn btn-sm btn-outline" data-act="edit-reflection-modal" data-date="${dateStr}">✎ 编辑心得</button>
          </div>
        </div>
      </div>
    `;
  }

  /** 弹出历史/指定日期的「编辑读经心得」窗口 */
  function openEditReflectionModal(dateStr) {
    const existing = getReflectionText(dateStr);
    openModal({
      title: `编辑读经心得 · ${formatFullDate(dateStr)}`,
      bodyHtml: `
        <div class="form-group" style="margin-bottom:0;">
          <label class="form-label" for="modalReflectionTextarea">默想与读经心得（仅保存在本机，不会混入一键复制或计划分享）</label>
          <textarea id="modalReflectionTextarea" class="form-textarea reflection-textarea" rows="6"
                    placeholder="写下这一天的读经心得、感动或祷告...">${escHtml(existing)}</textarea>
        </div>
      `,
      footHtml: `
        <button type="button" class="btn btn-outline" data-modal-close>取消</button>
        <button type="button" class="btn btn-primary" id="btnSaveModalReflection">保存心得</button>
      `,
      onMount(panel) {
        const ta = panel.querySelector('#modalReflectionTextarea');
        const saveBtn = panel.querySelector('#btnSaveModalReflection');
        if (ta) {
          ta.focus();
          ta.setSelectionRange(ta.value.length, ta.value.length);
        }
        if (saveBtn) {
          saveBtn.onclick = () => {
            saveReflectionText(dateStr, ta ? ta.value : '');
            closeModal();
            showToast(ta && ta.value.trim() ? '读经心得已保存' : '已清空该日读经心得');
            renderActiveView();
          };
        }
      }
    });
  }

  /* ==================== 视图 4：「记录」（打卡流水 + 66卷阅读进度 + 划线笔记） ==================== */
  function renderRecordsView(stage) {
    const today = todayKey();
    const stats = computeReadingStats(appState.v1.records, today);
    const bibleTextGroups = getBibleTextHighlightGroups();
    const hlCount = Object.keys(appState.v2.highlights || {}).length + bibleTextGroups.length;
    const notesCount = appState.v2.verseNotes.length + bibleTextGroups.filter((g) => Boolean(g.note)).length;
    const bmCount = (appState.v2.bookmarks || []).length;
    const backupBannerHtml = renderBackupReminderBannerHtml(today);

    const headerHtml = `
      ${backupBannerHtml}
      <div class="page-header" style="margin-bottom:12px;">
        <div>
          <div class="page-eyebrow">MY RECORDS & PROGRESS</div>
          <h2 class="page-title">记录</h2>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
          <button type="button" class="btn btn-soft" data-act="open-export-report-modal">📊 导出报告</button>
          <button type="button" class="btn btn-soft" data-act="open-share-records-modal">📤 分享记录</button>
          <button type="button" class="btn btn-primary" data-act="open-record-modal" data-date="${today}">＋ 登记打卡</button>
        </div>
      </div>
      <div class="sub-tabs">
        <button type="button" class="sub-tab-btn ${appState.recordSubTab === 'log' ? 'active' : ''}" data-act="set-rec-sub" data-val="log">
          打卡流水 (${stats.days}天)
        </button>
        <button type="button" class="sub-tab-btn ${appState.recordSubTab === 'progress' ? 'active' : ''}" data-act="set-rec-sub" data-val="progress">
          阅读进度 (${stats.percent}%)
        </button>
      </div>
    `;

    if (appState.recordSubTab === 'progress') {
      stage.innerHTML = headerHtml + renderMergedProgressHtml(today);
      bindProgressPeriodEvents(stage);
      return;
    }

    // 子标签 1：打卡月历与流水
    const recMap = new Map(appState.v1.records.map((r) => [r.date, r]));
    const { year, month, cells } = buildMonthGrid(appState.recordCalMonth);
    const selDate = appState.recordSelectedDate || today;
    const selRec = recMap.get(selDate);

    const calCellsHtml = cells
      .map((dStr) => {
        if (!dStr) return `<div class="cal-cell empty"></div>`;
        const hasRec = recMap.has(dStr);
        return `
          <button type="button" class="cal-cell ${hasRec ? 'done' : ''} ${dStr === today ? 'is-today' : ''} ${dStr === selDate ? 'is-selected' : ''}"
                  data-act="pick-rec-date" data-date="${dStr}">
            <span>${Number(dStr.slice(8, 10))}</span>
          </button>
        `;
      })
      .join('');

    const monthRecords = appState.v1.records.filter((r) => r.date.startsWith(appState.recordCalMonth));
    const reflectionsMap = appState.v2.reflections || {};
    const monthRecordDateSet = new Set(monthRecords.map((r) => r.date));
    const monthReflectionOnlyDates = Object.keys(reflectionsMap)
      .filter((d) => d.startsWith(appState.recordCalMonth) && getReflectionText(d).trim() && !monthRecordDateSet.has(d));
    const monthCombinedItems = [
      ...monthRecords.map((rec) => ({ date: rec.date, rec })),
      ...monthReflectionOnlyDates.map((d) => ({ date: d, rec: null }))
    ].sort((a, b) => b.date.localeCompare(a.date));

    stage.innerHTML = `
      ${headerHtml}
      <div class="card" id="recCalendarSwipeCard">
        <div class="cal-header">
          <button type="button" class="btn btn-sm btn-outline" data-act="shift-rec-month" data-delta="-1">‹ 上月</button>
          <strong>${year} 年 ${month} 月 · 读经日历（本月 ${monthRecords.length} 天）</strong>
          <button type="button" class="btn btn-sm btn-outline" data-act="shift-rec-month" data-delta="1">下月 ›</button>
        </div>
        <div class="cal-weekdays">
          <span>日</span><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span>
        </div>
        <div class="cal-grid">${calCellsHtml}</div>

        <div style="margin-top:16px;padding-top:14px;border-top:1px solid var(--border);">
          ${
            selRec
              ? `
              <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;">
                <div>
                  <div style="font-weight:700;font-size:15px;">
                    ${formatFullDate(selRec.date)}
                    <span class="badge" style="margin-left:6px;">共 ${countRangeChapters(selRec.ranges)} 章</span>
                  </div>
                  ${renderClickableRangesHtml(selRec.ranges)}
                  ${renderCollapsibleReflectionHtml(selRec.date)}
                </div>
                <button type="button" class="btn btn-sm btn-outline" data-act="open-record-modal" data-date="${selRec.date}">编辑记录</button>
              </div>
            `
              : (() => {
                const activePlansForRec = appState.v2.plans.filter((p) => p.status === 'active');
                const scheduledForSelDate = [];
                for (const plan of activePlansForRec) {
                  const evalInfo = evaluatePlanProgress(plan, today);
                  const dayEntry = evalInfo.byDate.get(selDate);
                  if (dayEntry && Array.isArray(dayEntry.segs) && dayEntry.segs.length > 0) {
                    scheduledForSelDate.push({ plan, dayEntry, totalDays: evalInfo.totalDays });
                  }
                }
                const plansHtml = scheduledForSelDate.length
                  ? `<div class="rec-unlogged-plans">
                      ${scheduledForSelDate
                        .map(
                          ({ plan, dayEntry, totalDays }) => `
                        <div class="rec-unlogged-plan-card">
                          <div class="rec-unlogged-plan-head">
                            <span class="rec-unlogged-plan-title">${escHtml(plan.title)}</span>
                            <span class="badge badge-muted">第 ${dayEntry.dayNumber}/${totalDays} 天</span>
                          </div>
                          <div class="rec-unlogged-seg-list">
                            ${dayEntry.segs
                              .map(
                                (seg) => `
                              <button type="button" class="range-pill range-pill-clickable rec-plan-seg-pill"
                                      data-act="read-plan-seg"
                                      data-plan-id="${plan.id}"
                                      data-day="${seg.dayNumber}"
                                      data-idx="${seg.rangeIdx}">
                                <span>${escHtml(seg.label)}</span>
                                <span class="rec-plan-seg-go" aria-hidden="true">›</span>
                              </button>`
                              )
                              .join('')}
                          </div>
                          ${renderExternalPlanRemarkHtml(plan, dayEntry.remark)}
                        </div>`
                        )
                        .join('')}
                    </div>`
                  : `<div class="rec-no-plan-hint">当天暂无读经计划</div>`;

                return `
              <div class="rec-unlogged-detail">
                <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;">
                  <div style="font-weight:700;font-size:15px;">
                    ${formatFullDate(selDate)}
                    <span class="badge badge-muted" style="margin-left:6px;">未打卡</span>
                  </div>
                  ${
                    selDate <= today
                      ? `<button type="button" class="btn btn-sm btn-soft" data-act="open-record-modal" data-date="${selDate}">＋ 补登这天记录</button>`
                      : ''
                  }
                </div>
                ${plansHtml}
                ${renderCollapsibleReflectionHtml(selDate)}
              </div>
            `;
              })()
          }
        </div>
      </div>

      <div class="card" id="recMonthlyLogCard">
        <div class="card-head">
          <div>
            <h3 class="card-title">${year}年${month}月 打卡流水明细</h3>
            <div class="card-sub">本月共打卡 ${monthRecords.length} 天${monthReflectionOnlyDates.length ? ` · 另含 ${monthReflectionOnlyDates.length} 天纯心得记录` : ''}</div>
          </div>
          <button type="button" class="btn btn-sm btn-soft" data-act="open-record-modal" data-date="${today}">＋ 补登章节</button>
        </div>
        ${
          monthCombinedItems.length
            ? monthCombinedItems
                .map(
                  ({ date, rec }) => `
              <div class="rec-month-log-row" style="padding:10px 0;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;gap:10px;align-items:flex-start;">
                <div style="flex:1;min-width:0;">
                  <div style="font-weight:700;font-size:14px;">
                    ${formatFullDate(date)}
                    ${
                      rec
                        ? `<span class="badge" style="margin-left:6px;">共 ${countRangeChapters(rec.ranges)} 章</span>`
                        : `<span class="badge badge-muted" style="margin-left:6px;">仅读经心得</span>`
                    }
                  </div>
                  ${rec ? renderClickableRangesHtml(rec.ranges) : ''}
                  ${renderCollapsibleReflectionHtml(date)}
                </div>
                <button type="button" class="btn btn-sm btn-outline" data-act="open-record-modal" data-date="${date}">${rec ? '编辑' : '＋ 补登章节'}</button>
              </div>`
                )
                .join('')
            : `<div class="empty-box" style="padding:18px;">${year}年${month}月暂无打卡或心得记录</div>`
        }
      </div>
    `;

    // 绑定日历卡片左右轻扫切换月份手势
    const calCard = stage.querySelector('#recCalendarSwipeCard');
    if (calCard) {
      let sx = 0;
      calCard.addEventListener('touchstart', (e) => { sx = e.touches[0]?.clientX || 0; }, { passive: true });
      calCard.addEventListener('touchend', (e) => {
        const dx = (e.changedTouches[0]?.clientX || 0) - sx;
        if (Math.abs(dx) > 75) {
          appState.recordCalMonth = shiftMonth(appState.recordCalMonth, dx < 0 ? 1 : -1);
          renderActiveView();
        }
      }, { passive: true });
    }
  }

  /** 获取当前「阅读进度」时间维度起止日期与展示文案 */
  function getProgressPeriodBounds(today = todayKey()) {
    const mode = appState.progressRangeMode || 'all';
    if (mode === 'week') {
      const ws = appState.progressWeekStart || getMondayOfDate(today);
      const we = addDays(ws, 6);
      return { mode, startDate: ws, endDate: we, label: `${ws} ~ ${we}` };
    }
    if (mode === 'month') {
      const ym = appState.progressMonth || today.slice(0, 7);
      const [y, m] = ym.split('-').map(Number);
      const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
      return {
        mode,
        startDate: `${ym}-01`,
        endDate: `${ym}-${String(lastDay).padStart(2, '0')}`,
        label: `${y}年${m}月`
      };
    }
    if (mode === 'year') {
      const y = Number(appState.progressYear) || Number(today.slice(0, 4));
      return {
        mode,
        startDate: `${y}-01-01`,
        endDate: `${y}-12-31`,
        label: `${y}年`
      };
    }
    if (mode === 'custom') {
      let s = appState.progressCustomStart || today.slice(0, 7) + '-01';
      let e = appState.progressCustomEnd || today;
      if (s > e) {
        const tmp = s;
        s = e;
        e = tmp;
      }
      return { mode, startDate: s, endDate: e, label: `${s} ~ ${e}` };
    }
    return { mode: 'all', startDate: '', endDate: '', label: '全部累计' };
  }

  /** 渲染指定书卷列表的一行三列方框进度网格（供旧约 39 卷 / 新约 27 卷独立子页复用） */
  function renderTestamentBooksGridHtml(booksList) {
    return `
      <div class="card-sub" style="margin-bottom:10px;">点击任意书卷方框可展开各章打卡详情，点击章号直接进入圣经阅读器：</div>
      <div class="books-progress-grid">
        ${booksList
          .map((b) => {
            const isExp = appState.expandedBookId === b.id;
            let chipsHtml = '';
            if (isExp) {
              chipsHtml = `
                <div class="chapter-chips-wrap">
                  ${Array.from({ length: b.chapters }, (_, i) => {
                    const ch = i + 1;
                    const cnt = b.counts[ch] || 0;
                    const isRead = cnt > 0;
                    return `<button type="button" class="ch-chip ${isRead ? 'read' : ''}" data-act="jump-verse" data-book="${b.id}" data-ch="${ch}" data-v="1" title="点击阅读 ${b.name} ${ch}${b.unit}（累计已读 ${cnt} 次）">${ch}${cnt > 1 ? `<sup class="ch-chip-cnt">×${cnt}</sup>` : ''}</button>`;
                  }).join('')}
                </div>
              `;
            }
            return `
              <div class="book-prog-card ${b.done ? 'done' : ''} ${b.overDone ? 'over-100' : ''}" style="${isExp ? 'grid-column: 1 / -1;' : ''}" data-act="toggle-exp-book" data-book="${b.id}">
                <div class="book-prog-head">
                  <span class="book-prog-name ${b.name.length >= 5 ? 'is-long-name' : ''}">${escHtml(b.name)}</span>
                  <span class="book-prog-pct ${b.overDone ? 'is-over' : b.done ? 'is-done' : ''}">${b.pct}%</span>
                </div>
                <div class="progress-track"><div class="progress-fill" style="width:${b.barPct}%"></div></div>
                <div class="book-prog-meta">
                  <span>${b.readCount}/${b.chapters}${b.unit}</span>
                  ${b.overDone ? '<span class="book-prog-full-tag">★ 超遍</span>' : b.done ? '<span class="book-prog-full-tag">✓ 满遍</span>' : ''}
                </div>
                ${chipsHtml}
              </div>
            `;
          })
          .join('')}
      </div>
    `;
  }

  /** 子标签 2：精简版阅读进度（旧约/新约点击进入分卷方框页；周/月/年/自定义简洁统计视图） */
  function renderMergedProgressHtml(today = todayKey()) {
    // 1. 若已点进「旧约 39 卷」或「新约 27 卷」子页面
    if (appState.progressTestamentView === '旧约' || appState.progressTestamentView === '新约') {
      const targetTestament = appState.progressTestamentView;
      const allStats = computePeriodProgressStats(appState.v1.records, {});
      const list = allStats.bookProgress.filter((b) => b.testament === targetTestament);
      const isOt = targetTestament === '旧约';
      const totalCh = isOt ? 929 : 260;
      const vol = isOt ? allStats.otVolume : allStats.ntVolume;
      const pct = isOt ? allStats.otPct : allStats.ntPct;
      const barPct = Math.min(100, (vol / totalCh) * 100).toFixed(1);
      const doneCnt = list.filter((b) => b.done).length;

      return `
        <div class="card">
          <div class="card-head" style="margin-bottom:10px;">
            <button type="button" class="btn btn-sm btn-outline" data-act="close-prog-testament">‹ 返回阅读进度</button>
            <span class="badge badge-gold">满遍 ${doneCnt} / ${list.length} 卷</span>
          </div>
          <h3 class="card-title" style="font-size:18px;">${isOt ? '旧约 39 卷（929 章）' : '新约 27 卷（260 章）'}</h3>
          <div style="font-size:24px;font-weight:700;color:var(--primary);margin:6px 0;font-family:'Noto Serif CJK SC',Georgia,serif;">
            ${pct}% <span style="font-size:13.5px;font-weight:500;color:var(--muted);">（累计 ${vol} / ${totalCh} 章次）</span>
          </div>
          <div class="progress-track" style="height:9px;overflow:hidden;">
            <div class="progress-fill" style="width:${barPct}%"></div>
          </div>
        </div>
        ${renderTestamentBooksGridHtml(list)}
      `;
    }

    const bounds = getProgressPeriodBounds(today);
    const pStats = computePeriodProgressStats(appState.v1.records, {
      startDate: bounds.startDate,
      endDate: bounds.endDate
    });
    const recMap = new Map(appState.v1.records.map((r) => [r.date, r]));

    const periodTabsHtml = `
      <div class="progress-period-tabs" role="tablist" aria-label="阅读进度时间维度">
        ${[
          ['all', '全部累计'],
          ['week', '周记录'],
          ['month', '月记录'],
          ['year', '年记录'],
          ['custom', '自定义']
        ]
          .map(
            ([m, lbl]) =>
              `<button type="button" class="picker-cat-btn ${bounds.mode === m ? 'active' : ''}" data-act="set-prog-range-mode" data-val="${m}">${lbl}</button>`
          )
          .join('')}
      </div>
    `;

    // 模式 A：全部累计（极简：总进度 + 可点击进入的「旧约 39 卷」与「新约 27 卷」大卡片）
    if (bounds.mode === 'all') {
      const otBar = Math.min(100, (pStats.otVolume / 929) * 100).toFixed(1);
      const ntBar = Math.min(100, (pStats.ntVolume / 260) * 100).toFixed(1);
      return `
        <div class="card progress-period-card">
          ${periodTabsHtml}
          <div style="display:flex;justify-content:space-between;align-items:flex-end;flex-wrap:wrap;gap:10px;margin-top:4px;">
            <div>
              <div class="card-sub">全本圣经累计阅读统计（满遍可超 100%）</div>
              <div style="font-size:26px;font-weight:700;color:var(--primary);font-family:'Noto Serif CJK SC',Georgia,serif;">
                ${pStats.percent}% <span style="font-size:13.5px;font-weight:500;color:var(--muted);">（累计 ${pStats.volume} / ${TOTAL_CHAPTERS} 章 · 打卡 ${pStats.days} 天）</span>
              </div>
            </div>
            <div class="badge badge-gold">满遍 ${pStats.completedBooks} / 66 卷</div>
          </div>
          <div class="progress-track" style="height:10px;overflow:hidden;">
            <div class="progress-fill" style="width:${pStats.barPercent}%"></div>
          </div>
        </div>

        <div class="testament-entry-grid">
          <button type="button" class="card testament-entry-card" data-act="open-prog-testament" data-val="旧约">
            <div class="testament-entry-head">
              <strong>旧约 39 卷</strong>
              <span class="testament-entry-cta">查看全部 39 卷 ›</span>
            </div>
            <div class="testament-entry-num">${pStats.otPct}% <span>累计 ${pStats.otVolume} / 929 章</span></div>
            <div class="progress-track" style="height:7px;overflow:hidden;"><div class="progress-fill" style="width:${otBar}%"></div></div>
          </button>

          <button type="button" class="card testament-entry-card" data-act="open-prog-testament" data-val="新约">
            <div class="testament-entry-head">
              <strong>新约 27 卷</strong>
              <span class="testament-entry-cta">查看全部 27 卷 ›</span>
            </div>
            <div class="testament-entry-num">${pStats.ntPct}% <span>累计 ${pStats.ntVolume} / 260 章</span></div>
            <div class="progress-track" style="height:7px;overflow:hidden;"><div class="progress-fill" style="width:${ntBar}%"></div></div>
          </button>
        </div>
      `;
    }

    // 模式 B：周记录（柱状图展示每天读经量，点击任意柱子下方显示当天详细章节）
    if (bounds.mode === 'week') {
      const ws = bounds.startDate;
      const weekDays = Array.from({ length: 7 }, (_, i) => {
        const dStr = addDays(ws, i);
        const rec = recMap.get(dStr);
        const chCnt = rec ? countDayRecordChapters(rec) : 0;
        return { idx: i, date: dStr, weekday: WEEKDAY_NAMES[i], rec, chCnt, isToday: dStr === today };
      });
      const maxCh = Math.max(1, ...weekDays.map((d) => d.chCnt));
      const weekDatesSet = new Set(weekDays.map((d) => d.date));
      const selDate = weekDatesSet.has(appState.progressWeekSelectedDate)
        ? appState.progressWeekSelectedDate
        : weekDatesSet.has(today)
        ? today
        : (weekDays.find((d) => d.chCnt > 0)?.date || ws);
      const selDayObj = weekDays.find((d) => d.date === selDate) || weekDays[0];
      const selRec = selDayObj?.rec || null;

      const barsHtml = weekDays
        .map((d) => {
          const pct = d.chCnt > 0 ? Math.max(16, Math.round((d.chCnt / maxCh) * 100)) : 4;
          const isSel = d.date === selDate;
          return `
            <button type="button"
                    class="prog-bar-col ${d.chCnt > 0 ? 'has-val' : ''} ${d.isToday ? 'is-today' : ''} ${isSel ? 'is-selected' : ''}"
                    data-act="pick-prog-week-date"
                    data-date="${d.date}"
                    aria-label="周${d.weekday} ${d.chCnt}章">
              <span class="prog-bar-val">${d.chCnt > 0 ? `${d.chCnt}章` : '0'}</span>
              <div class="prog-bar-track">
                <div class="prog-bar-fill" style="height:${pct}%;"></div>
              </div>
              <span class="prog-bar-wk">周${d.weekday}</span>
              <span class="prog-bar-dt">${d.date.slice(5)}</span>
            </button>
          `;
        })
        .join('');

      return `
        <div class="card progress-period-card">
          ${periodTabsHtml}
          <div class="progress-period-nav progress-period-nav-lr">
            <button type="button" class="btn btn-sm btn-outline prog-nav-side-btn" data-act="shift-prog-period" data-delta="-1">‹ 上一周</button>
            <div class="progress-period-center">
              <span data-prog-period-label>${escHtml(bounds.label)}</span>
              <button type="button" class="btn btn-sm btn-soft" data-act="reset-prog-period">本周</button>
            </div>
            <button type="button" class="btn btn-sm btn-outline prog-nav-side-btn" data-act="shift-prog-period" data-delta="1">下一周 ›</button>
          </div>
          <div class="prog-simple-kpi">
            <div><strong class="prog-kpi-val">${pStats.volume}</strong><span>本周共读章数</span></div>
            <div><strong class="prog-kpi-val">${pStats.days} / 7</strong><span>本周打卡天数</span></div>
          </div>
        </div>
        <div class="card" id="progWeekSwipeArea">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;gap:8px;">
            <h3 class="card-title" style="margin:0;">本周每日读经量</h3>
            <span class="card-sub">点击柱子查看当天章节</span>
          </div>
          <div class="prog-week-barchart">${barsHtml}</div>
          <div style="margin-top:14px;padding-top:14px;border-top:1px solid var(--border);">
            ${
              selRec
                ? `<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;">
                    <div>
                      <div style="font-weight:700;font-size:15px;">
                        ${formatFullDate(selRec.date)}
                        <span class="badge" style="margin-left:6px;">共 ${countDayRecordChapters(selRec)} 章</span>
                      </div>
                      ${renderClickableRangesHtml(selRec.ranges)}
                      ${renderCollapsibleReflectionHtml(selRec.date)}
                    </div>
                  </div>`
                : `<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
                    <span class="card-sub">${formatFullDate(selDate)} 暂无读经记录</span>
                  </div>`
            }
          </div>
        </div>
      `;
    }

    // 模式 C：月记录（严格 7 列有序月历 + 支持左右滑动切换非本月 + 日历显示每天读经章数）
    if (bounds.mode === 'month') {
      const ym = appState.progressMonth || today.slice(0, 7);
      const { year, month, cells } = buildMonthGrid(ym);
      const selDate =
        appState.progressMonthSelectedDate && appState.progressMonthSelectedDate.startsWith(ym)
          ? appState.progressMonthSelectedDate
          : today.startsWith(ym)
          ? today
          : `${ym}-01`;
      const selRec = recMap.get(selDate);

      const calCellsHtml = cells
        .map((dStr) => {
          if (!dStr) return `<div class="prog-cal-cell empty" aria-hidden="true"></div>`;
          const rec = recMap.get(dStr);
          const chCnt = rec ? countDayRecordChapters(rec) : 0;
          return `
            <button type="button" class="prog-cal-cell ${rec ? 'done' : ''} ${dStr === today ? 'is-today' : ''} ${dStr === selDate ? 'is-selected' : ''}"
                    data-act="pick-prog-month-date" data-date="${dStr}">
              <span class="prog-cal-day">${Number(dStr.slice(8, 10))}</span>
              <span class="prog-cal-ch ${chCnt > 0 ? '' : 'is-zero'}">${chCnt > 0 ? `${chCnt}章` : ''}</span>
            </button>
          `;
        })
        .join('');

      return `
        <div class="card progress-period-card">
          ${periodTabsHtml}
          <div class="progress-period-nav progress-period-nav-lr">
            <button type="button" class="btn btn-sm btn-outline prog-nav-side-btn" data-act="shift-prog-period" data-delta="-1">‹ 上一月</button>
            <div class="progress-period-center">
              <span data-prog-period-label>${year}年${month}月</span>
              <input type="month" id="progMonthPickInp" class="progress-period-picker" value="${escHtml(ym)}" aria-label="选择月份">
              <button type="button" class="btn btn-sm btn-soft" data-act="reset-prog-period">本月</button>
            </div>
            <button type="button" class="btn btn-sm btn-outline prog-nav-side-btn" data-act="shift-prog-period" data-delta="1">下一月 ›</button>
          </div>
          <div class="prog-simple-kpi">
            <div><strong class="prog-kpi-val">${pStats.volume}</strong><span>本月共读章数</span></div>
            <div><strong class="prog-kpi-val">${pStats.days} 天</strong><span>本月打卡天数</span></div>
          </div>
        </div>

        <div class="card" id="progMonthCalSwipeArea">
          <div class="prog-cal-weekdays">
            <span>日</span><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span>
          </div>
          <div class="prog-month-cal-grid">${calCellsHtml}</div>
          <div class="prog-cal-swipe-tip">← 左右滑动日历可查看其他月份记录 →</div>

          <div style="margin-top:12px;padding-top:14px;border-top:1px solid var(--border);">
            ${
              selRec
                ? `<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;">
                    <div>
                      <div style="font-weight:700;font-size:15px;">
                        ${formatFullDate(selRec.date)}
                        <span class="badge" style="margin-left:6px;">共 ${countDayRecordChapters(selRec)} 章</span>
                      </div>
                      ${renderClickableRangesHtml(selRec.ranges)}
                      ${renderCollapsibleReflectionHtml(selRec.date)}
                    </div>
                  </div>`
                : `<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
                    <span class="card-sub">${formatFullDate(selDate)} 暂无读经记录</span>
                  </div>`
            }
          </div>
        </div>
      `;
    }

    // 模式 D：年记录（简洁统计 + 1～12 月卡片网格，点击任意月份跳进该月日历记录）
    if (bounds.mode === 'year') {
      const y = Number(appState.progressYear) || Number(today.slice(0, 4));
      const curYear = Number(today.slice(0, 4));
      const yearOpts = [];
      for (let yr = curYear + 1; yr >= Math.max(2015, curYear - 10); yr--) {
        yearOpts.push(`<option value="${yr}" ${y === yr ? 'selected' : ''}>${yr}年</option>`);
      }

      const monthsHtml = Array.from({ length: 12 }, (_, i) => {
        const mNum = i + 1;
        const ym = `${y}-${String(mNum).padStart(2, '0')}`;
        const mRecs = appState.v1.records.filter((r) => r.date.startsWith(ym));
        const mVol = mRecs.reduce((s, r) => s + countDayRecordChapters(r), 0);
        const isCurMonth = ym === today.slice(0, 7);
        return `
          <button type="button" class="prog-year-month-card ${mRecs.length ? 'has-rec' : ''} ${isCurMonth ? 'is-cur' : ''}"
                  data-act="open-prog-year-month" data-ym="${ym}">
            <div class="pym-head">
              <strong>${mNum} 月</strong>
              <span class="pym-arrow">›</span>
            </div>
            <div class="pym-vol">${mVol} <span>章</span></div>
            <div class="pym-days">打卡 ${mRecs.length} 天</div>
          </button>
        `;
      }).join('');

      return `
        <div class="card progress-period-card">
          ${periodTabsHtml}
          <div class="progress-period-nav progress-period-nav-lr">
            <button type="button" class="btn btn-sm btn-outline prog-nav-side-btn" data-act="shift-prog-period" data-delta="-1">‹ 上一年</button>
            <div class="progress-period-center">
              <span data-prog-period-label>${y}年</span>
              <select id="progYearPickSel" class="progress-period-picker" aria-label="选择年份">${yearOpts.join('')}</select>
              <button type="button" class="btn btn-sm btn-soft" data-act="reset-prog-period">今年</button>
            </div>
            <button type="button" class="btn btn-sm btn-outline prog-nav-side-btn" data-act="shift-prog-period" data-delta="1">下一年 ›</button>
          </div>
          <div class="prog-simple-kpi">
            <div><strong class="prog-kpi-val">${pStats.volume}</strong><span>${y}年共读章数</span></div>
            <div><strong class="prog-kpi-val">${pStats.days} 天</strong><span>${y}年打卡天数</span></div>
          </div>
        </div>
        <div class="card">
          <div class="card-sub" style="margin-bottom:10px;">点击任意月份即可查看该月日历与每日读经记录：</div>
          <div class="prog-year-months-grid">${monthsHtml}</div>
        </div>
      `;
    }

    // 模式 E：自定义时间段（简洁统计 + 区间每日明细）
    const scopedRecs = appState.v1.records.filter(
      (r) => (!bounds.startDate || r.date >= bounds.startDate) && (!bounds.endDate || r.date <= bounds.endDate)
    );
    return `
      <div class="card progress-period-card">
        ${periodTabsHtml}
        <div class="progress-period-nav">
          <div class="progress-custom-range">
            <label class="card-sub" for="progCustomStartInp">开始日期</label>
            <input type="date" id="progCustomStartInp" class="progress-period-picker" value="${escHtml(appState.progressCustomStart)}">
            <span class="card-sub">至</span>
            <label class="card-sub" for="progCustomEndInp">结束日期</label>
            <input type="date" id="progCustomEndInp" class="progress-period-picker" value="${escHtml(appState.progressCustomEnd)}">
          </div>
        </div>
        <div class="prog-simple-kpi">
          <div><strong class="prog-kpi-val">${pStats.volume}</strong><span>区间共读章数</span></div>
          <div><strong class="prog-kpi-val">${pStats.days} 天</strong><span>区间打卡天数</span></div>
        </div>
      </div>

      <div class="card">
        <h3 class="card-title" style="margin-bottom:10px;">区间读经记录（${escHtml(bounds.label)}）</h3>
        ${
          scopedRecs.length
            ? scopedRecs
                .map(
                  (rec) => `
                <div style="padding:10px 0;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;gap:10px;align-items:flex-start;">
                  <div style="flex:1;min-width:0;">
                    <div style="font-weight:700;font-size:14px;">${rec.date} <span class="badge" style="margin-left:6px;">${countDayRecordChapters(rec)} 章</span></div>
                    ${renderClickableRangesHtml(rec.ranges)}
                    ${renderCollapsibleReflectionHtml(rec.date)}
                  </div>
                </div>`
                )
                .join('')
            : '<div class="empty-box" style="padding:18px;">该时间段内暂无读经记录</div>'
        }
      </div>
    `;
  }

  function bindProgressPeriodEvents(stage) {
    const weekInp = stage.querySelector('#progWeekJumpInp');
    if (weekInp) {
      weekInp.onchange = () => {
        if (weekInp.value) {
          appState.progressWeekStart = getMondayOfDate(weekInp.value);
          renderActiveView();
        }
      };
    }
    const monthInp = stage.querySelector('#progMonthPickInp');
    if (monthInp) {
      monthInp.onchange = () => {
        if (monthInp.value && /^\d{4}-\d{2}$/.test(monthInp.value)) {
          appState.progressMonth = monthInp.value;
          renderActiveView();
        }
      };
    }
    const yearSel = stage.querySelector('#progYearPickSel');
    if (yearSel) {
      yearSel.onchange = () => {
        const y = Number(yearSel.value);
        if (Number.isFinite(y)) {
          appState.progressYear = y;
          renderActiveView();
        }
      };
    }
    const csInp = stage.querySelector('#progCustomStartInp');
    const ceInp = stage.querySelector('#progCustomEndInp');
    if (csInp) {
      csInp.onchange = () => {
        if (csInp.value) {
          appState.progressCustomStart = csInp.value;
          renderActiveView();
        }
      };
    }
    if (ceInp) {
      ceInp.onchange = () => {
        if (ceInp.value) {
          appState.progressCustomEnd = ceInp.value;
          renderActiveView();
        }
      };
    }
    const attachHorizontalSwipe = (el, onDelta) => {
      if (!el) return;
      let sx = 0;
      let sy = 0;
      let startTs = 0;
      let lastDx = 0;
      let isHoriz = null;
      el.addEventListener(
        'touchstart',
        (ev) => {
          if (ev.touches.length !== 1) return;
          sx = ev.touches[0].clientX;
          sy = ev.touches[0].clientY;
          startTs = Date.now();
          lastDx = 0;
          isHoriz = null;
          el.style.transition = 'none';
        },
        { passive: true }
      );
      el.addEventListener(
        'touchmove',
        (ev) => {
          if (ev.touches.length !== 1) return;
          const dx = ev.touches[0].clientX - sx;
          const dy = ev.touches[0].clientY - sy;
          if (isHoriz === null && Math.hypot(dx, dy) > 8) {
            isHoriz = Math.abs(dx) > Math.abs(dy) * 1.15;
          }
          if (isHoriz) {
            lastDx = dx;
            const clamped = Math.max(-100, Math.min(100, dx * 0.65));
            el.style.transform = `translate3d(${clamped}px, 0, 0)`;
          }
        },
        { passive: true }
      );
      const finish = (endX) => {
        el.style.transition = 'transform 0.14s cubic-bezier(0.22, 1, 0.36, 1)';
        el.style.transform = '';
        const dx = typeof endX === 'number' ? endX - sx : lastDx;
        const elapsed = Math.max(1, Date.now() - startTs);
        const velocity = Math.abs(dx) / elapsed;
        if (isHoriz && (Math.abs(dx) >= 34 || (Math.abs(dx) >= 18 && velocity >= 0.32))) {
          onDelta(dx < 0 ? 1 : -1);
        }
        isHoriz = null;
      };
      el.addEventListener(
        'touchend',
        (ev) => {
          const t = ev.changedTouches[0];
          finish(t ? t.clientX : sx + lastDx);
        },
        { passive: true }
      );
      el.addEventListener('touchcancel', () => finish(sx), { passive: true });
    };
    attachHorizontalSwipe(stage.querySelector('#progMonthCalSwipeArea'), (delta) => {
      appState.progressMonth = shiftMonth(appState.progressMonth || todayKey().slice(0, 7), delta);
      renderActiveView();
    });
    attachHorizontalSwipe(stage.querySelector('#progWeekSwipeArea'), (delta) => {
      appState.progressWeekStart = addDays(appState.progressWeekStart || getMondayOfDate(todayKey()), delta * 7);
      renderActiveView();
    });
  }

  /** v6.8.4：已取消 JSON 备份自动提醒横幅（手动备份入口保留在「我的 -> 设置与备份」） */
  function renderBackupReminderBannerHtml() {
    return '';
  }

  /** 按 groupId 聚合圣经字符级选词/选句高亮与笔记 */
  function getBibleTextHighlightGroups() {
    return [];
  }

  /** 渲染「我的」页面内的圣经书签卡片（精简去除冗余笔记区与筛选栏，笔记统一在圣经与书籍阅读器内管理） */
  function renderMyBookmarksCardHtml() {
    const bookmarks = (appState.v2.bookmarks || []).filter((bm) => BOOK_MAP[bm.bookId]);
    return `
      <div class="card" style="margin:0 0 14px;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;">
          <h3 class="card-title" style="margin:0;">圣经书签</h3>
          ${bookmarks.length ? `<span class="badge">${bookmarks.length} 个</span>` : ''}
        </div>
        ${
          bookmarks.length
            ? `<div style="display:flex;flex-wrap:wrap;gap:8px;">
                ${bookmarks
                  .map((bm) => {
                    const b = BOOK_MAP[bm.bookId];
                    return `
                      <div class="bookmark-chip-wrap">
                        <button type="button" class="btn btn-sm btn-soft" data-act="jump-verse" data-book="${b.id}" data-ch="${bm.chapter}" data-v="${bm.verse || 1}">
                          🔖 ${escHtml(bm.label || `${b.name} 第${bm.chapter}${b.unit}`)}
                        </button>
                        <button type="button" class="bookmark-chip-del" data-act="delete-bookmark" data-id="${escHtml(bm.id)}" aria-label="移除书签">×</button>
                      </div>
                    `;
                  })
                  .join('')}
               </div>`
            : '<div class="empty-box" style="padding:14px;">在圣经阅读页点击顶部书签图标，即可快速收藏常读章节</div>'
        }
      </div>
    `;
  }

  /** 获取全部非空每日读经心得条目（按日期倒序，附带当日对应所读章节记录） */
  function getAllReflectionEntriesWithChapters() {
    const reflMap = appState.v2.reflections || {};
    const recByDate = new Map((appState.v1.records || []).map((r) => [r.date, r]));
    return Object.keys(reflMap)
      .filter((dt) => /^\d{4}-\d{2}-\d{2}$/.test(dt))
      .map((dt) => {
        const text = getReflectionText(dt).trim();
        if (!text) return null;
        const rec = recByDate.get(dt) || null;
        const ranges = rec && Array.isArray(rec.ranges) ? rec.ranges : [];
        const chaptersCount = rec ? countDayRecordChapters(rec) : 0;
        const rangesText = ranges.map((r) => formatRange(r)).join('、');
        return { date: dt, text, rec, ranges, chaptersCount, rangesText };
      })
      .filter(Boolean)
      .sort((a, b) => b.date.localeCompare(a.date));
  }

  /** 渲染「我的 → 读经心得」独立二级页（按天倒序查看全部心得与当日对应所读章节） */
  function renderMyReflectionsSubpageHtml() {
    const today = todayKey();
    const allEntries = getAllReflectionEntriesWithChapters();
    const kw = (appState.reflectionsSearchQuery || '').trim().toLowerCase();
    const monthFilter = appState.reflectionsMonthFilter || '';

    const usedMonths = [...new Set(allEntries.map((x) => x.date.slice(0, 7)))].sort((a, b) => b.localeCompare(a));
    const filtered = allEntries.filter((item) => {
      if (monthFilter && !item.date.startsWith(monthFilter)) return false;
      if (!kw) return true;
      const hay = `${item.date} ${formatFullDate(item.date)} ${item.rangesText} ${item.text}`.toLowerCase();
      return hay.includes(kw);
    });

    const cardsHtml = filtered.length
      ? filtered
          .map((item) => {
            const isToday = item.date === today;
            const chaptersBlockHtml = item.ranges.length
              ? `
                <div class="reflection-day-chapters">
                  <div class="reflection-day-chapters-head">
                    <span class="reflection-day-chapters-lbl">📚 当日对应章节</span>
                    <span class="badge">${item.chaptersCount} 章</span>
                  </div>
                  ${renderClickableRangesHtml(item.ranges)}
                </div>
              `
              : `
                <div class="reflection-day-chapters is-empty">
                  <span class="card-sub">当日暂未登记所读章节</span>
                  ${
                    item.date <= today
                      ? `<button type="button" class="btn btn-sm btn-soft" data-act="open-record-modal" data-date="${item.date}">＋ 补登章节</button>`
                      : ''
                  }
                </div>
              `;

            return `
              <article class="card reflection-day-card" data-reflection-date="${item.date}">
                <div class="reflection-day-head">
                  <div class="reflection-day-date-wrap">
                    <strong class="reflection-day-date">${escHtml(formatFullDate(item.date))}</strong>
                    ${isToday ? '<span class="badge">今天</span>' : ''}
                  </div>
                  <button type="button" class="btn btn-sm btn-outline" data-act="edit-reflection-modal" data-date="${item.date}">✎ 编辑</button>
                </div>
                ${chaptersBlockHtml}
                <div class="reflection-day-body">${escHtml(item.text)}</div>
              </article>
            `;
          })
          .join('')
      : allEntries.length
        ? '<div class="card empty-box" style="padding:28px 16px;">未找到匹配的读经心得，试试更换关键词或月份筛选</div>'
        : `
          <div class="card empty-box" style="padding:36px 18px;">
            <div style="font-size:32px;margin-bottom:8px;">📖</div>
            <div style="font-weight:700;font-size:15px;color:var(--ink);margin-bottom:6px;">还没有写过每日读经心得</div>
            <p class="card-sub" style="margin:0 0 14px;">在「今日」首页输入框或点击下方按钮，即可写下每日读经亮光与祷告，并自动关联当日所读章节。</p>
            <button type="button" class="btn btn-primary" data-act="edit-reflection-modal" data-date="${today}">✎ 写下今日读经心得</button>
          </div>
        `;

    return `
      ${renderBackupReminderBannerHtml()}
      <div class="me-subpage-topbar me-reflections-topbar">
        <button type="button" class="btn btn-sm btn-soft" data-act="set-settings-sub" data-val="main">‹ 返回我的</button>
        <h2 class="me-subpage-title">读经心得</h2>
        <div style="display:flex;gap:6px;margin-left:auto;">
          <button type="button" class="btn btn-sm btn-primary" data-act="edit-reflection-modal" data-date="${today}">＋ 今日心得</button>
        </div>
      </div>

      <div class="notes-filter-toolbar" style="margin-bottom:12px;">
        <input type="search" id="reflectionsSearchInp" class="form-input" placeholder="搜索心得内容、日期或书卷名…" value="${escHtml(appState.reflectionsSearchQuery || '')}">
        <select id="reflectionsMonthSel" class="form-select" aria-label="按月份筛选">
          <option value="">全部月份 (${allEntries.length})</option>
          ${usedMonths.map((ym) => `<option value="${ym}" ${monthFilter === ym ? 'selected' : ''}>${ym.slice(0, 4)}年${Number(ym.slice(5, 7))}月</option>`).join('')}
        </select>
        <button type="button" class="btn btn-sm btn-soft" data-act="export-reflections-md">⬇️ 导出 MD</button>
      </div>

      ${allEntries.length ? `<div class="card-sub" style="margin:0 2px 10px;">共 ${filtered.length} 篇读经心得（按日期倒序，点击章节胶囊可直接进入圣经阅读）</div>` : ''}

      <div class="reflections-day-list">
        ${cardsHtml}
      </div>
    `;
  }

  function bindReflectionsFilterEvents(stage) {
    const sInp = stage.querySelector('#reflectionsSearchInp');
    const mSel = stage.querySelector('#reflectionsMonthSel');
    let timer = null;
    if (sInp) {
      sInp.oninput = () => {
        appState.reflectionsSearchQuery = sInp.value;
        clearTimeout(timer);
        timer = setTimeout(() => {
          const pos = sInp.selectionStart;
          renderActiveView();
          const newInp = document.getElementById('reflectionsSearchInp');
          if (newInp) {
            newInp.focus();
            if (typeof pos === 'number') newInp.setSelectionRange(pos, pos);
          }
        }, 160);
      };
    }
    if (mSel) {
      mSel.onchange = () => {
        appState.reflectionsMonthFilter = mSel.value;
        renderActiveView();
      };
    }
  }

  /* ==================== 视图 5：「我的」（读经心得入口、圣经书签、提醒、备份恢复） ==================== */
  function renderSettingsView(stage) {
    // 精简设置页 UI：隐藏「外观与护眼主题」与「离线和合本圣经数据包」入口，底层主题与离线圣经加载逻辑保持完整可用
    const SHOW_APPEARANCE_SETTING = false;
    const SHOW_OFFLINE_BIBLE_SETTING = false;
    const curTheme = appState.v2.readerPrefs.theme;
    const cachedPct = Math.min(100, Math.round((appState.cachedBooksCount / 66) * 100));
    const bmCount = (appState.v2.bookmarks || []).filter((bm) => BOOK_MAP[bm.bookId]).length;
    const reflectionsCount = getAllReflectionEntriesWithChapters().length;
    const activeSub =
      appState.settingsSubTab === 'settings'
        ? 'settings'
        : appState.settingsSubTab === 'reflections'
          ? 'reflections'
          : 'main';

    if (activeSub === 'reflections') {
      stage.innerHTML = renderMyReflectionsSubpageHtml();
      bindReflectionsFilterEvents(stage);
      return;
    }

    if (activeSub === 'main') {
      const mainHeaderHtml = `
        ${renderBackupReminderBannerHtml()}
        <div class="page-header" style="margin-bottom:12px;">
          <div>
            <div class="page-eyebrow">MY SPACE</div>
            <h2 class="page-title">我的</h2>
            <p class="page-sub">共 ${reflectionsCount} 篇读经心得 · ${bmCount} 个圣经书签</p>
          </div>
        </div>
      `;
      const reflectionsEntryHtml = `
        <button type="button" class="card me-settings-entry-card me-reflections-entry-card" style="margin:0 0 14px;" data-act="set-settings-sub" data-val="reflections" aria-label="查看每日读经心得与对应章节">
          <div class="me-settings-entry-left">
            <span class="me-settings-entry-icon" aria-hidden="true">📖</span>
            <div class="me-settings-entry-text">
              <div class="me-settings-entry-title">
                <span>读经心得</span>
                <span class="badge" style="margin-left:6px;">${reflectionsCount} 篇</span>
              </div>
              <div class="me-settings-entry-sub">按天查看全部读经心得，并自动附带当日所读章节</div>
            </div>
          </div>
          <span class="me-settings-entry-arrow" aria-hidden="true">›</span>
        </button>
      `;
      const bottomSettingsEntryHtml = `
        <button type="button" class="card me-settings-entry-card" style="margin:14px 0 0;" data-act="set-settings-sub" data-val="settings" aria-label="进入设置与备份">
          <div class="me-settings-entry-left">
            <span class="me-settings-entry-icon" aria-hidden="true">⚙️</span>
            <div class="me-settings-entry-text">
              <div class="me-settings-entry-title">设置与备份</div>
              <div class="me-settings-entry-sub">JSON 数据导出备份与导入恢复</div>
            </div>
          </div>
          <span class="me-settings-entry-arrow" aria-hidden="true">›</span>
        </button>
      `;
      const reminderCardHtml = renderDailyReminderCardHtml();
      const reminderHtml = reminderCardHtml ? `<div style="margin-top:0;">${reminderCardHtml}</div>` : '';
      const versionFootHtml = `<div style="text-align:center;color:var(--muted);font-size:12px;margin:20px 0 8px;opacity:0.78;">Manna v7.3.1 · 新标点和合本（专名号版）</div>`;
      stage.innerHTML = mainHeaderHtml + reflectionsEntryHtml + renderMyBookmarksCardHtml() + reminderHtml + bottomSettingsEntryHtml + versionFootHtml;
      return;
    }

    const subHeaderHtml = `
      ${renderBackupReminderBannerHtml()}
      <div class="me-subpage-topbar">
        <button type="button" class="btn btn-sm btn-soft" data-act="set-settings-sub" data-val="main">‹ 返回我的</button>
        <h2 class="me-subpage-title">设置与备份</h2>
      </div>
    `;

    stage.innerHTML = `
      ${subHeaderHtml}

      ${
        SHOW_APPEARANCE_SETTING
          ? `<div class="card">
              <h3 class="card-title" style="margin-bottom:10px;">🎨 外观与护眼主题</h3>
              <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;">
                ${[
                  ['paper', '纸白日间', '#fffefa', '#26352d'],
                  ['warmpaper', '暖纸护眼', '#FAF6EE', '#2E2A27'],
                  ['sepia', '护眼米黄', '#f8f1e3', '#35291d'],
                  ['night', '静谧夜间', '#1c2420', '#e4e8e3']
                ]
                  .map(
                    ([id, lbl, bg, fg]) => `
                  <button type="button" class="card" style="margin:0;padding:12px;text-align:center;background:${bg};color:${fg};border:2px solid ${curTheme === id ? 'var(--primary)' : 'var(--border)'};"
                          data-act="set-global-theme" data-val="${id}">
                    <strong>${lbl}</strong>
                  </button>`
                  )
                  .join('')}
              </div>
            </div>`
          : ''
      }

      ${
        SHOW_OFFLINE_BIBLE_SETTING
          ? `<div class="card">
              <div class="card-head">
                <div>
                  <h3 class="card-title">📦 离线《和合本》圣经数据包</h3>
                  <div class="card-sub">${
                    window.AndroidHost
                      ? '原生 APK 已完整内置 66 卷离线经文（无需联网即可永久秒开阅读与搜索）'
                      : `本地 IndexedDB 已缓存 ${appState.cachedBooksCount} / 66 卷（${cachedPct}%）`
                  }</div>
                </div>
                <button type="button" class="btn btn-sm btn-primary" data-act="cache-all-bible" ${appState.cachingBusy ? 'disabled' : ''}>
                  ${
                    window.AndroidHost && appState.cachedBooksCount < 66
                      ? '预热全文搜索索引'
                      : appState.cachedBooksCount >= 66
                        ? '✓ 已完整离线缓存'
                        : appState.cachingBusy
                          ? '正在缓存…'
                          : '一键离线下载全本 (3.3MB)'
                  }
                </button>
              </div>
              <div class="progress-track"><div class="progress-fill" style="width:${window.AndroidHost ? Math.max(100, cachedPct) : cachedPct}%"></div></div>
              ${appState.cachingProgressText ? `<div class="card-sub" style="margin-top:8px;">${escHtml(appState.cachingProgressText)}</div>` : ''}
            </div>`
          : ''
      }

      <div class="card">
        <h3 class="card-title" style="margin-bottom:6px;">💾 数据导出备份与导入恢复</h3>
        <p class="card-sub" style="margin:0 0 14px;">
          换手机或清理浏览器缓存前，请先导出 JSON 备份文件。支持无损导入旧版「同行读经 v1」备份及新版全量备份（自动合并历史打卡、计划、划线与笔记）。
        </p>
        <div style="display:flex;gap:10px;flex-wrap:wrap;">
          <button type="button" class="btn btn-primary" data-act="export-backup">⬇️ 导出全量 JSON 备份</button>
          <button type="button" class="btn btn-soft" data-act="open-import-modal">⬆️ 导入恢复 JSON 备份</button>
        </div>
      </div>
    `;
  }

  /** 打开「导入恢复备份」弹窗 */
  function openImportBackupModal() {
    openModal({
      title: '导入恢复个人读经备份',
      bodyHtml: `
        <div class="form-group">
          <label class="form-label" for="backupFileInput">方式一：选择本地备份 .json 文件</label>
          <input type="file" id="backupFileInput" accept=".json,application/json" class="form-input">
        </div>
        <div class="form-group" style="margin-bottom:0;">
          <label class="form-label" for="backupTextInput">方式二：直接粘贴备份 JSON 内容</label>
          <textarea id="backupTextInput" class="form-textarea" rows="5" placeholder='{"schemaVersion":1,"records":[...]}'></textarea>
        </div>
      `,
      footHtml: `
        <button type="button" class="btn btn-outline" data-modal-close>取消</button>
        <button type="button" class="btn btn-primary" id="btnConfirmImportBackup">确认合并导入</button>
      `,
      onMount(panel) {
        const fileInp = panel.querySelector('#backupFileInput');
        const textInp = panel.querySelector('#backupTextInput');

        fileInp.onchange = async () => {
          const f = fileInp.files?.[0];
          if (!f) return;
          textInp.value = await f.text();
        };

        panel.querySelector('#btnConfirmImportBackup').onclick = () => {
          try {
            const res = importFullBackup(textInp.value, appState.v1, appState.v2);
            appState.v1 = res.v1;
            syncNativeReminderState(true);
            appState.v2 = res.v2;
            applyThemeToDom(appState.v2.readerPrefs.theme);
            closeModal();
            renderActiveView();
            showToast(`成功导入恢复！当前共 ${appState.v1.records.length} 天打卡记录`);
          } catch (err) {
            showToast(err.message || '备份文件格式不正确');
          }
        };
      }
    });
  }

  /** 渲染当前激活的主栏目 */
  function renderActiveView(mountOpts = {}) {
    const stage = document.getElementById('mainStage');
    if (!stage) return;
    syncThemePills();

    const isSameTab = appState.lastRenderedTab === appState.activeTab && appState.activeTab !== 'bible';
    const savedScrollY = isSameTab ? (window.scrollY || window.pageYOffset || 0) : 0;
    appState.lastRenderedTab = appState.activeTab;

    if (appState.activeTab === 'bible') {
      readerCtrl.mount(stage, mountOpts);
      return;
    }
    if (appState.activeTab === 'books') {
      booksCtrl.mount(stage);
      return;
    }
    if (appState.activeTab === 'today') {
      renderTodayView(stage);
    } else if (appState.activeTab === 'plans') {
      renderPlansView(stage);
    } else if (appState.activeTab === 'records') {
      renderRecordsView(stage);
    } else if (appState.activeTab === 'settings') {
      renderSettingsView(stage);
    }

    if (isSameTab && savedScrollY > 0) {
      requestAnimationFrame(() => window.scrollTo(0, savedScrollY));
    }
  }

  /* ==================== 全局事件委托绑定 ==================== */
  document.addEventListener('click', async (ev) => {
    const navBtn = ev.target.closest('[data-nav-tab]');
    if (navBtn) {
      if (navBtn.dataset.navTab === 'settings') {
        appState.settingsSubTab = 'main';
      }
      navigateTab(navBtn.dataset.navTab);
      return;
    }

    const gThemeBtn = ev.target.closest('[data-global-theme]');
    if (gThemeBtn) {
      setTheme(gThemeBtn.dataset.globalTheme);
      if (appState.activeTab === 'bible' || appState.activeTab === 'settings' || appState.activeTab === 'books') renderActiveView();
      return;
    }

    const actEl = ev.target.closest('[data-act]');
    if (!actEl) return;
    const act = actEl.dataset.act;

    switch (act) {
      case 'continue-reading': {
        const lr = appState.v2.lastRead || { bookId: 'GEN', chapter: 1 };
        navigateTab('bible', { bookId: lr.bookId, chapter: lr.chapter, planContext: null });
        break;
      }
      case 'jump-daily-verse': {
        ev.stopPropagation();
        const s = Math.max(1, Number(actEl.dataset.vStart || actEl.dataset.v) || 1);
        const e = Math.max(s, Number(actEl.dataset.vEnd) || s);
        const selectVerses = [];
        for (let v = s; v <= e; v++) selectVerses.push(v);
        navigateTab('bible', {
          bookId: actEl.dataset.book,
          chapter: Number(actEl.dataset.ch) || 1,
          focusVerse: s,
          selectVerses,
          planContext: null
        });
        break;
      }
      case 'jump-record-range': {
        ev.stopPropagation();
        openRecordRangeJumpModal(actEl.dataset.book, Number(actEl.dataset.start) || 1, Number(actEl.dataset.end) || 1);
        break;
      }
      case 'jump-verse': {
        ev.stopPropagation();
        navigateTab('bible', {
          bookId: actEl.dataset.book,
          chapter: Number(actEl.dataset.ch) || 1,
          focusVerse: Number(actEl.dataset.v) || 0,
          focusHlGroupId: actEl.dataset.hlGroup || '',
          planContext: null
        });
        break;
      }
      case 'jump-book-hl': {
        ev.stopPropagation();
        const bId = actEl.dataset.bookId;
        const cIdx = Number(actEl.dataset.chIdx) || 0;
        const pIdx = Number(actEl.dataset.pIdx);
        const gid = actEl.dataset.hlGroup || '';
        navigateTab('books', null, { preserveState: true });
        booksCtrl.openBookHighlight(bId, cIdx, gid, Number.isInteger(pIdx) ? pIdx : null);
        break;
      }
      case 'open-record-modal': {
        openRecordEditorModal(actEl.dataset.date || todayKey());
        break;
      }
      case 'go-plans': {
        appState.planSubTab = 'my';
        navigateTab('plans');
        break;
      }
      case 'go-discover-plans': {
        appState.planSubTab = 'discover';
        navigateTab('plans');
        break;
      }
      case 'go-records': {
        appState.recordSubTab = 'log';
        navigateTab('records');
        break;
      }
      case 'go-progress': {
        appState.recordSubTab = 'progress';
        navigateTab('records');
        break;
      }
      case 'go-backup': {
        navigateTab('settings');
        break;
      }
      case 'set-plan-sub': {
        appState.planSubTab = actEl.dataset.val;
        renderActiveView();
        break;
      }
      case 'set-catalog-cat': {
        appState.planCatalogCat = actEl.dataset.val;
        renderActiveView();
        break;
      }
      case 'preview-preset': {
        openPresetPreviewModal(actEl.dataset.tplId);
        break;
      }
      case 'select-active-plan': {
        updateV2((v2) => ({ ...v2, activePlanId: actEl.dataset.planId }));
        break;
      }
      case 'toggle-plan-seg': {
        completePlanSegment(actEl.dataset.planId, Number(actEl.dataset.day), Number(actEl.dataset.idx));
        break;
      }
      case 'read-plan-title': {
        const plan = appState.v2.plans.find((p) => p.id === actEl.dataset.planId);
        if (plan) {
          const today = todayKey();
          const evalInfo = evaluatePlanProgress(plan, today);
          const { jumpTargetEntry } = resolveSmartPendingForPlan(plan, evalInfo, today);
          const targetEntry = jumpTargetEntry || evalInfo.todayEntry || evalInfo.nextPendingEntry;
          if (targetEntry && Array.isArray(targetEntry.segs) && targetEntry.segs.length > 0) {
            const firstUnreadSeg = targetEntry.segs.find((s) => !s.done);
            const targetSeg = firstUnreadSeg || targetEntry.segs[0];
            const targetRange = targetSeg.range || targetSeg;
            const targetCh = firstUnreadSeg ? getFirstUnreadChapterInRange(targetRange) : targetRange.start;
            const focusV = targetCh === targetRange.start && Number.isInteger(targetRange.vStart) ? targetRange.vStart : 0;
            navigateTab('bible', {
              bookId: targetRange.bookId,
              chapter: targetCh,
              focusVerse: focusV,
              planContext: {
                planId: plan.id,
                dayNumber: targetSeg.dayNumber,
                rangeIdx: targetSeg.rangeIdx
              }
            });
          } else {
            showToast('该计划当前暂无可跳转的排期章节');
          }
        }
        break;
      }
      case 'read-plan-seg': {
        const plan = appState.v2.plans.find((p) => p.id === actEl.dataset.planId);
        const dayNum = Number(actEl.dataset.day);
        const rIdx = Number(actEl.dataset.idx);
        const dayObj = plan?.schedule.find((d) => d.dayNumber === dayNum);
        const range = dayObj?.ranges[rIdx];
        if (plan && range) {
          const targetCh = getFirstUnreadChapterInRange(range);
          const focusV = targetCh === range.start && Number.isInteger(range.vStart) ? range.vStart : 0;
          navigateTab('bible', {
            bookId: range.bookId,
            chapter: targetCh,
            focusVerse: focusV,
            planContext: {
              planId: plan.id,
              dayNumber: dayNum,
              rangeIdx: rIdx
            }
          });
        }
        break;
      }
      case 'pick-plan-date': {
        const pid = actEl.dataset.planId;
        const dt = actEl.dataset.date;
        if (pid) {
          appState.planSelectedDates[pid] = dt;
          appState.planCalMonths[pid] = dt.slice(0, 7);
          if (actEl.classList.contains('plan-day-today-btn')) {
            delete appState.planStripScrollLeft[pid];
          }
        }
        appState.planSelectedDate = dt;
        appState.planCalMonth = dt.slice(0, 7);
        renderActiveView();
        break;
      }
      case 'shift-plan-month': {
        const pid = actEl.dataset.planId;
        const delta = Number(actEl.dataset.delta);
        if (pid) {
          const baseYm = appState.planCalMonths[pid] || todayKey().slice(0, 7);
          appState.planCalMonths[pid] = shiftMonth(baseYm, delta);
        } else {
          appState.planCalMonth = shiftMonth(appState.planCalMonth, delta);
        }
        renderActiveView();
        break;
      }
      case 'toggle-plan-cal': {
        const pid = actEl.dataset.planId;
        if (pid) {
          appState.expandedPlanCals[pid] = appState.expandedPlanCals[pid] === false;
          renderActiveView();
        }
        break;
      }
      case 'toggle-pause-plan': {
        const pid = actEl.dataset.planId;
        if (pid) togglePausePlan(pid);
        break;
      }
      case 'delete-plan-direct': {
        const pid = actEl.dataset.planId;
        const plan = appState.v2.plans.find((p) => p.id === pid);
        if (plan) {
          openModal({
            title: '确认删除读经计划',
            bodyHtml: `<p style="margin:0;font-size:14px;line-height:1.65;">确定要移除读经计划<strong>《${escHtml(plan.title)}》</strong>吗？<br><span class="card-sub">移除计划不会删除你在「我的记录」中已打卡的历史读经流水。</span></p>`,
            footHtml: `
              <button type="button" class="btn btn-outline" data-modal-close>取消</button>
              <button type="button" class="btn btn-danger" id="btnConfirmDelPlanDirect">确认删除</button>
            `,
            onMount(panel) {
              panel.querySelector('#btnConfirmDelPlanDirect').onclick = () => {
                updateV2((v2) => {
                  const remain = v2.plans.filter((p) => p.id !== pid);
                  return {
                    ...v2,
                    plans: remain,
                    activePlanId: remain[0]?.id || ''
                  };
                });
                closeModal();
                showToast(`已移除计划《${plan.title}》`);
              };
            }
          });
        }
        break;
      }
      case 'open-speed-adjust': {
        openPlanSpeedAdjustModal(actEl.dataset.planId);
        break;
      }
      case 'open-plan-full-schedule': {
        openPlanFullScheduleModal(actEl.dataset.planId);
        break;
      }
      case 'quick-catchup-shift': {
        const plan = appState.v2.plans.find((p) => p.id === actEl.dataset.planId);
        if (plan) {
          const td = todayKey();
          const updated = applyCatchUp(plan, 'shift', td, appState.weightMap);
          updateV2((v2) => ({
            ...v2,
            plans: v2.plans.map((p) => (p.id === plan.id ? updated : p))
          }), { silent: true });
          appState.planSelectedDate = td;
          appState.planCalMonth = td.slice(0, 7);
          appState.planSelectedDates[plan.id] = td;
          appState.planCalMonths[plan.id] = td.slice(0, 7);
          renderActiveView();
          showToast('🌱 已顺延后续日程，今天轻松接着读！');
        }
        break;
      }
      case 'quick-catchup-jump-today': {
        const plan = appState.v2.plans.find((p) => p.id === actEl.dataset.planId);
        if (plan) {
          const td = todayKey();
          const updated = applyCatchUp(plan, 'jumpToday', td, appState.weightMap);
          updateV2((v2) => ({
            ...v2,
            plans: v2.plans.map((p) => (p.id === plan.id ? updated : p))
          }), { silent: true });
          appState.planSelectedDate = td;
          appState.planCalMonth = td.slice(0, 7);
          appState.planSelectedDates[plan.id] = td;
          appState.planCalMonths[plan.id] = td.slice(0, 7);
          renderActiveView();
          showToast('✨ 已直接对齐到今日进度，轻装继续同行！');
        }
        break;
      }
      case 'open-catchup': {
        openCatchUpModal(actEl.dataset.planId);
        break;
      }
      case 'share-plan-qr': {
        openSharePlanQrModal(actEl.dataset.planId);
        break;
      }
      case 'share-selected-plan-qr': {
        const sel = document.getElementById('qrSharePlanSelect');
        openSharePlanQrModal(sel ? sel.value : '');
        break;
      }
      case 'toggle-reflection-fold': {
        ev.stopPropagation();
        const wrap = actEl.closest('.reflection-fold-wrap');
        const body = wrap && wrap.querySelector('.reflection-fold-body');
        const arrow = actEl.querySelector('.reflection-fold-arrow');
        if (body) {
          const isOpen = body.style.display !== 'none';
          body.style.display = isOpen ? 'none' : 'block';
          actEl.setAttribute('aria-expanded', isOpen ? 'false' : 'true');
          if (arrow) arrow.textContent = isOpen ? '▾' : '▴';
        }
        break;
      }
      case 'edit-reflection-modal': {
        ev.stopPropagation();
        openEditReflectionModal(actEl.dataset.date);
        break;
      }
      case 'open-excel-import-modal': {
        openExcelImportPlanModal();
        break;
      }
      case 'open-export-report-modal': {
        openExportReportModal();
        break;
      }
      case 'open-share-records-modal': {
        openShareRecordsModal();
        break;
      }
      case 'scan-plan-qr-camera': {
        openCameraQrScannerModal();
        break;
      }
      case 'import-plan-qr-album': {
        const fileInp = document.getElementById('planQrAlbumFileInput');
        if (fileInp) {
          fileInp.value = '';
          fileInp.click();
        }
        break;
      }
      case 'share-plan-code': {
        openSharePlanModal(actEl.dataset.planId);
        break;
      }
      case 'manage-plan': {
        openPlanManageModal(actEl.dataset.planId);
        break;
      }
      case 'copy-today-plain': {
        const txt = getTodayPlainCheckinText();
        if (!txt) {
          showToast('今日尚未打卡，阅读到章末打卡或手动登记后即可一键复制');
          break;
        }
        await copyText(txt);
        showToast('已复制今日读经章节');
        break;
      }
      case 'generate-plan-checkin': {
        const txt = getTodayPlainCheckinText(actEl.dataset.planId || '');
        if (!txt) {
          showToast('暂无可生成的今日读经章节');
          break;
        }
        await copyText(txt);
        showToast('已复制今日读经章节');
        break;
      }
      case 'parse-join-code': {
        const inp = document.getElementById('joinShareCodeInput');
        if (!inp || !inp.value.trim()) {
          showToast('请先粘贴分享码或邀请链接');
          return;
        }
        openJoinCodeConfirmModal(inp.value);
        break;
      }
      case 'open-reminder-time-modal': {
        if (isAppleIosDevice()) break;
        openReminderTimePickerModal();
        break;
      }
      case 'toggle-daily-reminder': {
        if (isAppleIosDevice()) break;
        const nextEnabled = !appState.v2.reminder?.enabled;
        const timeVal = appState.v2.reminder?.time || '20:00';
        updateV2((v2) => ({
          ...v2,
          reminder: { ...v2.reminder, enabled: nextEnabled, time: timeVal, lastNotifiedDate: '' }
        }));
        syncNativeReminderState(nextEnabled);
        showToast(nextEnabled ? `已开启每日 ${timeVal} 系统日历提醒` : '已关闭并清除系统日历提醒');
        break;
      }
      case 'request-calendar-perm': {
        syncNativeReminderState(true);
        break;
      }
      case 'resync-calendar-reminder': {
        syncNativeReminderState(true);
        showToast('已重新同步手机系统日历提醒');
        break;
      }
      case 'open-system-calendar': {
        if (window.AndroidHost && typeof window.AndroidHost.openSystemCalendar === 'function') {
          window.AndroidHost.openSystemCalendar();
        }
        break;
      }
      case 'open-app-settings': {
        if (window.AndroidHost && typeof window.AndroidHost.openAppSettings === 'function') {
          window.AndroidHost.openAppSettings();
        }
        break;
      }
      case 'set-rec-sub': {
        appState.recordSubTab = actEl.dataset.val;
        renderActiveView();
        break;
      }
      case 'open-book-notes-tab': {
        navigateTab('books', null, { preserveState: true });
        booksCtrl.openNotesView();
        break;
      }
      case 'set-settings-sub': {
        const nextVal = actEl.dataset.val;
        appState.settingsSubTab =
          nextVal === 'settings' ? 'settings' : nextVal === 'reflections' ? 'reflections' : 'main';
        renderActiveView();
        window.scrollTo(0, 0);
        break;
      }
      case 'pick-rec-date': {
        appState.recordSelectedDate = actEl.dataset.date;
        renderActiveView();
        break;
      }
      case 'shift-rec-month': {
        appState.recordCalMonth = shiftMonth(appState.recordCalMonth, Number(actEl.dataset.delta));
        renderActiveView();
        break;
      }
      case 'shift-today-plan-day': {
        const pid = actEl.dataset.planId;
        const delta = Number(actEl.dataset.delta) || 0;
        const planObj = appState.v2.plans.find((p) => p.id === pid);
        if (planObj && planObj.schedule.length) {
          const curIdx = appState.todayPlanDayIndex[pid] || 0;
          appState.todayPlanDayIndex[pid] = Math.max(0, Math.min(planObj.schedule.length - 1, curIdx + delta));
          renderActiveView();
        }
        break;
      }
      case 'reset-today-plan-day': {
        const pid = actEl.dataset.planId;
        const tIdx = Number(actEl.dataset.targetIdx) || 0;
        if (pid) {
          appState.todayPlanDayIndex[pid] = tIdx;
          renderActiveView();
        }
        break;
      }
      case 'reset-custom-method': {
        appState.customDraft.customMethod = '';
        appState.customMethodsExpanded = false;
        renderActiveView();
        break;
      }
      case 'open-prog-testament': {
        appState.progressTestamentView = actEl.dataset.val || '';
        appState.expandedBookId = '';
        renderActiveView();
        window.scrollTo(0, 0);
        break;
      }
      case 'close-prog-testament': {
        appState.progressTestamentView = '';
        appState.expandedBookId = '';
        renderActiveView();
        window.scrollTo(0, 0);
        break;
      }
      case 'pick-prog-month-date': {
        appState.progressMonthSelectedDate = actEl.dataset.date;
        renderActiveView();
        break;
      }
      case 'pick-prog-week-date': {
        appState.progressWeekSelectedDate = actEl.dataset.date;
        renderActiveView();
        break;
      }
      case 'open-prog-year-month': {
        const ym = actEl.dataset.ym;
        if (ym) {
          appState.progressMonth = ym;
          appState.progressMonthSelectedDate = `${ym}-01`;
          appState.progressRangeMode = 'month';
          renderActiveView();
          window.scrollTo(0, 0);
        }
        break;
      }
      case 'set-prog-range-mode': {
        const nextMode = actEl.dataset.val || 'all';
        appState.progressTestamentView = '';
        appState.progressRangeMode = nextMode;
        const td = todayKey();
        if (nextMode === 'week' && !appState.progressWeekStart) appState.progressWeekStart = getMondayOfDate(td);
        if (nextMode === 'month' && !appState.progressMonth) appState.progressMonth = td.slice(0, 7);
        if (nextMode === 'year' && !appState.progressYear) appState.progressYear = Number(td.slice(0, 4));
        renderActiveView();
        break;
      }
      case 'shift-prog-period': {
        const delta = Number(actEl.dataset.delta) || 0;
        const mode = appState.progressRangeMode;
        if (mode === 'week') {
          appState.progressWeekStart = addDays(appState.progressWeekStart || getMondayOfDate(todayKey()), delta * 7);
        } else if (mode === 'month') {
          appState.progressMonth = shiftMonth(appState.progressMonth || todayKey().slice(0, 7), delta);
        } else if (mode === 'year') {
          appState.progressYear = (Number(appState.progressYear) || Number(todayKey().slice(0, 4))) + delta;
        }
        renderActiveView();
        break;
      }
      case 'reset-prog-period': {
        const td = todayKey();
        const mode = appState.progressRangeMode;
        if (mode === 'week') appState.progressWeekStart = getMondayOfDate(td);
        else if (mode === 'month') appState.progressMonth = td.slice(0, 7);
        else if (mode === 'year') appState.progressYear = Number(td.slice(0, 4));
        renderActiveView();
        break;
      }
      case 'set-prog-filter': {
        appState.progressFilter = actEl.dataset.val;
        renderActiveView();
        break;
      }
      case 'toggle-exp-book': {
        const bid = actEl.dataset.book;
        appState.expandedBookId = appState.expandedBookId === bid ? '' : bid;
        renderActiveView();
        break;
      }
      case 'clear-browse-history': {
        updateV2((v2) => ({ ...v2, browseHistory: [] }));
        showToast('已清空最近浏览记录');
        renderActiveView();
        break;
      }
      case 'set-global-theme': {
        setTheme(actEl.dataset.val);
        renderActiveView();
        break;
      }
      case 'cache-all-bible': {
        if (appState.cachingBusy) return;
        appState.cachingBusy = true;
        appState.cachingProgressText = '正在下载《和合本》66 卷离线数据 (0/66)…';
        renderActiveView();
        try {
          const doneCnt = await cacheEntireBibleOffline((done, total) => {
            appState.cachedBooksCount = done;
            appState.cachingProgressText = `正在缓存至本地 IndexedDB（${done}/${total} 卷）…`;
            if (appState.activeTab === 'settings') renderActiveView();
          });
          appState.cachedBooksCount = doneCnt;
          appState.cachingBusy = false;
          appState.cachingProgressText = '🎉 整本 66 卷《和合本》已完整保存在本机，无网络也能随时顺畅阅读与搜索！';
          renderActiveView();
          showToast('已完成整本圣经离线缓存');
        } catch (err) {
          appState.cachingBusy = false;
          appState.cachingProgressText = '离线缓存中断：' + (err.message || '请重试');
          renderActiveView();
        }
        break;
      }
      case 'toggle-custom-methods': {
        appState.customMethodsExpanded = !appState.customMethodsExpanded;
        renderActiveView();
        break;
      }
      case 'dismiss-backup-reminder': {
        updateV2((v2) => ({ ...v2, backupReminderDismissedDate: todayKey() }));
        break;
      }
      case 'delete-bookmark': {
        const bid = actEl.dataset.id;
        updateV2((v2) => ({
          ...v2,
          bookmarks: (v2.bookmarks || []).filter((x) => x.id !== bid)
        }));
        showToast('已移除书签');
        break;
      }
      case 'delete-book-bookmark': {
        ev.stopPropagation();
        const bid = actEl.dataset.id;
        removeBookBookmark(bid);
        renderActiveView();
        showToast('已取消书签');
        break;
      }
      case 'jump-book-bookmark': {
        ev.stopPropagation();
        const bId = actEl.dataset.bookId;
        const cIdx = Number(actEl.dataset.chIdx) || 0;
        const ratio = Number(actEl.dataset.ratio) || 0;
        navigateTab('books', null, { preserveState: true });
        booksCtrl.openBookBookmark(bId, cIdx, ratio);
        break;
      }
      case 'export-reflections-md': {
        const list = getAllReflectionEntriesWithChapters();
        if (!list.length) {
          showToast('暂无可导出的读经心得');
          break;
        }
        const lines = [`# Manna · 每日读经心得导出 (${todayKey()})`, ''];
        for (const item of list) {
          lines.push(`## ${formatFullDate(item.date)}`);
          if (item.rangesText) {
            lines.push(`- **当日阅读**（共 ${item.chaptersCount} 章）：${item.rangesText}`);
          } else {
            lines.push('- **当日阅读**：未登记章节');
          }
          lines.push('', item.text, '');
        }
        const mdText = lines.join('\n');
        const mdName = `Manna_读经心得导出_${todayKey()}.md`;
        if (window.AndroidHost && typeof window.AndroidHost.exportFile === 'function') {
          window.AndroidHost.exportFile(mdName, mdText, 'text/markdown');
          return;
        }
        const blob = new Blob([mdText], { type: 'text/markdown;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = mdName;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1500);
        showToast('已导出 Markdown 读经心得文件');
        break;
      }
      case 'export-backup': {
        const nowIso = new Date().toISOString();
        updateV2((v2) => ({ ...v2, lastBackupAt: nowIso }), { silent: true });
        const json = exportFullBackup(appState.v1, appState.v2);
        const bkName = `同行读经个人备份_${todayKey()}.json`;
        if (window.AndroidHost && typeof window.AndroidHost.exportFile === 'function') {
          window.AndroidHost.exportFile(bkName, json, 'application/json');
          renderActiveView();
          return;
        }
        const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = bkName;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1500);
        renderActiveView();
        showToast('已导出全量 JSON 备份文件');
        break;
      }
      case 'open-import-modal': {
        openImportBackupModal();
        break;
      }
    }
  });

  // 监听 URL Hash 中的同行共读分享码（如 #join=TXP1_...）
  function checkUrlJoinHash() {
    const h = window.location.hash || '';
    if (h.startsWith('#join=')) {
      const code = decodeURIComponent(h.slice(6));
      if (code) setTimeout(() => openJoinCodeConfirmModal(code), 120);
    }
  }
  window.addEventListener('hashchange', checkUrlJoinHash);

  // 监听相册二维码图片选择事件
  document.addEventListener('change', async (ev) => {
    const target = ev.target;
    if (!target || target.id !== 'planQrAlbumFileInput') return;
    const file = target.files && target.files[0];
    try {
      if (file) await handleAlbumQrFileSelected(file);
    } finally {
      target.value = '';
    }
  });

  // 网页版前台横幅提醒（Android APK 由系统日历接管；iOS 苹果端已移除提醒功能）
  function checkDailyReminderNow() {
    if (window.AndroidHost || isAppleIosDevice()) return;
    const rem = appState.v2.reminder;
    if (!rem?.enabled || !rem.time) return;
    const now = new Date();
    const today = todayKey(now);
    if (rem.lastNotifiedDate === today) return;
    if (hasReadToday()) return;
    const [th, tm] = String(rem.time).split(':').map(Number);
    if (!Number.isFinite(th) || !Number.isFinite(tm)) return;
    const nowMins = now.getHours() * 60 + now.getMinutes();
    const targetMins = th * 60 + tm;
    if (nowMins >= targetMins) {
      updateV2((v2) => ({ ...v2, reminder: { ...v2.reminder, lastNotifiedDate: today } }), { silent: true });
      showInAppReminderPopup('同行读经 · 今日读经提醒', '今天还没有读经打卡哦，点开安静读几章吧。');
    }
  }
  if (!window.AndroidHost && !isAppleIosDevice()) {
    setInterval(checkDailyReminderNow, 15000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') checkDailyReminderNow();
    });
    window.addEventListener('pageshow', checkDailyReminderNow);
    window.addEventListener('focus', checkDailyReminderNow);
  }

  // 键盘无障碍支持：可点击卡片按 Enter / Space 触发
  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter' && ev.key !== ' ') return;
    const roleBtn = ev.target?.closest?.('[role="button"][data-act]');
    if (!roleBtn) return;
    ev.preventDefault();
    roleBtn.click();
  });

  // Android 原生同步完成回调：刷新状态文案
  window.__onCalendarSyncUpdated = function () {
    const pill = document.querySelector('[data-rem-status-pill]');
    if (pill) {
      const rem = appState.v2.reminder || {};
      const timeVal = /^\d{2}:\d{2}$/.test(String(rem.time || '')) ? String(rem.time) : '20:00';
      pill.textContent = getReminderStatusText(Boolean(rem.enabled), timeVal);
    }
  };

  // Android 原生容器从系统设置返回前台时自动刷新日历权限与同步状态
  window.__onAndroidResume = function () {
    if (appState.v2.reminder?.enabled) {
      syncNativeReminderState(false);
    }
    if (appState.activeTab === 'settings' || (appState.activeTab === 'plans' && appState.planSubTab === 'together')) {
      renderActiveView();
    }
  };

  // Android 原生容器物理返回键 / 边缘手势返回处理
  window.__handleAndroidBack = function () {
    if (document.getElementById('globalModalMask')) {
      closeModal();
      return 'handled';
    }
    if (appState.activeTab === 'bible') {
      if (readerCtrl.clearSelectionIfAny && readerCtrl.clearSelectionIfAny()) {
        return 'handled';
      }
      navigateTab(lastNonBibleTab || 'today', null, { preserveState: true });
      return 'handled';
    }
    if (appState.activeTab === 'books') {
      if (booksCtrl.handleBack()) {
        return 'handled';
      }
      navigateTab('today');
      return 'handled';
    }
    if (appState.activeTab === 'settings' && appState.settingsSubTab !== 'main') {
      appState.settingsSubTab = 'main';
      renderActiveView();
      window.scrollTo(0, 0);
      return 'handled';
    }
    if (appState.activeTab !== 'today') {
      navigateTab('today');
      return 'handled';
    }
    return 'none';
  };

  // 注册 Service Worker 支持 PWA 离线访问（原生 APK 容器已走虚拟 HTTPS 离线资产流，无需注册 SW）
  if (
    'serviceWorker' in navigator &&
    location.protocol.startsWith('http') &&
    location.hostname !== 'appassets.local' &&
    !window.AndroidHost
  ) {
    navigator.serviceWorker.register('./personal-sw.js?v=738').catch(() => {});
  }

  // 首次渲染；未开启提醒时不请求权限也不写入系统日历
  renderActiveView();
  if (appState.v2.reminder?.enabled) {
    syncNativeReminderState(false);
  }
  checkDailyReminderNow();
  checkUrlJoinHash();
})();

// v7.0.5：全局屏蔽空白区及非阅读区的长按震动、系统选字与复制菜单；仅允许输入框、圣经经文及属灵书籍正文响应
(function initGlobalLongPressGuard() {
  if (typeof document === 'undefined') return;
  const isReadingOrEditableTarget = (target) => {
    const el = target && target.nodeType === 3 ? target.parentElement : target;
    if (!el || typeof el.closest !== 'function') return false;
    if (el.closest('input, textarea, [contenteditable="true"]')) return true;
    const verseEl = el.closest('.verse-item[data-verse]');
    if (verseEl && (verseEl.textContent || '').trim()) return true;
    const bookPara = el.closest('.book-para');
    if (bookPara && (bookPara.textContent || '').trim()) return true;
    return false;
  };

  document.addEventListener('contextmenu', (e) => {
    const el = e.target && e.target.nodeType === 3 ? e.target.parentElement : e.target;
    if (!el?.closest?.('input, textarea, [contenteditable="true"]')) {
      e.preventDefault();
    }
  });

  document.addEventListener('selectstart', (e) => {
    if (!isReadingOrEditableTarget(e.target)) {
      e.preventDefault();
    }
  });
})();

// iOS Safari 首次打开轻引导：提示「添加到主屏幕」以获得全屏离线 App 体验（已安装或关闭后不再出现）
(function initIosInstallBanner() {
  if (typeof window === 'undefined' || window.AndroidHost) return;
  const ua = navigator.userAgent || '';
  const isIos = /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isStandalone = window.navigator.standalone === true || window.matchMedia?.('(display-mode: standalone)')?.matches;
  if (!isIos || isStandalone) return;
  try {
    if (localStorage.getItem('manna-ios-a2hs-dismissed') === '1') return;
  } catch {}
  setTimeout(() => {
    if (document.getElementById('iosInstallBanner') || document.body.classList.contains('reader-immersive-active')) return;
    const bar = document.createElement('div');
    bar.id = 'iosInstallBanner';
    bar.className = 'ios-a2hs-banner';
    bar.innerHTML = `
      <div class="ios-a2hs-text">
        <strong>添加到主屏幕，像 App 一样全屏离线读经</strong>
        <span>轻点 Safari 底部「分享」图标 → 选择「添加到主屏幕」</span>
      </div>
      <button type="button" class="ios-a2hs-close" aria-label="关闭提示">×</button>
    `;
    bar.querySelector('.ios-a2hs-close')?.addEventListener('click', () => {
      try { localStorage.setItem('manna-ios-a2hs-dismissed', '1'); } catch {}
      bar.remove();
    });
    document.body.appendChild(bar);
  }, 1200);
})();
