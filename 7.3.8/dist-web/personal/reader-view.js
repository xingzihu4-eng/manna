/**
 * 内置完整《和合本》圣经沉浸式阅读器（原生 App 级体验重构版）。
 * 核心特性：
 *   1. 全屏纯净沉浸态：默认隐藏底部导航栏及所有无关按钮，仅保留屏幕最顶部常驻「卷与章名」吸顶栏与圣经正文；
 *   2. 三手势严格解耦：
 *      - 单点正文（Single Tap）：平滑呼出/收起顶部与底部浮层控制栏及主导航栏，滚动正文时自动收起；
 *      - 长按经文（Long Press ~420ms，桌面端兼容右键/长按）：微震反馈并选中经文（随后可点选多节），弹出高亮/笔记/复制/分享浮层；
 *      - 左右滑动（Direction-Locked 1:1 Swipe）：横向三栏（上一章/当前章/下一章）预渲染缓存，GPU 实时跟手平移，支持快速轻扫与慢拖回弹；
 *   3. 双排版模式自由切换并记忆：逐节换行模式 (verse) / 纸书级自然段落连排模式 (paragraph)；
 *   4. 完整展示开源 USFM 提取的分段小标题与平行关联章节胶囊，点击关联章节弹出底部预览抽屉并支持一键跳转。
 */
import {
  BOOKS,
  BOOK_MAP,
  OT_CATEGORIES,
  NT_CATEGORIES,
  todayKey,
  formatFullDate,
  formatRange,
  formatRangeShort,
  getAdjacentChapter,
  matchBookQuery
} from './books-meta.js?v=738';
import { HIGHLIGHT_COLORS } from './storage.js?v=738';
import { setReaderImmersiveState } from './immersive-bar.js?v=738';
import { loadBook, loadChapter, loadNtOtQuotes, searchBible } from './bible-db.js?v=738';
import { renderVerseShareCard, shareOrDownloadImage } from './share-card.js?v=738';

export function escHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** 格式化经文文本，将《和合本》原版【...】小字夹注转为柔和旁注标签 */
function formatVerseHtml(rawText) {
  const safe = escHtml(rawText);
  return safe.replace(/【([^】]+)】/g, '<span class="cuv-inline-note">【$1】</span>');
}

/**
 * 将括号内「有古卷在此有 / 有古卷加」中内嵌的缺失经节号（严格校验等于 vNum + 1 且该章缺失该节）
 * 统一渲染为与普通节号完全一致的上标 <sup class="verse-num embedded-verse-num">N</sup>，
 * 严防误伤正文普通数字、年代/人数、章节交叉注释及平行经文引用。
 */
function formatEmbeddedAncientVerseNum(html, vNum, presentVerses) {
  if (!html || typeof html !== 'string' || !Number.isFinite(vNum) || !presentVerses) return html;
  const nextV = vNum + 1;
  if (presentVerses.has(nextV)) return html;
  const nextStr = String(nextV);
  return html.replace(/（有古卷(?:在此有|加)[^）]*）/g, (noteBlock) => {
    const re = new RegExp(`([有：:“"，,、\\s])(${nextStr})(?![0-9章篇节])([^<）])?`);
    return noteBlock.replace(re, (_, lead, num, nextCh) =>
      nextCh
        ? `${lead}<span class="verse-lead"><sup class="verse-num embedded-verse-num">${num}</sup>${nextCh}</span>`
        : `${lead}<sup class="verse-num embedded-verse-num">${num}</sup>`
    );
  });
}

/**
 * 将行内经节号 <sup> 与紧跟的第 1 个正文可见字局部包裹在 <span class="verse-lead">（white-space: nowrap）内：
 * - 彻底摒弃跨标签 U+2060 (&#8288;) Word Joiner，杜绝其与 WebKit / 分片 WebFont / <u> 标签叠加诱发异常早断行；
 * - 若经文以 <u> / <span class="add"> 或左引号/全角敬称空格开头，安全拆分首字并保持所有标签严格闭合，绝不锁死后续词句。
 */
function bindInlineSupWithFirstChar(supHtml, segHtml) {
  if (!supHtml) return segHtml;
  if (!segHtml) return supHtml;
  const tokens = segHtml.split(/(<[^>]+>)/g).filter(Boolean);
  const openStack = []; // [{ openTag, closeTag }]
  let leadInner = '';
  let capturedVisible = false;
  let capturedPrefixOnly = false;
  let splitDone = false;
  const restTokens = [];

  for (let i = 0; i < tokens.length; i++) {
    const tk = tokens[i];
    if (splitDone) {
      restTokens.push(tk);
      continue;
    }
    if (tk.startsWith('<')) {
      const closeMatch = tk.match(/^<\/([a-zA-Z0-9]+)\s*>$/);
      if (closeMatch) {
        leadInner += tk;
        if (openStack.length) openStack.pop();
      } else {
        const openMatch = tk.match(/^<([a-zA-Z0-9]+)\b[^>]*>$/);
        leadInner += tk;
        if (openMatch && !tk.endsWith('/>')) {
          openStack.push({ openTag: tk, closeTag: `</${openMatch[1]}>` });
        }
      }
      continue;
    }
    // 文本节点：按 Unicode 码点逐字扫描，先抓 1 个可见字符（若为左引号/左括号/全角空格则多抓紧邻的 1 个汉字）
    const chars = Array.from(tk);
    let take = 0;
    while (take < chars.length) {
      const ch = chars[take];
      take++;
      if (!capturedVisible) {
        if (/^[\u3000“‘（《「『]$/.test(ch)) {
          capturedPrefixOnly = true;
          continue;
        }
        capturedVisible = true;
        break;
      }
    }
    leadInner += chars.slice(0, take).join('');
    const tailText = chars.slice(take).join('');
    if (capturedVisible) {
      // 合法闭合当前在 .verse-lead 内仍打开的标签，并在后续正文起点重新打开（若紧接着就是对应闭合标签则省略空标签）
      let closeSuffix = '';
      let reopenPrefix = '';
      for (let k = openStack.length - 1; k >= 0; k--) {
        closeSuffix += openStack[k].closeTag;
      }
      for (let k = 0; k < openStack.length; k++) {
        reopenPrefix += openStack[k].openTag;
      }
      leadInner += closeSuffix;
      if (reopenPrefix) restTokens.push(reopenPrefix);
      if (tailText) restTokens.push(tailText);
      splitDone = true;
    } else if (capturedPrefixOnly && i === tokens.length - 1) {
      // 整段仅含前导符号的极端兜底
      let closeSuffix = '';
      for (let k = openStack.length - 1; k >= 0; k--) closeSuffix += openStack[k].closeTag;
      leadInner += closeSuffix;
      splitDone = true;
    }
  }

  // 循环清理因刚好切在 <u>单字</u> / <span class="add"><u>单字</u></span> 尾部而产生的冗余空标签
  let restHtml = restTokens.join('');
  while (/<(u|span)\b[^>]*><\/\1>/i.test(restHtml)) {
    restHtml = restHtml.replace(/<(u|span)\b[^>]*><\/\1>/gi, '');
  }

  return `<span class="verse-lead">${supHtml}${leadInner}</span>${restHtml}`;
}

// 中文避头标点（严禁落在新行行首）与避尾标点/全角敬称空格（严禁孤悬在行尾）
const CJK_NO_LINE_START_RE = /^[，。、；：！？,.;:!?"”’）)》」』】〕〉\]}…—·]$/;
const CJK_NO_LINE_END_RE = /^[“‘（(《「『【〔〈\[{\u3000]$/;
const ASCII_ALNUM_RE = /^[A-Za-z0-9]$/;
const CJK_OR_FULLWIDTH_RE = /[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef“”‘’…—·]/;

function canSafeCjkBreakBetween(prevCh, nextCh) {
  if (!prevCh || !nextCh) return false;
  if (CJK_NO_LINE_START_RE.test(nextCh)) return false;
  if (CJK_NO_LINE_END_RE.test(prevCh)) return false;
  if (ASCII_ALNUM_RE.test(prevCh) && ASCII_ALNUM_RE.test(nextCh)) return false;
  if (prevCh === ' ' || nextCh === ' ') return false;
  return CJK_OR_FULLWIDTH_RE.test(prevCh) || CJK_OR_FULLWIDTH_RE.test(nextCh);
}

/**
 * 为圣经经文 HTML 的安全中文断行边界注入原生 <wbr> 软断行机会：
 * - 彻底根治部分移动端 WebKit / 定制 Android WebView 对长中文文本节点（尤其是 <u> 专名后含引号/叹号的句段）
 *   未能内部断行而整段回退至前一标签边界、造成行尾大片异常留白的问题；
 * - 严格遵守中文避头尾标点规范，不污染 textContent / 选区复制 / 搜索偏移；
 * - 保护 .verse-lead / <sup> / <button> 内部不断开，且长度 <= 4 的短 <u> 专名内部不插入 <wbr> 以确保下划线绝对连贯。
 */
function injectSafeCjkWbr(html) {
  if (!html || typeof html !== 'string') return html;
  const tokens = html.split(/(<[^>]+>|&[a-zA-Z0-9#]+;)/g).filter(Boolean);
  // 预统计每个 <u>...</u> 的可见字符长度，<= 4 字的短专名内部不插 <wbr>
  const shortUOpenIdx = new Set();
  const uStack = [];
  for (let i = 0; i < tokens.length; i++) {
    const tk = tokens[i];
    if (/^<u\b[^>]*>$/i.test(tk)) {
      uStack.push({ idx: i, len: 0 });
    } else if (/^<\/u\s*>$/i.test(tk)) {
      const top = uStack.pop();
      if (top && top.len <= 4) shortUOpenIdx.add(top.idx);
    } else if (!tk.startsWith('<') && uStack.length) {
      uStack[uStack.length - 1].len += tk.startsWith('&') ? 1 : Array.from(tk).length;
    }
  }

  let out = '';
  let prevCh = '';
  let pendingTags = '';
  let noBreakDepth = 0; // .verse-lead / <sup> / <button> 内部禁插 <wbr>
  let supDepth = 0;     // <sup> 内部数字不覆盖正文 prevCh
  let shortUDepth = 0;  // <= 4 字的 <u> 内部禁插 <wbr>
  const tagStack = [];

  for (let i = 0; i < tokens.length; i++) {
    const tk = tokens[i];
    if (tk.startsWith('<')) {
      const closeMatch = tk.match(/^<\/([a-zA-Z0-9]+)\s*>$/);
      if (closeMatch) {
        const closed = tagStack.pop();
        if (closed) {
          if (closed.noBreak) noBreakDepth--;
          if (closed.isSup) supDepth--;
          if (closed.shortU) shortUDepth--;
        }
        if (pendingTags) pendingTags += tk;
        else out += tk;
      } else {
        const openMatch = tk.match(/^<([a-zA-Z0-9]+)\b[^>]*>$/);
        const isVoid = tk.endsWith('/>') || /^<(?:wbr|br|img|hr|input)\b/i.test(tk);
        if (openMatch && !isVoid) {
          const tagName = openMatch[1].toLowerCase();
          const isSup = tagName === 'sup';
          const isLead = /\bverse-lead\b/.test(tk);
          const isNoBreak = isSup || tagName === 'button' || isLead;
          const isShortU = tagName === 'u' && shortUOpenIdx.has(i);
          // 若即将开启内嵌 .verse-lead（如「有古卷在此有 21至」），且前面已有正文字符而非避尾标点，先在外部放 <wbr>
          if (isLead && noBreakDepth === 0 && shortUDepth === 0 && prevCh && !CJK_NO_LINE_END_RE.test(prevCh) && prevCh !== ' ') {
            if (pendingTags) {
              out += pendingTags;
              pendingTags = '';
            }
            out += '<wbr>';
          }
          tagStack.push({ tagName, noBreak: isNoBreak, isSup, shortU: isShortU });
          if (isNoBreak) noBreakDepth++;
          if (isSup) supDepth++;
          if (isShortU) shortUDepth++;
        }
        pendingTags += tk;
      }
      continue;
    }

    const units = tk.startsWith('&') ? [tk] : Array.from(tk);
    for (let uIdx = 0; uIdx < units.length; uIdx++) {
      const unit = units[uIdx];
      const logicalCh = unit.startsWith('&') ? 'X' : unit;
      const insideProtected = noBreakDepth > 0 || shortUDepth > 0;
      if (uIdx === 0) {
        if (!insideProtected && prevCh && canSafeCjkBreakBetween(prevCh, logicalCh)) {
          out += '<wbr>';
        } else if (
          noBreakDepth === 0 &&
          shortUDepth > 0 &&
          /<u\b/i.test(pendingTags) &&
          prevCh &&
          canSafeCjkBreakBetween(prevCh, logicalCh)
        ) {
          // 刚进入短 <u> 专名前（如「与<u>摩西</u>」），在 <u> 外部保留合法软断行点
          out += '<wbr>';
        }
        if (pendingTags) {
          out += pendingTags;
          pendingTags = '';
        }
        out += unit;
      } else {
        if (!insideProtected && prevCh && canSafeCjkBreakBetween(prevCh, logicalCh)) {
          out += '<wbr>';
        }
        out += unit;
      }
      if (supDepth === 0) prevCh = logicalCh;
    }
  }
  if (pendingTags) out += pendingTags;
  return out;
}

/** 将节号数组压缩为紧凑引用，如 [1,2,3,5] -> "1-3,5" */
export function compactVerseNums(nums) {
  const sorted = [...new Set(nums.map(Number))].sort((a, b) => a - b);
  if (!sorted.length) return '';
  const parts = [];
  let s = sorted[0];
  let e = sorted[0];
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] === e + 1) {
      e = sorted[i];
    } else {
      parts.push(s === e ? `${s}` : `${s}-${e}`);
      s = e = sorted[i];
    }
  }
  parts.push(s === e ? `${s}` : `${s}-${e}`);
  return parts.join(',');
}

export function createReaderController(ctx) {
  // ctx 提供：{ getState, updateV2, setTheme, recordChaptersRead, completePlanSegment, navigateTab, exitReader, showToast, openModal, closeModal }

  const state = {
    bookId: 'GEN',
    chapter: 1,
    // 三栏预渲染缓存：{ bookId, chapter, verses, meta } | null
    prevData: null,
    curData: null,
    nextData: null,
    loading: false,
    error: '',
    // 浮层控制面板显隐（默认 false：全屏纯净沉浸态！）
    controlsOpen: false,
    settingsOpen: false,
    // 长按选中的经文节号集合
    selectedVerses: new Set(),
    focusVerse: 0,
    // 计划跟读上下文：{ planId, dayNumber, rangeIdx } | null
    planContext: null,
    // 选卷选章弹窗内部状态（顶部仅保留「卷」与「章」双标签）
    pickerTab: 'books', // 'books' | 'chapters'
    pickerOtCat: '全部旧约',
    pickerNtCat: '全部新约',
    pickerQuery: '',
    pickerTargetBookId: 'GEN',
    // 全文搜索弹窗状态
    searchQuery: '',
    searchScope: 'all'
  };

  let mountEl = null;
  let shellEl = null;
  let pinTitleBtnEl = null;
  let floatTopEl = null;
  let floatBottomEl = null;
  let viewportEl = null;
  let trackEl = null;
  let panePrevEl = null;
  let paneCurEl = null;
  let paneNextEl = null;
  let dockMountEl = null;

  let loadToken = 0;
  let swipeAnimating = false;
  let ignoreScrollUntil = 0;
  let ttsBarEl = null;
  let ntOtQuotesMap = null;
  const manualUncheckedInSession = new Set();
  const autoCheckedInSession = new Set();
  let shortChapterAutoTimer = null;
  const TTS_RATES = [0.8, 1.0, 1.25, 1.5];
  const ttsState = {
    active: false,
    paused: false,
    rate: 1.0,
    idx: 0,
    verses: [],
    bookId: '',
    chapter: 0
  };

  const CONTROLS_GUARD_MS = 380;
  let controlsOpenedAt = 0;
  let controlsGuardTimer = null;

  function isBottomControlsGuarded() {
    return controlsOpenedAt > 0 && Date.now() - controlsOpenedAt < CONTROLS_GUARD_MS;
  }

  /** 按需展开/收起圣经阅读排版设置面板（仅点击顶部「设置」按钮触发） */
  function setSettingsOpen(open) {
    const next = Boolean(open);
    state.settingsOpen = next;
    if (controlsGuardTimer) {
      clearTimeout(controlsGuardTimer);
      controlsGuardTimer = null;
    }
    if (shellEl) shellEl.classList.toggle('settings-open', next);
    const navSetBtn = shellEl?.querySelector('#readerNavSettingsBtn');
    if (navSetBtn) {
      navSetBtn.classList.toggle('is-active', next);
      navSetBtn.setAttribute('aria-pressed', String(next));
    }
    renderFloatTop();
    if (next) {
      controlsOpenedAt = Date.now();
      if (floatBottomEl) floatBottomEl.classList.add('controls-guard');
      renderFloatBottom();
      controlsGuardTimer = setTimeout(() => {
        controlsGuardTimer = null;
        if (floatBottomEl) floatBottomEl.classList.remove('controls-guard');
      }, CONTROLS_GUARD_MS);
    } else {
      controlsOpenedAt = 0;
      if (floatBottomEl) floatBottomEl.classList.remove('controls-guard');
    }
  }

  /** 切换单点呼出的顶部控制栏与系统状态栏（严禁自动弹出排版设置面板或底部 5 栏导航） */
  function setControlsOpen(open) {
    const next = Boolean(open);
    state.controlsOpen = next;
    if (!next && state.settingsOpen) {
      state.settingsOpen = false;
      if (shellEl) shellEl.classList.remove('settings-open');
    }
    if (controlsGuardTimer) {
      clearTimeout(controlsGuardTimer);
      controlsGuardTimer = null;
    }
    if (shellEl) {
      shellEl.classList.toggle('controls-open', next);
      // v7.1.6：专注模式下呼出顶栏改为穿透效果，始终保留卷章标题可见，不再隐藏 .reader-pin-header
      const pinHeaderEl = shellEl.querySelector('.reader-pin-header');
      if (pinHeaderEl) pinHeaderEl.hidden = false;
    }
    document.body.classList.toggle('bible-controls-open', next);
    const curTheme = ctx.getState?.()?.v2?.readerPrefs?.theme || 'warmpaper';
    setReaderImmersiveState({ active: true, controlsOpen: next, theme: curTheme });
    if (next) {
      renderFloatTop();
    } else {
      controlsOpenedAt = 0;
      if (floatBottomEl) floatBottomEl.classList.remove('controls-guard');
    }
  }

  /** 检查某一章是否已经记录在今天的打卡记录中 */
  function isChapterReadToday(bookId, ch) {
    const { v1 } = ctx.getState();
    const today = todayKey();
    const rec = v1.records.find((r) => r.date === today);
    if (!rec) return false;
    return rec.ranges.some((r) => r.bookId === bookId && ch >= r.start && ch <= r.end);
  }

  /** 检查某计划分段是否今日已全部读完 */
  function isRangeReadToday(range) {
    if (!range) return false;
    for (let c = range.start; c <= range.end; c++) {
      if (!isChapterReadToday(range.bookId, c)) return false;
    }
    return true;
  }

  /** 查找某计划分段中今日第一未读章（若全部已读则返回起始章） */
  function getFirstUnreadChapterInRange(range) {
    if (!range) return 1;
    for (let c = range.start; c <= range.end; c++) {
      if (!isChapterReadToday(range.bookId, c)) return c;
    }
    return range.start;
  }

  /** 解析当前生效的计划跟读信息（自动同步跨段索引，且优先向后查找未完成分段，严禁倒跳回今日起始章） */
  function resolvePlanReadingInfo() {
    if (!state.planContext) return null;
    const { v2 } = ctx.getState();
    const plan = v2.plans.find((p) => p.id === state.planContext.planId);
    if (!plan) {
      state.planContext = null;
      return null;
    }
    const dayObj = plan.schedule.find((d) => d.dayNumber === state.planContext.dayNumber);
    if (!dayObj || !Array.isArray(dayObj.ranges) || !dayObj.ranges.length) {
      state.planContext = null;
      return null;
    }

    let rangeIdx = Number(state.planContext.rangeIdx);
    if (!Number.isInteger(rangeIdx) || !dayObj.ranges[rangeIdx]) {
      rangeIdx = 0;
    }
    let curRange = dayObj.ranges[rangeIdx];
    let inCurrentRange =
      state.bookId === curRange.bookId && state.chapter >= curRange.start && state.chapter <= curRange.end;

    // 若当前章节属于当日计划的另一分段（如跨卷连读），自动同步 rangeIdx，避免误判脱离计划
    if (!inCurrentRange) {
      const matchedIdx = dayObj.ranges.findIndex(
        (r) => state.bookId === r.bookId && state.chapter >= r.start && state.chapter <= r.end
      );
      if (matchedIdx >= 0) {
        rangeIdx = matchedIdx;
        state.planContext = { ...state.planContext, rangeIdx };
        curRange = dayObj.ranges[rangeIdx];
        inCurrentRange = true;
      }
    }

    const segKey = `${dayObj.dayNumber}:${rangeIdx}`;
    const segVal = plan.completedTasks?.[segKey];
    const isSegDone = Boolean(segVal) && segVal !== 'skipped';

    const isSegFinished = (idx) => {
      const v = plan.completedTasks?.[`${dayObj.dayNumber}:${idx}`];
      if (Boolean(v) && v !== 'skipped') return true;
      return isRangeReadToday(dayObj.ranges[idx]);
    };

    // 优先向后查找下一未完成分段，只有后面全部完成时才检查前面仍未读的分段，彻底杜绝回跳起始章
    let nextUnfinishedIdx = -1;
    for (let i = rangeIdx + 1; i < dayObj.ranges.length; i++) {
      if (!isSegFinished(i)) {
        nextUnfinishedIdx = i;
        break;
      }
    }
    if (nextUnfinishedIdx < 0) {
      for (let i = 0; i < rangeIdx; i++) {
        if (!isSegFinished(i)) {
          nextUnfinishedIdx = i;
          break;
        }
      }
    }

    return {
      plan,
      dayObj,
      curRange,
      rangeIdx,
      isSegDone,
      inCurrentRange,
      nextUnfinishedIdx,
      nextRange: nextUnfinishedIdx >= 0 ? dayObj.ranges[nextUnfinishedIdx] : null
    };
  }

  /** 计算当前阅读模式下的上一章 / 下一章位置（计划模式严格按当日排期顺序衔接，含跨卷跳转） */
  function getReaderAdjacentLocation(bookId, chapter, dir) {
    const planInfo = resolvePlanReadingInfo();
    if (planInfo && planInfo.inCurrentRange) {
      const { dayObj, curRange, rangeIdx, nextUnfinishedIdx, nextRange } = planInfo;
      if (dir > 0) {
        if (chapter < curRange.end) {
          return { bookId: curRange.bookId, chapter: chapter + 1, planRangeIdx: rangeIdx };
        }
        if (nextRange && nextUnfinishedIdx >= 0) {
          return {
            bookId: nextRange.bookId,
            chapter: getFirstUnreadChapterInRange(nextRange),
            planRangeIdx: nextUnfinishedIdx
          };
        }
        // 已到当日计划最后一章，禁止横滑越界脱离计划
        return null;
      }
      if (dir < 0) {
        if (chapter > curRange.start) {
          return { bookId: curRange.bookId, chapter: chapter - 1, planRangeIdx: rangeIdx };
        }
        if (rangeIdx > 0) {
          const prevRange = dayObj.ranges[rangeIdx - 1];
          if (prevRange) {
            return { bookId: prevRange.bookId, chapter: prevRange.end, planRangeIdx: rangeIdx - 1 };
          }
        }
        return null;
      }
    }
    return getAdjacentChapter(bookId, chapter, dir);
  }

  /** 将指定章节原始数据打包为标准缓存单元 */
  async function fetchChapterPack(loc) {
    if (!loc) return null;
    for (const cached of [state.prevData, state.curData, state.nextData]) {
      if (cached && cached.bookId === loc.bookId && cached.chapter === loc.chapter && Array.isArray(cached.verses) && cached.verses.length > 0) {
        return {
          ...cached,
          planRangeIdx: loc.planRangeIdx !== undefined ? loc.planRangeIdx : cached.planRangeIdx
        };
      }
    }
    const data = await loadChapter(loc.bookId, loc.chapter);
    return {
      bookId: loc.bookId,
      chapter: loc.chapter,
      verses: data.verses,
      blocks: data.blocks || [],
      planRangeIdx: loc.planRangeIdx
    };
  }

  /** 构建单章正文的 HTML（1:1 原封不动复刻源 HTML 的纸书排版，同时支持切换逐节换行与全部经文交互） */
  function buildChapterHtml(pack, isCurrentPane, paneRole = 'cur') {
    if (!pack) {
      if (paneRole === 'prev' || paneRole === 'next') {
        const adjLoc = getReaderAdjacentLocation(state.bookId, state.chapter, paneRole === 'next' ? 1 : -1);
        if (adjLoc) {
          const adjBook = BOOK_MAP[adjLoc.bookId] || BOOK_MAP.GEN;
          return `
            <div class="reader-pane-inner">
              <div class="empty-box" style="padding-top:120px;font-size:13.5px;">正在加载《${escHtml(adjBook.name)}》第 ${adjLoc.chapter} ${adjBook.unit}…</div>
            </div>
          `;
        }
      }
      const inPlan = Boolean(resolvePlanReadingInfo());
      return `
        <div class="reader-pane-inner">
          <div class="empty-box" style="padding-top:120px;font-size:13.5px;">${inPlan ? '已到达今日计划边界' : '已到达圣经卷首 / 卷末边界'}</div>
        </div>
      `;
    }
    if (!Array.isArray(pack.verses) || pack.verses.length === 0) {
      return `
        <div class="reader-pane-inner">
          <div class="empty-box" style="padding-top:100px;">
            <p style="color:var(--danger);margin-bottom:12px;">经文加载未完成，请点击重试</p>
            <button type="button" class="btn btn-primary" data-ra="retry-load">重新加载</button>
          </div>
        </div>
      `;
    }

    const { v2 } = ctx.getState();
    const prefs = v2.readerPrefs;
    const layoutMode = prefs.layoutMode === 'verse' ? 'verse' : 'paragraph';
    const fontCls = prefs.fontFamily === 'sans' ? 'font-sans' : prefs.fontFamily === 'wenkai' ? 'font-wenkai' : 'font-serif';
    const fontFamilyInline = prefs.fontFamily === 'sans'
      ? '-apple-system, BlinkMacSystemFont, "Noto Sans CJK SC", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif'
      : prefs.fontFamily === 'wenkai'
        ? '"LXGW WenKai Screen", "LXGW WenKai", "Kaiti SC", "STKaiti", "KaiTi", "FangSong", "STFangsong", "DFKai-SB", cursive, serif'
        : '"Noto Serif SC", "Noto Serif CJK", "Source Han Serif SC", "Noto Serif CJK SC", "Songti SC", "STSong", "SimSun", Georgia, serif';
    const fontSizePx = Number(prefs.fontSize) || 20;
    const lineHeightVal = Number.isFinite(Number(prefs.lineHeight)) ? Number(prefs.lineHeight) : 1.8;
    const letterSpacingPx = Number.isFinite(Number(prefs.letterSpacing)) ? Number(prefs.letterSpacing) : 0;
    const bookMeta = BOOK_MAP[pack.bookId] || BOOK_MAP.GEN;

    // 收集该章已有的灵修笔记映射：firstVerse -> noteObject
    const chapterNotes = v2.verseNotes.filter(
      (n) => n.bookId === pack.bookId && Number(n.chapter) === pack.chapter
    );
    const noteByFirstVerse = new Map();
    for (const n of chapterNotes) {
      const firstV = Array.isArray(n.verses) && n.verses.length ? Math.min(...n.verses) : 1;
      noteByFirstVerse.set(firstV, n);
    }

    function getVerseClsAndBadge(vNum, isTail) {
      const ntKey = `${pack.bookId}:${pack.chapter}:${vNum}`;
      const hlObj = v2.highlights[ntKey];
      const hlCls = hlObj?.color ? `hl-${hlObj.color}` : '';
      const selCls = isCurrentPane && state.selectedVerses.has(vNum) ? 'selected' : '';
      const otRefs = isTail && ntOtQuotesMap ? ntOtQuotesMap[ntKey] : null;
      const otQuoteBtn =
        Array.isArray(otRefs) && otRefs.length > 0
          ? `<button type="button" class="cuv-ot-quote-btn" data-ot-quote="${escHtml(ntKey)}" title="查看引用的旧约经文" aria-label="查看引用的旧约经文">○</button>`
          : '';
      const noteItem = isTail ? noteByFirstVerse.get(vNum) : null;
      const noteBadge = noteItem
        ? `<button type="button" class="verse-note-tag" data-note-id="${escHtml(noteItem.id)}" title="查看灵修笔记">✦ 笔记</button>`
        : '';
      return { hlCls, selCls, noteBadge, otQuoteBtn };
    }

    // 收集本章实际存在的所有独立节号，用于精确校验「有古卷在此有/加」括号内嵌缺失节号
    const presentVerses = new Set();
    for (const b of pack.blocks || []) {
      if (b.t === 'para') {
        for (const seg of b.segs || []) {
          if (Number.isFinite(Number(seg.v))) presentVerses.add(Number(seg.v));
        }
      } else if (Number.isFinite(Number(b.v))) {
        presentVerses.add(Number(b.v));
      }
    }
    if (!presentVerses.size && Array.isArray(pack.verses)) {
      for (const item of pack.verses) {
        if (Array.isArray(item) && Number.isFinite(Number(item[0]))) presentVerses.add(Number(item[0]));
      }
    }

    // 清理经文富文本片段中的异常半角空白/换行（保留中文敬称全角空格 　 及英文单词间空格），并规范化括号内古卷加节上标
    function cleanBibleSegHtml(rawHtml, vNum = NaN) {
      if (!rawHtml || typeof rawHtml !== 'string') return '';
      const cleaned = rawHtml
        .replace(/<br\s*\/?>/gi, '')
        .split(/(<[^>]+>)/g)
        .map((part) => {
          if (!part || part.startsWith('<')) return part;
          return part
            .replace(/[\r\n\t]+/g, ' ')
            .replace(/([\u4e00-\u9fff\u3400-\u4dbf\u3001-\u303f\uff00-\uffef]) +/g, '$1')
            .replace(/ +([\u4e00-\u9fff\u3400-\u4dbf\u3001-\u303f\uff00-\uffef])/g, '$1')
            .replace(/ {2,}/g, ' ');
        })
        .join('')
        // 清理紧贴内联标签（如 <span class="add">、<u>）边界的多余半角空格，避免虚点下划线拉宽或断行异常
        .replace(/(<(?:span|u)\b[^>]*>) +/gi, '$1')
        .replace(/ +(<\/(?:span|u)>)/gi, '$1')
        .replace(/([\u4e00-\u9fff\u3400-\u4dbf\u3001-\u303f\uff00-\uffef]) +(<(?:span|u)\b[^>]*>)/gi, '$1$2')
        .replace(/(<\/(?:span|u)>) +([\u4e00-\u9fff\u3400-\u4dbf\u3001-\u303f\uff00-\uffef])/gi, '$1$2')
        .trim();
      return formatEmbeddedAncientVerseNum(cleaned, Number(vNum), presentVerses);
    }

    function formatSectTitleHtml(rawHtml) {
      if (!rawHtml || typeof rawHtml !== 'string') return '';
      return rawHtml.replace(
        /(（[创出利民申书士得撒王代拉尼斯伯诗箴传歌赛耶哀结但何珥摩俄拿弥鸿哈番该亚玛太可路约徒罗林加弗腓西帖提多门来雅彼犹启][^）]*\d+[^）]*）)$/,
        '<span class="cuv-sect-ref">$1</span>'
      );
    }

    function renderRefBlock(b) {
      if (Array.isArray(b.refs) && b.refs.length) {
        const innerLinks = b.refs
          .map(
            (r) =>
              `<button type="button" class="cuv-ref-btn" data-xref="${escHtml(JSON.stringify(r))}">${escHtml(r.label)}</button>`
          )
          .join('；');
        return `<div class="cuv-ref">（${innerLinks}）</div>`;
      }
      return `<div class="cuv-ref">${escHtml(b.raw || '')}</div>`;
    }

    let innerVersesHtml = '';
    if (layoutMode === 'paragraph' && Array.isArray(pack.blocks) && pack.blocks.length) {
      // 默认：100% 原封不动复刻新版源 HTML 的纸书排版（.sect + .ref + .d + .para + .chapnum + .line + .stanza + .selah + <u> + .add）
      innerVersesHtml = pack.blocks
        .map((b, idx) => {
          if (b.t === 'sect') {
            return `<div class="cuv-sect">${formatSectTitleHtml(b.html)}</div>`;
          }
          if (b.t === 'ref') {
            return renderRefBlock(b);
          }
          if (b.t === 'd') {
            return `<div class="cuv-d">${b.html}</div>`;
          }
          if (b.t === 'stanza') {
            return `<div class="cuv-stanza" aria-hidden="true">&nbsp;</div>`;
          }
          if (b.t === 'para') {
            const chapNumHtml = b.chapnum ? `<span class="cuv-chapnum">${b.chapnum}</span>` : '';
            const segsHtml = (b.segs || [])
              .map((seg) => {
                const { hlCls, selCls, noteBadge, otQuoteBtn } = getVerseClsAndBadge(seg.v, Boolean(seg.tail));
                // 使用局部 .verse-lead 绑定节号与首字，并注入符合中文避头尾规范的 <wbr> 软断行机会，跨内核杜绝异常提前换行
                const supHtml = seg.hideSup ? '' : `<sup class="verse-num">${escHtml(seg.sup)}</sup>`;
                const segHtml = cleanBibleSegHtml(seg.html, seg.v);
                const innerBody = injectSafeCjkWbr(bindInlineSupWithFirstChar(supHtml, segHtml));
                return `<span class="verse-item verse-inline ${hlCls} ${selCls}" data-verse="${seg.v}"><span class="verse-text">${innerBody}</span>${otQuoteBtn}${noteBadge}</span>`;
              })
              .join('<wbr>');
            const leadCls = pack.blocks[idx + 1]?.t === 'line' ? ' cuv-para-lead' : '';
            return `<p class="cuv-para${leadCls}">${chapNumHtml}${segsHtml}</p>`;
          }
          if (b.t === 'line') {
            const { hlCls, selCls, noteBadge, otQuoteBtn } = getVerseClsAndBadge(b.v, Boolean(b.tail));
            const chapNumHtml = b.chapnum ? `<span class="cuv-chapnum">${b.chapnum}</span>` : '';
            const supHtml = b.sup ? `<sup class="verse-num">${escHtml(b.sup)}</sup>` : '';
            const lineHtml = injectSafeCjkWbr(cleanBibleSegHtml(b.html, b.v));
            const contCls = b.cont ? ' cuv-line-cont' : '';
            const dropCls = b.chapnum ? ' cuv-line-drop' : '';
            return `<div class="cuv-line${contCls}${dropCls} verse-item ${hlCls} ${selCls}" data-verse="${b.v}">${chapNumHtml}${supHtml}<span class="verse-text">${lineHtml}</span>${otQuoteBtn}${noteBadge}</div>`;
          }
          if (b.t === 'selah') {
            const { hlCls, selCls, noteBadge, otQuoteBtn } = getVerseClsAndBadge(b.v, Boolean(b.tail));
            const selahHtml = cleanBibleSegHtml(b.html, b.v);
            return `<div class="cuv-selah verse-item ${hlCls} ${selCls}" data-verse="${b.v}"><span class="verse-text">${selahHtml}</span>${otQuoteBtn}${noteBadge}</div>`;
          }
          return '';
        })
        .join('');
    } else {
      // 逐节换行模式：同样保留原版 .sect / .ref / .d / .stanza 与内联 <u> / .add，将同节多行诗体合并为单节块
      const out = [];
      let pendingVerse = null;
      const flushPending = () => {
        if (!pendingVerse) return;
        const { v, sup, richParts } = pendingVerse;
        const { hlCls, selCls, noteBadge, otQuoteBtn } = getVerseClsAndBadge(v, true);
        const bodyHtml = injectSafeCjkWbr(cleanBibleSegHtml(richParts.join(''), v));
        out.push(
          `<div class="verse-item verse-block ${hlCls} ${selCls}" data-verse="${v}"><sup class="verse-num">${escHtml(sup)}</sup><span class="verse-text">${bodyHtml}</span>${otQuoteBtn}${noteBadge}</div>`
        );
        pendingVerse = null;
      };
      for (const b of pack.blocks || []) {
        if (b.t === 'sect') {
          flushPending();
          out.push(`<div class="cuv-sect">${formatSectTitleHtml(b.html)}</div>`);
        } else if (b.t === 'ref') {
          flushPending();
          out.push(renderRefBlock(b));
        } else if (b.t === 'd') {
          flushPending();
          out.push(`<div class="cuv-d">${b.html}</div>`);
        } else if (b.t === 'stanza') {
          flushPending();
          out.push(`<div class="cuv-stanza" aria-hidden="true">&nbsp;</div>`);
        } else if (b.t === 'para') {
          for (const seg of b.segs || []) {
            if (pendingVerse && pendingVerse.v === seg.v) {
              pendingVerse.richParts.push(seg.html);
            } else {
              flushPending();
              pendingVerse = { v: seg.v, sup: seg.sup || String(seg.v), richParts: [seg.html] };
            }
          }
        } else if (b.t === 'line') {
          if (pendingVerse && pendingVerse.v === b.v) {
            pendingVerse.richParts.push(b.html);
          } else {
            flushPending();
            pendingVerse = { v: b.v, sup: b.sup || String(b.v), richParts: [b.html] };
          }
        } else if (b.t === 'selah') {
          if (pendingVerse && pendingVerse.v === b.v) {
            pendingVerse.richParts.push(` <span class="cuv-selah-inline">${b.html}</span>`);
          }
        }
      }
      flushPending();
      innerVersesHtml = out.join('');
    }

    const endCheckinHtml = buildChapterEndCheckinHtml(pack.bookId, pack.chapter, isCurrentPane);

    return `
      <div class="reader-pane-inner">
        <div class="verses-container ${fontCls}" style="font-family:${escHtml(fontFamilyInline)};font-size:${fontSizePx}px; line-height:${lineHeightVal}; letter-spacing:${letterSpacingPx}px;">
          ${innerVersesHtml}
        </div>
        ${endCheckinHtml}
      </div>
    `;
  }

  /** 构建章节正文最底部的文档流打卡区（极简状态切换，提供清晰退出/返回入口） */
  function buildChapterEndCheckinHtml(bookId, chapter, isCurrentPane) {
    const bookMeta = BOOK_MAP[bookId] || BOOK_MAP.GEN;
    const readToday = isChapterReadToday(bookId, chapter);
    const planInfo = isCurrentPane ? resolvePlanReadingInfo() : null;
    const nextAdj = getAdjacentChapter(bookId, chapter, 1);

    let subHint = `${bookMeta.name} 第 ${chapter} ${bookMeta.unit}`;
    let nextBtnLabel = nextAdj
      ? `下一${BOOK_MAP[nextAdj.bookId]?.unit || '章'} ›`
      : '';
    let nextAction = nextAdj ? 'chapter-end-next' : '';
    let nextBtnCls = 'btn-outline';

    if (planInfo) {
      const { plan, dayObj, curRange, nextRange } = planInfo;
      subHint = `📖 ${plan.title} · 第 ${dayObj.dayNumber} 天 · ${formatRange(curRange)}`;
      if (planInfo.inCurrentRange && chapter < curRange.end) {
        nextBtnLabel = `下一${bookMeta.unit} ›`;
        nextAction = 'chapter-end-next';
      } else if (planInfo.inCurrentRange && nextRange) {
        nextBtnLabel = `下一段：${formatRangeShort(nextRange)} ›`;
        nextAction = 'chapter-end-next';
      } else {
        // 本计划当天任务已读到最后一章：仅当其他进行中计划「今天」仍有未读任务时才提示下一计划，否则直接「已完成退出」返回首页
        const nextPlanSeg =
          typeof ctx.findNextUnfinishedPlanSegment === 'function'
            ? ctx.findNextUnfinishedPlanSegment(plan.id)
            : null;
        if (nextPlanSeg) {
          nextBtnLabel = '继续阅读下一个计划 ›';
          nextAction = 'chapter-end-next-plan';
          nextBtnCls = 'btn-primary';
        } else {
          nextBtnLabel = '已完成退出';
          nextAction = 'chapter-end-finish-exit';
          nextBtnCls = 'btn-primary';
        }
      }
    }

    return `
      <section class="chapter-end-checkin" data-end-checkin="${bookId}:${chapter}" aria-label="本章阅读打卡">
        <div class="cec-divider"><span>${escHtml(subHint)}</span></div>
        <div class="cec-actions">
          <button type="button"
                  class="btn ${readToday ? 'btn-soft cec-done-btn' : 'btn-primary'} cec-checkin-btn"
                  data-ra="toggle-chapter-read"
                  data-book="${bookId}"
                  data-ch="${chapter}">
            ${readToday ? '本章已读 ✓' : '已阅读本章'}
          </button>
          ${
            nextAction
              ? `<button type="button" class="btn ${nextBtnCls} cec-next-btn" data-ra="${nextAction}">${escHtml(nextBtnLabel)}</button>`
              : ''
          }
        </div>
      </section>
    `;
  }

  /** 局部刷新当前章正文最底部的打卡卡片（严格保持滚动位置，不触发滚动重置） */
  function refreshCurrentChapterEndUi() {
    if (!paneCurEl) return;
    const savedScrollTop = paneCurEl.scrollTop;
    ignoreScrollUntil = Math.max(ignoreScrollUntil, Date.now() + 260);
    const oldEl = paneCurEl.querySelector('.chapter-end-checkin');
    if (oldEl) {
      oldEl.outerHTML = buildChapterEndCheckinHtml(state.bookId, state.chapter, true);
      paneCurEl.scrollTop = savedScrollTop;
    }
    if (state.controlsOpen) {
      renderFloatTop();
    }
  }

  /** 更新最顶部常驻不消失的「卷名与章名」吸顶栏（全机型统一极简显示「书卷名 第X章 ▾」） */
  function renderPinHeader() {
    if (!pinTitleBtnEl) return;
    const bookMeta = BOOK_MAP[state.bookId] || BOOK_MAP.GEN;
    pinTitleBtnEl.innerHTML = `
      <span>${escHtml(bookMeta.name)} 第${state.chapter}${bookMeta.unit}</span>
      <span class="reader-pin-caret">▾</span>
    `;
  }

  /** 更新单点呼出的顶部浮层操作条（纯导航工具栏：退出返回、目录、搜索；严禁在悬浮栏中放置打卡按钮） */
  function renderFloatTop() {
    if (!floatTopEl) return;
    const planInfo = resolvePlanReadingInfo();

    const bookmarked = isCurrentChapterBookmarked();
    const bmCount = (ctx.getState().v2.bookmarks || []).length;
    let planRowHtml = '';
    if (planInfo && planInfo.inCurrentRange) {
      const { plan, dayObj, curRange } = planInfo;
      planRowHtml = `
        <div class="reader-float-top-row reader-float-plan-row">
          <span class="reader-float-plan-pill">
            📖 跟读《${escHtml(plan.title)}》第${dayObj.dayNumber}天 · ${escHtml(formatRange(curRange))}
          </span>
        </div>
      `;
    }

    floatTopEl.innerHTML = `
      <div class="reader-float-top-row reader-float-main-row">
        <div class="reader-float-side reader-float-left">
          <button type="button" class="btn btn-sm btn-outline reader-float-btn" data-ra="exit-reader">‹ 退出</button>
        </div>
        <div class="reader-float-side reader-float-right">
          <button type="button" class="icon-btn reader-float-icon-btn ${bookmarked ? 'is-active' : ''}" title="${bookmarked ? '取消本章书签' : '加入书签'}" aria-label="加入或取消本章书签" data-ra="toggle-bookmark">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="${bookmarked ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>
          </button>
        </div>
      </div>
      ${planRowHtml}
    `;
  }

  /** 更新单点呼出的底部排版快捷设置浮层（行距与字间距完全独立调节） */
  function renderFloatBottom() {
    if (!floatBottomEl) return;
    const { v2 } = ctx.getState();
    const prefs = v2.readerPrefs;
    const layoutMode = prefs.layoutMode === 'verse' ? 'verse' : 'paragraph';
    const curLh = Number.isFinite(Number(prefs.lineHeight)) ? Number(prefs.lineHeight) : 1.8;
    const curLs = Number.isFinite(Number(prefs.letterSpacing)) ? Number(prefs.letterSpacing) : 0;

    const curFont = prefs.fontFamily === 'sans' ? 'sans' : prefs.fontFamily === 'wenkai' ? 'wenkai' : 'serif';
    floatBottomEl.innerHTML = `
      <div class="prefs-panel-head">
        <span class="prefs-panel-title">阅读设置</span>
        <button type="button" class="prefs-panel-close" data-ra="close-settings" aria-label="收起设置">×</button>
      </div>
      <div class="reader-prefs-stack">
        <div class="prefs-section" data-prefs-section="typography">
          <div class="prefs-section-title">排版</div>
          <div class="prefs-row">
            <span class="prefs-label">排版模式</span>
            <div class="prefs-group">
              <button type="button" class="prefs-chip ${layoutMode === 'paragraph' ? 'active' : ''}" data-ra="set-layout" data-val="paragraph">原版纸书</button>
              <button type="button" class="prefs-chip ${layoutMode === 'verse' ? 'active' : ''}" data-ra="set-layout" data-val="verse">逐节换行</button>
            </div>
          </div>
          <div class="prefs-row">
            <span class="prefs-label">经文字号</span>
            <div class="prefs-group">
              ${[
                [16, '小'],
                [18, '标准'],
                [20, '大'],
                [22, '特大'],
                [24, '超大']
              ]
                .map(
                  ([sz, lbl]) =>
                    `<button type="button" class="prefs-chip ${Number(prefs.fontSize) === sz ? 'active' : ''}" data-ra="set-fontsize" data-val="${sz}">${lbl}</button>`
                )
                .join('')}
            </div>
          </div>
          <div class="prefs-row prefs-slider-row">
            <span class="prefs-label">行距</span>
            <div class="prefs-slider-ctrl">
              <button type="button" class="prefs-step-btn" data-ra="step-lineheight" data-delta="-0.1" aria-label="减小行距">−</button>
              <input type="range" class="prefs-range" id="readerLineHeightRange" data-pref-range="lineHeight" min="1.4" max="2.4" step="0.1" value="${curLh.toFixed(1)}" aria-label="行距调节">
              <button type="button" class="prefs-step-btn" data-ra="step-lineheight" data-delta="0.1" aria-label="增大行距">＋</button>
              <span class="prefs-val-badge" data-pref-val="lineHeight">${curLh.toFixed(1)}</span>
            </div>
          </div>
          <div class="prefs-row prefs-slider-row">
            <span class="prefs-label">字间距</span>
            <div class="prefs-slider-ctrl">
              <button type="button" class="prefs-step-btn" data-ra="step-letterspacing" data-delta="-0.5" aria-label="减小字间距">−</button>
              <input type="range" class="prefs-range" id="readerLetterSpacingRange" data-pref-range="letterSpacing" min="0" max="4" step="0.5" value="${curLs.toFixed(1)}" aria-label="字间距调节">
              <button type="button" class="prefs-step-btn" data-ra="step-letterspacing" data-delta="0.5" aria-label="增大字间距">＋</button>
              <span class="prefs-val-badge" data-pref-val="letterSpacing">${curLs.toFixed(1)}px</span>
            </div>
          </div>
          <div class="prefs-row">
            <span class="prefs-label">主题背景</span>
            <div class="prefs-group">
              ${[
                ['paper', '纸白'],
                ['warmpaper', '暖纸护眼'],
                ['sepia', '米黄'],
                ['night', '夜间']
              ]
                .map(
                  ([id, lbl]) =>
                    `<button type="button" class="prefs-chip ${prefs.theme === id ? 'active' : ''}" data-ra="set-theme" data-val="${id}">${lbl}</button>`
                )
                .join('')}
            </div>
          </div>
        </div>

        <div class="prefs-section" data-prefs-section="font">
          <div class="prefs-section-title">字体</div>
          <div class="prefs-row">
            <span class="prefs-label">正文字体</span>
            <div class="prefs-group">
              <button type="button" class="prefs-chip ${curFont === 'sans' ? 'active' : ''}" data-ra="set-font" data-val="sans">系统字体</button>
              <button type="button" class="prefs-chip ${curFont === 'serif' ? 'active' : ''}" data-ra="set-font" data-val="serif">衬线宋</button>
              <button type="button" class="prefs-chip ${curFont === 'wenkai' ? 'active' : ''}" data-ra="set-font" data-val="wenkai">霞鹜文楷</button>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  /** 实时把行距或字间距写入当前三栏正文并持久化到 localStorage（互不干扰、不重建滚动容器） */
  function applyTypographySpacing(field, rawVal) {
    if (field === 'lineHeight') {
      const val = Math.round(Math.max(1.4, Math.min(2.4, Number(rawVal) || 1.8)) * 10) / 10;
      ctx.updateV2((v2) => ({ ...v2, readerPrefs: { ...v2.readerPrefs, lineHeight: val } }), { silent: true });
      shellEl?.querySelectorAll('.verses-container').forEach((vc) => {
        vc.style.lineHeight = String(val);
      });
      const valBadge = floatBottomEl?.querySelector('[data-pref-val="lineHeight"]');
      if (valBadge) valBadge.textContent = val.toFixed(1);
      const rangeInp = floatBottomEl?.querySelector('[data-pref-range="lineHeight"]');
      if (rangeInp && Number(rangeInp.value) !== val) rangeInp.value = val.toFixed(1);
    } else if (field === 'letterSpacing') {
      const val = Math.round(Math.max(0, Math.min(4, Number(rawVal) || 0)) * 10) / 10;
      ctx.updateV2((v2) => ({ ...v2, readerPrefs: { ...v2.readerPrefs, letterSpacing: val } }), { silent: true });
      shellEl?.querySelectorAll('.verses-container').forEach((vc) => {
        vc.style.letterSpacing = `${val}px`;
      });
      const valBadge = floatBottomEl?.querySelector('[data-pref-val="letterSpacing"]');
      if (valBadge) valBadge.textContent = `${val.toFixed(1)}px`;
      const rangeInp = floatBottomEl?.querySelector('[data-pref-range="letterSpacing"]');
      if (rangeInp && Number(rangeInp.value) !== val) rangeInp.value = val.toFixed(1);
    }
  }

  /** 局部更新长按经文选中样式与底部经文操作浮层（绝不重建滚动容器，保持阅读滚动位置） */
  function syncVerseSelectionUi() {
    if (paneCurEl) {
      paneCurEl.querySelectorAll('.verse-item[data-verse]').forEach((el) => {
        const vNum = Number(el.dataset.verse);
        el.classList.toggle('selected', state.selectedVerses.has(vNum));
      });
    }
    if (!dockMountEl) return;
    if (state.selectedVerses.size === 0) {
      dockMountEl.innerHTML = '';
      return;
    }
    dockMountEl.innerHTML = `
      <div class="verse-action-dock is-floating-above" id="bibleVerseSelBar" role="toolbar" aria-label="经文操作菜单">
        <div class="text-sel-row">
          <div class="text-sel-dots">
            ${HIGHLIGHT_COLORS.map(
              (c) =>
                `<button type="button" class="text-sel-dot" style="background:${c.dot};" title="${c.label}高亮" aria-label="${c.label}高亮" data-ra="apply-hl" data-color="${c.id}"></button>`
            ).join('')}
            <button type="button" class="color-clear-btn" data-ra="clear-hl" title="清除高亮">清除</button>
          </div>
          <span class="text-sel-sep" aria-hidden="true"></span>
          <button type="button" class="text-sel-btn is-primary" data-ra="note-verses">写笔记</button>
          <button type="button" class="text-sel-btn" data-ra="copy-verses">复制</button>
          <button type="button" class="text-sel-btn" data-ra="share-verses">分享图</button>
        </div>
      </div>
    `;
    const barEl = dockMountEl.querySelector('#bibleVerseSelBar');
    if (barEl && paneCurEl) {
      const sortedSel = [...state.selectedVerses].sort((a, b) => a - b);
      const firstVEl = paneCurEl.querySelector(`.verse-item[data-verse="${sortedSel[0]}"]`);
      if (firstVEl && typeof firstVEl.getBoundingClientRect === 'function') {
        const rect = firstVEl.getBoundingClientRect();
        const vw = window.innerWidth || 375;
        const vh = window.innerHeight || 667;
        const bw = Math.min(barEl.offsetWidth || 320, vw - 20);
        const bh = barEl.offsetHeight || 48;
        const centerX = rect.left + rect.width / 2;
        const leftPx = Math.max(10, Math.min(vw - bw - 10, Math.round(centerX - bw / 2)));
        const safeTop = 48;
        let topPx = Math.round(rect.top - bh - 10);
        if (topPx < safeTop) {
          topPx = Math.min(vh - bh - 16, Math.round(rect.bottom + 10));
          barEl.classList.add('is-flipped-below');
        }
        barEl.style.left = `${leftPx}px`;
        barEl.style.top = `${Math.max(10, topPx)}px`;
      }
    }
  }

  /** 将三栏预渲染内容写入各自的面板，并将轨道无动画复位至中央 -33.333333% */
  function renderAllPanes({ preserveCurrentScroll = false } = {}) {
    if (!paneCurEl) return;
    const prevScrollTop = preserveCurrentScroll ? paneCurEl.scrollTop : 0;

    renderPinHeader();
    if (state.controlsOpen) {
      renderFloatTop();
      renderFloatBottom();
    }

    if (state.loading && !state.curData) {
      const bookMeta = BOOK_MAP[state.bookId] || BOOK_MAP.GEN;
      paneCurEl.innerHTML = `
        <div class="reader-pane-inner">
          <div class="empty-box" style="padding-top:120px;">正在展开《${escHtml(bookMeta.name)}》第 ${state.chapter} ${bookMeta.unit}…</div>
        </div>
      `;
      return;
    }

    if (state.error) {
      paneCurEl.innerHTML = `
        <div class="reader-pane-inner">
          <div class="empty-box" style="padding-top:100px;">
            <p style="color:var(--danger);margin-bottom:12px;">${escHtml(state.error)}</p>
            <button type="button" class="btn btn-primary" data-ra="retry-load">重新加载</button>
          </div>
        </div>
      `;
      return;
    }

    panePrevEl.innerHTML = buildChapterHtml(state.prevData, false, 'prev');
    paneCurEl.innerHTML = buildChapterHtml(state.curData, true, 'cur');
    paneNextEl.innerHTML = buildChapterHtml(state.nextData, false, 'next');

    trackEl.style.transition = 'none';
    trackEl.style.transform = 'translate3d(-33.333333%, 0, 0)';

    ignoreScrollUntil = Date.now() + 260;
    panePrevEl.scrollTop = 0;
    paneNextEl.scrollTop = 0;
    paneCurEl.scrollTop = preserveCurrentScroll ? prevScrollTop : 0;

    syncVerseSelectionUi();
  }

  /** 判断屏幕最下方是否已不再有更多经文正文内容（最后一节已完全呈现在视口内即自动触发打卡，无需硬滑到最底） */
  function isScriptureBottomVisible() {
    if (!paneCurEl) return false;
    const versesEl = paneCurEl.querySelector('.verses-container');
    if (versesEl && typeof versesEl.getBoundingClientRect === 'function' && typeof paneCurEl.getBoundingClientRect === 'function') {
      const vRect = versesEl.getBoundingClientRect();
      const pRect = paneCurEl.getBoundingClientRect();
      if (pRect.height > 0 && vRect.height > 0) {
        return vRect.bottom <= pRect.bottom + 12;
      }
    }
    return paneCurEl.scrollTop + paneCurEl.clientHeight >= paneCurEl.scrollHeight - 220;
  }

  /** 判断指定书卷章节是否属于当前进入的计划当天（或该计划今天排期）的任务范围（v7.1.6） */
  function isChapterInActivePlanDay(bookId, chapter) {
    if (!state.planContext || !state.planContext.planId) return false;
    const { v2 } = ctx.getState();
    const plan = (v2?.plans || []).find((p) => p.id === state.planContext.planId);
    if (!plan || !Array.isArray(plan.schedule)) return false;
    const chNum = Number(chapter);
    const matchRanges = (dayObj) =>
      Boolean(
        dayObj &&
          Array.isArray(dayObj.ranges) &&
          dayObj.ranges.some((r) => r.bookId === bookId && chNum >= r.start && chNum <= r.end)
      );

    // 1. 当前从计划进入的那一天（dayNumber）任务范围
    const ctxDay = plan.schedule.find((d) => d.dayNumber === Number(state.planContext.dayNumber));
    if (matchRanges(ctxDay)) return true;

    // 2. 该计划「今天」的排期范围（仅当计划仍为进行态）
    if (plan.status === 'active') {
      const todayDay = plan.schedule.find((d) => d.date === todayKey());
      if (matchRanges(todayDay)) return true;
    }

    return false;
  }

  /** 按计划读经时浏览到正文末尾不再出现新内容即静默自动登记本章已读（仅限当天计划任务卷章；非当天计划卷章不自动记录） */
  function maybeAutoCheckinPlanChapter() {
    if (!state.planContext || !state.planContext.planId) return;
    if (state.loading || !state.curData) return;
    if (state.curData.bookId !== state.bookId || state.curData.chapter !== state.chapter) return;
    // v7.1.6：翻到非当天计划卷章时取消划到底自动记录，避免误写今日记录与计划勾选
    if (!isChapterInActivePlanDay(state.bookId, state.chapter)) return;
    const key = `${state.bookId}:${state.chapter}`;
    if (manualUncheckedInSession.has(key) || autoCheckedInSession.has(key)) return;
    if (isChapterReadToday(state.bookId, state.chapter)) {
      autoCheckedInSession.add(key);
      return;
    }
    if (typeof ctx.toggleChapterReadToday === 'function') {
      autoCheckedInSession.add(key);
      const b = BOOK_MAP[state.bookId] || BOOK_MAP.GEN;
      const res = ctx.toggleChapterReadToday(b.id, state.chapter, state.planContext);
      if (res && res.isRead) {
        refreshCurrentChapterEndUi();
      } else {
        autoCheckedInSession.delete(key);
      }
    }
  }

  function clearShortChapterAutoTimer() {
    if (shortChapterAutoTimer) {
      clearTimeout(shortChapterAutoTimer);
      shortChapterAutoTimer = null;
    }
  }

  /** 判断当前章节是否已加入书签 */
  function isCurrentChapterBookmarked() {
    const list = ctx.getState().v2.bookmarks || [];
    return list.some((bm) => bm.bookId === state.bookId && Number(bm.chapter) === Number(state.chapter));
  }

  /** 切换当前章节书签状态 */
  function toggleCurrentBookmark() {
    const meta = BOOK_MAP[state.bookId] || BOOK_MAP.GEN;
    const ch = state.chapter;
    const exists = isCurrentChapterBookmarked();
    ctx.updateV2((v2) => {
      const list = Array.isArray(v2.bookmarks) ? [...v2.bookmarks] : [];
      if (exists) {
        return {
          ...v2,
          bookmarks: list.filter((bm) => !(bm.bookId === meta.id && Number(bm.chapter) === Number(ch)))
        };
      }
      const bm = {
        id: 'bm_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
        bookId: meta.id,
        chapter: ch,
        verse: 1,
        label: `${meta.name} 第${ch}${meta.unit}`,
        createdAt: new Date().toISOString()
      };
      return {
        ...v2,
        bookmarks: [bm, ...list]
      };
    }, { silent: true });
    renderFloatTop();
    ctx.showToast(exists ? `已取消书签：${meta.name} 第${ch}${meta.unit}` : `🔖 已添加书签：${meta.name} 第${ch}${meta.unit}`);
  }

  /** 打开书签夹抽屉弹窗 */

  function openBrowseHistoryModal() {
    const todayStr = todayKey();
    const getDayTitle = (dt) => {
      if (dt === todayStr) return '今天';
      const d = new Date(todayStr + 'T00:00:00');
      d.setDate(d.getDate() - 1);
      const yest = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      if (dt === yest) return `昨天（${dt}）`;
      return dt;
    };

    const renderBody = () => {
      const list = (ctx.getState().v2.browseHistory || []).filter((h) => h && BOOK_MAP[h.bookId] && Number(h.chapter) >= 1);
      if (!list.length) {
        return '<div class="empty-box" style="padding:20px 12px;">暂无浏览记录，翻阅章节后将自动按天记录在这里</div>';
      }
      const byDay = new Map();
      for (const h of list) {
        const dt = h.date || todayStr;
        if (!byDay.has(dt)) byDay.set(dt, []);
        byDay.get(dt).push(h);
      }
      const groups = [...byDay.entries()].sort((a, b) => b[0].localeCompare(a[0]));
      return `
        <div class="reader-history-modal-box">
          ${groups
            .map(
              ([dt, items]) => `
              <div class="reader-history-day">
                <div class="reader-history-day-label">${escHtml(getDayTitle(dt))}</div>
                <div class="reader-history-chips">
                  ${items
                    .map((h) => {
                      const b = BOOK_MAP[h.bookId];
                      return `<button type="button" class="reader-history-chip" data-hist-jump="${b.id}:${h.chapter}">${escHtml(b.name)} ${h.chapter}${b.unit}</button>`;
                    })
                    .join('')}
                </div>
              </div>`
            )
            .join('')}
        </div>
      `;
    };

    const hasInit = (ctx.getState().v2.browseHistory || []).length > 0;
    ctx.openModal({
      title: '🕒 最近浏览记录',
      bodyHtml: `<div id="browseHistoryModalBox">${renderBody()}</div>`,
      footHtml: `
        ${hasInit ? '<button type="button" class="btn btn-sm btn-outline" id="btnClearReaderHistory">清空记录</button>' : ''}
        <button type="button" class="btn btn-primary" data-modal-close>关闭</button>
      `,
      onMount(panel) {
        const box = panel.querySelector('#browseHistoryModalBox');
        const clearBtn = panel.querySelector('#btnClearReaderHistory');
        if (clearBtn) {
          clearBtn.onclick = () => {
            ctx.updateV2((v2) => ({ ...v2, browseHistory: [] }));
            box.innerHTML = renderBody();
            clearBtn.style.display = 'none';
            ctx.showToast('已清空浏览记录');
          };
        }
        box.onclick = (ev) => {
          const jumpBtn = ev.target.closest('[data-hist-jump]');
          if (!jumpBtn) return;
          const [bookId, chStr] = jumpBtn.dataset.histJump.split(':');
          ctx.closeModal();
          openChapter(bookId, Number(chStr) || 1, { focusVerse: 0, planContext: null });
        };
      }
    });
  }

  function openBookmarksModal() {
    const renderBody = () => {
      const list = ctx.getState().v2.bookmarks || [];
      if (!list.length) {
        return '<div class="empty-box" style="padding:24px 12px;">暂无书签，点击阅读页顶部书签图标即可收藏常读章节</div>';
      }
      return `
        <div class="bookmarks-modal-list">
          ${list
            .map((bm) => {
              const b = BOOK_MAP[bm.bookId];
              if (!b) return '';
              const dateLabel = (bm.createdAt || '').slice(0, 10);
              return `
                <div class="bookmark-item-row">
                  <button type="button" class="bookmark-jump-btn" data-bm-jump="${b.id}:${bm.chapter}:${bm.verse || 1}">
                    <strong>🔖 ${escHtml(bm.label || `${b.name} 第${bm.chapter}${b.unit}`)}</strong>
                    <span class="card-sub">${escHtml(dateLabel)}</span>
                  </button>
                  <button type="button" class="btn btn-sm btn-outline" data-bm-del="${escHtml(bm.id)}">移除</button>
                </div>
              `;
            })
            .join('')}
        </div>
      `;
    };

    ctx.openModal({
      title: '🔖 我的圣经书签',
      bodyHtml: `<div id="bookmarksModalBox">${renderBody()}</div>`,
      footHtml: `<button type="button" class="btn btn-primary" data-modal-close>关闭</button>`,
      onMount(panel) {
        const box = panel.querySelector('#bookmarksModalBox');
        box.onclick = (ev) => {
          const delBtn = ev.target.closest('[data-bm-del]');
          if (delBtn) {
            const id = delBtn.dataset.bmDel;
            ctx.updateV2((v2) => ({
              ...v2,
              bookmarks: (v2.bookmarks || []).filter((x) => x.id !== id)
            }), { silent: true });
            box.innerHTML = renderBody();
            renderFloatTop();
            return;
          }
          const jumpBtn = ev.target.closest('[data-bm-jump]');
          if (jumpBtn) {
            const [bid, chStr, vStr] = jumpBtn.dataset.bmJump.split(':');
            ctx.closeModal();
            openChapter(bid, Number(chStr) || 1, { focusVerse: Number(vStr) || 1, planContext: null });
          }
        };
      }
    });
  }


  /** 打开圣经阅读器统一「笔记」列表弹窗（合并纯高亮与经文笔记，支持按章节/时间排序、直达原文、补写笔记、编辑与删除） */
  function openBibleNotesModal() {
    const bookOrderMap = new Map(BOOKS.map((b, i) => [b.id, i]));
    const quoteCache = new Map();
    let manageMode = false;

    const buildUnifiedItems = () => {
      const { v2 } = ctx.getState();
      const hlMap = v2.highlights || {};
      const rawNotes = Array.isArray(v2.verseNotes) ? v2.verseNotes.filter((n) => n && BOOK_MAP[n.bookId]) : [];
      const notedVerseKeys = new Set();
      const items = [];

      for (const n of rawNotes) {
        const vs = Array.isArray(n.verses) && n.verses.length ? n.verses : [1];
        let hlColor = '';
        for (const v of vs) {
          const k = `${n.bookId}:${n.chapter}:${v}`;
          notedVerseKeys.add(k);
          if (!hlColor && hlMap[k]?.color) hlColor = hlMap[k].color;
        }
        items.push({
          kind: 'note',
          id: n.id,
          hlKey: `${n.bookId}:${n.chapter}:${vs[0]}`,
          bookId: n.bookId,
          chapter: Number(n.chapter) || 1,
          verses: vs,
          color: hlColor,
          quote: String(n.quote || '').trim(),
          content: String(n.content || '').trim(),
          updatedAt: String(n.updatedAt || n.createdAt || '')
        });
      }

      for (const [key, val] of Object.entries(hlMap)) {
        if (notedVerseKeys.has(key)) continue;
        const [bookId, chStr, vStr] = key.split(':');
        if (!BOOK_MAP[bookId]) continue;
        const chapter = Number(chStr) || 1;
        const verse = Number(vStr) || 1;
        const cachedQuote = String(val?.quote || quoteCache.get(key) || '').trim();
        items.push({
          kind: 'highlight',
          id: '',
          hlKey: key,
          bookId,
          chapter,
          verses: [verse],
          color: val?.color || 'gold',
          quote: cachedQuote,
          content: '',
          updatedAt: String(val?.updatedAt || '')
        });
      }

      const sortMode = v2.bibleNotesSortMode === 'chapter' ? 'chapter' : 'time';
      items.sort((a, b) => {
        if (sortMode === 'chapter') {
          const oa = bookOrderMap.has(a.bookId) ? bookOrderMap.get(a.bookId) : 999;
          const ob = bookOrderMap.has(b.bookId) ? bookOrderMap.get(b.bookId) : 999;
          if (oa !== ob) return oa - ob;
          if (a.chapter !== b.chapter) return a.chapter - b.chapter;
          const va = Number(a.verses?.[0]) || 0;
          const vb = Number(b.verses?.[0]) || 0;
          if (va !== vb) return va - vb;
        }
        return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
      });
      return { items, sortMode };
    };

    const renderBody = () => {
      const { items, sortMode } = buildUnifiedItems();
      const sortBarHtml = `
        <div class="bible-notes-modal-head">
          <span class="card-sub">共 ${items.length} 条笔记</span>
          <div class="bible-notes-sort-bar" role="group" aria-label="排序方式">
            <button type="button" class="notes-sort-pill ${sortMode === 'chapter' ? 'active' : ''}" data-bn-sort="chapter">按章节排序</button>
            <button type="button" class="notes-sort-pill ${sortMode === 'time' ? 'active' : ''}" data-bn-sort="time">按时间排序</button>
          </div>
        </div>
      `;

      if (!items.length) {
        return `${sortBarHtml}<div class="empty-box" style="padding:24px 12px;">暂无笔记，长按任意经文即可添加高亮或写笔记</div>`;
      }

      return `
        ${sortBarHtml}
        <div class="bible-notes-modal-list">
          ${items
            .map((it) => {
              const b = BOOK_MAP[it.bookId] || BOOK_MAP.GEN;
              const ref = `${b.name} ${it.chapter}:${compactVerseNums(it.verses)}`;
              const ts = (it.updatedAt || '').slice(0, 10);
              const hasNote = Boolean(it.content);
              const colorCls = it.color ? `unified-hl-${escHtml(it.color)}` : '';
              return `
                <div class="bible-note-modal-card unified-note-card ${colorCls} ${manageMode ? 'is-managing' : ''}" data-bn-hlkey="${escHtml(it.hlKey)}">
                  <div class="bible-note-modal-card-head">
                    <button type="button" class="bible-note-ref-btn" data-bn-jump="${b.id}:${it.chapter}:${it.verses[0] || 1}">
                      <strong>${escHtml(ref)}</strong>
                      ${ts ? `<span class="card-sub">${escHtml(ts)}</span>` : ''}
                    </button>
                    ${
                      !manageMode
                        ? `<div class="bible-note-card-acts">
                            ${
                              hasNote
                                ? `<button type="button" class="btn btn-sm btn-outline" data-bn-edit="${escHtml(it.id)}">编辑</button>`
                                : `<button type="button" class="btn btn-sm btn-outline" data-bn-addnote="${escHtml(it.hlKey)}">写笔记</button>`
                            }
                          </div>`
                        : ''
                    }
                  </div>
                  <div class="bible-note-modal-quote unified-note-quote" data-bn-jump="${b.id}:${it.chapter}:${it.verses[0] || 1}" data-quote-key="${escHtml(it.hlKey)}">${
                    it.quote ? `“${escHtml(it.quote.slice(0, 180))}${it.quote.length > 180 ? '…' : ''}”` : '正在加载经文…'
                  }</div>
                  ${hasNote ? `<div class="bible-note-modal-content unified-note-body" data-bn-jump="${b.id}:${it.chapter}:${it.verses[0] || 1}">${escHtml(it.content)}</div>` : ''}
                  ${
                    manageMode
                      ? `<button type="button" class="note-manage-del-btn" ${
                          hasNote ? `data-bn-del="${escHtml(it.id)}"` : `data-bn-delhl="${escHtml(it.hlKey)}"`
                        } aria-label="删除该条笔记" title="删除">×</button>`
                      : ''
                  }
                </div>
              `;
            })
            .join('')}
        </div>
      `;
    };

    const hydrateMissingQuotes = async (box) => {
      const { items } = buildUnifiedItems();
      const missing = items.filter((it) => !it.quote);
      if (!missing.length) return;
      const byChapter = new Map();
      for (const it of missing) {
        const ck = `${it.bookId}:${it.chapter}`;
        if (!byChapter.has(ck)) byChapter.set(ck, []);
        byChapter.get(ck).push(it);
      }
      for (const [ck, list] of byChapter.entries()) {
        const [bookId, chStr] = ck.split(':');
        try {
          const chData = await loadChapter(bookId, Number(chStr));
          const vMap = new Map(chData.verses || []);
          for (const it of list) {
            const txt = it.verses
              .map((v) => String(vMap.get(v) || '').replace(/【[^】]*】/g, '').replace(/\u3000/g, '').trim())
              .filter(Boolean)
              .join(' ');
            if (txt) {
              quoteCache.set(it.hlKey, txt);
              const qEl = box.querySelector(`[data-quote-key="${CSS.escape ? CSS.escape(it.hlKey) : it.hlKey}"]`);
              if (qEl) qEl.textContent = `“${txt.slice(0, 180)}${txt.length > 180 ? '…' : ''}”`;
            }
          }
        } catch {}
      }
    };

    ctx.openModal({
      title: '📝 笔记',
      bodyHtml: `<div id="bibleNotesModalBox">${renderBody()}</div>`,
      footHtml: `<button type="button" class="btn btn-outline" id="bibleNotesManageBtn">管理</button><button type="button" class="btn btn-primary" data-modal-close>关闭</button>`,
      onClose() {
        manageMode = false;
      },
      onMount(panel) {
        const box = panel.querySelector('#bibleNotesModalBox');
        const manageBtn = panel.querySelector('#bibleNotesManageBtn');
        if (manageBtn) {
          manageBtn.onclick = () => {
            manageMode = !manageMode;
            manageBtn.textContent = manageMode ? '完成' : '管理';
            manageBtn.classList.toggle('btn-soft', manageMode);
            manageBtn.classList.toggle('btn-outline', !manageMode);
            box.innerHTML = renderBody();
            hydrateMissingQuotes(box);
          };
        }
        hydrateMissingQuotes(box);
        box.onclick = async (ev) => {
          const sortBtn = ev.target.closest('[data-bn-sort]');
          if (sortBtn) {
            const nextMode = sortBtn.dataset.bnSort === 'chapter' ? 'chapter' : 'time';
            ctx.updateV2((v2) => ({ ...v2, bibleNotesSortMode: nextMode }), { silent: true });
            box.innerHTML = renderBody();
            hydrateMissingQuotes(box);
            return;
          }
          const delBtn = ev.target.closest('[data-bn-del]');
          if (delBtn) {
            const nid = delBtn.dataset.bnDel;
            ctx.updateV2(
              (v2) => {
                const targetNote = (v2.verseNotes || []).find((x) => x.id === nid);
                const nextHl = { ...(v2.highlights || {}) };
                if (targetNote && Array.isArray(targetNote.verses)) {
                  for (const v of targetNote.verses) {
                    delete nextHl[`${targetNote.bookId}:${targetNote.chapter}:${v}`];
                  }
                }
                return {
                  ...v2,
                  verseNotes: (v2.verseNotes || []).filter((x) => x.id !== nid),
                  highlights: nextHl
                };
              },
              { silent: true }
            );
            box.innerHTML = renderBody();
            hydrateMissingQuotes(box);
            renderAllPanes({ preserveCurrentScroll: true });
            ctx.showToast('已删除该条笔记');
            return;
          }
          const delHlBtn = ev.target.closest('[data-bn-delhl]');
          if (delHlBtn) {
            const key = delHlBtn.dataset.bnDelhl;
            ctx.updateV2(
              (v2) => {
                const nextHl = { ...(v2.highlights || {}) };
                delete nextHl[key];
                return { ...v2, highlights: nextHl };
              },
              { silent: true }
            );
            box.innerHTML = renderBody();
            hydrateMissingQuotes(box);
            renderAllPanes({ preserveCurrentScroll: true });
            ctx.showToast('已删除该条高亮');
            return;
          }
          const addNoteBtn = ev.target.closest('[data-bn-addnote]');
          if (addNoteBtn) {
            const key = addNoteBtn.dataset.bnAddnote;
            const [bid, chStr, vStr] = key.split(':');
            const chNum = Number(chStr) || 1;
            const vNum = Number(vStr) || 1;
            let qTxt = String(ctx.getState().v2.highlights?.[key]?.quote || quoteCache.get(key) || '').trim();
            if (!qTxt) {
              try {
                const chData = await loadChapter(bid, chNum);
                const hit = (chData.verses || []).find(([vn]) => vn === vNum);
                if (hit) qTxt = String(hit[1] || '').replace(/【[^】]*】/g, '').replace(/\u3000/g, '').trim();
              } catch {}
            }
            ctx.closeModal();
            openVerseNoteModal({
              id: '',
              bookId: bid,
              chapter: chNum,
              verses: [vNum],
              quote: qTxt,
              content: ''
            });
            return;
          }
          const editBtn = ev.target.closest('[data-bn-edit]');
          if (editBtn) {
            const nid = editBtn.dataset.bnEdit;
            const target = (ctx.getState().v2.verseNotes || []).find((x) => x.id === nid);
            if (target) {
              ctx.closeModal();
              openVerseNoteModal(target);
            }
            return;
          }
          const jumpEl = ev.target.closest('[data-bn-jump]');
          if (jumpEl) {
            const [bid, chStr, vStr] = jumpEl.dataset.bnJump.split(':');
            ctx.closeModal();
            openChapter(bid, Number(chStr) || 1, { focusVerse: Number(vStr) || 1, planContext: null });
          }
        };
      }
    });
  }

  /** 清除语音朗读高亮 */
  function clearTtsHighlight() {
    if (!paneCurEl) return;
    paneCurEl.querySelectorAll('.verse-item.is-tts-speaking').forEach((el) => el.classList.remove('is-tts-speaking'));
  }

  /** 渲染语音朗读迷你悬浮条 */
  function renderTtsBar() {
    if (!ttsBarEl) return;
    if (!ttsState.active) {
      ttsBarEl.innerHTML = '';
      ttsBarEl.classList.remove('open');
      return;
    }
    const meta = BOOK_MAP[ttsState.bookId] || BOOK_MAP[state.bookId] || BOOK_MAP.GEN;
    const curV = ttsState.verses[ttsState.idx];
    const vNum = curV ? curV[0] : 1;
    ttsBarEl.classList.add('open');
    ttsBarEl.innerHTML = `
      <div class="reader-tts-inner">
        <span class="reader-tts-label">🔊 ${escHtml(meta.name)} ${ttsState.chapter}:${vNum}</span>
        <div class="reader-tts-btns">
          <button type="button" class="btn btn-sm btn-soft" data-ra="tts-toggle-pause">${ttsState.paused ? '▶ 继续' : '⏸ 暂停'}</button>
          <button type="button" class="btn btn-sm btn-outline" data-ra="tts-cycle-rate">${ttsState.rate}x</button>
          <button type="button" class="btn btn-sm btn-outline" data-ra="tts-stop">停止</button>
        </div>
      </div>
    `;
  }

  /** 停止语音朗读 */
  function stopTts() {
    ttsState.active = false;
    ttsState.paused = false;
    ttsState.verses = [];
    ttsState.idx = 0;
    try {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    } catch {
      // ignore
    }
    clearTtsHighlight();
    renderTtsBar();
    if (state.controlsOpen) renderFloatTop();
  }

  /** 朗读当前索引经文并自动推进下一节 */
  function speakTtsAt(idx) {
    if (!ttsState.active) return;
    if (idx >= ttsState.verses.length) {
      stopTts();
      ctx.showToast('本章语音朗读已结束');
      return;
    }
    ttsState.idx = idx;
    const [vNum, rawText] = ttsState.verses[idx];
    const cleanText = String(rawText || '').replace(/【[^】]*】/g, '').replace(/\u3000/g, '').trim();
    clearTtsHighlight();
    const vEl = paneCurEl?.querySelector(`.verse-item[data-verse="${vNum}"]`);
    if (vEl) {
      vEl.classList.add('is-tts-speaking');
      vEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    renderTtsBar();

    if (!cleanText) {
      speakTtsAt(idx + 1);
      return;
    }

    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(cleanText);
      utter.lang = 'zh-CN';
      utter.rate = ttsState.rate;
      utter.onend = () => {
        if (ttsState.active && !ttsState.paused && ttsState.idx === idx) {
          speakTtsAt(idx + 1);
        }
      };
      utter.onerror = () => {
        if (ttsState.active && !ttsState.paused && ttsState.idx === idx) {
          stopTts();
        }
      };
      window.speechSynthesis.speak(utter);
    } catch {
      stopTts();
      ctx.showToast('语音朗读启动失败');
    }
  }

  function startTts() {
    if (typeof window === 'undefined' || !('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined') {
      ctx.showToast('当前浏览器暂不支持语音朗读');
      return;
    }
    if (!state.curData || !Array.isArray(state.curData.verses) || !state.curData.verses.length) {
      ctx.showToast('经文正在加载中，请稍候');
      return;
    }
    ttsState.active = true;
    ttsState.paused = false;
    ttsState.bookId = state.bookId;
    ttsState.chapter = state.chapter;
    ttsState.verses = state.curData.verses;
    ttsState.idx = 0;
    setControlsOpen(false);
    speakTtsAt(0);
  }

  function toggleTtsPause() {
    if (!ttsState.active) return;
    if (ttsState.paused) {
      ttsState.paused = false;
      try {
        window.speechSynthesis.resume();
      } catch {
        speakTtsAt(ttsState.idx);
        return;
      }
      renderTtsBar();
    } else {
      ttsState.paused = true;
      try {
        window.speechSynthesis.pause();
      } catch {
        // ignore
      }
      renderTtsBar();
    }
  }

  function cycleTtsRate() {
    const curI = TTS_RATES.indexOf(ttsState.rate);
    ttsState.rate = TTS_RATES[(curI + 1) % TTS_RATES.length];
    renderTtsBar();
    if (ttsState.active && !ttsState.paused) {
      speakTtsAt(ttsState.idx);
    }
  }

  /** 打开指定书卷与章节（自动预加载并预渲染上一章与下一章） */
  async function openChapter(bookId, chapter = 1, opts = {}) {
    const meta = BOOK_MAP[bookId] || BOOK_MAP.GEN;
    const ch = Math.max(1, Math.min(meta.chapters, Number(chapter) || 1));
    const myToken = ++loadToken;
    stopTts();
    clearShortChapterAutoTimer();

    state.bookId = meta.id;
    state.chapter = ch;
    state.pickerTargetBookId = meta.id;
    state.selectedVerses.clear();
    const autoSelectList = Array.isArray(opts.selectVerses)
      ? opts.selectVerses.map(Number).filter((n) => Number.isInteger(n) && n > 0)
      : [];
    state.focusVerse = autoSelectList[0] || Number(opts.focusVerse) || 0;
    if ('planContext' in opts) {
      state.planContext = opts.planContext;
    }
    if (!opts.keepControls) {
      setControlsOpen(false);
    }
    state.error = '';
    renderPinHeader();

    const prevLoc = getReaderAdjacentLocation(meta.id, ch, -1);
    const nextLoc = getReaderAdjacentLocation(meta.id, ch, 1);

    // 若当前请求章尚未在三栏缓存中，先显示轻量加载提示
    const hitCur = [state.prevData, state.curData, state.nextData].find(
      (p) => p && p.bookId === meta.id && p.chapter === ch
    );
    if (!hitCur) {
      state.curData = null;
      state.loading = true;
      renderAllPanes();
    }

    try {
      const [curPack, loadedQuotes] = await Promise.all([
        hitCur ? Promise.resolve(hitCur) : fetchChapterPack({ bookId: meta.id, chapter: ch }),
        ntOtQuotesMap ? Promise.resolve(ntOtQuotesMap) : loadNtOtQuotes()
      ]);
      if (loadedQuotes && !ntOtQuotesMap) ntOtQuotesMap = loadedQuotes;
      if (myToken !== loadToken) return;

      state.curData = curPack;
      state.loading = false;

      // 优先尝试命中已缓存的相邻章，未命中的后台并发拉取
      const hitPrev = prevLoc
        ? [state.prevData, state.curData, state.nextData].find(
            (p) => p && p.bookId === prevLoc.bookId && p.chapter === prevLoc.chapter
          ) || null
        : null;
      const hitNext = nextLoc
        ? [state.prevData, state.curData, state.nextData].find(
            (p) => p && p.bookId === nextLoc.bookId && p.chapter === nextLoc.chapter
          ) || null
        : null;

      state.prevData = hitPrev;
      state.nextData = hitNext;

      // 若带有自动选中经文参数（如首页点击今日金句大方框跳转），直接复用长按选中状态与下方连续虚点标注
      if (autoSelectList.length > 0 && Array.isArray(curPack.verses)) {
        const existingVerseNums = new Set(curPack.verses.map((v) => Number(v[0])));
        for (const reqV of autoSelectList) {
          if (existingVerseNums.has(reqV)) {
            state.selectedVerses.add(reqV);
          } else {
            // 兼容合节情况（如请求第 2 节而本章首节为 1-2 合节）
            const fallback = [...existingVerseNums].filter((n) => n <= reqV).pop();
            if (fallback) state.selectedVerses.add(fallback);
          }
        }
      }

      renderAllPanes();

      // 若为按计划读经且当前章属于当天计划范围、且屏幕最下方已无更多经文内容（如短章节），稍作停顿后自动登记已读
      if (state.planContext && state.planContext.planId && paneCurEl && isChapterInActivePlanDay(state.bookId, state.chapter)) {
        requestAnimationFrame(() => {
          if (myToken !== loadToken || !paneCurEl) return;
          if (isScriptureBottomVisible()) {
            clearShortChapterAutoTimer();
            shortChapterAutoTimer = setTimeout(() => {
              if (myToken === loadToken) maybeAutoCheckinPlanChapter();
            }, 600);
          }
        });
      }


  /** 记录最近浏览的章节（同一天同卷同章自动去重并置顶，最多保留 300 条） */
  function appendBrowseHistory(prevList, bookId, chapter) {
    const dt = todayKey();
    const chNum = Number(chapter) || 1;
    const nowIso = new Date().toISOString();
    const list = Array.isArray(prevList) ? prevList : [];
    const filtered = list.filter((item) => !(item && item.date === dt && item.bookId === bookId && Number(item.chapter) === chNum));
    return [{ bookId, chapter: chNum, date: dt, visitedAt: nowIso }, ...filtered].slice(0, 300);
  }
      // 保存上次阅读位置并登记每日浏览记录
      ctx.updateV2(
        (v2) => ({
          ...v2,
          lastRead: {
            bookId: meta.id,
            chapter: ch,
            verse: state.focusVerse || 1,
            updatedAt: new Date().toISOString()
          },
          browseHistory: appendBrowseHistory(v2.browseHistory, meta.id, ch)
        }),
        { silent: true }
      );

      // 若带有目标节定位（如今日金句自动选中、搜索结果或关联章节跳转），平滑滚动至屏幕居中偏上位置
      if (state.focusVerse > 0 && paneCurEl) {
        const targetV = state.focusVerse;
        const isAutoSelected = state.selectedVerses.size > 0;
        state.focusVerse = 0;
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            const actualV = state.selectedVerses.has(targetV)
              ? targetV
              : isAutoSelected
                ? [...state.selectedVerses][0]
                : targetV;
            const vEl = paneCurEl?.querySelector(`.verse-item[data-verse="${actualV}"]`);
            if (vEl && paneCurEl) {
              ignoreScrollUntil = Date.now() + 700;
              const paneRect = paneCurEl.getBoundingClientRect();
              const elRect = vEl.getBoundingClientRect();
              const desiredOffsetY = paneRect.height * 0.28;
              const targetScrollTop = Math.max(
                0,
                paneCurEl.scrollTop + (elRect.top - paneRect.top) - desiredOffsetY
              );
              paneCurEl.scrollTo({ top: targetScrollTop, behavior: 'smooth' });
              if (!isAutoSelected) {
                vEl.classList.add('focus-flash');
              }
            }
          });
        });
      }

      // 并发补齐上一章与下一章的预渲染 DOM（各自独立容错，避免一侧失败拖垮另一侧）
      Promise.all([
        prevLoc && !hitPrev ? fetchChapterPack(prevLoc).catch(() => null) : Promise.resolve(hitPrev),
        nextLoc && !hitNext ? fetchChapterPack(nextLoc).catch(() => null) : Promise.resolve(hitNext)
      ]).then(([pPack, nPack]) => {
        if (myToken !== loadToken) return;
        let changed = false;
        if (prevLoc && pPack && state.prevData !== pPack) {
          state.prevData = pPack;
          if (panePrevEl) panePrevEl.innerHTML = buildChapterHtml(pPack, false, 'prev');
          changed = true;
        }
        if (nextLoc && nPack && state.nextData !== nPack) {
          state.nextData = nPack;
          if (paneNextEl) paneNextEl.innerHTML = buildChapterHtml(nPack, false, 'next');
          changed = true;
        }
        // 再静默预热相邻跨卷 JSON
        if (changed && nextLoc) {
          const afterNext = getAdjacentChapter(nextLoc.bookId, nextLoc.chapter, 1);
          if (afterNext) loadBook(afterNext.bookId).catch(() => {});
        }
      });
    } catch (err) {
      if (myToken !== loadToken) return;
      state.loading = false;
      state.error = err.message || '加载经文失败';
      renderAllPanes();
    }
  }

  /** 执行丝滑动画翻章（dir = 1 下一章，dir = -1 上一章；若预加载尚未完成则自动降级走 openChapter 绝不出现未加载） */
  function animateSlideToAdjacent(dir) {
    if (swipeAnimating || !trackEl) return;
    const targetPack = dir > 0 ? state.nextData : state.prevData;
    if (!targetPack) {
      const adjLoc = getReaderAdjacentLocation(state.bookId, state.chapter, dir);
      trackEl.style.transition = 'transform 165ms cubic-bezier(0.2, 0.9, 0.25, 1)';
      trackEl.style.transform = 'translate3d(-33.333333%, 0, 0)';
      if (adjLoc) {
        const nextPlanCtx =
          state.planContext && adjLoc.planRangeIdx !== undefined
            ? { ...state.planContext, rangeIdx: adjLoc.planRangeIdx }
            : state.planContext;
        openChapter(adjLoc.bookId, adjLoc.chapter, { planContext: nextPlanCtx });
      }
      return;
    }

    swipeAnimating = true;
    stopTts();
    clearShortChapterAutoTimer();
    state.selectedVerses.clear();
    setControlsOpen(false);

    const targetPercent = dir > 0 ? '-66.666667%' : '0%';
    trackEl.style.transition = 'transform 155ms cubic-bezier(0.2, 0.9, 0.25, 1)';
    trackEl.style.transform = `translate3d(${targetPercent}, 0, 0)`;

    let finished = false;
    const finalize = () => {
      if (finished) return;
      finished = true;
      swipeAnimating = false;

      // 瞬间移位三栏缓存引用与已渲染 DOM 节点，零 HTML 重解析实现原生级丝滑翻页！
      if (dir > 0) {
        state.prevData = state.curData;
        state.curData = targetPack;
        state.nextData = null;
      } else {
        state.nextData = state.curData;
        state.curData = targetPack;
        state.prevData = null;
      }
      state.bookId = targetPack.bookId;
      state.chapter = targetPack.chapter;
      if (state.planContext && targetPack.planRangeIdx !== undefined) {
        state.planContext = { ...state.planContext, rangeIdx: targetPack.planRangeIdx };
      }

      renderPinHeader();
      if (panePrevEl && paneCurEl && paneNextEl && typeof paneCurEl.replaceChildren === 'function') {
        if (dir > 0) {
          panePrevEl.replaceChildren(...paneCurEl.childNodes);
          paneCurEl.replaceChildren(...paneNextEl.childNodes);
          paneNextEl.innerHTML = buildChapterHtml(null, false, 'next');
        } else {
          paneNextEl.replaceChildren(...paneCurEl.childNodes);
          paneCurEl.replaceChildren(...panePrevEl.childNodes);
          panePrevEl.innerHTML = buildChapterHtml(null, false, 'prev');
        }
        trackEl.style.transition = 'none';
        trackEl.style.transform = 'translate3d(-33.333333%, 0, 0)';
        ignoreScrollUntil = Date.now() + 180;
        panePrevEl.scrollTop = 0;
        paneNextEl.scrollTop = 0;
        paneCurEl.scrollTop = 0;
        // 仅局部更新当前章底部的打卡区状态（isCurrentPane 变为 true）
        refreshCurrentChapterEndUi();
        syncVerseSelectionUi();
      } else {
        renderAllPanes({ preserveCurrentScroll: false });
      }

      const myToken = ++loadToken;

      // 若为按计划读经且新滑入章节属于当天计划范围、且在屏幕下方已无更多经文内容，稍作停顿后静默登记已读
      if (state.planContext && state.planContext.planId && paneCurEl && isChapterInActivePlanDay(state.bookId, state.chapter)) {
        requestAnimationFrame(() => {
          if (myToken !== loadToken || !paneCurEl) return;
          if (isScriptureBottomVisible()) {
            clearShortChapterAutoTimer();
            shortChapterAutoTimer = setTimeout(() => {
              if (myToken === loadToken) maybeAutoCheckinPlanChapter();
            }, 600);
          }
        });
      }

      ctx.updateV2(
        (v2) => ({
          ...v2,
          lastRead: {
            bookId: state.bookId,
            chapter: state.chapter,
            verse: 1,
            updatedAt: new Date().toISOString()
          },
          browseHistory: appendBrowseHistory(v2.browseHistory, state.bookId, state.chapter)
        }),
        { silent: true }
      );

      // 后台异步预渲染新的远端邻章
      const newAdjLoc = getReaderAdjacentLocation(state.bookId, state.chapter, dir);
      if (newAdjLoc) {
        fetchChapterPack(newAdjLoc)
          .then((pack) => {
            if (myToken !== loadToken || !pack) return;
            if (dir > 0) {
              state.nextData = pack;
              if (paneNextEl) paneNextEl.innerHTML = buildChapterHtml(pack, false, 'next');
            } else {
              state.prevData = pack;
              if (panePrevEl) panePrevEl.innerHTML = buildChapterHtml(pack, false, 'prev');
            }
          })
          .catch(() => {});
      }
    };

    trackEl.addEventListener('transitionend', finalize, { once: true });
    setTimeout(finalize, 180);
  }

  /** 绑定正文视口手势状态机（严格区分：上下滚动 vs 1:1跟手横滑翻章 vs 单点呼出菜单 vs 420ms长按经文） */
  function bindViewportGestures() {
    if (!viewportEl || !trackEl || !paneCurEl) return;

    const LONG_PRESS_MS = 420;
    const MOVE_CANCEL_PX = 8;
    const SPECIAL_BTN_MOVE_PX = 20;
    const SPECIAL_BTN_TAP_MS = 800;
    const QUOTE_HIT_PAD_PX = 16;
    let active = false;
    let startX = 0;
    let startY = 0;
    let lastX = 0;
    let lastMoveTime = 0;
    let velocityX = 0; // px / ms
    let startTime = 0;
    let directionLock = 'none'; // 'none' | 'vertical' | 'horizontal'
    let longPressTriggered = false;
    let longPressTimer = null;
    let lastTouchTime = 0;
    let pendingSpecialBtn = null;
    let suppressSyntheticClickBtn = null;
    let suppressSyntheticClickUntil = 0;

    function clearLpTimer() {
      if (longPressTimer) {
        clearTimeout(longPressTimer);
        longPressTimer = null;
      }
    }

    function triggerLongPressOnVerse(verseEl) {
      const vNum = Number(verseEl.dataset.verse);
      if (!vNum) return;
      longPressTriggered = true;
      setControlsOpen(false);
      state.selectedVerses.add(vNum);
      syncVerseSelectionUi();
    }

    function normalizeEventEl(target) {
      return target && target.nodeType === 1 ? target : target?.parentElement || null;
    }

    /** 坐标邻近热区兜底：当手指落在 ○ 边缘 16px 范围内（等效 56×56px 热区）时自动匹配最近的引文小圆圈 */
    function findNearestQuoteBtn(clientX, clientY) {
      if (!paneCurEl || !Number.isFinite(clientX) || !Number.isFinite(clientY)) return null;
      const btns = paneCurEl.querySelectorAll('.cuv-ot-quote-btn[data-ot-quote]');
      if (!btns.length) return null;
      let bestBtn = null;
      let bestDistSq = Infinity;
      for (const btn of btns) {
        const rect = btn.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        if (
          clientX >= rect.left - QUOTE_HIT_PAD_PX &&
          clientX <= rect.right + QUOTE_HIT_PAD_PX &&
          clientY >= rect.top - QUOTE_HIT_PAD_PX &&
          clientY <= rect.bottom + QUOTE_HIT_PAD_PX
        ) {
          const cx = rect.left + rect.width / 2;
          const cy = rect.top + rect.height / 2;
          const distSq = (clientX - cx) * (clientX - cx) + (clientY - cy) * (clientY - cy);
          if (distSq < bestDistSq) {
            bestDistSq = distSq;
            bestBtn = btn;
          }
        }
      }
      return bestBtn;
    }

    /** 解析目标节点或触点坐标对应的行内特殊按钮（○ 引文 / 关联章节 / 笔记角标） */
    function resolveSpecialInlineBtn(target, clientX, clientY) {
      const el = normalizeEventEl(target);
      const direct = el?.closest?.('[data-ot-quote], [data-xref], [data-note-id]');
      if (direct) return direct;
      // 若明确点在底部打卡区或其它交互控件上，不做邻近吸附
      if (el?.closest?.('.chapter-end-checkin, [data-ra], button, a, input, textarea, select')) {
        return null;
      }
      return findNearestQuoteBtn(clientX, clientY);
    }

    /** 统一触发行内特殊按钮，仅抑制紧随本次 touchend 产生的同按钮合成 click，不误杀后续正常点击 */
    function triggerSpecialInlineBtn(btnEl, fromTouch = false) {
      if (!btnEl) return false;
      const now = performance.now();
      if (!fromTouch && btnEl === suppressSyntheticClickBtn && now < suppressSyntheticClickUntil) {
        suppressSyntheticClickBtn = null;
        suppressSyntheticClickUntil = 0;
        return true;
      }
      if (fromTouch) {
        suppressSyntheticClickBtn = btnEl;
        suppressSyntheticClickUntil = now + 450;
      }

      if (btnEl.hasAttribute('data-ot-quote')) {
        openOtQuotePreviewSheet(btnEl.dataset.otQuote);
        return true;
      }
      if (btnEl.hasAttribute('data-xref')) {
        try {
          const refObj = JSON.parse(btnEl.dataset.xref);
          openXrefPreviewSheet(refObj);
        } catch {}
        return true;
      }
      if (btnEl.hasAttribute('data-note-id')) {
        const { v2 } = ctx.getState();
        const note = v2.verseNotes.find((n) => n.id === btnEl.dataset.noteId);
        if (note) openVerseNoteModal(note);
        return true;
      }
      return false;
    }

    function handleSingleTapTarget(target, clientX, clientY, fromTouch = false) {
      const el = normalizeEventEl(target);
      if (!el) return;

      // 0. 点击章节底部的打卡区、普通按钮、链接或控件时，交给自身点击事件处理，绝不误弹浮层控制栏
      if (el.closest?.('.chapter-end-checkin, [data-ra], button:not([data-xref]):not([data-note-id]):not([data-ot-quote]), a, input')) {
        return;
      }

      // 1. 点击关联章节胶囊 / 新约引用旧约小圆圈（○，含 16px 邻近坐标热区）/ 笔记角标 -> 统一稳定触发
      const specialBtn = resolveSpecialInlineBtn(target, clientX, clientY);
      if (specialBtn) {
        triggerSpecialInlineBtn(specialBtn, fromTouch);
        return;
      }

      // 3. 若当前已处于长按选节状态：点击经文可继续增减多选；点击空白区域不做任何响应，绝不清空已选经文
      if (state.selectedVerses.size > 0) {
        const verseEl = el.closest?.('.verse-item[data-verse]');
        if (verseEl) {
          const vNum = Number(verseEl.dataset.verse);
          if (state.selectedVerses.has(vNum)) state.selectedVerses.delete(vNum);
          else state.selectedVerses.add(vNum);
          syncVerseSelectionUi();
        }
        return;
      }

      // 4. 正常沉浸阅读态下轻点屏幕 -> 呼出或收起顶部/底部浮层控制面板与主导航栏
      setControlsOpen(!state.controlsOpen);
    }

    function onStart(clientX, clientY, target) {
      if (swipeAnimating) return;
      const el = normalizeEventEl(target);
      active = true;
      startX = lastX = clientX;
      startY = clientY;
      startTime = lastMoveTime = performance.now();
      velocityX = 0;
      directionLock = 'none';
      longPressTriggered = false;
      clearLpTimer();

      // 优先记录触点命中（或 16px 邻近热区内）的行内特殊按钮，赋予更宽容的点击容差
      pendingSpecialBtn = resolveSpecialInlineBtn(target, clientX, clientY);

      // 若按在有正文的经文节上（且非胶囊/旧约引文圆圈/笔记小角标），才启动长按计时器
      const verseEl = el?.closest?.('.verse-item[data-verse]');
      const isSpecialSubBtn = Boolean(pendingSpecialBtn || el?.closest?.('[data-ra]'));
      const hasVerseText = !!(verseEl && (verseEl.textContent || '').trim());
      if (verseEl && hasVerseText && !isSpecialSubBtn) {
        longPressTimer = setTimeout(() => {
          if (active && directionLock === 'none') {
            triggerLongPressOnVerse(verseEl);
          }
        }, LONG_PRESS_MS);
      }
    }

    function onMove(clientX, clientY, rawEvent) {
      if (!active || swipeAnimating || longPressTriggered) return;
      const dx = clientX - startX;
      const dy = clientY - startY;
      const adx = Math.abs(dx);
      const ady = Math.abs(dy);

      if (adx > MOVE_CANCEL_PX || ady > MOVE_CANCEL_PX) {
        clearLpTimer();
      }

      // 若起手点在 ○ 等行内按钮（含邻近热区），在 20px 抖动容差内不锁死滑动方向，防止轻微抖动吞掉点击
      const lockThreshold = pendingSpecialBtn ? SPECIAL_BTN_MOVE_PX : 5;
      if (directionLock === 'none' && (adx > lockThreshold || ady > lockThreshold)) {
        pendingSpecialBtn = null;
        if (adx > ady * 1.05) {
          directionLock = 'horizontal';
          trackEl.style.transition = 'none';
          if (state.controlsOpen) setControlsOpen(false);
        } else {
          directionLock = 'vertical';
        }
      }

      if (directionLock === 'horizontal') {
        if (rawEvent.cancelable) rawEvent.preventDefault();
        const now = performance.now();
        const dt = now - lastMoveTime;
        if (dt > 4) {
          velocityX = (clientX - lastX) / dt;
          lastX = clientX;
          lastMoveTime = now;
        }

        // 在全书首章右滑或末章左滑时施加柔和橡皮筋阻尼
        const atEdge = (dx > 0 && !state.prevData) || (dx < 0 && !state.nextData);
        const dampedDx = atEdge ? dx * 0.28 : dx;
        trackEl.style.transform = `translate3d(calc(-33.333333% + ${dampedDx.toFixed(1)}px), 0, 0)`;
      }
    }

    function onEnd(clientX, clientY, target, isCancel = false, fromTouch = false) {
      if (!active) return;
      const capturedSpecialBtn = pendingSpecialBtn;
      pendingSpecialBtn = null;
      active = false;
      clearLpTimer();
      if (swipeAnimating || longPressTriggered) return;

      const dx = clientX - startX;
      const dy = clientY - startY;
      const adx = Math.abs(dx);
      const ady = Math.abs(dy);
      const elapsed = Math.max(1, performance.now() - startTime);

      if (!isCancel && directionLock === 'horizontal') {
        const vw = viewportEl.clientWidth || window.innerWidth || 390;
        const avgVel = dx / elapsed;
        const effVel = Math.abs(velocityX) > Math.abs(avgVel) ? velocityX : avgVel;
        const passDist = adx > vw * 0.16;
        const passFlick = adx > 18 && Math.abs(effVel) > 0.24;

        if ((passDist || passFlick) && dx < 0 && (state.nextData || getReaderAdjacentLocation(state.bookId, state.chapter, 1))) {
          animateSlideToAdjacent(1);
          return;
        }
        if ((passDist || passFlick) && dx > 0 && (state.prevData || getReaderAdjacentLocation(state.bookId, state.chapter, -1))) {
          animateSlideToAdjacent(-1);
          return;
        }
        // 未达翻章阈值，柔和回弹
        trackEl.style.transition = 'transform 165ms cubic-bezier(0.2, 0.9, 0.25, 1)';
        trackEl.style.transform = 'translate3d(-33.333333%, 0, 0)';
        return;
      }

      // 若起手或落点命中行内特殊按钮（○ / 关联章节 / 笔记角标），允许 ≤20px 抖动与 <800ms 轻按直接稳定触发
      if (!isCancel && adx <= SPECIAL_BTN_MOVE_PX && ady <= SPECIAL_BTN_MOVE_PX && elapsed < SPECIAL_BTN_TAP_MS) {
        const specialBtn = capturedSpecialBtn || resolveSpecialInlineBtn(target, clientX, clientY);
        if (specialBtn) {
          triggerSpecialInlineBtn(specialBtn, fromTouch);
          return;
        }
      }

      // 普通单点屏幕（Single Tap）判定
      if (!isCancel && directionLock === 'none' && adx <= MOVE_CANCEL_PX && ady <= MOVE_CANCEL_PX && elapsed < 400) {
        handleSingleTapTarget(target, clientX, clientY, fromTouch);
      }
    }

    // 移动端原生 Touch 事件监听
    viewportEl.addEventListener(
      'touchstart',
      (e) => {
        if (e.touches.length !== 1) {
          clearLpTimer();
          pendingSpecialBtn = null;
          return;
        }
        lastTouchTime = Date.now();
        onStart(e.touches[0].clientX, e.touches[0].clientY, e.target);
      },
      { passive: true }
    );

    viewportEl.addEventListener(
      'touchmove',
      (e) => {
        if (e.touches.length !== 1) return;
        lastTouchTime = Date.now();
        onMove(e.touches[0].clientX, e.touches[0].clientY, e);
      },
      { passive: false }
    );

    viewportEl.addEventListener(
      'touchend',
      (e) => {
        lastTouchTime = Date.now();
        const t = e.changedTouches[0];
        if (t) onEnd(t.clientX, t.clientY, e.target, false, true);
      },
      { passive: true }
    );

    viewportEl.addEventListener(
      'touchcancel',
      (e) => {
        const t = e.changedTouches[0];
        onEnd(t ? t.clientX : startX, t ? t.clientY : startY, e.target, true, true);
      },
      { passive: true }
    );

    // 桌面端鼠标手势兼容（排除触摸设备合成的模拟鼠标事件）
    viewportEl.addEventListener('mousedown', (e) => {
      if (Date.now() - lastTouchTime < 650 || e.button !== 0) return;
      onStart(e.clientX, e.clientY, e.target);
    });
    window.addEventListener('mousemove', (e) => {
      if (!active || Date.now() - lastTouchTime < 650) return;
      onMove(e.clientX, e.clientY, e);
    });
    window.addEventListener('mouseup', (e) => {
      if (!active || Date.now() - lastTouchTime < 650) return;
      onEnd(e.clientX, e.clientY, e.target, false, false);
    });

    // 独立原生 click 委托监听（含 16px 邻近坐标热区兜底）：确保键盘、桌面鼠标或无 touchstart 路径也能 100% 稳定触发
    viewportEl.addEventListener('click', (e) => {
      const specialBtn = resolveSpecialInlineBtn(e.target, e.clientX, e.clientY);
      if (!specialBtn) return;
      e.stopPropagation();
      triggerSpecialInlineBtn(specialBtn, false);
    });

    // Web 层彻底屏蔽移动端长按系统复制/分享/全选弹出菜单，并在桌面端支持右键唤起经文操作条
    viewportEl.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const verseEl = e.target.closest?.('.verse-item[data-verse]');
      if (verseEl && Date.now() - lastTouchTime >= 650) {
        triggerLongPressOnVerse(verseEl);
      }
    });

    // 正文上下滚动时自动平滑收起浮层控制栏回归沉浸态
    let lastScrollY = 0;
    paneCurEl.addEventListener(
      'scroll',
      () => {
        const curY = paneCurEl.scrollTop;
        if (Date.now() > ignoreScrollUntil && state.controlsOpen && Math.abs(curY - lastScrollY) > 16) {
          setControlsOpen(false);
        }
        // 按计划读经且属于当天计划任务卷章，浏览到屏幕最下方不再出现经文内容时自动登记本章已读
        if (
          Date.now() > ignoreScrollUntil &&
          state.planContext &&
          state.planContext.planId &&
          isChapterInActivePlanDay(state.bookId, state.chapter) &&
          isScriptureBottomVisible()
        ) {
          maybeAutoCheckinPlanChapter();
        }
        lastScrollY = curY;
      },
      { passive: true }
    );
  }

  /** 打开「关联章节 / 平行经文」底部预览抽屉，支持直接预览全文与一键跳转阅读 */
  async function openXrefPreviewSheet(refObj) {
    const targetBook = BOOK_MAP[refObj.bookId];
    if (!targetBook) return;

    ctx.openModal({
      title: `关联经文 · ${refObj.label}`,
      bodyHtml: `<div class="empty-box" id="xrefLoadingBox">正在加载《${escHtml(targetBook.name)}》经文…</div>`,
      footHtml: `
        <button type="button" class="btn btn-outline" data-modal-close>关闭预览</button>
        <button type="button" class="btn btn-primary" id="btnJumpToXref">
          跳转至 ${escHtml(targetBook.name)} 第${refObj.ch}${targetBook.unit} 阅读 ›
        </button>
      `,
      async onMount(panel) {
        panel.querySelector('#btnJumpToXref').onclick = () => {
          ctx.closeModal();
          openChapter(targetBook.id, refObj.ch, { focusVerse: refObj.v1 || 1 });
        };

        try {
          const collected = [];
          const endCh = refObj.endCh && refObj.endCh >= refObj.ch ? refObj.endCh : refObj.ch;
          for (let c = refObj.ch; c <= endCh; c++) {
            const chData = await loadChapter(targetBook.id, c);
            const chPresent = new Set(chData.verses.map(([vn]) => Number(vn)));
            for (const [vNum, vText] of chData.verses) {
              const afterStart = c > refObj.ch || vNum >= (refObj.v1 || 1);
              const beforeEnd = c < endCh || vNum <= (refObj.v2 || 999);
              if (afterStart && beforeEnd) {
                collected.push({ ch: c, vNum, vText, chPresent });
              }
            }
          }
          const box = panel.querySelector('#xrefLoadingBox');
          if (!box) return;
          box.outerHTML = `
            <div class="verses-container" style="font-size:16px;line-height:1.85;font-family:'Noto Serif CJK SC','Songti SC',Georgia,serif;">
              ${collected
                .map(
                  (it) => `
                <div style="margin-bottom:8px;">
                  <sup class="verse-num">${endCh > refObj.ch ? `${it.ch}:${it.vNum}` : it.vNum}</sup>
                  <span>${formatEmbeddedAncientVerseNum(formatVerseHtml(it.vText), Number(it.vNum), it.chPresent)}</span>
                </div>`
                )
                .join('')}
            </div>
          `;
        } catch (err) {
          const box = panel.querySelector('#xrefLoadingBox');
          if (box) box.textContent = err.message || '加载关联经文失败';
        }
      }
    });
  }

  /** 打开「新约引用旧约经文」预览弹窗，实时加载被引用的旧约经文并支持一键跳转阅读 */
  async function openOtQuotePreviewSheet(ntKey) {
    if (state.controlsOpen) setControlsOpen(false);
    try {
      if (!ntOtQuotesMap) {
        ntOtQuotesMap = await loadNtOtQuotes();
      }
    } catch (err) {
      if (ctx.showToast) ctx.showToast('加载旧约引文索引失败，请稍后重试');
      return;
    }
    const refs = ntOtQuotesMap?.[ntKey];
    if (!Array.isArray(refs) || refs.length === 0) {
      if (ctx.showToast) ctx.showToast('未找到该节对应的旧约引文记录');
      return;
    }

    const parts = String(ntKey || '').split(':');
    const ntBook = BOOK_MAP[parts[0]];
    const ntRefLabel = ntBook ? `${ntBook.name} ${parts[1]}:${parts[2]}` : ntKey;

    ctx.openModal({
      title: `引用旧约 · ${ntRefLabel}`,
      bodyHtml: `<div class="empty-box" id="otQuoteLoadingBox">正在加载引用的旧约经文…</div>`,
      footHtml: `<button type="button" class="btn btn-outline" data-modal-close>关闭</button>`,
      async onMount(panel) {
        try {
          const cards = await Promise.all(
            refs.map(async (ref, idx) => {
              const targetBook = BOOK_MAP[ref.bookId];
              if (!targetBook) return '';
              const chData = await loadChapter(targetBook.id, ref.ch);
              const chPresent = new Set(chData.verses.map(([vn]) => Number(vn)));
              const vStart = Number(ref.v1) || 1;
              const vEnd = Number(ref.v2) || vStart;
              const matched = chData.verses.filter(([vNum]) => vNum >= vStart && vNum <= vEnd);
              const versesHtml = matched
                .map(
                  ([vNum, vText]) => `
                    <div class="ot-quote-verse-row">
                      <sup class="verse-num">${vNum}</sup>
                      <span>${formatEmbeddedAncientVerseNum(formatVerseHtml(vText), Number(vNum), chPresent)}</span>
                    </div>`
                )
                .join('');
              return `
                <div class="ot-quote-card">
                  <div class="ot-quote-card-head">
                    <span class="ot-quote-card-title">${escHtml(ref.label || `${targetBook.name} ${ref.ch}:${vStart}`)}</span>
                    <button type="button" class="ot-quote-jump-btn" data-ot-jump-idx="${idx}">前往本章阅读 ›</button>
                  </div>
                  <div class="ot-quote-verses">${versesHtml || '<div class="empty-box">未找到对应经节</div>'}</div>
                </div>
              `;
            })
          );
          const box = panel.querySelector('#otQuoteLoadingBox');
          if (!box) return;
          box.outerHTML = `<div class="ot-quote-list">${cards.filter(Boolean).join('')}</div>`;
          panel.querySelectorAll('[data-ot-jump-idx]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const ref = refs[Number(btn.dataset.otJumpIdx)];
              if (!ref || !BOOK_MAP[ref.bookId]) return;
              ctx.closeModal();
              openChapter(ref.bookId, ref.ch, { focusVerse: ref.v1 || 1 });
            });
          });
        } catch (err) {
          const box = panel.querySelector('#otQuoteLoadingBox');
          if (box) box.textContent = err.message || '加载旧约引文失败';
        }
      }
    });
  }

  /** 获取当前选中的经文条目数组 */
  function getSelectedVerseItems() {
    if (!state.curData) return [];
    const sortedNums = [...state.selectedVerses].sort((a, b) => a - b);
    const map = new Map(state.curData.verses);
    return sortedNums
      .filter((n) => map.has(n))
      .map((n) => ({
        verse: n,
        text: map.get(n)
      }));
  }

  /** 打开「快速选卷/选章」弹窗（顶部仅保留「卷」与「章」两个标签） */
  function openBookChapterPicker(initialTab = 'books') {
    state.pickerTab = initialTab === 'chapters' ? 'chapters' : 'books';
    state.pickerOtCat = '全部旧约';
    state.pickerNtCat = '全部新约';
    state.pickerQuery = '';
    state.pickerTargetBookId = state.bookId || 'GEN';
    renderPickerModal();
  }

  function renderPickerModal() {
    const { v2 } = ctx.getState();
    const last = v2.lastRead;
    const lastBook = BOOK_MAP[last?.bookId] || BOOK_MAP.GEN;

    const renderBookGridCards = (list) =>
      list
        .map(
          (b) => `
          <button type="button" class="picker-book-btn ${b.id === state.bookId ? 'active' : ''}" data-pka="select-book" data-book="${b.id}" title="${escHtml(b.name)}（共 ${b.chapters} ${b.unit}）">
            <strong class="picker-book-abbr">${escHtml(b.abbr)}</strong>
            <span class="picker-book-name">${escHtml(b.name)}</span>
            <span class="picker-book-count">共${b.chapters}${b.unit}</span>
          </button>`
        )
        .join('');

    const buildUnifiedBooksSectionsHtml = () => {
      const q = state.pickerQuery.trim();
      const otBooks = BOOKS.filter((b) => {
        if (b.testament !== '旧约') return false;
        if (q) return matchBookQuery(b, q);
        return state.pickerOtCat.startsWith('全部') ? true : b.category === state.pickerOtCat;
      });
      const ntBooks = BOOKS.filter((b) => {
        if (b.testament !== '新约') return false;
        if (q) return matchBookQuery(b, q);
        return state.pickerNtCat.startsWith('全部') ? true : b.category === state.pickerNtCat;
      });

      if (q && !otBooks.length && !ntBooks.length) {
        return '<div class="empty-box">未找到匹配的书卷</div>';
      }

      const otSectionHtml =
        !q || otBooks.length
          ? `
            <div class="picker-testament-section" data-testament-sec="旧约">
              <div class="picker-testament-divider">
                <span class="picker-testament-badge">旧约</span>
                <span class="picker-testament-meta">${q ? `匹配 ${otBooks.length} 卷` : '共 39 卷'}</span>
              </div>
              ${
                q
                  ? ''
                  : `<div class="picker-cats">
                      ${OT_CATEGORIES.map(
                        (c) =>
                          `<button type="button" class="picker-cat-btn ${state.pickerOtCat === c ? 'active' : ''}" data-pka="set-ot-cat" data-val="${c}">${c}</button>`
                      ).join('')}
                     </div>`
              }
              <div class="picker-books-grid">${renderBookGridCards(otBooks)}</div>
            </div>
          `
          : '';

      const ntSectionHtml =
        !q || ntBooks.length
          ? `
            <div class="picker-testament-section picker-testament-nt" data-testament-sec="新约">
              <div class="picker-testament-divider">
                <span class="picker-testament-badge">新约</span>
                <span class="picker-testament-meta">${q ? `匹配 ${ntBooks.length} 卷` : '共 27 卷'}</span>
              </div>
              ${
                q
                  ? ''
                  : `<div class="picker-cats">
                      ${NT_CATEGORIES.map(
                        (c) =>
                          `<button type="button" class="picker-cat-btn ${state.pickerNtCat === c ? 'active' : ''}" data-pka="set-nt-cat" data-val="${c}">${c}</button>`
                      ).join('')}
                     </div>`
              }
              <div class="picker-books-grid">${renderBookGridCards(ntBooks)}</div>
            </div>
          `
          : '';

      return otSectionHtml + ntSectionHtml;
    };

    const buildChaptersPaneHtml = () => {
      const targetBook = BOOK_MAP[state.pickerTargetBookId] || BOOK_MAP[state.bookId] || BOOK_MAP.GEN;
      const chButtons = Array.from({ length: targetBook.chapters }, (_, idx) => {
        const c = idx + 1;
        const isCur = targetBook.id === state.bookId && c === state.chapter;
        return `<button type="button" class="picker-ch-btn ${isCur ? 'active' : ''}" data-pka="pick-ch" data-book="${targetBook.id}" data-ch="${c}">${c}</button>`;
      }).join('');
      return `
        <div style="margin-bottom:12px;display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <strong style="font-size:14.5px;color:var(--ink);">《${escHtml(targetBook.name)}》</strong>
          <span class="card-sub">${targetBook.testament} · ${targetBook.category} · 共 ${targetBook.chapters} ${targetBook.unit}</span>
        </div>
        <div class="picker-chapters-grid">${chButtons}</div>
      `;
    };

    const initIndex = state.pickerTab === 'chapters' ? 1 : 0;

    ctx.openModal({
      title: '选择圣经书卷与章节',
      bodyHtml: `
        <div class="sub-tabs picker-top-tabs" style="margin-bottom:10px;">
          <button type="button" class="sub-tab-btn ${initIndex === 0 ? 'active' : ''}" data-pka="switch-tab" data-val="books">卷</button>
          <button type="button" class="sub-tab-btn ${initIndex === 1 ? 'active' : ''}" data-pka="switch-tab" data-val="chapters">章</button>
        </div>
        <div class="picker-swipe-viewport" id="pickerSwipeViewport">
          <div class="picker-swipe-track" id="pickerSwipeTrack" style="transform:translate3d(${initIndex === 1 ? '-50%' : '0%'},0,0);">
            <div class="picker-swipe-pane" data-picker-pane="books">
              <div style="display:flex;justify-content:flex-end;align-items:center;margin-bottom:10px;">
                <button type="button" class="btn btn-sm btn-soft" data-pka="jump-last">
                  上次：${escHtml(lastBook.abbr)} ${last?.chapter || 1}${lastBook.unit}
                </button>
              </div>
              <div id="pickerBooksUnifiedWrap">
                ${buildUnifiedBooksSectionsHtml()}
              </div>
            </div>
            <div class="picker-swipe-pane" data-picker-pane="chapters" id="pickerChaptersPane">
              ${buildChaptersPaneHtml()}
            </div>
          </div>
        </div>
      `,
      onMount(panel) {
        const viewportEl = panel.querySelector('#pickerSwipeViewport');
        const trackEl = panel.querySelector('#pickerSwipeTrack');
        const chaptersPaneEl = panel.querySelector('#pickerChaptersPane');
        const tabBtns = Array.from(panel.querySelectorAll('.picker-top-tabs [data-pka="switch-tab"]'));

        const applyTab = (tabName, animate = true) => {
          state.pickerTab = tabName === 'chapters' ? 'chapters' : 'books';
          const idx = state.pickerTab === 'chapters' ? 1 : 0;
          tabBtns.forEach((b) => {
            b.classList.toggle('active', b.dataset.val === state.pickerTab);
          });
          if (trackEl) {
            trackEl.style.transition = animate ? 'transform 260ms cubic-bezier(0.22, 1, 0.36, 1)' : 'none';
            trackEl.style.transform = `translate3d(${idx === 1 ? '-50%' : '0%'},0,0)`;
          }
          // 切到「章」时确保滚动到顶部方便点选
          if (idx === 1 && chaptersPaneEl) {
            chaptersPaneEl.scrollTop = 0;
          }
        };

        // 绑定左右手势滑动切换「卷」与「章」
        if (viewportEl && trackEl) {
          let touchActive = false;
          let lockAxis = null; // 'x' | 'y' | null
          let startX = 0;
          let startY = 0;
          let lastDx = 0;
          let startTs = 0;

          viewportEl.addEventListener(
            'touchstart',
            (ev) => {
              if (!ev.touches || ev.touches.length !== 1) return;
              const target = ev.target;
              if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
              const catsEl = target && target.closest ? target.closest('.picker-cats') : null;
              if (catsEl && catsEl.scrollWidth > catsEl.clientWidth + 4) return;
              touchActive = true;
              lockAxis = null;
              startX = ev.touches[0].clientX;
              startY = ev.touches[0].clientY;
              lastDx = 0;
              startTs = Date.now();
              trackEl.style.transition = 'none';
            },
            { passive: true }
          );

          viewportEl.addEventListener(
            'touchmove',
            (ev) => {
              if (!touchActive || !ev.touches || ev.touches.length !== 1) return;
              const dx = ev.touches[0].clientX - startX;
              const dy = ev.touches[0].clientY - startY;
              if (!lockAxis) {
                if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
                lockAxis = Math.abs(dx) > Math.abs(dy) * 1.15 ? 'x' : 'y';
              }
              if (lockAxis !== 'x') return;
              ev.preventDefault();
              lastDx = dx;
              const vw = viewportEl.clientWidth || 320;
              const baseOffsetPx = state.pickerTab === 'chapters' ? -vw : 0;
              let effectiveDx = dx;
              // 边界阻尼回弹
              if ((state.pickerTab === 'books' && dx > 0) || (state.pickerTab === 'chapters' && dx < 0)) {
                effectiveDx = dx * 0.25;
              }
              trackEl.style.transform = `translate3d(${baseOffsetPx + effectiveDx}px,0,0)`;
            },
            { passive: false }
          );

          const finishSwipe = () => {
            if (!touchActive) return;
            touchActive = false;
            if (lockAxis !== 'x') {
              lockAxis = null;
              return;
            }
            lockAxis = null;
            const elapsed = Math.max(1, Date.now() - startTs);
            const velocity = Math.abs(lastDx) / elapsed;
            const threshold = 52;
            const quickFlick = velocity >= 0.35 && Math.abs(lastDx) >= 24;

            if (state.pickerTab === 'books' && lastDx < 0 && (Math.abs(lastDx) >= threshold || quickFlick)) {
              applyTab('chapters', true);
            } else if (state.pickerTab === 'chapters' && lastDx > 0 && (Math.abs(lastDx) >= threshold || quickFlick)) {
              applyTab('books', true);
            } else {
              applyTab(state.pickerTab, true);
            }
          };

          viewportEl.addEventListener('touchend', finishSwipe, { passive: true });
          viewportEl.addEventListener('touchcancel', finishSwipe, { passive: true });
        }

        state.pickerQuery = '';

        panel.onclick = (ev) => {
          const btn = ev.target.closest('[data-pka]');
          if (!btn) return;
          const act = btn.dataset.pka;
          if (act === 'switch-tab') {
            applyTab(btn.dataset.val === 'chapters' ? 'chapters' : 'books', true);
          } else if (act === 'set-ot-cat') {
            state.pickerOtCat = btn.dataset.val;
            const wrap = panel.querySelector('#pickerBooksUnifiedWrap');
            if (wrap) wrap.innerHTML = buildUnifiedBooksSectionsHtml();
          } else if (act === 'set-nt-cat') {
            state.pickerNtCat = btn.dataset.val;
            const wrap = panel.querySelector('#pickerBooksUnifiedWrap');
            if (wrap) wrap.innerHTML = buildUnifiedBooksSectionsHtml();
          } else if (act === 'jump-last') {
            ctx.closeModal();
            openChapter(lastBook.id, last?.chapter || 1);
          } else if (act === 'select-book') {
            const b = BOOK_MAP[btn.dataset.book];
            if (!b) return;
            state.pickerTargetBookId = b.id;
            if (b.chapters === 1) {
              ctx.closeModal();
              openChapter(b.id, 1);
            } else {
              if (chaptersPaneEl) {
                chaptersPaneEl.innerHTML = buildChaptersPaneHtml();
              }
              applyTab('chapters', true);
            }
          } else if (act === 'pick-ch') {
            ctx.closeModal();
            openChapter(btn.dataset.book, Number(btn.dataset.ch));
          }
        };
      }
    });
  }

  /** 打开经文灵修笔记编辑弹窗 */
  function openVerseNoteModal(existingNote = null) {
    const { v2 } = ctx.getState();
    const targetBookId = existingNote?.bookId || state.bookId;
    const targetChapter = Number(existingNote?.chapter) || state.chapter;
    const bookMeta = BOOK_MAP[targetBookId] || BOOK_MAP.GEN;
    let targetVerses = [];
    let quoteText = '';
    const isEditingExisting = Boolean(existingNote && existingNote.id);

    if (existingNote) {
      targetVerses = existingNote.verses;
      quoteText = existingNote.quote || '';
    } else {
      const items = getSelectedVerseItems();
      if (!items.length) return;
      targetVerses = items.map((x) => x.verse);
      quoteText = items.map((x) => x.text.replace(/【[^】]*】/g, '')).join(' ');
      const keyStr = targetVerses.join(',');
      existingNote =
        v2.verseNotes.find(
          (n) => n.bookId === bookMeta.id && Number(n.chapter) === state.chapter && (n.verses || []).join(',') === keyStr
        ) || null;
    }

    const refLabel = `${bookMeta.name} ${targetChapter}:${compactVerseNums(targetVerses)}`;

    ctx.openModal({
      title: isEditingExisting ? `编辑笔记 · ${refLabel}` : `写笔记 · ${refLabel}`,
      bodyHtml: `
        <div class="card" style="background:var(--card-subtle);margin-bottom:14px;padding:12px 14px;">
          <div style="font-size:12px;color:var(--accent-gold);font-weight:700;margin-bottom:4px;">${escHtml(refLabel)}</div>
          <div style="font-size:13.5px;color:var(--ink-secondary);line-height:1.6;">“${escHtml(quoteText.slice(0, 260))}${quoteText.length > 260 ? '…' : ''}”</div>
        </div>
        <div class="form-group">
          <label class="form-label" for="verseNoteInput">默想亮光与祷告回应</label>
          <textarea id="verseNoteInput" class="form-textarea" rows="5" maxlength="2000" placeholder="写下神借着这段经文给你的感动、提醒或代祷事项…">${escHtml(existingNote?.content || '')}</textarea>
        </div>
      `,
      footHtml: `
        ${isEditingExisting ? '<button type="button" class="btn btn-danger" id="btnDeleteVerseNote">删除笔记</button>' : ''}
        <button type="button" class="btn btn-outline" data-modal-close>取消</button>
        <button type="button" class="btn btn-primary" id="btnSaveVerseNote">保存笔记</button>
      `,
      onMount(panel) {
        const ta = panel.querySelector('#verseNoteInput');
        setTimeout(() => ta?.focus(), 60);

        const delBtn = panel.querySelector('#btnDeleteVerseNote');
        if (delBtn && existingNote) {
          delBtn.onclick = () => {
            ctx.updateV2(
              (cur) => ({
                ...cur,
                verseNotes: cur.verseNotes.filter((n) => n.id !== existingNote.id)
              }),
              { silent: true }
            );
            ctx.closeModal();
            state.selectedVerses.clear();
            renderAllPanes({ preserveCurrentScroll: true });
            ctx.showToast('已删除该条灵修笔记');
          };
        }

        panel.querySelector('#btnSaveVerseNote').onclick = () => {
          const content = ta.value.trim();
          if (!content) {
            ctx.showToast('请先输入笔记内容');
            return;
          }
          const nowIso = new Date().toISOString();
          ctx.updateV2(
            (cur) => {
              if (isEditingExisting) {
                return {
                  ...cur,
                  verseNotes: cur.verseNotes.map((n) =>
                    n.id === existingNote.id ? { ...n, content, updatedAt: nowIso } : n
                  )
                };
              }
              const newNote = {
                id: 'vn_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
                bookId: bookMeta.id,
                chapter: targetChapter,
                verses: targetVerses,
                quote: quoteText.slice(0, 500),
                content,
                createdAt: nowIso,
                updatedAt: nowIso
              };
              return {
                ...cur,
                verseNotes: [newNote, ...cur.verseNotes]
              };
            },
            { silent: true }
          );
          ctx.closeModal();
          state.selectedVerses.clear();
          renderAllPanes({ preserveCurrentScroll: true });
          ctx.showToast('已保存灵修笔记');
        };
      }
    });
  }

  /** 打开经文精美分享图弹窗 */
  async function openShareCardModal() {
    const items = getSelectedVerseItems();
    if (!items.length) return;
    const bookMeta = BOOK_MAP[state.bookId];
    const refLabel = `${bookMeta.name} ${state.chapter}:${compactVerseNums(items.map((x) => x.verse))}`;
    const { v2 } = ctx.getState();
    const matchedNote = v2.verseNotes.find(
      (n) => n.bookId === bookMeta.id && Number(n.chapter) === state.chapter && n.verses?.includes(items[0].verse)
    );

    let cardStyle = 'warm';
    let customNote = matchedNote ? matchedNote.content.slice(0, 120) : '';
    let latestCard = null;

    ctx.openModal({
      title: '生成经文分享卡片',
      bodyHtml: `
        <div style="display:flex;justify-content:center;gap:8px;margin-bottom:12px;" id="shareStyleTabs">
          <button type="button" class="prefs-chip active" data-style="warm">纸白雅致</button>
          <button type="button" class="prefs-chip" data-style="forest">松林深青</button>
          <button type="button" class="prefs-chip" data-style="sepia">古卷米黄</button>
        </div>
        <div id="shareCardPreviewBox" style="min-height:220px;display:flex;align-items:center;justify-content:center;">
          <span class="card-sub">正在绘制高清经文卡片…</span>
        </div>
        <div class="form-group" style="margin-top:12px;margin-bottom:0;">
          <input type="text" id="shareCardNoteInput" class="form-input" maxlength="120"
                 placeholder="可选：附上一句灵修亮光（留空则仅展示经文）" value="${escHtml(customNote)}">
        </div>
      `,
      footHtml: `
        <button type="button" class="btn btn-outline" data-modal-close>关闭</button>
        <button type="button" class="btn btn-primary" id="btnDownloadShareCard">保存图片 / 发送分享</button>
      `,
      async onMount(panel) {
        const previewBox = panel.querySelector('#shareCardPreviewBox');
        const noteInp = panel.querySelector('#shareCardNoteInput');

        async function redraw() {
          latestCard = await renderVerseShareCard({
            reference: refLabel,
            verses: items,
            note: customNote,
            style: cardStyle,
            dateText: formatFullDate(todayKey())
          });
          previewBox.innerHTML = `<img class="share-preview-img" src="${latestCard.dataUrl}" alt="${escHtml(refLabel)} 经文卡片">`;
        }

        await redraw();

        panel.querySelector('#shareStyleTabs').onclick = (ev) => {
          const btn = ev.target.closest('[data-style]');
          if (!btn) return;
          cardStyle = btn.dataset.style;
          panel.querySelectorAll('#shareStyleTabs .prefs-chip').forEach((b) => b.classList.toggle('active', b === btn));
          redraw();
        };

        let timer = null;
        noteInp.oninput = () => {
          customNote = noteInp.value;
          clearTimeout(timer);
          timer = setTimeout(redraw, 220);
        };

        panel.querySelector('#btnDownloadShareCard').onclick = async () => {
          if (!latestCard) return;
          const fname = `经文卡片_${bookMeta.abbr}${state.chapter}.png`;
          const res = await shareOrDownloadImage(latestCard.blob, latestCard.dataUrl, fname);
          if (res === 'downloaded') ctx.showToast('已保存高清经文分享图');
          else if (res === 'shared') ctx.showToast('已唤起系统分享');
        };
      }
    });
  }

  /** 打开全文搜索弹窗（v6.8.4：同步暖纸胶囊搜索栏、分段切换条与标准历史记录管理） */
  function openSearchModal() {
    let bibleHistEditMode = false;
    ctx.openModal({
      title: '经文搜索',
      bodyHtml: `
        <form id="bibleSearchForm" class="search-capsule-form">
          <div class="search-capsule-wrap">
            <svg class="search-capsule-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
            <input type="search" id="bibleSearchInput" class="search-capsule-input" placeholder="" value="${escHtml(state.searchQuery)}" autocomplete="off" enterkeyhint="search">
            <button type="button" id="bibleSearchClearBtn" class="books-search-clear-btn" aria-label="清空输入" style="display:${state.searchQuery ? 'inline-flex' : 'none'};">×</button>
          </div>
          <button type="submit" class="inbook-search-submit-btn">搜索</button>
        </form>
        <div class="inbook-scope-tabs bible-scope-tabs" id="searchScopeTabs" role="tablist">
          <button type="button" class="inbook-scope-tab ${state.searchScope === 'chapter' ? 'active' : ''}" data-scope="chapter">本章</button>
          <button type="button" class="inbook-scope-tab ${state.searchScope === 'all' ? 'active' : ''}" data-scope="all">全本</button>
          <button type="button" class="inbook-scope-tab ${state.searchScope === '旧约' ? 'active' : ''}" data-scope="旧约">旧约</button>
          <button type="button" class="inbook-scope-tab ${state.searchScope === '新约' ? 'active' : ''}" data-scope="新约">新约</button>
        </div>
        <div id="bibleSearchHistoryBox"></div>
        <div id="bibleSearchResultsBox">
          <div class="empty-box" style="margin-top:14px;">输入关键词即可在 66 卷和合本经文中极速检索</div>
        </div>
      `,
      onMount(panel) {
        const inp = panel.querySelector('#bibleSearchInput');
        const clearBtn = panel.querySelector('#bibleSearchClearBtn');
        const box = panel.querySelector('#bibleSearchResultsBox');
        const histBox = panel.querySelector('#bibleSearchHistoryBox');
        const form = panel.querySelector('#bibleSearchForm');
        setTimeout(() => inp?.focus(), 60);

        const syncClearBtn = () => {
          if (clearBtn) clearBtn.style.display = inp?.value ? 'inline-flex' : 'none';
        };
        if (inp) {
          inp.addEventListener('input', () => {
            syncClearBtn();
            if (!inp.value.trim()) {
              state.searchQuery = '';
              renderHistoryChips();
              box.innerHTML = `<div class="empty-box" style="margin-top:14px;">输入关键词即可在 66 卷和合本经文中极速检索</div>`;
            }
          });
        }
        if (clearBtn) {
          clearBtn.onclick = () => {
            if (inp) { inp.value = ''; inp.focus(); }
            state.searchQuery = '';
            syncClearBtn();
            renderHistoryChips();
            box.innerHTML = `<div class="empty-box" style="margin-top:14px;">输入关键词即可在 66 卷和合本经文中极速检索</div>`;
          };
        }

        function renderHistoryChips() {
          const hist = ctx.getState().v2.searchHistory || [];
          if (!hist.length) {
            bibleHistEditMode = false;
            histBox.innerHTML = '';
            return;
          }
          const isEdit = bibleHistEditMode;
          histBox.innerHTML = `
            <div class="books-search-history inbook-search-history ${isEdit ? 'is-editing' : ''}">
              <div class="books-search-history-head">
                <div class="books-search-history-left">
                  <button type="button" class="books-history-trash-btn ${isEdit ? 'is-active' : ''}" data-sh-toggle-edit="1" aria-label="管理搜索历史" title="管理搜索历史">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>
                  </button>
                  <span class="books-search-history-title">搜索历史</span>
                </div>
                ${
                  isEdit
                    ? `<div class="books-search-history-right">
                        <button type="button" class="books-search-history-action is-danger" data-sh-clear="1">全部删除</button>
                        <button type="button" class="books-search-history-action is-done" data-sh-exit-edit="1">完成</button>
                      </div>`
                    : ''
                }
              </div>
              <div class="books-search-history-list">
                ${hist
                  .map((item) =>
                    isEdit
                      ? `<span class="books-history-chip is-editing">
                          <span class="books-history-chip-label">${escHtml(item)}</span>
                          <button type="button" class="books-history-chip-del" data-sh-del="${escHtml(item)}" aria-label="删除记录">×</button>
                        </span>`
                      : `<span class="books-history-chip">
                          <button type="button" class="books-history-chip-btn" data-sh-q="${escHtml(item)}">${escHtml(item)}</button>
                        </span>`
                  )
                  .join('')}
              </div>
            </div>
          `;
        }
        renderHistoryChips();

        histBox.onclick = (ev) => {
          if (ev.target.closest('[data-sh-toggle-edit]')) {
            bibleHistEditMode = !bibleHistEditMode;
            renderHistoryChips();
            return;
          }
          if (ev.target.closest('[data-sh-exit-edit]')) {
            bibleHistEditMode = false;
            renderHistoryChips();
            return;
          }
          if (ev.target.closest('[data-sh-clear]')) {
            bibleHistEditMode = false;
            ctx.updateV2((v2) => ({ ...v2, searchHistory: [] }), { silent: true });
            renderHistoryChips();
            return;
          }
          const delOne = ev.target.closest('[data-sh-del]');
          if (delOne) {
            const targetKw = delOne.dataset.shDel;
            ctx.updateV2(
              (v2) => ({ ...v2, searchHistory: (v2.searchHistory || []).filter((x) => x !== targetKw) }),
              { silent: true }
            );
            renderHistoryChips();
            return;
          }
          const chip = ev.target.closest('[data-sh-q]');
          if (chip) {
            inp.value = chip.dataset.shQ;
            syncClearBtn();
            runSearch();
          }
        };

        function highlightKeywords(raw, keywords) {
          let html = escHtml(raw.replace(/【[^】]*】/g, ''));
          for (const kw of keywords) {
            if (!kw) continue;
            const pattern = [...kw].map((ch) => escHtml(ch).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\u3000?');
            html = html.replace(new RegExp(pattern, 'g'), (m) => `<mark>${m}</mark>`);
          }
          return html;
        }

        async function runSearch() {
          const q = inp.value.trim();
          if (!q) return;
          state.searchQuery = q;
          ctx.updateV2((v2) => {
            const prev = Array.isArray(v2.searchHistory) ? v2.searchHistory : [];
            const next = [q, ...prev.filter((x) => x !== q)].slice(0, 10);
            return { ...v2, searchHistory: next };
          }, { silent: true });
          renderHistoryChips();
          box.innerHTML = `<div class="empty-box" id="searchProgMsg">正在检索圣经经文…</div>`;
          const progEl = box.querySelector('#searchProgMsg');

          let res;
          if (state.searchScope === 'chapter') {
            const keywords = q.split(/\s+/).filter(Boolean);
            const curBook = BOOK_MAP[state.bookId] || BOOK_MAP.GEN;
            const verses = state.curData?.verses || [];
            const matched = [];
            for (const [vNum, rawText] of verses) {
              const clean = String(rawText || '').replace(/【[^】]*】/g, '').replace(/\u3000/g, '');
              if (keywords.every((kw) => clean.includes(kw))) {
                matched.push({
                  bookId: curBook.id,
                  bookName: curBook.name,
                  chapter: state.chapter,
                  verse: vNum,
                  text: rawText
                });
              }
            }
            res = { results: matched, totalMatches: matched.length, keywords };
          } else {
            res = await searchBible(q, state.searchScope, (done, total) => {
              if (progEl) progEl.textContent = `正在加载并建立离线索引（${done}/${total} 卷）…`;
            });
          }

          if (!res.results.length) {
            box.innerHTML = `<div class="empty-box">未找到包含「${escHtml(q)}」的经文</div>`;
            return;
          }

          const moreTip =
            res.totalMatches > res.results.length
              ? `（共命中 ${res.totalMatches} 节，展示前 ${res.results.length} 节）`
              : `（共找到 ${res.totalMatches} 节经文）`;

          box.innerHTML = `
            <div class="card-sub" style="margin-bottom:8px;">搜索结果 ${moreTip} · 点击跳转至原章阅读</div>
            ${res.results
              .map(
                (hit) => `
              <div class="search-hit" data-hit-book="${hit.bookId}" data-hit-ch="${hit.chapter}" data-hit-v="${hit.verse}">
                <div style="font-weight:700;font-size:13.5px;color:var(--primary);margin-bottom:3px;">
                  ${escHtml(hit.bookName)} ${hit.chapter}:${hit.verse}
                </div>
                <div style="font-size:14px;line-height:1.6;">${highlightKeywords(hit.text, res.keywords)}</div>
              </div>`
              )
              .join('')}
          `;
        }

        if (state.searchQuery.trim()) runSearch();

        form.onsubmit = (e) => {
          e.preventDefault();
          runSearch();
        };

        panel.querySelector('#searchScopeTabs').onclick = (ev) => {
          const btn = ev.target.closest('[data-scope]');
          if (!btn) return;
          state.searchScope = btn.dataset.scope;
          panel.querySelectorAll('#searchScopeTabs .sub-tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
          if (inp.value.trim()) runSearch();
        };

        box.onclick = (ev) => {
          const card = ev.target.closest('[data-hit-book]');
          if (!card) return;
          ctx.closeModal();
          openChapter(card.dataset.hitBook, Number(card.dataset.hitCh), {
            focusVerse: Number(card.dataset.hitV)
          });
        };
      }
    });
  }

  /** 处理浮层控制面板、常驻顶栏及长按经文菜单的按钮事件 */
  async function handleControlAction(ev) {
    if (isBottomControlsGuarded() && ev.target.closest('#readerFloatBottom')) {
      ev.preventDefault();
      ev.stopPropagation();
      return;
    }
    const el = ev.target.closest('[data-ra]');
    if (!el) return;
    ev.stopPropagation();
    const act = el.dataset.ra;

    if (act === 'open-picker') {
      openBookChapterPicker();
      return;
    }

    if (act === 'open-search') {
      setControlsOpen(false);
      openSearchModal();
      return;
    }

    if (act === 'toggle-bookmark') {
      toggleCurrentBookmark();
      return;
    }

    if (act === 'open-bookmarks') {
      openBookmarksModal();
      return;
    }

    if (act === 'open-bible-notes') {
      setControlsOpen(false);
      openBibleNotesModal();
      return;
    }

    if (act === 'open-history') {
      setControlsOpen(false);
      openBrowseHistoryModal();
      return;
    }

    if (act === 'toggle-tts') {
      if (ttsState.active) stopTts();
      else startTts();
      return;
    }

    if (act === 'tts-toggle-pause') {
      toggleTtsPause();
      return;
    }

    if (act === 'tts-cycle-rate') {
      cycleTtsRate();
      return;
    }

    if (act === 'tts-stop') {
      stopTts();
      return;
    }

    if (act === 'toggle-settings') {
      setSettingsOpen(!state.settingsOpen);
      return;
    }

    if (act === 'close-settings') {
      setSettingsOpen(false);
      return;
    }

    if (act === 'exit-reader') {
      stopTts();
      clearShortChapterAutoTimer();
      setControlsOpen(false);
      ctx.exitReader();
      return;
    }

    if (act === 'back-to-plans') {
      stopTts();
      clearShortChapterAutoTimer();
      setControlsOpen(false);
      ctx.navigateTab('plans');
      return;
    }

    if (act === 'set-layout') {
      const mode = el.dataset.val === 'paragraph' ? 'paragraph' : 'verse';
      ctx.updateV2((v2) => ({ ...v2, readerPrefs: { ...v2.readerPrefs, layoutMode: mode } }), { silent: true });
      renderFloatBottom();
      renderAllPanes({ preserveCurrentScroll: true });
      return;
    }

    if (act === 'set-theme') {
      ctx.setTheme(el.dataset.val);
      renderFloatBottom();
      return;
    }

    if (act === 'set-fontsize') {
      ctx.updateV2(
        (v2) => ({ ...v2, readerPrefs: { ...v2.readerPrefs, fontSize: Number(el.dataset.val) } }),
        { silent: true }
      );
      renderFloatBottom();
      renderAllPanes({ preserveCurrentScroll: true });
      return;
    }

    if (act === 'set-lineheight') {
      applyTypographySpacing('lineHeight', Number(el.dataset.val));
      return;
    }

    if (act === 'step-lineheight') {
      const { v2 } = ctx.getState();
      const cur = Number.isFinite(Number(v2.readerPrefs.lineHeight)) ? Number(v2.readerPrefs.lineHeight) : 1.8;
      applyTypographySpacing('lineHeight', cur + Number(el.dataset.delta || 0));
      return;
    }

    if (act === 'step-letterspacing') {
      const { v2 } = ctx.getState();
      const cur = Number.isFinite(Number(v2.readerPrefs.letterSpacing)) ? Number(v2.readerPrefs.letterSpacing) : 0;
      applyTypographySpacing('letterSpacing', cur + Number(el.dataset.delta || 0));
      return;
    }

    if (act === 'set-font') {
      ctx.updateV2(
        (v2) => ({ ...v2, readerPrefs: { ...v2.readerPrefs, fontFamily: el.dataset.val } }),
        { silent: true }
      );
      renderFloatBottom();
      renderAllPanes({ preserveCurrentScroll: true });
      return;
    }

    if (act === 'clear-sel') {
      state.selectedVerses.clear();
      syncVerseSelectionUi();
      return;
    }

    if (act === 'apply-hl') {
      const color = el.dataset.color;
      const nowIso = new Date().toISOString();
      const targets = [...state.selectedVerses];
      const verseTextMap = new Map((state.curData?.verses || []).map(([vn, vt]) => [vn, String(vt || '').replace(/【[^】]*】/g, '').replace(/\u3000/g, '').trim()]));
      ctx.updateV2(
        (v2) => {
          const nextHl = { ...v2.highlights };
          for (const v of targets) {
            nextHl[`${state.bookId}:${state.chapter}:${v}`] = {
              color,
              updatedAt: nowIso,
              quote: verseTextMap.get(v) || ''
            };
          }
          return { ...v2, highlights: nextHl };
        },
        { silent: true }
      );
      state.selectedVerses.clear();
      renderAllPanes({ preserveCurrentScroll: true });
      ctx.showToast('已标记经文划线');
      return;
    }

    if (act === 'clear-hl') {
      const targets = [...state.selectedVerses];
      ctx.updateV2(
        (v2) => {
          const nextHl = { ...v2.highlights };
          for (const v of targets) {
            delete nextHl[`${state.bookId}:${state.chapter}:${v}`];
          }
          return { ...v2, highlights: nextHl };
        },
        { silent: true }
      );
      state.selectedVerses.clear();
      renderAllPanes({ preserveCurrentScroll: true });
      ctx.showToast('已清除所选划线');
      return;
    }

    if (act === 'copy-verses') {
      const items = getSelectedVerseItems();
      if (!items.length) return;
      const bookMeta = BOOK_MAP[state.bookId];
      const verseRangeStr = compactVerseNums(items.map((x) => x.verse)).replace(/,/g, ', ');
      const ref = `${bookMeta.name} ${state.chapter}:${verseRangeStr}`;
      const body = items
        .map((x) =>
          String(x.text || '')
            .replace(/<[^>]*>/g, '')
            .replace(/【[^】]*】/g, '')
            .replace(/\s+/g, ' ')
            .trim()
        )
        .filter(Boolean)
        .join('');
      const fullText = `[${ref}] ${body}`;
      if (window.AndroidHost && typeof window.AndroidHost.copyText === 'function') {
        window.AndroidHost.copyText(fullText);
      } else {
        try {
          await navigator.clipboard.writeText(fullText);
        } catch {
          const ta = document.createElement('textarea');
          ta.value = fullText;
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          ta.remove();
        }
      }
      state.selectedVerses.clear();
      syncVerseSelectionUi();
      ctx.showToast(`已复制 ${ref}`);
      return;
    }

    if (act === 'note-verses') {
      openVerseNoteModal();
      return;
    }

    if (act === 'share-verses') {
      openShareCardModal();
      return;
    }

    if (act === 'retry-load') {
      openChapter(state.bookId, state.chapter);
      return;
    }

    if (act === 'toggle-chapter-read' || act === 'mark-chapter-read') {
      const targetBookId = el.dataset.book || state.bookId;
      const targetCh = Number(el.dataset.ch) || state.chapter;
      const b = BOOK_MAP[targetBookId] || BOOK_MAP[state.bookId];
      if (typeof ctx.toggleChapterReadToday === 'function') {
        const res = ctx.toggleChapterReadToday(b.id, targetCh, state.planContext);
        const sessKey = `${b.id}:${targetCh}`;
        if (res.isRead) {
          manualUncheckedInSession.delete(sessKey);
          autoCheckedInSession.add(sessKey);
        } else {
          manualUncheckedInSession.add(sessKey);
          autoCheckedInSession.delete(sessKey);
        }
        refreshCurrentChapterEndUi();
        if (res.isRead) {
          const planTip = res.syncedPlans?.length ? `（已同步计划：${res.syncedPlans.join('、')}）` : '';
          ctx.showToast(`✓ 本章已读：《${b.name}》第 ${targetCh} ${b.unit}${planTip}`);
        } else {
          ctx.showToast(`已取消《${b.name}》第 ${targetCh} ${b.unit}的今日打卡`);
        }
      } else {
        ctx.recordChaptersRead([{ bookId: b.id, start: targetCh, end: targetCh }]);
        refreshCurrentChapterEndUi();
        ctx.showToast(`已将《${b.name}》第 ${targetCh} ${b.unit}记入今日读经`);
      }
      return;
    }

    if (act === 'chapter-end-finish-exit') {
      if (typeof ctx.toggleChapterReadToday === 'function' && !isChapterReadToday(state.bookId, state.chapter)) {
        ctx.toggleChapterReadToday(state.bookId, state.chapter, state.planContext);
      }
      if (typeof ctx.ensurePlanSegmentCompleted === 'function' && state.planContext) {
        ctx.ensurePlanSegmentCompleted(state.planContext);
      }
      stopTts();
      clearShortChapterAutoTimer();
      setControlsOpen(false);
      ctx.showToast('🎉 今日读经计划已全部完成！');
      if (typeof ctx.navigateTab === 'function') ctx.navigateTab('today');
      else ctx.exitReader();
      return;
    }

    if (act === 'chapter-end-next-plan') {
      const curPlanId = state.planContext?.planId || '';
      if (typeof ctx.toggleChapterReadToday === 'function' && !isChapterReadToday(state.bookId, state.chapter)) {
        ctx.toggleChapterReadToday(state.bookId, state.chapter, state.planContext);
      }
      if (typeof ctx.ensurePlanSegmentCompleted === 'function' && state.planContext) {
        ctx.ensurePlanSegmentCompleted(state.planContext);
      }
      const nextPlanSeg =
        typeof ctx.findNextUnfinishedPlanSegment === 'function'
          ? ctx.findNextUnfinishedPlanSegment(curPlanId)
          : null;
      if (nextPlanSeg) {
        ctx.showToast(`📖 已切换至下一个计划：《${nextPlanSeg.planTitle}》`);
        openChapter(nextPlanSeg.bookId, nextPlanSeg.chapter, {
          focusVerse: nextPlanSeg.focusVerse || 0,
          planContext: {
            planId: nextPlanSeg.planId,
            dayNumber: nextPlanSeg.dayNumber,
            rangeIdx: nextPlanSeg.rangeIdx
          }
        });
      } else {
        stopTts();
        clearShortChapterAutoTimer();
        setControlsOpen(false);
        ctx.showToast('🎉 今日所有读经计划均已完成！');
        if (typeof ctx.navigateTab === 'function') ctx.navigateTab('today');
        else ctx.exitReader();
      }
      return;
    }

    if (act === 'chapter-end-next') {
      const info = resolvePlanReadingInfo();
      if (info && info.inCurrentRange) {
        if (state.chapter < info.curRange.end) {
          openChapter(state.bookId, state.chapter + 1, { planContext: state.planContext });
          return;
        }
        if (info.nextRange) {
          const nextCh = getFirstUnreadChapterInRange(info.nextRange);
          const nextFocusVerse =
            nextCh === info.nextRange.start && Number.isInteger(info.nextRange.vStart)
              ? info.nextRange.vStart
              : 0;
          openChapter(info.nextRange.bookId, nextCh, {
            focusVerse: nextFocusVerse,
            planContext: {
              planId: info.plan.id,
              dayNumber: info.dayObj.dayNumber,
              rangeIdx: info.nextUnfinishedIdx
            }
          });
          return;
        }
      }
      const nextAdj = getAdjacentChapter(state.bookId, state.chapter, 1);
      if (nextAdj) {
        openChapter(nextAdj.bookId, nextAdj.chapter, { planContext: null });
      }
      return;
    }
  }

  // 支持桌面端键盘左右方向键快捷翻章调试
  window.addEventListener('keydown', (ev) => {
    if (!document.body.classList.contains('bible-immersive')) return;
    if (document.getElementById('globalModalMask')) return;
    const tag = ev.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (ev.key === 'ArrowRight') {
      animateSlideToAdjacent(1);
    } else if (ev.key === 'ArrowLeft') {
      animateSlideToAdjacent(-1);
    }
  });

  return {
    mount(container, mountOpts = {}) {
      mountEl = container;
      mountEl.innerHTML = `
        <div class="reader-immersive-shell" id="readerImmersiveShell">
          <header class="reader-pin-header">
            <button type="button" class="reader-pin-title-btn" id="readerPinTitleBtn" data-ra="open-picker" aria-label="选择圣经书卷和章节"></button>
          </header>
          <div class="reader-float-top" id="readerFloatTop"></div>
          <div class="reader-swipe-viewport" id="readerSwipeViewport">
            <div class="reader-swipe-track" id="readerSwipeTrack">
              <div class="reader-pane" id="readerPanePrev" aria-hidden="true"></div>
              <div class="reader-pane" id="readerPaneCur"></div>
              <div class="reader-pane" id="readerPaneNext" aria-hidden="true"></div>
            </div>
          </div>
          <div class="reader-tts-bar" id="readerTtsBar"></div>
          <nav class="reader-bottom-toolbar bible-bottom-toolbar" id="readerReadingNavBar" aria-label="圣经阅读工具栏">
            <button type="button" class="reader-tool-btn" data-ra="open-search">
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>
              <span>搜索</span>
            </button>
            <button type="button" class="reader-tool-btn" data-ra="open-bible-notes">
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
              <span>笔记</span>
            </button>
            <button type="button" class="reader-tool-btn" data-ra="open-history">
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 15"/></svg>
              <span>记录</span>
            </button>
            <button type="button" class="reader-tool-btn" id="readerNavSettingsBtn" data-ra="toggle-settings" aria-pressed="false">
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 .99-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51.99H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
              <span>设置</span>
            </button>
          </nav>
          <div class="reader-float-bottom" id="readerFloatBottom"></div>
          <div id="readerVerseDockMount"></div>
        </div>
      `;

      shellEl = mountEl.querySelector('#readerImmersiveShell');
      pinTitleBtnEl = mountEl.querySelector('#readerPinTitleBtn');
      floatTopEl = mountEl.querySelector('#readerFloatTop');
      floatBottomEl = mountEl.querySelector('#readerFloatBottom');
      viewportEl = mountEl.querySelector('#readerSwipeViewport');
      trackEl = mountEl.querySelector('#readerSwipeTrack');
      panePrevEl = mountEl.querySelector('#readerPanePrev');
      paneCurEl = mountEl.querySelector('#readerPaneCur');
      paneNextEl = mountEl.querySelector('#readerPaneNext');
      ttsBarEl = mountEl.querySelector('#readerTtsBar');
      dockMountEl = mountEl.querySelector('#readerVerseDockMount');

      shellEl.addEventListener('click', handleControlAction);
      // 绑定阅读设置浮层中「行距」与「字间距」独立滑块实时调节事件（带防误触保护）
      floatBottomEl.addEventListener('input', (ev) => {
        if (isBottomControlsGuarded()) return;
        const rangeEl = ev.target.closest?.('[data-pref-range]');
        if (!rangeEl) return;
        applyTypographySpacing(rangeEl.dataset.prefRange, rangeEl.value);
      });
      floatBottomEl.addEventListener('change', (ev) => {
        if (isBottomControlsGuarded()) return;
        const rangeEl = ev.target.closest?.('[data-pref-range]');
        if (!rangeEl) return;
        applyTypographySpacing(rangeEl.dataset.prefRange, rangeEl.value);
      });
      bindViewportGestures();

      // 每次进入圣经阅读界面时，默认进入纯净全屏沉浸模式
      setControlsOpen(false);

      if (mountOpts.skipAutoOpen) {
        renderPinHeader();
      } else if (!state.curData && !state.loading) {
        const { v2 } = ctx.getState();
        openChapter(v2.lastRead?.bookId || 'GEN', v2.lastRead?.chapter || 1);
      } else {
        renderAllPanes();
      }
    },
    openChapter,
    openSearchModal,
    openBookChapterPicker,
    setControlsOpen,
    clearSelectionIfAny() {
      if (state.selectedVerses.size > 0) {
        state.selectedVerses.clear();
        syncVerseSelectionUi();
        return true;
      }
      if (state.controlsOpen) {
        setControlsOpen(false);
        return true;
      }
      return false;
    },
    getCurrentLocation() {
      return { bookId: state.bookId, chapter: state.chapter };
    }
  };
}
