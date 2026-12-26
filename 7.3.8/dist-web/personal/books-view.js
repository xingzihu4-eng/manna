/**
 * 属灵书籍栏目与沉浸式专业电子书阅读器视图控制器（v6.6.7）：
 * - 极简书架：仅展示书名（无封面、无章数、无冗余说明），支持 16 主题 / 29 人物 / 已离线与智能模糊搜索
 * - 沉浸式阅读器：完全对齐圣经阅读器排版工具栏（字号 / 行距 / 字间距 / 四套护眼主题 / 三种字体）
 * - 自由切换「上下连续」与「左右翻页」双模式，支持三区丝滑点击翻页（上/下翻页、中区调排版）、手指跟手滑动与硬件音量键翻页
 * - 打开书本直达正文（自动滤除封面页与同级内嵌目录页）；严格不计入圣经读经打卡记录
 */
import { BOOKS, BOOK_MAP, todayKey } from './books-meta.js?v=738';
import { loadChapter } from './bible-db.js?v=738';
import { escHtml } from './reader-view.js?v=738';
import { setReaderImmersiveState } from './immersive-bar.js?v=738';
import { ScrollLockManager } from './scroll-lock.js?v=738';
import {
  HIGHLIGHT_COLORS,
  loadBookSearchHistory,
  addBookSearchHistory,
  removeBookSearchHistoryItem,
  clearBookSearchHistory
} from './storage.js?v=738';
import {
  TEXT_HL_COLORS,
  normalizeHlColor,
  captureSelectionSegments,
  applyRangeHighlightsToBlock,
  flashHighlightGroup,
  copyPlainText
} from './text-annotator.js?v=738';
import {
  DEFAULT_REMOTE_SOURCES,
  resolveCanonicalBookId,
  isBundledFullLibrary,
  loadBooksCatalog,
  syncRemoteBooksCatalogInBackground,
  loadSpiritualBook,
  listCachedBookIds,
  removeCachedBook,
  clearAllRemoteBookCache,
  loadBooksLocalState,
  saveBookReadingPosition,
  getBookReadingPosition,
  removeFromRecentBooks,
  deleteLocalImportedBook,
  getConfiguredBookSources,
  setConfiguredBookSources,
  probeBookSource,
  importLocalBookFile,
  ensureDefaultShelfSeeded,
  isBookOnShelf,
  upsertShelfBook,
  removeFromShelf,
  toggleShelfPin,
  setShelfStatus,
  makeBookHighlightKey,
  setBookHighlight,
  removeBookHighlight,
  getBookHighlights,
  addBookTextHighlight,
  updateBookTextHighlightGroup,
  deleteBookTextHighlightGroup,
  getBookChapterTextHighlights,
  getBookTextHighlightGroups,
  getBookTextHighlightGroupById,
  saveBookNote,
  deleteBookNote,
  getBookNotes,
  addBookBookmark,
  removeBookBookmark,
  removeBookChapterBookmarks,
  getBookBookmarks
} from './books-library.js?v=738';

const PAGE_SIZE = 40;
const BOOK_PREFS_KEY = 'tongxing-books-prefs-v1';
const BOOK_HL_PALETTE = HIGHLIGHT_COLORS.slice(0, 4);

const COVER_PALETTES = [
  { bg: 'linear-gradient(155deg, #8b6b53 0%, #684c39 100%)', accent: '#f3e3d3', tag: '灵修' },
  { bg: 'linear-gradient(155deg, #5c7561 0%, #3f5443 100%)', accent: '#e1efe4', tag: '真理' },
  { bg: 'linear-gradient(155deg, #4b6e75 0%, #334f56 100%)', accent: '#dcedf0', tag: '查经' },
  { bg: 'linear-gradient(155deg, #525f80 0%, #39445f 100%)', accent: '#e2e7f5', tag: '教会' },
  { bg: 'linear-gradient(155deg, #8f5c50 0%, #6d4137 100%)', accent: '#f5e2dd', tag: '生命' },
  { bg: 'linear-gradient(155deg, #746256 0%, #55453b 100%)', accent: '#eee5df', tag: '历史' },
  { bg: 'linear-gradient(155deg, #556f87 0%, #3b5166 100%)', accent: '#e0eaf3', tag: '诗歌' },
  { bg: 'linear-gradient(155deg, #735a6e 0%, #533e4f 100%)', accent: '#f0e4ed', tag: '传记' }
];

const TOPIC_PALETTE_IDX = {
  属灵灵修: 0, 读经祷告: 0,
  福音真理: 1, 传扬福音: 1, 抵制异端: 1,
  各卷查经: 2, 末世预言: 2,
  教会与历史: 3, 工人侍奉: 3,
  生命追求: 4, 基督与十架: 4, 认识圣灵: 4,
  婚姻与家庭: 5, 儿童青年: 5,
  信仰诗歌: 6,
  属灵人物: 7
};

function getBookCoverPalette(bookMeta) {
  const topic = bookMeta?.topic || bookMeta?.c || '';
  if (topic && Number.isInteger(TOPIC_PALETTE_IDX[topic])) {
    return COVER_PALETTES[TOPIC_PALETTE_IDX[topic]];
  }
  const key = String(bookMeta?.id || bookMeta?.t || '');
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  }
  return COVER_PALETTES[hash % COVER_PALETTES.length];
}

function getBookFontStack(fontId) {
  if (fontId === 'sans') {
    return '-apple-system, BlinkMacSystemFont, "Noto Sans CJK SC", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';
  }
  if (fontId === 'wenkai') {
    return '"LXGW WenKai Screen", "LXGW WenKai", "Kaiti SC", "STKaiti", "KaiTi", "FangSong", "STFangsong", "DFKai-SB", cursive, serif';
  }
  return '"Noto Serif SC", "Noto Serif CJK", "Source Han Serif SC", "Noto Serif CJK SC", "Songti SC", "STSong", "SimSun", Georgia, serif';
}

function computeBookProgressPct(pos) {
  if (!pos || !pos.totalCh) return 0;
  const total = Math.max(1, Number(pos.totalCh) || 1);
  const chIdx = Math.max(0, Math.min(total - 1, Number(pos.chIdx) || 0));
  const ratio = Math.max(0, Math.min(1, Number(pos.scrollRatio) || 0));
  return Math.max(0, Math.min(100, Math.round(((chIdx + ratio) / total) * 100)));
}

function renderBookCoverHtml(bookMeta, opts = {}) {
  const pal = getBookCoverPalette(bookMeta);
  const title = bookMeta?.t || bookMeta?.title || '属灵书籍';
  const author = bookMeta?.a || bookMeta?.author || '';
  const sizeCls = opts.size === 'hero' ? 'is-hero' : opts.size === 'mini' ? 'is-mini' : '';
  const pct = typeof opts.pct === 'number' && opts.pct > 0 ? opts.pct : 0;
  const isOffline = Boolean(opts.isOffline);
  const isPinned = Boolean(opts.isPinned);
  return `
    <div class="book-css-cover ${sizeCls}" style="background:${pal.bg};">
      <div class="book-css-cover-spine" aria-hidden="true"></div>
      <div class="book-css-cover-frame" style="border-color:${pal.accent}44;">
        <div class="book-css-cover-title">${escHtml(title)}</div>
        ${author ? `<div class="book-css-cover-author">${escHtml(author)}</div>` : ''}
      </div>
      ${isPinned ? '<span class="book-cover-pin" title="已置顶">置顶</span>' : ''}
      ${pct > 0 ? `<span class="book-cover-pct">${pct}%</span>` : ''}
      ${isOffline ? '<span class="book-cover-offline-dot" title="已离线"></span>' : ''}
    </div>
  `;
}

function loadBookReaderPrefs() {
  try {
    const raw = localStorage.getItem(BOOK_PREFS_KEY);
    if (raw) {
      const p = JSON.parse(raw);
      return {
        pageMode: p.pageMode === 'horizontal' ? 'horizontal' : 'vertical',
        volumeKeyPaging: p.volumeKeyPaging !== false,
        shelfLayout: p.shelfLayout === 'list' ? 'list' : 'grid'
      };
    }
  } catch {}
  return { pageMode: 'vertical', volumeKeyPaging: true, shelfLayout: 'grid' };
}

function saveBookReaderPrefs(prefs) {
  try {
    localStorage.setItem(BOOK_PREFS_KEY, JSON.stringify(prefs));
  } catch {}
}

/* ==================== 属灵书库智能模糊搜索引擎（繁简/易错字归一化 + 子序列 + 容错打分） ==================== */

const FUZZY_CHAR_MAP = {
  拆: '柝', 得: '德', 宴: '筵', 聖: '圣', 靈: '灵', 禱: '祷', 曠: '旷', 創: '创',
  記: '记', 傳: '传', 啟: '启', 經: '经', 書: '书', 講: '讲', 詩: '诗', 約: '约',
  馬: '马', 羅: '罗', 歷: '历', 國: '国', 會: '会', 義: '义', 愛: '爱', 榮: '荣',
  樂: '乐', 豐: '丰', 滿: '满', 勝: '胜', 戰: '战', 爭: '争', 師: '师', 僕: '仆',
  寶: '宝', 願: '愿', 應: '应', 贖: '赎', 賜: '赐', 靜: '静', 內: '内', 裏: '里',
  裡: '里', 當: '当', 於: '于', 與: '与', 為: '为', 無: '无', 從: '从', 來: '来',
  進: '进', 開: '开', 門: '门', 見: '见', 聽: '听', 說: '说', 話: '话', 語: '语',
  讀: '读', 寫: '写', 認: '认', 識: '识', 論: '论', 證: '证', 讚: '赞', 潔: '洁',
  淨: '净', 華: '华', 歡: '欢', 導: '导', 長: '长', 貴: '贵', 許: '许', 這: '这',
  個: '个', 們: '们', 體: '体', 頭: '头', 點: '点', 線: '线', 節: '节', 註: '注',
  釋: '释', 訓: '训', 綱: '纲', 覽: '览', 綜: '综', 紀: '纪', 亞: '亚', 彌: '弥',
  猶: '犹', 撒: '撒', 迦: '迦', 達: '达', 穌: '稣', 彌: '弥', 爾: '尔', 實: '实',
  對: '对', 學: '学', 問: '问', 題: '题', 選: '选', 錄: '录', 預: '预', 異: '异',
  兒: '儿', 婦: '妇', 親: '亲', 終: '终', 顯: '显', 誠: '诚', 謙: '谦', 順: '顺',
  歸: '归', 離: '离', 難: '难', 歷: '历', 舊: '旧', 啟: '启', 示: '示', 禱: '祷',
  讚: '赞', 頌: '颂', 獻: '献', 祭: '祭', 壇: '坛', 殿: '殿', 寶: '宝', 座: '座'
};

/** 文本归一化：繁简与易错字归一、小写、去标点空格 */
function normalizeFuzzyText(str) {
  const s = String(str || '').toLowerCase();
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (/[\s·•・《》〈〉「」『』（）()【】\[\]、，,。.；;：:！!？?\-_—–~～"'`‘’“”]/.test(ch)) continue;
    out += FUZZY_CHAR_MAP[ch] || ch;
  }
  return out;
}

/** 顺序子序列模糊匹配：返回紧密度评分（0 表示未命中） */
function scoreSubsequence(qNorm, targetNorm) {
  if (!qNorm || !targetNorm || qNorm.length > targetNorm.length) return 0;
  let qi = 0;
  let firstPos = -1;
  let lastPos = -1;
  let consecutiveBonus = 0;
  let prevIdx = -2;
  for (let ti = 0; ti < targetNorm.length && qi < qNorm.length; ti++) {
    if (targetNorm[ti] === qNorm[qi]) {
      if (firstPos < 0) firstPos = ti;
      lastPos = ti;
      if (ti === prevIdx + 1) consecutiveBonus += 6;
      prevIdx = ti;
      qi++;
    }
  }
  if (qi < qNorm.length) return 0;
  const span = Math.max(1, lastPos - firstPos + 1);
  const density = qNorm.length / span;
  return 68 + Math.round(density * 24) + Math.min(20, consecutiveBonus);
}

/** 宽容容错字符重叠匹配（允许乱序、多打/漏打/错打少数字符） */
function scoreFuzzyOverlap(qNorm, targetNorm) {
  if (!qNorm || qNorm.length < 2 || !targetNorm) return 0;
  const targetSet = new Set(targetNorm);
  let matchedChars = 0;
  for (let i = 0; i < qNorm.length; i++) {
    if (targetSet.has(qNorm[i])) matchedChars++;
  }
  const ratio = matchedChars / qNorm.length;
  // 2字需全命中(乱序如 席筵)，3字需命中>=2字，4字以上需命中>=65%
  const minRatio = qNorm.length <= 2 ? 1 : qNorm.length === 3 ? 0.66 : 0.62;
  if (ratio < minRatio) return 0;

  // 额外统计 2-gram 命中加分，让邻近字更靠前
  let bigramHit = 0;
  for (let i = 0; i < qNorm.length - 1; i++) {
    if (targetNorm.includes(qNorm.slice(i, i + 2))) bigramHit++;
  }
  return Math.round(32 + ratio * 30 + bigramHit * 10);
}

/** 对整库执行智能模糊搜索并按相关度排序 */
function fuzzySearchBooks(allBooks, rawQuery) {
  const trimmed = String(rawQuery || '').trim();
  if (!trimmed) return allBooks;
  const qNorm = normalizeFuzzyText(trimmed);
  if (!qNorm) return allBooks;
  const rawTokens = trimmed
    .split(/\s+/)
    .map(normalizeFuzzyText)
    .filter(Boolean);

  const scored = [];
  for (let i = 0; i < allBooks.length; i++) {
    const b = allBooks[i];
    const titleNorm = b._tn || (b._tn = normalizeFuzzyText(b.t));
    const authorNorm = b._an || (b._an = normalizeFuzzyText(b.a));
    const metaNorm =
      b._mn ||
      (b._mn = normalizeFuzzyText(
        `${b.t || ''} ${b.a || ''} ${(b.tp || []).join(' ')} ${(b.ts || []).join(' ')} ${(b.pp || []).join(' ')} ${(b.ps || []).join(' ')}`
      ));

    let best = 0;
    // 1. 书名直接包含 / 前缀命中（最高优先级）
    if (titleNorm.includes(qNorm)) {
      best = Math.max(best, titleNorm.startsWith(qNorm) ? 200 : 170);
    }
    // 2. 作者直接包含
    if (authorNorm && authorNorm.includes(qNorm)) {
      best = Math.max(best, 155);
    }
    // 3. 全信息直接包含（含分类/子专题/人名）
    if (best < 140 && metaNorm.includes(qNorm)) {
      best = Math.max(best, 138);
    }
    // 4. 多空格词全部命中（或每词子序列命中）
    if (rawTokens.length > 1) {
      let allHit = true;
      let tokSum = 0;
      for (const tk of rawTokens) {
        if (metaNorm.includes(tk)) {
          tokSum += titleNorm.includes(tk) ? 45 : 32;
        } else {
          const sub = scoreSubsequence(tk, metaNorm);
          if (sub > 0) tokSum += 22;
          else {
            allHit = false;
            break;
          }
        }
      }
      if (allHit) best = Math.max(best, 110 + Math.min(50, tokSum));
    }
    // 5. 顺序子序列模糊命中（如「倪旷野」→「倪柝声 旷野的筵席」，「慕内生」→「慕安德烈 内在生活」）
    if (best < 110) {
      const subTitle = scoreSubsequence(qNorm, titleNorm);
      if (subTitle > 0) best = Math.max(best, subTitle + 18);
      else {
        const subMeta = scoreSubsequence(qNorm, metaNorm);
        if (subMeta > 0) best = Math.max(best, subMeta);
      }
    }
    // 6. 宽容乱序/错别字/漏字重叠模糊命中（如「旷野宴席」「倪拆声」「喜乐心」）
    if (best < 65) {
      const ovTitle = scoreFuzzyOverlap(qNorm, titleNorm);
      if (ovTitle > 0) best = Math.max(best, ovTitle + 12);
      else {
        const ovMeta = scoreFuzzyOverlap(qNorm, metaNorm);
        if (ovMeta > 0) best = Math.max(best, ovMeta);
      }
    }

    if (best > 0) {
      scored.push({ b, score: best });
    }
  }

  scored.sort((x, y) => y.score - x.score);
  return scored.map((x) => x.b);
}

/** 渲染带柔和关键词高亮的书名 HTML */
function renderHighlightedBookTitle(title, rawQuery) {
  const safeTitle = String(title || '');
  const qNorm = normalizeFuzzyText(rawQuery);
  if (!qNorm) return escHtml(safeTitle);
  const qSet = new Set(qNorm);
  let out = '';
  for (let i = 0; i < safeTitle.length; i++) {
    const ch = safeTitle[i];
    const normCh = FUZZY_CHAR_MAP[ch.toLowerCase()] || ch.toLowerCase();
    if (qSet.has(normCh)) {
      out += `<mark class="book-search-hl">${escHtml(ch)}</mark>`;
    } else {
      out += escHtml(ch);
    }
  }
  return out;
}

/* ==================== 滤除 EPUB 内置封面页与同级目录页，打开直达正文 ==================== */

const FRONT_MATTER_TITLE_RE =
  /^(?:封面|封底|扉页|书名页|版权|版权页|版权信息|出版说明|制作说明|电子书说明|信息页|cover|cover\s*page|title\s*page|copyright|colophon)$/i;
const TOC_TITLE_RE =
  /^(?:目录|总目录|分目录|章节目录|目录页|全书目录|内容目录|contents?|table\s+of\s+contents|toc)$/i;
const CHAPTER_LINE_RE =
  /^(?:第\s*[零一二三四五六七八九十百千万0-9]+\s*[章篇课讲节回部卷集]|[零一二三四五六七八九十百]+[、.．\s]|[（(]?[0-9]{1,3}[）).、．\s]|chapter\s+\d+|序言|前言|导言|引论|附录)/i;

function extractBlocksText(html) {
  if (!html) return [];
  const matches = html.match(/<(?:p|h[1-6]|li|div|blockquote)[^>]*>[\s\S]*?<\/(?:p|h[1-6]|li|div|blockquote)>/gi);
  const rawList = matches && matches.length ? matches : [html];
  return rawList
    .map((seg) => seg.replace(/<[^>]+>/g, '').replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

function isNonBodyFrontMatter(ch, idx, total, bookTitle) {
  const t = String(ch?.t || '').trim();
  const lines = extractBlocksText(ch?.h || '');
  const fullText = lines.join('');
  const charLen = fullText.replace(/\s+/g, '').length;

  if (TOC_TITLE_RE.test(t)) return true;
  if (FRONT_MATTER_TITLE_RE.test(t) && charLen < 900) return true;

  if (lines.length >= 6 && idx < Math.min(6, total - 1)) {
    const shortLines = lines.filter((l) => l.length <= 38).length;
    const chLikeLines = lines.filter((l) => CHAPTER_LINE_RE.test(l)).length;
    const punctCount = (fullText.match(/[。！？；]/g) || []).length;
    const avgLen = charLen / lines.length;
    if (shortLines / lines.length >= 0.72 && chLikeLines >= 4 && punctCount / lines.length < 0.28) {
      return true;
    }
    if (shortLines / lines.length >= 0.85 && avgLen <= 18 && punctCount <= 2 && lines.length >= 8) {
      return true;
    }
  }

  if (idx <= 1 && total >= 3 && charLen < 260) {
    const normTitle = String(bookTitle || '').replace(/\s+/g, '');
    const normT = t.replace(/\s+/g, '');
    const looksLikeCoverIntro =
      normTitle &&
      (normT === normTitle || normTitle.includes(normT) || normT.includes(normTitle)) &&
      lines.length <= 6 &&
      !/第\s*[一二三四五六七八九十0-9]+\s*[章篇课讲节]/.test(t);
    if (looksLikeCoverIntro && /简介|作者|出版|epub|制作|前言|书名/.test(fullText) && charLen < 240) {
      return true;
    }
  }

  return false;
}

function prepareBookChapters(rawChapters, bookTitle) {
  const list = Array.isArray(rawChapters) ? rawChapters : [];
  if (list.length <= 1) return list;
  const filtered = list.filter((ch, idx) => !isNonBodyFrontMatter(ch, idx, list.length, bookTitle));
  return filtered.length ? filtered : list;
}

/* ==================== 书中圣经经文引用识别 ==================== */
const VERSE_BOOK_LOOKUP = new Map();
for (const b of BOOKS) {
  VERSE_BOOK_LOOKUP.set(b.name, b);
  VERSE_BOOK_LOOKUP.set(b.abbr, b);
  const shortN = b.name.replace(/(?:福音|书|记|录)$/, '');
  if (shortN.length >= 2 && !VERSE_BOOK_LOOKUP.has(shortN)) {
    VERSE_BOOK_LOOKUP.set(shortN, b);
  }
}
const EXTRA_REF_ALIASES = {
  创世纪: 'GEN', 诗: 'PSA', 箴: 'PRO', 太: 'MAT', 可: 'MRK', 路: 'LUK', 约: 'JHN',
  徒: 'ACT', 罗: 'ROM', 林前: '1CO', 林后: '2CO', 加: 'GAL', 弗: 'EPH', 腓: 'PHP',
  西: 'COL', 帖前: '1TH', 帖后: '2TH', 提前: '1TI', 提后: '2TI', 来: 'HEB', 雅: 'JAS',
  彼前: '1PE', 彼后: '2PE', 约一: '1JN', 约二: '2JN', 约三: '3JN', 启: 'REV'
};
for (const [k, id] of Object.entries(EXTRA_REF_ALIASES)) {
  if (BOOK_MAP[id]) VERSE_BOOK_LOOKUP.set(k, BOOK_MAP[id]);
}

const VERSE_BOOK_PAT = [...VERSE_BOOK_LOOKUP.keys()]
  .sort((a, b) => b.length - a.length)
  .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  .join('|');
const VERSE_REF_RE = new RegExp(
  `(${VERSE_BOOK_PAT})\\s*(\\d{1,3})\\s*[:：]\\s*(\\d{1,3})(?:\\s*[-—–~～至到]\\s*(\\d{1,3}))?`,
  'g'
);

function linkifyScriptureRefs(cleanHtml) {
  if (!cleanHtml) return '';
  return cleanHtml
    .split(/(<[^>]+>)/g)
    .map((part) => {
      if (!part || part.startsWith('<')) return part;
      return part.replace(VERSE_REF_RE, (full, bookWord, chStr, v1Str, v2Str) => {
        const b = VERSE_BOOK_LOOKUP.get(bookWord);
        const ch = Number(chStr);
        const v1 = Number(v1Str);
        const v2 = v2Str ? Number(v2Str) : v1;
        if (!b || ch < 1 || ch > b.chapters || v1 < 1 || v1 > 180) return full;
        const safeV2 = v2 >= v1 && v2 <= 180 ? v2 : v1;
        return `<button type="button" class="book-verse-ref" data-bref="${b.id}:${ch}:${v1}:${safeV2}">${full}</button>`;
      });
    })
    .join('');
}

const BOOK_PARA_TERMINAL_RE = /[。！？…；：.!?;:）」》】”’"'\)\]]$/;
const BOOK_PARA_COMMA_CONT_RE = /[，、,]$/;
const BOOK_PARA_ANY_CLOSING_RE = /[。！？…；：.!?;:）」》】”’"'\)\]]/;
const BOOK_NEXT_NEW_BLOCK_RE =
  /^(?:第[一二三四五六七八九十百千\d]+[章篇卷节回讲课部]|[\d一二三四五六七八九十]+[、.．\)）]|[（(][一二三四五六七八九十\d]+[）)]|[A-Za-z][、.．\)）]|[A-Za-z]\s+[\u4e00-\u9fff]|[•·\-—◆●■★☆▪▸]|【|\[|编者按|编者注|注[:：]|附[:：]|经文[:：]|读经[:：]|祷告[:：]|问题[:：]|思考[:：])/;
const BOOK_NEXT_HARD_LIST_RE =
  /^(?:[\d一二三四五六七八九十]+[、.．\)）]|[（(][一二三四五六七八九十\d]+[）)]|[A-Za-z][、.．\)）]|[A-Za-z]\s+[\u4e00-\u9fff]|[•·\-—◆●■★☆▪▸]|【|\[|编者按|编者注|注[:：]|附[:：]|经文[:：]|读经[:：]|祷告[:：])/;
const BOOK_PREV_HEADING_RE = /^第[一二三四五六七八九十百千\d]+[章篇卷节回讲课部]/;

function hasUnclosedCjkBracket(str) {
  // 兼容中英文混用括号（如 "(陈希曾弟兄）"），避免误判为未闭合
  const groups = [
    ['（(', '）)'],
    ['《', '》'],
    ['「', '」'],
    ['『', '』'],
    ['【[', '】]'],
    ['“', '”'],
  ];
  for (const [opens, closes] of groups) {
    let depth = 0;
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (opens.includes(ch)) depth += 1;
      else if (closes.includes(ch) && depth > 0) depth -= 1;
    }
    if (depth > 0) return true;
  }
  return false;
}

function isPlainTextParagraph(el) {
  if (!el || el.tagName !== 'P') return false;
  if (el.querySelector('p, div, table, ul, ol, blockquote, h1, h2, h3, h4, img, hr')) return false;
  return true;
}

function isBoldOnlyParagraph(el) {
  const txt = (el.textContent || '').trim();
  if (!txt) return false;
  const kids = Array.from(el.childNodes).filter((n) => n.nodeType !== 3 || n.nodeValue.trim());
  if (kids.length === 1 && kids[0].nodeType === 1 && /^(STRONG|B)$/.test(kids[0].tagName)) {
    return true;
  }
  return false;
}

function cleanBookTextNodes(el) {
  for (const n of Array.from(el.childNodes)) {
    if (n.nodeType === 3) {
      n.nodeValue = n.nodeValue
        .replace(/[\r\n\t]+/g, ' ')
        .replace(/ +([。，、；：！？）」》】])/g, '$1')
        .replace(/([，。、；：！？（《「【]) +/g, '$1')
        .replace(/ {2,}/g, ' ');
    } else if (n.nodeType === 1) {
      cleanBookTextNodes(n);
    }
  }
}

function shouldMergeBrokenBookParas(prevEl, nextEl) {
  if (!isPlainTextParagraph(prevEl) || !isPlainTextParagraph(nextEl)) return false;
  if (isBoldOnlyParagraph(prevEl) || isBoldOnlyParagraph(nextEl)) return false;
  const prevTxt = (prevEl.textContent || '').trim();
  const nextTxt = (nextEl.textContent || '').trim();
  if (!prevTxt || !nextTxt) return false;

  const unclosed = hasUnclosedCjkBracket(prevTxt);
  const commaCont = BOOK_PARA_COMMA_CONT_RE.test(prevTxt) && prevTxt.length >= 6;

  if (commaCont) {
    // 逗号/顿号结尾的句子若下段不是独立编号列表头，则属于同一自然段（如“第九卷……，/ 第二十卷……”）
    if (BOOK_NEXT_HARD_LIST_RE.test(nextTxt)) return false;
    return true;
  }

  if (BOOK_NEXT_NEW_BLOCK_RE.test(nextTxt)) return false;

  if (!unclosed) {
    // 正常句末标点结尾的段落不合并
    if (BOOK_PARA_TERMINAL_RE.test(prevTxt)) return false;
    // 短行（如小标题、作者名、诗行）不合并
    if (prevTxt.length < 18) return false;
    if (BOOK_PREV_HEADING_RE.test(prevTxt) && prevTxt.length < 30) return false;
    // 若下一行极短且完全不含句末/收括号标点，多为独立小标题或诗行，保护不合并
    if (nextTxt.length <= 14 && !BOOK_PARA_ANY_CLOSING_RE.test(nextTxt)) return false;
  }
  return true;
}

function reflowBrokenBookParagraphs(host) {
  if (!host) return;
  // 1) 清理段内被硬折行打断的异常 <br> 与中文标点周边多余半角空格
  const paras = Array.from(host.querySelectorAll('p'));
  for (const p of paras) {
    if (!isPlainTextParagraph(p)) continue;
    cleanBookTextNodes(p);
    const brs = Array.from(p.querySelectorAll('br'));
    for (const br of brs) {
      const prevNode = br.previousSibling;
      const nextNode = br.nextSibling;
      const prevTxt = (prevNode?.textContent || '').trim();
      const nextTxt = (nextNode?.textContent || '').trim();
      if (!prevTxt || !nextTxt) continue;
      if (BOOK_NEXT_NEW_BLOCK_RE.test(nextTxt)) continue;
      const unclosed = hasUnclosedCjkBracket(prevTxt);
      if (unclosed || BOOK_PARA_COMMA_CONT_RE.test(prevTxt) || (prevTxt.length >= 16 && !BOOK_PARA_TERMINAL_RE.test(prevTxt))) {
        const lastChar = prevTxt.slice(-1);
        const firstChar = nextTxt[0];
        if (/[A-Za-z0-9]/.test(lastChar) && /[A-Za-z0-9]/.test(firstChar)) {
          br.replaceWith(document.createTextNode(' '));
        } else {
          br.remove();
        }
      }
    }
  }

  // 2) 合并因源文件硬折行被拆成多个 <p> 的同一自然段
  let node = host.firstElementChild;
  while (node) {
    const next = node.nextElementSibling;
    if (next && shouldMergeBrokenBookParas(node, next)) {
      const prevTxt = (node.textContent || '').trimEnd();
      const nextTxt = (next.textContent || '').trimStart();
      const lastChar = prevTxt.slice(-1);
      const firstChar = nextTxt[0] || '';
      if (node.lastChild && node.lastChild.nodeType === 3) {
        node.lastChild.nodeValue = node.lastChild.nodeValue.replace(/\s+$/, '');
      }
      if (/[A-Za-z0-9]/.test(lastChar) && /[A-Za-z0-9]/.test(firstChar)) {
        node.appendChild(document.createTextNode(' '));
      }
      // 去掉 next 首部多余空白
      if (next.firstChild && next.firstChild.nodeType === 3) {
        next.firstChild.nodeValue = next.firstChild.nodeValue.replace(/^\s+/, '');
      }
      while (next.firstChild) {
        node.appendChild(next.firstChild);
      }
      next.remove();
      // 继续检查合并后的 node 与新的 nextElementSibling
      continue;
    }
    node = next;
  }
}

function decorateChapterParagraphsHtml(rawHtml, bookId, chIdx) {
  const linkedHtml = linkifyScriptureRefs(rawHtml || '');
  if (typeof document === 'undefined') return linkedHtml;
  const host = document.createElement('div');
  host.innerHTML = linkedHtml;
  reflowBrokenBookParagraphs(host);
  if (!bookId) return host.innerHTML;
  const canonicalId = resolveCanonicalBookId(bookId);
  const localState = loadBooksLocalState();
  const hlMap = localState.highlights || {};
  const noteMap = new Map();
  for (const n of localState.notes || []) {
    if (n.bookId === canonicalId && n.type === 'paragraph' && n.chIdx === chIdx) {
      noteMap.set(n.pIdx, n);
    }
  }
  const textHlsByPara = new Map();
  for (const th of getBookChapterTextHighlights(canonicalId, chIdx)) {
    const idx = Number(th.paragraphIndex);
    if (!Number.isFinite(idx)) continue;
    if (!textHlsByPara.has(idx)) textHlsByPara.set(idx, []);
    textHlsByPara.get(idx).push(th);
  }
  const blocks = host.querySelectorAll('p, blockquote, li, h3, h4');
  let pIdx = 0;
  blocks.forEach((el) => {
    const txt = (el.textContent || '').trim();
    if (!txt) return;
    el.classList.add('book-para');
    el.dataset.pIdx = String(pIdx);
    el.dataset.chIdx = String(chIdx);
    // 兼容旧版整段划线（渲染为该段全长淡色高亮，允许正常查看/编辑/删除）
    const hl = hlMap[makeBookHighlightKey(canonicalId, chIdx, pIdx)];
    if (hl && hl.color) {
      el.classList.add('book-para-hl', `book-hl-${normalizeHlColor(hl.color)}`);
    }
    // 渲染 v6.6.7 字符级任意选词/选句高亮与重叠安全切分
    const paraRanges = textHlsByPara.get(pIdx);
    if (paraRanges && paraRanges.length) {
      applyRangeHighlightsToBlock(el, paraRanges);
    }
    // 兼容旧版整段笔记徽标（带 data-hl-ignore="1"，不污染字符偏移计算）
    const note = noteMap.get(pIdx);
    if (note) {
      const badge = document.createElement('button');
      badge.type = 'button';
      badge.className = 'book-para-note-badge';
      badge.dataset.hlIgnore = '1';
      badge.dataset.bact = 'open-para-note';
      badge.dataset.chIdx = String(chIdx);
      badge.dataset.pIdx = String(pIdx);
      badge.title = '查看/编辑此段读书笔记';
      badge.textContent = '📝';
      el.appendChild(badge);
    }
    pIdx += 1;
  });
  return host.innerHTML;
}

function renderSingleChapterSectionHtml(ch, chIdx, bookId = '') {
  const chTitle = ch?.t || `第 ${chIdx + 1} 章`;
  const decoratedHtml = decorateChapterParagraphsHtml(ch?.h || '', bookId, chIdx);
  return `
    <section class="book-chapter-section" data-ch-idx="${chIdx}">
      <header class="book-chapter-header ${chIdx === 0 ? 'is-first' : ''}">
        <h2 class="book-chapter-title">${escHtml(chTitle)}</h2>
      </header>
      <div class="book-chapter-content">${decoratedHtml}</div>
    </section>
  `;
}

export function createBooksController(ctx) {
  const savedBookPrefs = loadBookReaderPrefs();

  const ui = {
    catalog: null,
    loadingCatalog: false,
    cachedIds: new Set(),
    viewMode: 'library', // 'library' | 'search' | 'reader'
    mainTab: 'shelf', // 'shelf' (我的书架) | 'discover' (发现书库) | 'notes' (读书笔记)
    shelfFilter: 'all', // 'all' | 'reading' | 'done' | 'local'
    shelfLayout: savedBookPrefs.shelfLayout || 'grid', // 'grid' | 'list'
    shelfManageMode: false,
    notesSearchQuery: '',
    notesFilter: 'all', // 'all' | 'paragraph' | 'highlight' | 'summary'
    browseMode: 'topic', // 'topic' | 'person' | 'cached'
    selectedTopic: '全部',
    selectedTopicSub: '',
    selectedPerson: '全部',
    selectedPersonSub: '',
    searchQuery: '',
    searchHistoryEditMode: false,
    visibleLimit: PAGE_SIZE,
    savedListScrollY: 0,

    // 书籍阅读器专属偏好
    pageMode: savedBookPrefs.pageMode, // 'vertical' (上下连续) | 'horizontal' (左右翻页)
    volumeKeyPaging: savedBookPrefs.volumeKeyPaging,

    // 阅读器状态
    activeBookMeta: null,
    activeBookData: null,
    activeChapterIdx: 0,
    loadedStartIdx: 0,
    loadedEndIdx: 0,
    // 左右翻页模式分页状态
    hPageIdx: 0,
    hTotalPages: 1,
    hPageStride: 360,
    hTargetRatio: 0,
    loadingBook: false,
    loadingStatus: '',
    loadError: '',
    controlsOpen: false,
    settingsOpen: false, // 点屏幕中间呼出/收起与圣经同款浮层
    tocOpen: false,
    drawerTab: 'toc', // 'toc' | 'notes'
    tocQuery: '',
    notesManageMode: false,
    inBookSearchHistoryEditMode: false,
    inBookSearchOpen: false,
    inBookSearchQuery: '',
    inBookSearchScope: 'chapter', // 'chapter' | 'book'
    inBookSearchResults: [],
    inBookSearchTotal: 0,
    inBookSearchBusy: false,
    inBookSearchToken: 0,
    annotateMode: false, // 开启后单击段落直接划线/写批注（兼容整段操作）
    selectedPara: null, // { chIdx, pIdx, quote, chTitle }（旧版整段面板）
    pendingSelection: null, // { chIdx, chTitle, segments, fullQuote }（当前自由划选词/句选区）
    activeHlGroupId: '', // 当前点击管理的高亮组 ID
    versePopup: null
  };

  let mountedStage = null;
  let scrollSaveTimer = null;
  let scrollRafPending = false;
  let prependingLock = false;
  let smoothAnimId = 0;
  let suppressNextClickUntil = 0;
  let resizeTimer = null;
  let statusClockTimer = null;
  let booksListObserver = null;
  let booksAppendLock = false;
  let booksListFiltered = [];
  let searchAutoSaveTimer = null;
  let searchFilterTimer = null;
  let isComposingSearch = false;

  function disconnectBooksListObserver() {
    if (booksListObserver) {
      try { booksListObserver.disconnect(); } catch {}
      booksListObserver = null;
    }
    booksAppendLock = false;
  }

  function clearSearchTimers() {
    if (searchAutoSaveTimer) {
      clearTimeout(searchAutoSaveTimer);
      searchAutoSaveTimer = null;
    }
    if (searchFilterTimer) {
      clearTimeout(searchFilterTimer);
      searchFilterTimer = null;
    }
  }

  function formatNowHHmm() {
    const d = new Date();
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  function refreshStatusClockDom() {
    const el = mountedStage?.querySelector('#bookStatusTime');
    if (el) el.textContent = formatNowHHmm();
  }

  function startStatusClock() {
    stopStatusClock();
    refreshStatusClockDom();
    statusClockTimer = setInterval(refreshStatusClockDom, 15000);
  }

  function stopStatusClock() {
    if (statusClockTimer) {
      clearInterval(statusClockTimer);
      statusClockTimer = null;
    }
  }
  let selectionDebounceTimer = null;

  /** 同步通知 Android 原生是否启用音量键翻页（仅在书籍阅读态且开关开启时激活，离开立刻恢复正常系统音量调节） */
  function syncNativeVolumeKeyPaging() {
    const active = Boolean(ui.viewMode === 'reader' && !ui.loadingBook && !ui.loadError && ui.volumeKeyPaging);
    try {
      if (window.AndroidHost && typeof window.AndroidHost.setBookVolumeKeyPaging === 'function') {
        window.AndroidHost.setBookVolumeKeyPaging(active);
      }
    } catch {}
  }

  function setImmersiveBodyClass(on) {
    const isAct = Boolean(on);
    document.body.classList.toggle('book-reader-active', isAct);
    // 同步标记根元素并通知 Android 原生 WebView 仅在阅读属灵书籍时隐藏右侧滑杆，退出立刻恢复
    document.documentElement.classList.toggle('book-reader-active', isAct);
    try {
      if (window.AndroidHost && typeof window.AndroidHost.setWebViewScrollBarsVisible === 'function') {
        window.AndroidHost.setWebViewScrollBarsVisible(!isAct);
      }
    } catch {}
    if (isAct) {
      startStatusClock();
    } else {
      stopStatusClock();
    }
    const theme = ctx.getV2()?.readerPrefs?.theme || 'warmpaper';
    setReaderImmersiveState({ active: isAct, controlsOpen: isAct ? Boolean(ui.controlsOpen) : false, theme });
    document.body.classList.toggle('book-horizontal-active', Boolean(on && ui.pageMode === 'horizontal'));
    if (mountedStage) {
      mountedStage.classList.toggle('book-reader-stage', Boolean(on));
    }
    syncNativeVolumeKeyPaging();
  }

  function cancelSmoothScrollAnim() {
    if (smoothAnimId) {
      cancelAnimationFrame(smoothAnimId);
      smoothAnimId = 0;
    }
  }

  /** 自定义 60fps 舒缓柔停翻屏动画（上下连续模式点屏幕上/下方及音量键共用，温和护眼不急冲） */
  function smoothScrollBy(deltaY, durationMs = 520) {
    cancelSmoothScrollAnim();
    const startY = window.scrollY || window.pageYOffset || 0;
    const maxY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    const targetY = Math.max(0, Math.min(maxY, startY + deltaY));
    const diff = targetY - startY;
    if (Math.abs(diff) < 2) return false;

    const t0 = performance.now();
    function step(now) {
      const elapsed = now - t0;
      const t = Math.min(1, elapsed / durationMs);
      // easeInOutQuad：起步轻柔、中段平稳、落位缓停，眼睛可自然跟随文字移动
      const ease = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      window.scrollTo(0, Math.round(startY + diff * ease));
      if (t < 1) {
        smoothAnimId = requestAnimationFrame(step);
      } else {
        smoothAnimId = 0;
      }
    }
    smoothAnimId = requestAnimationFrame(step);
    return true;
  }

  /** 按需展开/收起属灵书籍排版设置面板（仅点击顶部「设置」按钮触发） */
  function setSettingsOpen(open) {
    const next = Boolean(open);
    ui.settingsOpen = next;
    const shell = mountedStage?.querySelector('.book-reader-shell');
    if (shell) shell.classList.toggle('settings-open', next);
    const btn = mountedStage?.querySelector('#bookNavSettingsBtn');
    if (btn) {
      btn.classList.toggle('is-active', next);
      btn.setAttribute('aria-pressed', String(next));
    }
    if (next) {
      refreshFloatControlsContent();
    }
    syncBookScrollLock();
  }

  /** 控制阅读器顶部导航栏与系统状态栏的平滑呼出与收起（不自动弹出排版设置面板） */
  function setControlsOpen(open) {
    const next = Boolean(open);
    ui.controlsOpen = next;
    if (!next && ui.settingsOpen) {
      setSettingsOpen(false);
    }
    const shell = mountedStage?.querySelector('.book-reader-shell');
    if (shell) shell.classList.toggle('controls-open', next);
    const theme = ctx.getV2()?.readerPrefs?.theme || 'warmpaper';
    setReaderImmersiveState({ active: ui.viewMode === 'reader', controlsOpen: next, theme });
    if (next) {
      updateReaderProgressFooter();
    }
    syncBookScrollLock();
  }

  let bookScrollLockActive = false;
  /** v6.8.4：接入全局引用计数 ScrollLockManager，彻底锁死底层书籍正文与母页面滚动 */
  function syncBookScrollLock() {
    if (typeof document === 'undefined') return;
    const locked =
      ui.viewMode === 'reader' &&
      Boolean(ui.tocOpen || ui.inBookSearchOpen || ui.settingsOpen || ui.selectedPara || ui.activeHlGroupId);
    document.documentElement.classList.toggle('book-overlay-locked', locked);
    document.body.classList.toggle('book-overlay-locked', locked);
    if (locked && !bookScrollLockActive) {
      bookScrollLockActive = true;
      ScrollLockManager.lock();
    } else if (!locked && bookScrollLockActive) {
      bookScrollLockActive = false;
      ScrollLockManager.unlock();
    }
  }

  function findBookMeta(rawBookId) {
    const bookId = resolveCanonicalBookId(rawBookId);
    const localState = loadBooksLocalState();
    const localHit = (localState.localBooks || []).find((b) => b.id === bookId);
    if (localHit) return localHit;
    if (ui.catalog && Array.isArray(ui.catalog.books)) {
      const hit = ui.catalog.books.find((b) => b.id === bookId);
      if (hit) return hit;
    }
    const recHit = (localState.recent || []).find((b) => b.id === bookId);
    if (recHit) return recHit;
    return null;
  }

  function getFilteredBooks() {
    const localState = loadBooksLocalState();
    const localBooks = localState.localBooks || [];
    const catalogBooks = ui.catalog?.books || [];
    const allBooks = [...localBooks, ...catalogBooks];

    if (ui.viewMode === 'search') {
      const q = ui.searchQuery.trim();
      return q ? fuzzySearchBooks(allBooks, q) : [];
    }

    if (ui.browseMode === 'cached') {
      if (isBundledFullLibrary()) return allBooks;
      return allBooks.filter((b) => b.isLocal || ui.cachedIds.has(b.id) || b.id === 'b_guide_recommend');
    }

    if (ui.browseMode === 'topic') {
      if (ui.selectedTopic === '全部') return allBooks;
      if (ui.selectedTopic === '本地导入') return localBooks;
      let list;
      if (ui.selectedTopicSub) {
        const fullSub = `${ui.selectedTopic}/${ui.selectedTopicSub}`;
        list = catalogBooks.filter((b) => b.id !== 'b_guide_recommend' && Array.isArray(b.ts) && b.ts.includes(fullSub));
      } else {
        list = catalogBooks.filter((b) => b.id !== 'b_guide_recommend' && Array.isArray(b.tp) && b.tp.includes(ui.selectedTopic));
      }
      const orderIds = ui.catalog?.topicOrder?.[ui.selectedTopic];
      if (Array.isArray(orderIds) && orderIds.length) {
        const rankMap = new Map(orderIds.map((id, idx) => [id, idx]));
        list = [...list].sort((a, b) => {
          const ra = rankMap.has(a.id) ? rankMap.get(a.id) : 999999;
          const rb = rankMap.has(b.id) ? rankMap.get(b.id) : 999999;
          return ra - rb;
        });
      }
      return list;
    }

    if (ui.browseMode === 'person') {
      if (ui.selectedPerson === '全部') return catalogBooks.filter((b) => Array.isArray(b.pp) && b.pp.length > 0);
      if (ui.selectedPersonSub) {
        const fullSub = `${ui.selectedPerson}/${ui.selectedPersonSub}`;
        return catalogBooks.filter((b) => Array.isArray(b.ps) && b.ps.includes(fullSub));
      }
      return catalogBooks.filter((b) => Array.isArray(b.pp) && b.pp.includes(ui.selectedPerson));
    }

    return allBooks;
  }

  async function ensureCatalogLoaded(forceRefresh = false) {
    if (ui.loadingCatalog) return;
    ui.loadingCatalog = true;
    try {
      const [cat, cachedSet] = await Promise.all([
        loadBooksCatalog(forceRefresh),
        listCachedBookIds()
      ]);
      ui.catalog = cat;
      ui.cachedIds = cachedSet;
    } finally {
      ui.loadingCatalog = false;
    }
  }

  function computeInitialEndIdx(chapters, startIdx) {
    const maxIdx = Math.max(0, chapters.length - 1);
    let endIdx = startIdx;
    let accChars = (chapters[startIdx]?.h || '').length;
    while (endIdx < maxIdx && (endIdx - startIdx < 1 || (accChars < 3600 && endIdx - startIdx < 5))) {
      endIdx += 1;
      accChars += (chapters[endIdx]?.h || '').length;
    }
    return endIdx;
  }

  function appendMoreChaptersIfNeeded() {
    if (ui.viewMode !== 'reader' || ui.pageMode !== 'vertical' || !ui.activeBookData) return;
    const chapters = ui.activeBookData.chapters || [];
    const maxIdx = chapters.length - 1;
    if (ui.loadedEndIdx >= maxIdx) return;

    const streamEl = mountedStage?.querySelector('#bookFlowStream');
    if (!streamEl) return;

    const scrollBottomDist = document.documentElement.scrollHeight - (window.scrollY + window.innerHeight);
    if (scrollBottomDist > 1500) return;

    let addedHtml = '';
    let accChars = 0;
    let addedCount = 0;
    while (ui.loadedEndIdx < maxIdx && (addedCount < 1 || (accChars < 3200 && addedCount < 4))) {
      ui.loadedEndIdx += 1;
      const ch = chapters[ui.loadedEndIdx];
      addedHtml += renderSingleChapterSectionHtml(ch, ui.loadedEndIdx, ui.activeBookData?.id || '');
      accChars += (ch?.h || '').length;
      addedCount += 1;
    }
    if (addedHtml) {
      streamEl.insertAdjacentHTML('beforeend', addedHtml);
    }

    const endMark = mountedStage?.querySelector('#bookFlowEndMark');
    if (endMark) {
      endMark.style.display = ui.loadedEndIdx >= maxIdx ? 'block' : 'none';
    }
  }

  function prependPrevChapterIfNeeded(force = false) {
    if (prependingLock || ui.viewMode !== 'reader' || ui.pageMode !== 'vertical' || !ui.activeBookData) return false;
    if (ui.loadedStartIdx <= 0) return false;
    if (!force && (window.scrollY || window.pageYOffset || 0) > 320) return false;

    const streamEl = mountedStage?.querySelector('#bookFlowStream');
    if (!streamEl) return false;

    prependingLock = true;
    try {
      const chapters = ui.activeBookData.chapters || [];
      const prevIdx = ui.loadedStartIdx - 1;
      const prevScrollHeight = document.documentElement.scrollHeight;
      const prevScrollY = window.scrollY || window.pageYOffset || 0;

      streamEl.insertAdjacentHTML('afterbegin', renderSingleChapterSectionHtml(chapters[prevIdx], prevIdx, ui.activeBookData?.id || ""));
      ui.loadedStartIdx = prevIdx;

      const deltaH = document.documentElement.scrollHeight - prevScrollHeight;
      if (deltaH > 0) {
        window.scrollTo(0, prevScrollY + deltaH);
      }
      return true;
    } finally {
      setTimeout(() => {
        prependingLock = false;
      }, 120);
    }
  }

  function detectCurrentVisibleChapter() {
    if (ui.pageMode === 'horizontal') {
      const ratio = ui.hTotalPages > 1 ? ui.hPageIdx / (ui.hTotalPages - 1) : 0;
      return { chIdx: ui.activeChapterIdx, chRatio: ratio };
    }
    const streamEl = mountedStage?.querySelector('#bookFlowStream');
    if (!streamEl) return { chIdx: ui.activeChapterIdx, chRatio: 0 };
    const sections = streamEl.querySelectorAll('.book-chapter-section');
    if (!sections.length) return { chIdx: ui.activeChapterIdx, chRatio: 0 };

    const anchorY = 64;
    let activeSec = sections[0];
    for (let i = 0; i < sections.length; i++) {
      const rect = sections[i].getBoundingClientRect();
      if (rect.top <= anchorY) {
        activeSec = sections[i];
      } else {
        break;
      }
    }
    const chIdx = Number(activeSec.dataset.chIdx) || 0;
    const rect = activeSec.getBoundingClientRect();
    const h = Math.max(1, rect.height);
    const chRatio = Math.max(0, Math.min(1, (anchorY - rect.top) / h));
    return { chIdx, chRatio };
  }

  function persistCurrentReadingPosition() {
    if (ui.viewMode !== 'reader' || !ui.activeBookData) return;
    const { chIdx, chRatio } = detectCurrentVisibleChapter();
    ui.activeChapterIdx = chIdx;
    const curCh = ui.activeBookData.chapters[chIdx];
    const chNameEl = mountedStage?.querySelector('#bookPinChName');
    if (chNameEl) chNameEl.textContent = curCh?.t || '';
    saveBookReadingPosition(
      {
        id: ui.activeBookData.id,
        title: ui.activeBookData.title || ui.activeBookMeta?.t,
        author: ui.activeBookData.author || ui.activeBookMeta?.a
      },
      chIdx,
      ui.activeBookData.chapters.length,
      chRatio,
      curCh?.t || ''
    );
  }

  /* ==================== 左右翻页模式（CSS Multi-Column 精准分页 + GPU 跟手滑动） ==================== */

  function layoutHorizontalPages(targetPos = null) {
    if (ui.viewMode !== 'reader' || ui.pageMode !== 'horizontal' || !ui.activeBookData) return;
    const stage = mountedStage?.querySelector('#bookPagerStage');
    const track = mountedStage?.querySelector('#bookPagerTrack');
    if (!stage || !track) return;

    const rect = stage.getBoundingClientRect();
    const pageW = Math.max(200, Math.floor(rect.width));
    const pageH = Math.max(200, Math.floor(rect.height));
    const gap = 32;
    const stride = pageW + gap;

    track.style.transition = 'none';
    track.style.width = `${pageW}px`;
    track.style.height = `${pageH}px`;
    track.style.columnWidth = `${pageW}px`;
    track.style.columnGap = `${gap}px`;
    track.style.transform = 'translate3d(0px, 0px, 0px)';

    // 强制重排并精确测量总页数（结合末尾 sentinel 坐标与 scrollWidth 杜绝多出空白页或少算尾页）
    const sentinel = track.querySelector('.book-pager-sentinel');
    let totalPages = Math.max(1, Math.round((track.scrollWidth + gap) / stride));
    if (sentinel) {
      const tRect = track.getBoundingClientRect();
      const sRect = sentinel.getBoundingClientRect();
      const relLeft = sRect.left - tRect.left;
      if (Number.isFinite(relLeft) && relLeft >= 0) {
        const bySentinel = Math.floor((relLeft + 2) / stride) + 1;
        totalPages = Math.max(1, bySentinel);
      }
    }

    ui.hPageStride = stride;
    ui.hTotalPages = totalPages;

    let nextIdx = ui.hPageIdx;
    if (targetPos === 'end') {
      nextIdx = totalPages - 1;
    } else if (typeof targetPos === 'number' && Number.isFinite(targetPos)) {
      nextIdx = Math.round(Math.max(0, Math.min(1, targetPos)) * Math.max(0, totalPages - 1));
    }
    ui.hPageIdx = Math.max(0, Math.min(totalPages - 1, nextIdx));
    applyHorizontalTransform(false);
    updateHorizontalFooterUi();
  }

  function applyHorizontalTransform(animated = true, extraOffsetX = 0) {
    const track = mountedStage?.querySelector('#bookPagerTrack');
    if (!track) return;
    track.style.transition = animated ? 'transform 0.36s cubic-bezier(0.25, 0.8, 0.25, 1)' : 'none';
    const x = -ui.hPageIdx * ui.hPageStride + extraOffsetX;
    track.style.transform = `translate3d(${Math.round(x)}px, 0px, 0px)`;
  }

  /** 计算并原地刷新底部阅读进度条（左侧：本章进度小圆圈+百分比；右侧：全书百分比） */
  function computeProgressMetrics() {
    const chapters = ui.activeBookData?.chapters || [];
    const totalCh = Math.max(1, chapters.length);
    let chIdx = ui.activeChapterIdx || 0;
    let chRatio = 0;

    if (ui.pageMode === 'horizontal') {
      chRatio = ui.hTotalPages <= 1 ? 1 : (ui.hPageIdx + 1) / ui.hTotalPages;
    } else {
      const streamEl = mountedStage?.querySelector('#bookFlowStream');
      const sections = streamEl ? streamEl.querySelectorAll('.book-chapter-section') : [];
      if (sections.length) {
        const vh = window.innerHeight || 720;
        const anchorY = 64;
        let activeSec = sections[0];
        for (let i = 0; i < sections.length; i++) {
          const rect = sections[i].getBoundingClientRect();
          if (rect.top <= anchorY) {
            activeSec = sections[i];
          } else {
            break;
          }
        }
        chIdx = Number(activeSec.dataset.chIdx) || 0;
        const rect = activeSec.getBoundingClientRect();
        const secH = Math.max(1, rect.height);
        const viewed = Math.max(0, vh - rect.top);
        chRatio = Math.max(0, Math.min(1, viewed / secH));
      }
    }

    const chPct = Math.max(0, Math.min(100, Math.round(chRatio * 100)));
    const bookRatio = Math.max(0, Math.min(1, (chIdx + chRatio) / totalCh));
    const bookPctRaw = bookRatio * 100;
    const bookPctText = bookPctRaw >= 99.95 ? '100%' : bookPctRaw <= 0.05 ? '0%' : `${bookPctRaw.toFixed(1)}%`;
    return { chIdx, chRatio, chPct, bookRatio, bookPctText };
  }

  function updateReaderProgressFooter() {
    if (ui.viewMode !== 'reader' || !ui.activeBookData || !mountedStage) return;
    const { chIdx, chRatio, chPct, bookPctText } = computeProgressMetrics();
    ui.activeChapterIdx = chIdx;
    const curCh = ui.activeBookData.chapters?.[chIdx];
    const pinEl = mountedStage.querySelector('#bookPinChName');
    if (pinEl) pinEl.textContent = curCh?.t || '';

    const totalCh = Math.max(1, ui.activeBookData.chapters?.length || 1);
    const overallRatio = Math.max(0, Math.min(1, (chIdx + chRatio) / totalCh));
    const pieRing = mountedStage.querySelector('#bookChPieRing');
    if (pieRing) {
      const chPctVal = Math.max(0, Math.min(100, Math.round(chRatio * 1000) / 10));
      pieRing.style.setProperty('--chapter-progress', `${chPctVal}%`);
    }
    const bookTxt = mountedStage.querySelector('#bookTotalPctText');
    if (bookTxt) {
      bookTxt.textContent = bookPctText;
    }

  }

  function updateHorizontalFooterUi() {
    updateReaderProgressFooter();
  }

  /** 左右翻页模式跨章切换（自动平滑过渡） */
  function switchHorizontalChapter(newIdx, landAtEnd = false) {
    const chapters = ui.activeBookData?.chapters || [];
    if (newIdx < 0 || newIdx >= chapters.length) return false;
    ui.activeChapterIdx = newIdx;
    ui.hPageIdx = 0;
    ui.hTargetRatio = landAtEnd ? 1 : 0;

    const track = mountedStage?.querySelector('#bookPagerTrack');
    if (!track) {
      render();
      return true;
    }
    const ch = chapters[newIdx];
    track.style.opacity = '0.35';
    track.innerHTML = renderSingleChapterSectionHtml(ch, newIdx, ui.activeBookData?.id || "") + '<span class="book-pager-sentinel" aria-hidden="true"></span>';
    requestAnimationFrame(() => {
      layoutHorizontalPages(landAtEnd ? 'end' : 0);
      track.style.opacity = '1';
      persistCurrentReadingPosition();
    });
    return true;
  }

  /** 统一翻页入口：支持点屏幕上/下、左右滑动、Android 音量键与电脑键盘 */
  function flipPage(dir) {
    if (ui.viewMode !== 'reader' || !ui.activeBookData || ui.loadingBook || ui.loadError) return;
    if (ui.controlsOpen) setControlsOpen(false);
    if (ui.tocOpen) {
      ui.tocOpen = false;
      syncTocOverlayInPlace();
    }

    if (ui.pageMode === 'horizontal') {
      const chapters = ui.activeBookData.chapters || [];
      if (dir === 'next') {
        if (ui.hPageIdx < ui.hTotalPages - 1) {
          ui.hPageIdx += 1;
          applyHorizontalTransform(true);
          updateHorizontalFooterUi();
          persistCurrentReadingPosition();
        } else if (ui.activeChapterIdx < chapters.length - 1) {
          switchHorizontalChapter(ui.activeChapterIdx + 1, false);
        } else {
          ctx.showToast('已读完全书');
        }
      } else {
        if (ui.hPageIdx > 0) {
          ui.hPageIdx -= 1;
          applyHorizontalTransform(true);
          updateHorizontalFooterUi();
          persistCurrentReadingPosition();
        } else if (ui.activeChapterIdx > 0) {
          switchHorizontalChapter(ui.activeChapterIdx - 1, true);
        } else {
          ctx.showToast('已是本书开头');
        }
      }
      return;
    }

    // 上下连续模式：柔缓平滑翻一屏（520ms 舒缓曲线，保留约 16% 上下文衔接行，不丢行）
    const stepPx = Math.max(220, Math.round(window.innerHeight * 0.84));
    if (dir === 'next') {
      appendMoreChaptersIfNeeded();
      const maxY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      const curY = window.scrollY || window.pageYOffset || 0;
      if (curY >= maxY - 4 && ui.loadedEndIdx >= (ui.activeBookData.chapters?.length || 1) - 1) {
        ctx.showToast('已读完全书');
        return;
      }
      smoothScrollBy(stepPx, 520);
      setTimeout(() => {
        appendMoreChaptersIfNeeded();
        persistCurrentReadingPosition();
      }, 560);
    } else {
      const curY = window.scrollY || window.pageYOffset || 0;
      if (curY < stepPx && ui.loadedStartIdx > 0) {
        prependPrevChapterIfNeeded(true);
      }
      const afterY = window.scrollY || window.pageYOffset || 0;
      if (afterY <= 2 && ui.loadedStartIdx === 0) {
        ctx.showToast('已是本书开头');
        return;
      }
      smoothScrollBy(-stepPx, 520);
      setTimeout(() => {
        persistCurrentReadingPosition();
      }, 560);
    }
  }

  /** 原地同步字体/字号/行距/字间距（上下模式不重建 DOM，左右模式自动保位重分页） */
  function syncReaderTypographyInPlace() {
    const prefs = ctx.getV2().readerPrefs || {};
    const fontSizePx = Number(prefs.fontSize) || 18;
    const lineHeightVal = Number.isFinite(Number(prefs.lineHeight)) ? Number(prefs.lineHeight) : 1.8;
    const letterSpacingPx = Number.isFinite(Number(prefs.letterSpacing)) ? Number(prefs.letterSpacing) : 0;
    const curFont = prefs.fontFamily === 'sans' ? 'sans' : prefs.fontFamily === 'wenkai' ? 'wenkai' : 'serif';
    const fontCls = curFont === 'wenkai' ? 'font-wenkai' : curFont === 'sans' ? 'font-sans' : 'font-serif';

    const targetEl = mountedStage?.querySelector(ui.pageMode === 'horizontal' ? '#bookPagerTrack' : '#bookFlowStream');
    if (!targetEl) return;

    const keepRatio = ui.pageMode === 'horizontal' && ui.hTotalPages > 1 ? ui.hPageIdx / (ui.hTotalPages - 1) : 0;

    targetEl.classList.remove('font-serif', 'font-wenkai', 'font-sans');
    targetEl.classList.add(fontCls);
    targetEl.style.fontFamily = getBookFontStack(curFont);
    targetEl.style.fontSize = `${fontSizePx}px`;
    targetEl.style.lineHeight = String(lineHeightVal);
    targetEl.style.letterSpacing = `${letterSpacingPx}px`;

    if (ui.pageMode === 'horizontal') {
      requestAnimationFrame(() => layoutHorizontalPages(keepRatio));
    }
  }

  /** 对齐圣经阅读器的底部完整排版控制浮层 + 书籍翻页模式与音量键开关 */
  function renderFloatBottomInnerHtml() {
    const prefs = ctx.getV2().readerPrefs || {};
    const curTheme = prefs.theme || 'warmpaper';
    const curFs = Number(prefs.fontSize) || 18;
    const curLh = Number.isFinite(Number(prefs.lineHeight)) ? Number(prefs.lineHeight) : 1.8;
    const curLs = Number.isFinite(Number(prefs.letterSpacing)) ? Number(prefs.letterSpacing) : 0;
    const curFont = prefs.fontFamily === 'sans' ? 'sans' : prefs.fontFamily === 'wenkai' ? 'wenkai' : 'serif';

    return `
      <div class="prefs-panel-head">
        <span class="prefs-panel-title">阅读设置</span>
        <button type="button" class="prefs-panel-close" data-bact="close-settings" aria-label="收起设置">×</button>
      </div>
      <div class="reader-prefs-stack">
        <div class="prefs-section" data-prefs-section="book-nav">
          <div class="prefs-section-title">翻页</div>
          <div class="prefs-row">
            <span class="prefs-label">翻页模式</span>
            <div class="prefs-group">
              <button type="button" class="prefs-chip ${ui.pageMode === 'vertical' ? 'active' : ''}" data-bact="set-pagemode" data-val="vertical">上下连续</button>
              <button type="button" class="prefs-chip ${ui.pageMode === 'horizontal' ? 'active' : ''}" data-bact="set-pagemode" data-val="horizontal">左右翻页</button>
            </div>
          </div>
          <div class="prefs-row">
            <span class="prefs-label">音量键翻页</span>
            <div class="prefs-group">
              <button type="button" class="prefs-chip ${ui.volumeKeyPaging ? 'active' : ''}" data-bact="set-volkey" data-val="1">开启</button>
              <button type="button" class="prefs-chip ${!ui.volumeKeyPaging ? 'active' : ''}" data-bact="set-volkey" data-val="0">关闭</button>
            </div>
          </div>
        </div>

        <div class="prefs-section" data-prefs-section="typography">
          <div class="prefs-section-title">排版</div>
          <div class="prefs-row">
            <span class="prefs-label">正文字号</span>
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
                    `<button type="button" class="prefs-chip ${curFs === sz ? 'active' : ''}" data-bact="set-fontsize" data-val="${sz}">${lbl}</button>`
                )
                .join('')}
            </div>
          </div>
          <div class="prefs-row prefs-slider-row">
            <span class="prefs-label">行距</span>
            <div class="prefs-slider-ctrl">
              <button type="button" class="prefs-step-btn" data-bact="step-lineheight" data-delta="-0.1" aria-label="减小行距">−</button>
              <input type="range" class="prefs-range" data-bpref-range="lineHeight" min="1.4" max="2.4" step="0.1" value="${curLh.toFixed(1)}" aria-label="行距调节">
              <button type="button" class="prefs-step-btn" data-bact="step-lineheight" data-delta="0.1" aria-label="增大行距">＋</button>
              <span class="prefs-val-badge" data-bpref-val="lineHeight">${curLh.toFixed(1)}</span>
            </div>
          </div>
          <div class="prefs-row prefs-slider-row">
            <span class="prefs-label">字间距</span>
            <div class="prefs-slider-ctrl">
              <button type="button" class="prefs-step-btn" data-bact="step-letterspacing" data-delta="-0.5" aria-label="减小字间距">−</button>
              <input type="range" class="prefs-range" data-bpref-range="letterSpacing" min="0" max="4" step="0.5" value="${curLs.toFixed(1)}" aria-label="字间距调节">
              <button type="button" class="prefs-step-btn" data-bact="step-letterspacing" data-delta="0.5" aria-label="增大字间距">＋</button>
              <span class="prefs-val-badge" data-bpref-val="letterSpacing">${curLs.toFixed(1)}px</span>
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
                    `<button type="button" class="prefs-chip ${curTheme === id ? 'active' : ''}" data-bpref-theme="${id}">${lbl}</button>`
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
              <button type="button" class="prefs-chip ${curFont === 'sans' ? 'active' : ''}" data-bpref-font="sans">系统字体</button>
              <button type="button" class="prefs-chip ${curFont === 'serif' ? 'active' : ''}" data-bpref-font="serif">衬线宋</button>
              <button type="button" class="prefs-chip ${curFont === 'wenkai' ? 'active' : ''}" data-bpref-font="wenkai">霞鹜文楷</button>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  function refreshFloatControlsContent() {
    const bottomEl = mountedStage?.querySelector('#bookFloatBottom');
    if (!bottomEl) return;
    bottomEl.innerHTML = renderFloatBottomInnerHtml();
    bindPrefsRangeInputs(bottomEl);
  }

  function formatShortTime(iso) {
    if (!iso) return '';
    try {
      const d = new Date(iso);
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      const hh = String(d.getHours()).padStart(2, '0');
      const mm = String(d.getMinutes()).padStart(2, '0');
      return `${d.getFullYear()}-${m}-${day} ${hh}:${mm}`;
    } catch {
      return '';
    }
  }

  function renderTocDrawerHtml() {
    const bookId = ui.activeBookData?.id || ui.activeBookMeta?.id || '';
    const chapters = ui.activeBookData?.chapters || [];
    const totalCh = chapters.length;
    const bookNotes = bookId ? getBookNotes(bookId) : [];
    const bookHls = bookId ? getBookHighlights(bookId) : [];
    const bookTextGroups = bookId ? getBookTextHighlightGroups(bookId) : [];
    const notesBadgeCount = bookNotes.length + bookHls.length + bookTextGroups.length;
    const tab = ui.drawerTab === 'notes' ? 'notes' : 'toc';

    let bodyHtml = '';
    if (tab === 'toc') {
      const tq = ui.tocQuery.trim().toLowerCase();
      const list = chapters
        .map((ch, idx) => ({ ch, idx }))
        .filter(({ ch }) => !tq || (ch.t || '').toLowerCase().includes(tq));
      bodyHtml = `
        ${
          totalCh > 15
            ? `<div class="book-toc-search"><input type="search" id="bookTocSearchInput" placeholder="搜索章节标题…" value="${escHtml(ui.tocQuery)}"></div>`
            : ''
        }
        <div class="book-toc-list" id="bookTocList">
          ${list
            .map(
              ({ ch, idx }) => `
                <button type="button" class="book-toc-item ${idx === ui.activeChapterIdx ? 'active' : ''}" data-bact="jump-ch" data-ch-idx="${idx}">
                  <span class="book-toc-name">${escHtml(ch.t || `第 ${idx + 1} 章`)}</span>
                </button>
              `
            )
            .join('')}
        </div>
      `;
    } else {
      const summaryNote = bookNotes.find((n) => n.type === 'summary') || null;
      const paraNotes = bookNotes.filter((n) => n.type !== 'summary');
      const notedKeys = new Set(paraNotes.map((n) => makeBookHighlightKey(n.bookId, n.chIdx, n.pIdx)));
      const pureHighlights = bookHls.filter((h) => !notedKeys.has(h.key));

      const isManage = Boolean(ui.notesManageMode);
      bodyHtml = `
        <div class="book-drawer-toolbar">
          <button type="button" class="btn btn-primary btn-sm" style="width:100%;" data-bact="open-summary-modal">✎ ${summaryNote ? '编辑本书读后感' : '写本书读后感 / 总结'}</button>
        </div>
        <div class="book-toc-list">
          ${
            summaryNote
              ? `
                <div class="book-drawer-card is-summary ${isManage ? 'is-managing' : ''}" data-bact="open-summary-modal">
                  <div class="book-drawer-card-head">
                    <strong>📘 全书读后感</strong>
                    <span class="book-drawer-meta">${formatShortTime(summaryNote.updatedAt)}</span>
                  </div>
                  <div class="book-drawer-note-text">${escHtml(summaryNote.text)}</div>
                  ${isManage ? `<button type="button" class="note-manage-del-btn" data-bact="del-book-note" data-note-id="${escHtml(summaryNote.id)}" aria-label="删除读后感" title="删除">×</button>` : ''}
                </div>
              `
              : ''
          }
          ${bookTextGroups
            .map((g) => {
              const hasNote = Boolean(String(g.note || '').trim());
              return `
                <div class="book-drawer-card hl-border-${escHtml(g.color || 'gold')} ${isManage ? 'is-managing' : ''}" data-bact="jump-hl-group" data-ch-idx="${g.chIdx}" data-p-idx="${g.paragraphIndex}" data-hl-group="${escHtml(g.groupId)}">
                  <div class="book-drawer-card-head">
                    <span>${escHtml(g.chTitle || `第 ${g.chIdx + 1} 章`)}</span>
                    ${
                      !isManage
                        ? `<div class="book-drawer-card-acts">
                            <button type="button" class="book-drawer-act" data-bact="edit-text-hl-note" data-hl-group="${escHtml(g.groupId)}">${hasNote ? '编辑' : '写笔记'}</button>
                          </div>`
                        : ''
                    }
                  </div>
                  ${g.quoteText ? `<div class="book-drawer-excerpt">“${escHtml(g.quoteText)}”</div>` : ''}
                  ${hasNote ? `<div class="book-drawer-note-text">${escHtml(g.note)}</div>` : ''}
                  ${isManage ? `<button type="button" class="note-manage-del-btn" data-bact="del-text-hl-group" data-hl-group="${escHtml(g.groupId)}" aria-label="删除该条笔记" title="删除">×</button>` : ''}
                </div>
              `;
            })
            .join('')}
          ${paraNotes
            .map((n) => {
              const hl = bookHls.find((h) => h.chIdx === n.chIdx && h.pIdx === n.pIdx);
              const hlCls = hl ? `hl-border-${hl.color}` : '';
              return `
                <div class="book-drawer-card ${hlCls} ${isManage ? 'is-managing' : ''}" data-bact="jump-para" data-ch-idx="${n.chIdx}" data-p-idx="${n.pIdx}">
                  <div class="book-drawer-card-head">
                    <span>${escHtml(n.chTitle || `第 ${n.chIdx + 1} 章`)}</span>
                    ${
                      !isManage
                        ? `<div class="book-drawer-card-acts">
                            <button type="button" class="book-drawer-act" data-bact="edit-book-note" data-note-id="${escHtml(n.id)}">编辑</button>
                          </div>`
                        : ''
                    }
                  </div>
                  ${n.quote ? `<div class="book-drawer-excerpt">“${escHtml(n.quote)}”</div>` : ''}
                  <div class="book-drawer-note-text">${escHtml(n.text)}</div>
                  ${isManage ? `<button type="button" class="note-manage-del-btn" data-bact="del-book-note" data-note-id="${escHtml(n.id)}" aria-label="删除该条笔记" title="删除">×</button>` : ''}
                </div>
              `;
            })
            .join('')}
          ${pureHighlights
            .map(
              (h) => `
                <div class="book-drawer-card hl-border-${escHtml(h.color)} ${isManage ? 'is-managing' : ''}" data-bact="jump-para" data-ch-idx="${h.chIdx}" data-p-idx="${h.pIdx}">
                  <div class="book-drawer-card-head">
                    <span>${escHtml(h.chTitle || `第 ${h.chIdx + 1} 章`)}</span>
                  </div>
                  <div class="book-drawer-excerpt">“${escHtml(h.quote)}”</div>
                  ${isManage ? `<button type="button" class="note-manage-del-btn" data-bact="del-book-hl" data-book-id="${escHtml(h.bookId)}" data-ch-idx="${h.chIdx}" data-p-idx="${h.pIdx}" aria-label="删除该条高亮" title="删除">×</button>` : ''}
                </div>
              `
            )
            .join('')}
          ${
            !summaryNote && !bookTextGroups.length && !paraNotes.length && !pureHighlights.length
              ? '<div class="book-drawer-empty">还没有高亮或读书笔记。<br>阅读时直接<b>长按/拖选任意词句</b>即可高亮或写笔记。</div>'
              : ''
          }
        </div>
      `;
    }

    return `
      <div class="book-toc-mask" id="bookTocMask" data-bact="close-toc-mask">
        <aside class="book-toc-drawer">
          <div class="book-toc-head">
            <div class="book-drawer-tabs" role="tablist">
              <button type="button" class="book-drawer-tab ${tab === 'toc' ? 'active' : ''}" data-bact="switch-drawer-tab" data-tab="toc">目录 <small>${totalCh}</small></button>
              <button type="button" class="book-drawer-tab ${tab === 'notes' ? 'active' : ''}" data-bact="switch-drawer-tab" data-tab="notes">笔记 <small>${notesBadgeCount}</small></button>
            </div>
          </div>
          ${bodyHtml}
          <div class="book-drawer-foot">
            ${
              tab === 'notes'
                ? `<button type="button" class="btn ${ui.notesManageMode ? 'btn-soft' : 'btn-outline'} btn-sm" data-bact="toggle-book-notes-manage">${ui.notesManageMode ? '完成' : '管理'}</button>`
                : ''
            }
            <button type="button" class="btn btn-primary btn-sm" data-bact="close-toc">关闭</button>
          </div>
        </aside>
      </div>
    `;
  }

  function bindOverlayScrollGuard(maskEl, scrollSelector) {
    if (!maskEl) return;
    let startY = 0;
    maskEl.addEventListener(
      'touchstart',
      (ev) => {
        if (ev.touches && ev.touches.length === 1) startY = ev.touches[0].clientY;
      },
      { passive: true }
    );
    maskEl.addEventListener(
      'touchmove',
      (ev) => {
        const scroller = ev.target && ev.target.closest ? ev.target.closest(scrollSelector) : null;
        if (!scroller) {
          ev.preventDefault();
          return;
        }
        if (scroller.scrollHeight <= scroller.clientHeight + 1) {
          ev.preventDefault();
          return;
        }
        const curY = ev.touches && ev.touches[0] ? ev.touches[0].clientY : startY;
        const dy = curY - startY;
        const atTop = scroller.scrollTop <= 0;
        const atBottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1;
        if ((atTop && dy > 0) || (atBottom && dy < 0)) {
          ev.preventDefault();
        }
      },
      { passive: false }
    );
  }

  function syncTocOverlayInPlace() {
    const tocMount = mountedStage?.querySelector('#bookTocMount');
    if (!tocMount) return;
    tocMount.innerHTML = ui.tocOpen ? renderTocDrawerHtml() : '';
    syncBookScrollLock();
    bindTocSearchInput(tocMount);
    if (ui.tocOpen) {
      bindOverlayScrollGuard(tocMount.querySelector('#bookTocMask'), '.book-toc-list');
    }
    if (ui.tocOpen && ui.drawerTab === 'toc') {
      requestAnimationFrame(() => {
        const actEl = tocMount.querySelector('.book-toc-item.active');
        if (actEl) {
          try { actEl.scrollIntoView({ block: 'center' }); } catch { actEl.scrollIntoView(); }
        }
      });
    }
  }

  function renderParaActionSheetHtml() {
    const sp = ui.selectedPara;
    if (!sp || !ui.activeBookData) return '';
    const bookId = ui.activeBookData.id;
    const st = loadBooksLocalState();
    const curHl = st.highlights?.[makeBookHighlightKey(bookId, sp.chIdx, sp.pIdx)] || null;
    const curNote = (st.notes || []).find(
      (n) => n.bookId === bookId && n.type === 'paragraph' && n.chIdx === sp.chIdx && n.pIdx === sp.pIdx
    );

    return `
      <div class="book-para-sheet-mask" id="bookParaSheetMask" data-bact="close-para-sheet-mask">
        <div class="book-para-sheet" role="dialog" aria-label="段落划线与批注">
          <div class="book-para-sheet-quote">${escHtml(sp.quote.slice(0, 110))}${sp.quote.length > 110 ? '…' : ''}</div>
          <div class="book-para-hl-row">
            <span class="book-para-hl-label">划线</span>
            <div class="book-para-hl-dots">
              ${BOOK_HL_PALETTE.map(
                (c) => `
                  <button type="button" class="book-hl-dot ${curHl?.color === c.id ? 'active' : ''}" data-bact="apply-para-hl" data-color="${c.id}" style="background:${c.dot};" title="${c.label}" aria-label="${c.label}划线"></button>
                `
              ).join('')}
              ${curHl ? '<button type="button" class="btn btn-sm btn-soft" data-bact="clear-para-hl">清除</button>' : ''}
            </div>
          </div>
          ${
            curNote
              ? `<div class="book-para-existing-note"><strong>我的批注：</strong>${escHtml(curNote.text)}</div>`
              : ''
          }
          <div class="book-para-actions-row">
            <button type="button" class="btn btn-primary btn-sm" data-bact="edit-selected-para-note">✎ ${curNote ? '编辑笔记' : '写读书笔记'}</button>
            <button type="button" class="btn btn-outline btn-sm" data-bact="copy-selected-para">复制段落</button>
            <button type="button" class="btn btn-soft btn-sm" data-bact="close-para-sheet">关闭</button>
          </div>
        </div>
      </div>
    `;
  }

  function syncParaActionSheetInPlace() {
    const mount = mountedStage?.querySelector('#bookParaSheetMount');
    if (!mount) return;
    mount.innerHTML = ui.selectedPara ? renderParaActionSheetHtml() : '';
    syncBookScrollLock();
  }

  function refreshParagraphDomStyle(chIdx, pIdx) {
    if (!mountedStage || !ui.activeBookData) return;
    const bookId = resolveCanonicalBookId(ui.activeBookData.id);
    const el = mountedStage.querySelector(`.book-para[data-ch-idx="${chIdx}"][data-p-idx="${pIdx}"]`);
    if (!el) return;
    const st = loadBooksLocalState();
    const hl = st.highlights?.[makeBookHighlightKey(bookId, chIdx, pIdx)] || null;
    const note = (st.notes || []).find(
      (n) => n.bookId === bookId && n.type === 'paragraph' && n.chIdx === chIdx && n.pIdx === pIdx
    );

    el.classList.remove('book-para-hl', 'book-hl-gold', 'book-hl-sage', 'book-hl-sky', 'book-hl-rose');
    if (hl && hl.color) {
      el.classList.add('book-para-hl', `book-hl-${normalizeHlColor(hl.color)}`);
    }
    // 同步原地重绘本段所有字符级精准高亮与笔记下划线/角标（安全切分、零文本错位）
    const paraRanges = getBookChapterTextHighlights(bookId, chIdx).filter((r) => Number(r.paragraphIndex) === Number(pIdx));
    applyRangeHighlightsToBlock(el, paraRanges);

    const oldBadge = el.querySelector('.book-para-note-badge');
    if (note && !oldBadge) {
      const badge = document.createElement('button');
      badge.type = 'button';
      badge.className = 'book-para-note-badge';
      badge.dataset.hlIgnore = '1';
      badge.dataset.bact = 'open-para-note';
      badge.dataset.chIdx = String(chIdx);
      badge.dataset.pIdx = String(pIdx);
      badge.title = '查看/编辑此段读书笔记';
      badge.textContent = '📝';
      el.appendChild(badge);
    } else if (!note && oldBadge) {
      oldBadge.remove();
    }
  }

  /** 原地刷新某组字符级高亮涉及的全部段落 DOM */
  function refreshTextHlGroupDom(groupOrSegments) {
    const segs = Array.isArray(groupOrSegments) ? groupOrSegments : groupOrSegments?.segments || [];
    const seen = new Set();
    for (const s of segs) {
      const chIdx = Number(s.chIdx);
      const pIdx = Number(s.paragraphIndex ?? s.blockKey);
      if (!Number.isFinite(chIdx) || !Number.isFinite(pIdx)) continue;
      const k = `${chIdx}:${pIdx}`;
      if (seen.has(k)) continue;
      seen.add(k);
      refreshParagraphDomStyle(chIdx, pIdx);
    }
  }

  /** 清除浏览器原生选区并收起底部悬浮选区操作条 */
  function clearTextSelectionUi(clearNative = false) {
    ui.pendingSelection = null;
    if (clearNative && window.getSelection) {
      try { window.getSelection().removeAllRanges(); } catch {}
    }
    const barMount = mountedStage?.querySelector('#bookTextSelBarMount');
    if (barMount) barMount.innerHTML = '';
  }

  /** 渲染贴合选中文本正上方的紧凑悬浮操作条（无选中文本预览，自动防越界与顶部翻转） */
  function syncTextSelectionToolbarInPlace() {
    const barMount = mountedStage?.querySelector('#bookTextSelBarMount');
    if (!barMount) return;
    const ps = ui.pendingSelection;
    if (!ps || !ps.segments?.length || !ui.activeBookData) {
      barMount.innerHTML = '';
      return;
    }
    barMount.innerHTML = `
      <div class="text-sel-toolbar is-floating-above" id="bookTextSelBar" role="toolbar" aria-label="选词高亮与笔记操作栏">
        <div class="text-sel-row">
          <div class="text-sel-dots">
            ${TEXT_HL_COLORS.map(
              (c) => `<button type="button" class="text-sel-dot" data-bact="sel-hl-color" data-color="${c.id}" style="background:${c.dot};" title="${c.label}高亮" aria-label="${c.label}高亮"></button>`
            ).join('')}
          </div>
          <span class="text-sel-sep" aria-hidden="true"></span>
          <button type="button" class="text-sel-btn is-primary" data-bact="sel-write-note">写笔记</button>
          <button type="button" class="text-sel-btn" data-bact="sel-copy">复制</button>
        </div>
      </div>
    `;
    const barEl = barMount.querySelector('#bookTextSelBar');
    if (barEl && ps.rect) {
      const vw = window.innerWidth || 375;
      const vh = window.innerHeight || 667;
      const bw = Math.min(barEl.offsetWidth || 276, vw - 20);
      const bh = barEl.offsetHeight || 48;
      const centerX = ps.rect.left + ps.rect.width / 2;
      const leftPx = Math.max(10, Math.min(vw - bw - 10, Math.round(centerX - bw / 2)));
      const safeTop = 44;
      let topPx = Math.round(ps.rect.top - bh - 12);
      if (topPx < safeTop) {
        topPx = Math.min(vh - bh - 16, Math.round(ps.rect.bottom + 12));
        barEl.classList.add('is-flipped-below');
      }
      barEl.style.left = `${leftPx}px`;
      barEl.style.top = `${Math.max(10, topPx)}px`;
    }
    // 防止点击工具条按钮时失焦清空原生选区
    barMount.querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => e.preventDefault());
      btn.addEventListener('mousedown', (e) => e.preventDefault());
    });
  }

  /** 渲染点击已有 <mark class="hl-range"> 时弹出的轻量高亮管理卡片 */
  function renderHlManageSheetHtml() {
    if (!ui.activeHlGroupId) return '';
    const g = getBookTextHighlightGroupById(ui.activeHlGroupId);
    if (!g) return '';
    const hasNote = Boolean(String(g.note || '').trim());
    return `
      <div class="book-para-sheet-mask" id="bookHlManageMask" data-bact="close-hl-manage-mask">
        <div class="book-para-sheet hl-manage-sheet" role="dialog" aria-label="高亮与笔记管理">
          <div class="book-para-sheet-quote">“${escHtml(g.quoteText.slice(0, 140))}${g.quoteText.length > 140 ? '…' : ''}”</div>
          <div class="book-para-hl-row">
            <span class="book-para-hl-label">换色</span>
            <div class="book-para-hl-dots">
              ${TEXT_HL_COLORS.map(
                (c) => `<button type="button" class="book-hl-dot ${g.color === c.id ? 'active' : ''}" data-bact="hl-manage-recolor" data-hl-group="${escHtml(g.groupId)}" data-color="${c.id}" style="background:${c.dot};" title="${c.label}" aria-label="切换为${c.label}"></button>`
              ).join('')}
            </div>
          </div>
          ${
            hasNote
              ? `<div class="book-para-existing-note"><strong>我的笔记：</strong>${escHtml(g.note)}</div>`
              : ''
          }
          <div class="book-para-actions-row">
            <button type="button" class="btn btn-primary btn-sm" data-bact="hl-manage-edit-note" data-hl-group="${escHtml(g.groupId)}">✎ ${hasNote ? '编辑笔记' : '写笔记'}</button>
            <button type="button" class="btn btn-outline btn-sm" data-bact="hl-manage-copy" data-hl-group="${escHtml(g.groupId)}">复制</button>
            <button type="button" class="btn btn-outline btn-sm" style="color:var(--danger);" data-bact="hl-manage-delete" data-hl-group="${escHtml(g.groupId)}">删除</button>
            <button type="button" class="btn btn-soft btn-sm" data-bact="close-hl-manage">关闭</button>
          </div>
        </div>
      </div>
    `;
  }

  function syncHlManageSheetInPlace() {
    const mount = mountedStage?.querySelector('#bookHlManageMount');
    if (!mount) return;
    mount.innerHTML = ui.activeHlGroupId ? renderHlManageSheetHtml() : '';
    syncBookScrollLock();
  }

  /** 打开字符级选词/选句笔记编辑弹窗（支持新建选区写笔记与编辑已有高亮笔记） */
  function openTextHlNoteModal({ groupId = '', pendingSelection = null, onSaved = null }) {
    const existing = groupId ? getBookTextHighlightGroupById(groupId) : null;
    const displayQuote = existing ? existing.quoteText : pendingSelection?.fullQuote || '';
    const initialNote = existing ? existing.note || '' : '';
    let pickedColor = existing ? existing.color : 'gold';

    ctx.openModal({
      title: existing && initialNote ? '编辑读书笔记' : '写读书笔记',
      bodyHtml: `
        <div class="book-note-modal-body">
          ${
            displayQuote
              ? `<blockquote class="book-note-modal-quote">“${escHtml(displayQuote.slice(0, 320))}${displayQuote.length > 320 ? '…' : ''}”</blockquote>`
              : ''
          }
          <div class="book-para-hl-row" style="margin-bottom:10px;">
            <span class="book-para-hl-label">高亮色</span>
            <div class="book-para-hl-dots" id="textHlModalColorRow">
              ${TEXT_HL_COLORS.map(
                (c) => `<button type="button" class="book-hl-dot ${pickedColor === c.id ? 'active' : ''}" data-pick-hl-color="${c.id}" style="background:${c.dot};" title="${c.label}" aria-label="${c.label}"></button>`
              ).join('')}
            </div>
          </div>
          <textarea id="textHlNoteTextarea" class="form-textarea" rows="5" placeholder="写下你对这句/这个词的感动、亮光或思考…">${escHtml(initialNote)}</textarea>
        </div>
      `,
      footHtml: `
        ${existing ? '<button type="button" class="btn btn-outline btn-sm" id="textHlNoteDelBtn" style="color:var(--danger);margin-right:auto;">删除高亮与笔记</button>' : ''}
        <button type="button" class="btn btn-soft btn-sm" data-modal-close>取消</button>
        <button type="button" class="btn btn-primary btn-sm" id="textHlNoteSaveBtn">保存笔记</button>
      `,
      onMount: (modalEl) => {
        const ta = modalEl.querySelector('#textHlNoteTextarea');
        if (ta) setTimeout(() => ta.focus(), 60);
        modalEl.querySelectorAll('[data-pick-hl-color]').forEach((btn) => {
          btn.addEventListener('click', () => {
            pickedColor = btn.dataset.pickHlColor || 'gold';
            modalEl.querySelectorAll('[data-pick-hl-color]').forEach((b) =>
              b.classList.toggle('active', b.dataset.pickHlColor === pickedColor)
            );
          });
        });
        modalEl.querySelector('#textHlNoteSaveBtn')?.addEventListener('click', () => {
          const val = (ta?.value || '').trim();
          if (existing) {
            updateBookTextHighlightGroup(existing.groupId, { color: pickedColor, note: val });
            refreshTextHlGroupDom(existing);
            ctx.closeModal();
            ctx.showToast(val ? '笔记已保存' : '已更新高亮');
            if (typeof onSaved === 'function') onSaved();
            return;
          }
          if (!pendingSelection || !pendingSelection.segments?.length || !ui.activeBookData) {
            ctx.closeModal();
            return;
          }
          // 支持跨章选区分别写入（通常都在同一章，按 chIdx 分组）
          const res = addBookTextHighlight({
            bookId: ui.activeBookData.id,
            bookTitle: ui.activeBookData.title || ui.activeBookMeta?.t || '',
            bookAuthor: ui.activeBookData.author || ui.activeBookMeta?.a || '',
            chIdx: pendingSelection.chIdx,
            chTitle: pendingSelection.chTitle,
            segments: pendingSelection.segments,
            fullQuote: pendingSelection.fullQuote,
            color: pickedColor,
            note: val
          });
          if (res?.records) {
            refreshTextHlGroupDom(res.records);
          }
          clearTextSelectionUi(true);
          ctx.closeModal();
          ctx.showToast(val ? '高亮与笔记已保存' : '已添加高亮');
          if (typeof onSaved === 'function') onSaved();
        });
        modalEl.querySelector('#textHlNoteDelBtn')?.addEventListener('click', () => {
          if (existing) {
            const segs = existing.segments || [];
            deleteBookTextHighlightGroup(existing.groupId);
            refreshTextHlGroupDom(segs);
            ui.activeHlGroupId = '';
            syncHlManageSheetInPlace();
            ctx.closeModal();
            ctx.showToast('已删除高亮与笔记');
            if (typeof onSaved === 'function') onSaved();
          }
        });
      }
    });
  }

  /** 扫描当前阅读器正文内的原生文本选区，同步底部悬浮操作栏 */
  function evaluateActiveBookSelection() {
    if (ui.viewMode !== 'reader' || !ui.activeBookData || ui.loadingBook || ui.loadError || !mountedStage) {
      return;
    }
    const articleEl = mountedStage.querySelector(ui.pageMode === 'horizontal' ? '#bookPagerTrack' : '#bookFlowStream');
    if (!articleEl) return;
    const sel = window.getSelection ? window.getSelection() : null;
    if (!sel || sel.isCollapsed || !sel.toString().trim()) {
      if (ui.pendingSelection) clearTextSelectionUi(false);
      return;
    }

    const captured = captureSelectionSegments(sel, articleEl, '.book-para', 'data-p-idx');
    if (!captured || !captured.segments.length) {
      if (ui.pendingSelection) clearTextSelectionUi(false);
      return;
    }

    // 解析每一段对应的真实 chIdx（兼容上下连续流中同时存在多个章节）
    const range = sel.getRangeAt(0);
    const enrichedSegments = [];
    const blocks = [...articleEl.querySelectorAll('.book-para')];
    for (const seg of captured.segments) {
      // 定位与 range 相交的精确段落（防止不同章节出现相同 data-p-idx 时混淆）
      const matchedEl = blocks.find((el) => {
        if (el.getAttribute('data-p-idx') !== seg.blockKey) return false;
        try { return range.intersectsNode(el); } catch { return false; }
      });
      const chIdx = Number(matchedEl?.dataset.chIdx ?? ui.activeChapterIdx) || 0;
      enrichedSegments.push({
        chIdx,
        paragraphIndex: Number(seg.blockKey),
        startOffset: seg.startOffset,
        endOffset: seg.endOffset,
        quoteText: seg.quoteText
      });
    }
    if (!enrichedSegments.length) return;

    // 同一条高亮归属首段所在章（绝大部分选区均在同一章内）
    const firstChIdx = enrichedSegments[0].chIdx;
    const sameChapterSegs = enrichedSegments.filter((s) => s.chIdx === firstChIdx);
    const chTitle = ui.activeBookData.chapters?.[firstChIdx]?.t || `第 ${firstChIdx + 1} 章`;

    let selRect = null;
    try {
      const r0 = range.getBoundingClientRect();
      if (r0 && (r0.width > 0 || r0.height > 0)) {
        selRect = { top: r0.top, bottom: r0.bottom, left: r0.left, right: r0.right, width: r0.width, height: r0.height };
      } else {
        const rects = range.getClientRects();
        if (rects && rects.length) {
          const rf = rects[0];
          selRect = { top: rf.top, bottom: rf.bottom, left: rf.left, right: rf.right, width: rf.width, height: rf.height };
        }
      }
    } catch {}

    ui.pendingSelection = {
      chIdx: firstChIdx,
      chTitle,
      segments: sameChapterSegs,
      fullQuote: sameChapterSegs.map((s) => s.quoteText).join('\n').trim().slice(0, 1200),
      rect: selRect
    };
    if (ui.controlsOpen) setControlsOpen(false);
    if (ui.activeHlGroupId) {
      ui.activeHlGroupId = '';
      syncHlManageSheetInPlace();
    }
    syncTextSelectionToolbarInPlace();
  }

  function openBookNoteModal({ noteId = '', bookId, bookTitle, bookAuthor, chIdx = -1, chTitle = '', pIdx = -1, quote = '', type = 'paragraph', onSaved = null }) {
    const existing = noteId
      ? getBookNotes(bookId).find((n) => n.id === noteId)
      : type === 'summary'
      ? getBookNotes(bookId).find((n) => n.type === 'summary')
      : getBookNotes(bookId).find((n) => n.type === 'paragraph' && n.chIdx === chIdx && n.pIdx === pIdx);

    const isSummary = type === 'summary';
    const initialText = existing?.text || '';
    const displayQuote = quote || existing?.quote || '';

    ctx.openModal({
      title: isSummary ? `《${bookTitle}》全书读后感` : '写读书笔记',
      bodyHtml: `
        <div class="book-note-modal-body">
          ${
            !isSummary && displayQuote
              ? `<blockquote class="book-note-modal-quote">“${escHtml(displayQuote.slice(0, 260))}${displayQuote.length > 260 ? '…' : ''}”</blockquote>`
              : ''
          }
          <textarea id="bookNoteTextarea" class="form-textarea" rows="6" placeholder="${isSummary ? '记录读完这本书的整体亮光、核心收获与生命回应…' : '写下你对这段文字的感动、亮光或思考…'}">${escHtml(initialText)}</textarea>
        </div>
      `,
      footHtml: `
        ${existing ? '<button type="button" class="btn btn-outline btn-sm" id="bookNoteDelBtn" style="color:var(--danger);margin-right:auto;">删除</button>' : ''}
        <button type="button" class="btn btn-soft btn-sm" data-modal-close>取消</button>
        <button type="button" class="btn btn-primary btn-sm" id="bookNoteSaveBtn">保存笔记</button>
      `,
      onMount: (modalEl) => {
        const ta = modalEl.querySelector('#bookNoteTextarea');
        if (ta) setTimeout(() => ta.focus(), 60);
        modalEl.querySelector('#bookNoteSaveBtn')?.addEventListener('click', () => {
          const val = (ta?.value || '').trim();
          if (!val) {
            ctx.showToast('请先输入笔记内容');
            return;
          }
          saveBookNote({
            id: existing?.id || '',
            bookId,
            bookTitle,
            bookAuthor,
            chIdx,
            chTitle,
            pIdx,
            quote: displayQuote,
            text: val,
            type
          });
          // 写段落笔记时若尚未划线，默认加一抹暖金淡色划线标记，方便回头识别
          if (!isSummary && chIdx >= 0 && pIdx >= 0) {
            const st = loadBooksLocalState();
            if (!st.highlights?.[makeBookHighlightKey(bookId, chIdx, pIdx)]) {
              setBookHighlight({ bookId, bookTitle, bookAuthor, chIdx, chTitle, pIdx, color: 'gold', quote: displayQuote });
            }
            refreshParagraphDomStyle(chIdx, pIdx);
          }
          ctx.closeModal();
          ctx.showToast('读书笔记已保存');
          if (typeof onSaved === 'function') onSaved();
        });
        modalEl.querySelector('#bookNoteDelBtn')?.addEventListener('click', () => {
          if (existing?.id) {
            deleteBookNote(existing.id);
            if (!isSummary && chIdx >= 0 && pIdx >= 0) {
              refreshParagraphDomStyle(chIdx, pIdx);
            }
            ctx.closeModal();
            ctx.showToast('已删除读书笔记');
            if (typeof onSaved === 'function') onSaved();
          }
        });
      }
    });
  }

  function exportAllBookNotesMarkdown() {
    const st = loadBooksLocalState();
    const notes = st.notes || [];
    const hls = Object.values(st.highlights || {});
    const textGroups = getBookTextHighlightGroups('');
    if (!notes.length && !hls.length && !textGroups.length) {
      ctx.showToast('暂无可导出的读书笔记或高亮');
      return;
    }

    const byBook = new Map();
    const ensureGroup = (id, title, author) => {
      if (!byBook.has(id)) byBook.set(id, { title: title || id, author: author || '', summaries: [], items: [] });
      return byBook.get(id);
    };
    const notedKeys = new Set();
    for (const tg of textGroups) {
      const g = ensureGroup(tg.bookId, tg.bookTitle, tg.bookAuthor);
      g.items.push({
        kind: String(tg.note || '').trim() ? 'note' : 'hl',
        chIdx: tg.chIdx,
        pIdx: tg.paragraphIndex,
        chTitle: tg.chTitle,
        quote: tg.quoteText,
        text: tg.note || ''
      });
    }
    for (const n of notes) {
      const g = ensureGroup(n.bookId, n.bookTitle, n.bookAuthor);
      if (n.type === 'summary') {
        g.summaries.push(n);
      } else {
        notedKeys.add(makeBookHighlightKey(n.bookId, n.chIdx, n.pIdx));
        g.items.push({ kind: 'note', ...n });
      }
    }
    for (const h of hls) {
      if (notedKeys.has(h.key)) continue;
      const g = ensureGroup(h.bookId, h.bookTitle, h.bookAuthor);
      g.items.push({ kind: 'hl', ...h });
    }

    const lines = [`# Manna · 属灵书籍读书笔记导出 (${todayKey()})`, ''];
    for (const g of byBook.values()) {
      lines.push(`## 《${g.title}》${g.author ? ` · ${g.author}` : ''}`, '');
      for (const s of g.summaries) {
        lines.push('### 全书读后感', '', s.text, '');
      }
      g.items.sort((a, b) => (a.chIdx - b.chIdx) || (a.pIdx - b.pIdx));
      for (const item of g.items) {
        if (item.chTitle) lines.push(`#### ${item.chTitle}`);
        if (item.quote) lines.push(`> ${item.quote.replace(/\n+/g, '\n> ')}`, '');
        if (item.kind === 'note' && item.text) lines.push(`**笔记**：${item.text}`, '');
      }
    }

    const mdText = lines.join('\n');
    const mdName = `Manna_读书笔记导出_${todayKey()}.md`;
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
    ctx.showToast('已导出 Markdown 读书笔记');
  }


  /* ==================== v6.8.4 属灵书籍书内搜索（本章搜索 + 全书异步分片搜索） ==================== */
  const INBOOK_SEARCH_HIST_KEY = 'tongxing_inbook_search_history_v1';
  let inBookSearchTimer = null;
  let inBookHistSaveTimer = null;
  let inBookComposing = false;

  function loadInBookSearchHistory() {
    try {
      const arr = JSON.parse(localStorage.getItem(INBOOK_SEARCH_HIST_KEY) || '[]');
      return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string' && x.trim()).slice(0, 12) : [];
    } catch {
      return [];
    }
  }

  function addInBookSearchHistory(kw) {
    const clean = String(kw || '').trim();
    if (!clean) return;
    try {
      const prev = loadInBookSearchHistory();
      const next = [clean, ...prev.filter((x) => x !== clean)].slice(0, 12);
      localStorage.setItem(INBOOK_SEARCH_HIST_KEY, JSON.stringify(next));
    } catch {}
  }

  function removeInBookSearchHistoryItem(kw) {
    const clean = String(kw || '').trim();
    if (!clean) return;
    try {
      const next = loadInBookSearchHistory().filter((x) => x !== clean);
      localStorage.setItem(INBOOK_SEARCH_HIST_KEY, JSON.stringify(next));
    } catch {}
  }

  function clearInBookSearchHistory() {
    try { localStorage.removeItem(INBOOK_SEARCH_HIST_KEY); } catch {}
  }

  function highlightSearchSnippet(text, query) {
    const raw = String(text || '');
    const q = String(query || '').trim();
    if (!q) return escHtml(raw.slice(0, 120));
    const lower = raw.toLowerCase();
    const qLower = q.toLowerCase();
    const idx = lower.indexOf(qLower);
    let snippet = raw;
    let prefix = '';
    let suffix = '';
    if (idx >= 0) {
      const start = Math.max(0, idx - 26);
      const end = Math.min(raw.length, idx + q.length + 54);
      if (start > 0) prefix = '…';
      if (end < raw.length) suffix = '…';
      snippet = raw.slice(start, end);
    } else {
      snippet = raw.slice(0, 96);
      if (raw.length > 96) suffix = '…';
    }
    const escapedQ = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(escapedQ, 'gi');
    const parts = [];
    let last = 0;
    let m;
    while ((m = re.exec(snippet)) !== null) {
      if (m.index > last) parts.push(escHtml(snippet.slice(last, m.index)));
      parts.push(`<mark class="inbook-hit-mark">${escHtml(m[0])}</mark>`);
      last = m.index + m[0].length;
      if (m[0].length === 0) break;
    }
    if (last < snippet.length) parts.push(escHtml(snippet.slice(last)));
    return `${prefix}${parts.join('')}${suffix}`;
  }

  function flashSearchHitInParagraph(paraEl, query) {
    if (!paraEl) return;
    try { paraEl.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch { paraEl.scrollIntoView(); }
    paraEl.classList.remove('search-hit-flash');
    void paraEl.offsetWidth;
    paraEl.classList.add('search-hit-flash');
    setTimeout(() => {
      try { paraEl.classList.remove('search-hit-flash'); } catch {}
    }, 2600);
  }

  /** 统一提取章节纯文本段落数组，索引 pIdx 与正文 DOM data-p-idx 严格 1:1 对齐 */
  function extractChapterSearchParagraphs(ch) {
    if (!ch) return [];
    if (Array.isArray(ch.__searchParas)) return ch.__searchParas;
    const rawHtml = String(ch.h || ch.c || ch.text || '');
    const stripZeroWidth = (s) => String(s || '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
    const paras = [];
    if (typeof document !== 'undefined') {
      const host = document.createElement('div');
      host.innerHTML = rawHtml;
      reflowBrokenBookParagraphs(host);
      const blocks = host.querySelectorAll('p, blockquote, li, h3, h4');
      if (blocks.length) {
        blocks.forEach((el) => {
          const txt = stripZeroWidth(el.textContent || '');
          if (txt) paras.push(txt);
        });
      } else {
        const plain = stripZeroWidth(host.textContent || '');
        if (plain) {
          plain.split(/\n+/).forEach((line) => {
            const t = stripZeroWidth(line);
            if (t) paras.push(t);
          });
        }
      }
    } else {
      const cleaned = rawHtml
        .replace(/<\/(p|blockquote|li|h3|h4|div)>/gi, '\n')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<[^>]+>/g, '');
      cleaned.split(/\n+/).forEach((line) => {
        const t = stripZeroWidth(line);
        if (t) paras.push(t);
      });
    }
    ch.__searchParas = paras;
    return paras;
  }

  async function executeInBookSearch() {
    const token = ++ui.inBookSearchToken;
    const q = String(ui.inBookSearchQuery || '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
    const chapters = ui.activeBookData?.chapters || [];
    if (!q || !chapters.length) {
      ui.inBookSearchResults = [];
      ui.inBookSearchTotal = 0;
      ui.inBookSearchBusy = false;
      updateInBookSearchBodyInPlace();
      return;
    }

    const qLower = q.toLowerCase();
    const curChIdx = Math.max(0, Math.min(chapters.length - 1, Number(ui.activeChapterIdx) || 0));
    const results = [];
    let totalCount = 0;
    const MAX_RESULTS = 150;

    if (ui.inBookSearchScope === 'chapter') {
      const ch = chapters[curChIdx];
      const paras = extractChapterSearchParagraphs(ch);
      for (let pIdx = 0; pIdx < paras.length; pIdx++) {
        const txt = paras[pIdx];
        if (txt.toLowerCase().includes(qLower)) {
          totalCount++;
          if (results.length < MAX_RESULTS) {
            results.push({ chIdx: curChIdx, chTitle: ch?.t || `第 ${curChIdx + 1} 章`, pIdx, text: txt });
          }
        }
      }
      if (token !== ui.inBookSearchToken) return;
      ui.inBookSearchResults = results;
      ui.inBookSearchTotal = totalCount;
      ui.inBookSearchBusy = false;
      updateInBookSearchBodyInPlace();
      return;
    }

    // 全书搜索：异步分片处理，每 10 章让出主线程防卡顿
    ui.inBookSearchBusy = true;
    updateInBookSearchBodyInPlace();
    const CHUNK = 10;
    for (let i = 0; i < chapters.length; i += CHUNK) {
      if (token !== ui.inBookSearchToken || !ui.inBookSearchOpen) return;
      const end = Math.min(chapters.length, i + CHUNK);
      for (let cIdx = i; cIdx < end; cIdx++) {
        const ch = chapters[cIdx];
        const rawSource = String(ch?.h || ch?.c || ch?.text || '');
        if (!rawSource.toLowerCase().includes(qLower)) continue;
        const paras = extractChapterSearchParagraphs(ch);
        for (let pIdx = 0; pIdx < paras.length; pIdx++) {
          const txt = paras[pIdx];
          if (txt.toLowerCase().includes(qLower)) {
            totalCount++;
            if (results.length < MAX_RESULTS) {
              results.push({ chIdx: cIdx, chTitle: ch?.t || `第 ${cIdx + 1} 章`, pIdx, text: txt });
            }
          }
        }
      }
      if (end < chapters.length) {
        await new Promise((r) => setTimeout(r, 0));
      }
    }
    if (token !== ui.inBookSearchToken || !ui.inBookSearchOpen) return;
    ui.inBookSearchResults = results;
    ui.inBookSearchTotal = totalCount;
    ui.inBookSearchBusy = false;
    updateInBookSearchBodyInPlace();
  }

  function renderInBookSearchBodyInnerHtml() {
    const q = (ui.inBookSearchQuery || '').trim();
    if (!q) {
      const hist = loadInBookSearchHistory();
      if (!hist.length) {
        ui.inBookSearchHistoryEditMode = false;
        return `<div class="inbook-empty-state"><div class="inbook-empty-icon" aria-hidden="true">🔍</div><div class="inbook-empty-text">输入关键词即可在${ui.inBookSearchScope === 'chapter' ? '当前章节' : '全书内容'}中快速检索</div></div>`;
      }
      const isEdit = Boolean(ui.inBookSearchHistoryEditMode);
      return `
        <div class="books-search-history inbook-search-history ${isEdit ? 'is-editing' : ''}" id="inBookSearchHistory">
          <div class="books-search-history-head">
            <div class="books-search-history-left">
              <button type="button" class="books-history-trash-btn ${isEdit ? 'is-active' : ''}" data-bact="toggle-inbook-hist-edit" aria-label="管理搜索历史" title="管理搜索历史">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>
              </button>
              <span class="books-search-history-title">搜索历史</span>
            </div>
            ${
              isEdit
                ? `<div class="books-search-history-right">
                    <button type="button" class="books-search-history-action is-danger" data-bact="clear-inbook-hist">全部删除</button>
                    <button type="button" class="books-search-history-action is-done" data-bact="exit-inbook-hist-edit">完成</button>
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
                      <button type="button" class="books-history-chip-del" data-bact="del-inbook-hist-item" data-kw="${escHtml(item)}" aria-label="删除记录">×</button>
                    </span>`
                  : `<span class="books-history-chip">
                      <button type="button" class="books-history-chip-btn" data-bact="pick-inbook-hist" data-kw="${escHtml(item)}">${escHtml(item)}</button>
                    </span>`
              )
              .join('')}
          </div>
        </div>
      `;
    }
    if (ui.inBookSearchBusy) {
      return '<div class="inbook-empty-state"><div class="inbook-empty-text">正在检索全书内容…</div></div>';
    }
    if (!ui.inBookSearchResults.length) {
      return `<div class="inbook-empty-state"><div class="inbook-empty-icon" aria-hidden="true">📄</div><div class="inbook-empty-text">未找到与“${escHtml(q)}”相关的内容</div></div>`;
    }
    const moreTip =
      ui.inBookSearchTotal > ui.inBookSearchResults.length
        ? `共找到 ${ui.inBookSearchTotal} 处匹配（展示前 ${ui.inBookSearchResults.length} 处）`
        : `共找到 ${ui.inBookSearchTotal} 处匹配`;
    return `
      <div class="inbook-search-meta">${moreTip}</div>
      <div class="inbook-search-list">
        ${ui.inBookSearchResults
          .map(
            (hit) => `
              <button type="button" class="inbook-search-item" data-bact="jump-inbook-hit" data-ch-idx="${hit.chIdx}" data-p-idx="${hit.pIdx}">
                <div class="inbook-search-item-ch"><span class="inbook-ch-pill">${escHtml(hit.chTitle)}</span></div>
                <div class="inbook-search-item-snippet">${highlightSearchSnippet(hit.text, q)}</div>
              </button>
            `
          )
          .join('')}
      </div>
    `;
  }

  function updateInBookSearchBodyInPlace() {
    const bodyEl = mountedStage?.querySelector('#bookInSearchBody');
    if (bodyEl) bodyEl.innerHTML = renderInBookSearchBodyInnerHtml();
    const clearBtn = mountedStage?.querySelector('#bookInSearchClearBtn');
    if (clearBtn) clearBtn.style.display = ui.inBookSearchQuery ? 'inline-flex' : 'none';
  }

  function renderInBookSearchOverlayHtml() {
    if (!ui.inBookSearchOpen) return '';
    return `
      <div class="inbook-search-page" id="bookInSearchPage" role="dialog" aria-label="书内搜索">
        <div class="inbook-search-header">
          <form class="inbook-search-topbar" id="bookInSearchForm" action="javascript:void(0)">
            <button type="button" class="inbook-back-btn" data-bact="close-book-search" aria-label="返回阅读">
              <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>
            </button>
            <div class="search-capsule-wrap">
              <svg class="search-capsule-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
              <input type="search" id="bookInSearchInput" class="search-capsule-input" placeholder="搜索本书关键词…" value="${escHtml(ui.inBookSearchQuery)}" autocomplete="off" enterkeyhint="search">
              <button type="button" class="books-search-clear-btn" id="bookInSearchClearBtn" data-bact="clear-inbook-query" aria-label="清空输入" style="display:${ui.inBookSearchQuery ? 'inline-flex' : 'none'};">×</button>
            </div>
            <button type="submit" class="inbook-search-submit-btn" id="bookInSearchSubmitBtn" data-bact="run-inbook-search">搜索</button>
          </form>
          <div class="inbook-scope-tabs" role="tablist">
            <button type="button" class="inbook-scope-tab ${ui.inBookSearchScope === 'chapter' ? 'active' : ''}" data-bact="set-inbook-scope" data-scope="chapter">本章搜索</button>
            <button type="button" class="inbook-scope-tab ${ui.inBookSearchScope === 'book' ? 'active' : ''}" data-bact="set-inbook-scope" data-scope="book">全书搜索</button>
          </div>
        </div>
        <div class="inbook-search-body" id="bookInSearchBody">
          ${renderInBookSearchBodyInnerHtml()}
        </div>
      </div>
    `;
  }

  function syncInBookSearchOverlayInPlace() {
    const mount = mountedStage?.querySelector('#bookInSearchMount');
    if (!mount) return;
    mount.innerHTML = ui.inBookSearchOpen ? renderInBookSearchOverlayHtml() : '';
    syncBookScrollLock();
    if (ui.inBookSearchOpen) {
      bindOverlayScrollGuard(mount.querySelector('#bookInSearchPage'), '.inbook-search-body');
      const form = mount.querySelector('#bookInSearchForm');
      const inp = mount.querySelector('#bookInSearchInput');
      if (form) {
        form.addEventListener('submit', (ev) => {
          ev.preventDefault();
          if (inp) ui.inBookSearchQuery = inp.value;
          const kw = ui.inBookSearchQuery.trim();
          if (kw) addInBookSearchHistory(kw);
          clearTimeout(inBookSearchTimer);
          executeInBookSearch();
          if (inp) { try { inp.blur(); } catch {} }
        });
      }
      if (inp) {
        inBookComposing = false;
        setTimeout(() => { try { inp.focus(); } catch {} }, 40);
        const onInput = () => {
          ui.inBookSearchQuery = inp.value;
          const clearBtn = mount.querySelector('#bookInSearchClearBtn');
          if (clearBtn) clearBtn.style.display = ui.inBookSearchQuery ? 'inline-flex' : 'none';
          clearTimeout(inBookSearchTimer);
          inBookSearchTimer = setTimeout(() => executeInBookSearch(), 120);
          clearTimeout(inBookHistSaveTimer);
          const kw = inp.value.trim();
          if (kw && !inBookComposing) {
            inBookHistSaveTimer = setTimeout(() => {
              if (!inBookComposing && ui.inBookSearchOpen && ui.inBookSearchQuery.trim() === kw) {
                addInBookSearchHistory(kw);
              }
            }, 700);
          }
        };
        inp.addEventListener('compositionstart', () => { inBookComposing = true; clearTimeout(inBookHistSaveTimer); });
        inp.addEventListener('compositionend', () => { inBookComposing = false; onInput(); });
        inp.addEventListener('input', onInput);
        if (ui.inBookSearchQuery.trim()) executeInBookSearch();
      }
    }
  }

  async function openBookById(rawBookId, explicitChIdx = null, explicitRatio = null, targetPIdx = null, targetHlGroupId = '') {
    const bookId = resolveCanonicalBookId(rawBookId);
    const meta = findBookMeta(bookId) || { id: bookId, t: '加载中…', a: '' };
    ui.savedListScrollY = window.scrollY || window.pageYOffset || 0;
    ui.viewMode = 'reader';
    ui.activeBookMeta = meta;
    ui.activeBookData = null;
    ui.loadingBook = true;
    ui.loadingStatus = '正在打开书本…';
    ui.loadError = '';
    ui.controlsOpen = false;
    ui.tocOpen = false;
    ui.tocQuery = '';
    ui.inBookSearchOpen = false;
    ui.inBookSearchQuery = '';
    ui.inBookSearchResults = [];
    ui.pendingSelection = null;
    ui.activeHlGroupId = '';
    ui.selectedPara = null;
    ui.versePopup = null;

    setImmersiveBodyClass(true);
    render();
    window.scrollTo(0, 0);

    try {
      const rawBookData = await loadSpiritualBook(bookId, (msg) => {
        ui.loadingStatus = msg;
        const stEl = mountedStage?.querySelector('#bookLoadingStatusText');
        if (stEl) stEl.textContent = msg;
      });
      if (ui.viewMode !== 'reader' || ui.activeBookMeta?.id !== bookId) return;

      // 优先采用清洗后目录中的纯净书名与规范作者，杜绝书名前出现作者名
      const cleanTitle = (meta && meta.t && meta.t !== '加载中…') ? meta.t : (rawBookData.title || '属灵书籍');
      const cleanAuthor = (meta && typeof meta.a === 'string' && meta.a) ? meta.a : (rawBookData.author || '');
      const bodyChapters = prepareBookChapters(rawBookData.chapters, cleanTitle);
      const normalizedBook = {
        ...rawBookData,
        id: bookId,
        title: cleanTitle,
        author: cleanAuthor,
        chapters: bodyChapters
      };

      ui.activeBookData = normalizedBook;
      ui.cachedIds.add(bookId);
      const savedPos = getBookReadingPosition(bookId);
      const maxIdx = Math.max(0, bodyChapters.length - 1);
      const targetIdx =
        explicitChIdx !== null
          ? Math.max(0, Math.min(maxIdx, explicitChIdx))
          : Math.max(0, Math.min(maxIdx, savedPos.chIdx || 0));

      ui.activeChapterIdx = targetIdx;
      ui.loadedStartIdx = targetIdx;
      ui.loadedEndIdx = computeInitialEndIdx(bodyChapters, targetIdx);
      ui.hPageIdx = 0;
      ui.hTargetRatio = explicitRatio !== null ? explicitRatio : explicitChIdx === null ? savedPos.scrollRatio || 0 : 0;
      ui.loadingBook = false;

      const curCh = bodyChapters[targetIdx];
      saveBookReadingPosition(
        { id: bookId, title: cleanTitle, author: cleanAuthor },
        targetIdx,
        bodyChapters.length,
        ui.hTargetRatio,
        curCh?.t || ''
      );
      setImmersiveBodyClass(true);
      render();

      if (ui.pageMode === 'horizontal') {
        requestAnimationFrame(() => {
          layoutHorizontalPages(ui.hTargetRatio);
          if (targetHlGroupId) {
            const track = mountedStage?.querySelector('#bookPagerTrack');
            const mark = track?.querySelector(`mark.hl-range[data-hl-group="${CSS.escape ? CSS.escape(targetHlGroupId) : targetHlGroupId}"]`);
            if (mark && track) {
              const tRect = track.getBoundingClientRect();
              const mRect = mark.getBoundingClientRect();
              const pageGuess = Math.max(0, Math.min(ui.hTotalPages - 1, Math.floor((mRect.left - tRect.left + ui.hPageIdx * ui.hPageStride) / Math.max(1, ui.hPageStride))));
              ui.hPageIdx = pageGuess;
              applyHorizontalTransform(false);
              updateHorizontalFooterUi();
              flashHighlightGroup(track, targetHlGroupId);
            }
          }
        });
      } else if (targetHlGroupId) {
        requestAnimationFrame(() => {
          const ok = flashHighlightGroup(mountedStage, targetHlGroupId);
          if (!ok && Number.isInteger(targetPIdx) && targetPIdx >= 0) {
            const pEl = mountedStage?.querySelector(`.book-para[data-ch-idx="${targetIdx}"][data-p-idx="${targetPIdx}"]`);
            if (pEl) {
              try { pEl.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch { pEl.scrollIntoView(); }
            }
          }
          appendMoreChaptersIfNeeded();
          updateReaderProgressFooter();
        });
      } else if (explicitChIdx === null && savedPos.scrollRatio > 0.02) {
        prependingLock = true;
        requestAnimationFrame(() => {
          const sec = mountedStage?.querySelector(`.book-chapter-section[data-ch-idx="${targetIdx}"]`);
          if (sec) {
            const targetTop = sec.offsetTop + Math.round(sec.offsetHeight * savedPos.scrollRatio) - 56;
            window.scrollTo(0, Math.max(0, targetTop));
          }
          setTimeout(() => { prependingLock = false; }, 220);
          appendMoreChaptersIfNeeded();
          updateReaderProgressFooter();
        });
      } else if (Number.isInteger(targetPIdx) && targetPIdx >= 0) {
        requestAnimationFrame(() => {
          const pEl = mountedStage?.querySelector(`.book-para[data-ch-idx="${targetIdx}"][data-p-idx="${targetPIdx}"]`);
          if (pEl) {
            try { pEl.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch { pEl.scrollIntoView(); }
          } else {
            window.scrollTo(0, 0);
          }
          appendMoreChaptersIfNeeded();
          updateReaderProgressFooter();
        });
      } else {
        window.scrollTo(0, 0);
        requestAnimationFrame(() => {
          appendMoreChaptersIfNeeded();
          updateReaderProgressFooter();
        });
      }
    } catch (err) {
      if (ui.viewMode !== 'reader' || ui.activeBookMeta?.id !== bookId) return;
      ui.loadingBook = false;
      ui.loadError = err?.message || '书籍加载失败，请检查网络连接。';
      syncNativeVolumeKeyPaging();
      render();
    }
  }

  function exitBookReader() {
    cancelSmoothScrollAnim();
    ui.viewMode = 'library';
    ui.controlsOpen = false;
    ui.tocOpen = false;
    ui.inBookSearchOpen = false;
    ui.versePopup = null;
    setImmersiveBodyClass(false);
    syncBookScrollLock();
    render();
    const restoreY = ui.savedListScrollY;
    requestAnimationFrame(() => window.scrollTo(0, restoreY));
  }

  /** 无损切换「上下连续」与「左右翻页」模式，保留当前所在章节与进度比例 */
  function switchPageMode(newMode) {
    const mode = newMode === 'horizontal' ? 'horizontal' : 'vertical';
    if (ui.pageMode === mode) return;

    const { chIdx, chRatio } = detectCurrentVisibleChapter();
    cancelSmoothScrollAnim();
    ui.pageMode = mode;
    saveBookReaderPrefs({ pageMode: ui.pageMode, volumeKeyPaging: ui.volumeKeyPaging, shelfLayout: ui.shelfLayout });
    ui.activeChapterIdx = chIdx;
    ui.hTargetRatio = chRatio;
    ui.controlsOpen = false;

    const chapters = ui.activeBookData?.chapters || [];
    if (mode === 'vertical' && chapters.length) {
      ui.loadedStartIdx = chIdx;
      ui.loadedEndIdx = computeInitialEndIdx(chapters, chIdx);
    }

    setImmersiveBodyClass(true);
    render();

    if (mode === 'horizontal') {
      requestAnimationFrame(() => layoutHorizontalPages(chRatio));
    } else {
      prependingLock = true;
      requestAnimationFrame(() => {
        const sec = mountedStage?.querySelector(`.book-chapter-section[data-ch-idx="${chIdx}"]`);
        if (sec && chRatio > 0.02) {
          const targetTop = sec.offsetTop + Math.round(sec.offsetHeight * chRatio) - 56;
          window.scrollTo(0, Math.max(0, targetTop));
        } else {
          window.scrollTo(0, 0);
        }
        setTimeout(() => { prependingLock = false; }, 220);
        appendMoreChaptersIfNeeded();
      });
    }
    ctx.showToast(mode === 'horizontal' ? '已切换为左右翻页' : '已切换为上下连续');
  }

  function jumpToChapter(newIdx, targetRatio = 0, targetPIdx = null, targetHlGroupId = '', flashQuery = '') {
    if (!ui.activeBookData?.chapters?.length) return;
    const chapters = ui.activeBookData.chapters;
    const maxIdx = chapters.length - 1;
    const target = Math.max(0, Math.min(maxIdx, newIdx));

    cancelSmoothScrollAnim();
    clearTextSelectionUi(true);
    ui.activeHlGroupId = '';
    ui.activeChapterIdx = target;
    ui.tocOpen = false;
    ui.controlsOpen = false;
    ui.versePopup = null;

    const curCh = chapters[target];
    saveBookReadingPosition(
      {
        id: ui.activeBookData.id,
        title: ui.activeBookData.title || ui.activeBookMeta?.t,
        author: ui.activeBookData.author || ui.activeBookMeta?.a
      },
      target,
      chapters.length,
      0,
      curCh?.t || ''
    );

    if (ui.pageMode === 'horizontal') {
      syncTocOverlayInPlace();
      setControlsOpen(false);
      if (targetRatio > 0 || targetHlGroupId) {
        ui.activeChapterIdx = target;
        ui.hPageIdx = 0;
        const track = mountedStage?.querySelector('#bookPagerTrack');
        if (track) {
          track.innerHTML = renderSingleChapterSectionHtml(chapters[target], target, ui.activeBookData?.id || '') + '<span class="book-pager-sentinel" aria-hidden="true"></span>';
          requestAnimationFrame(() => {
            layoutHorizontalPages(targetRatio);
            if (targetHlGroupId) flashHighlightGroup(track, targetHlGroupId);
            persistCurrentReadingPosition();
          });
        } else {
          render();
        }
      } else {
        switchHorizontalChapter(target, false);
      }
      return;
    }

    const existingSec = mountedStage?.querySelector(`.book-chapter-section[data-ch-idx="${target}"]`);
    if (existingSec) {
      syncTocOverlayInPlace();
      setControlsOpen(false);
      if (targetHlGroupId && flashHighlightGroup(existingSec, targetHlGroupId)) {
        // 已精准定位并闪烁
      } else {
        const targetPara = Number.isInteger(targetPIdx) && targetPIdx >= 0
          ? existingSec.querySelector(`.book-para[data-p-idx="${targetPIdx}"]`)
          : null;
        if (targetPara) {
          if (flashQuery) flashSearchHitInParagraph(targetPara, flashQuery);
          else { try { targetPara.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch { targetPara.scrollIntoView(); } }
        } else {
          const y = existingSec.getBoundingClientRect().top + window.scrollY - 44 + Math.round(existingSec.offsetHeight * (targetRatio || 0));
          try {
            window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
          } catch {
            window.scrollTo(0, Math.max(0, y));
          }
        }
      }
      setTimeout(() => {
        appendMoreChaptersIfNeeded();
        updateReaderProgressFooter();
      }, 260);
      return;
    }

    ui.loadedStartIdx = target;
    ui.loadedEndIdx = computeInitialEndIdx(chapters, target);
    prependingLock = true;
    render();
    requestAnimationFrame(() => {
      if (targetHlGroupId && flashHighlightGroup(mountedStage, targetHlGroupId)) {
        // 已精准定位并闪烁
      } else if (Number.isInteger(targetPIdx) && targetPIdx >= 0) {
        const pEl = mountedStage?.querySelector(`.book-para[data-ch-idx="${target}"][data-p-idx="${targetPIdx}"]`);
        if (pEl) {
          if (flashQuery) flashSearchHitInParagraph(pEl, flashQuery);
          else { try { pEl.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch { pEl.scrollIntoView(); } }
        } else {
          window.scrollTo(0, 0);
        }
      } else if (targetRatio > 0.02) {
        const sec = mountedStage?.querySelector(`.book-chapter-section[data-ch-idx="${target}"]`);
        if (sec) window.scrollTo(0, Math.max(0, sec.offsetTop + Math.round(sec.offsetHeight * targetRatio) - 56));
      } else {
        window.scrollTo(0, 0);
      }
      setTimeout(() => { prependingLock = false; }, 220);
      appendMoreChaptersIfNeeded();
      updateReaderProgressFooter();
    });
  }

  async function openScriptureRefPopup(refToken) {
    const [bookId, chStr, v1Str, v2Str] = String(refToken || '').split(':');
    const b = BOOK_MAP[bookId];
    const ch = Number(chStr);
    const vStart = Number(v1Str);
    const vEnd = Number(v2Str) || vStart;
    if (!b || !ch) return;
    try {
      const chData = await loadChapter(bookId, ch);
      const rawVerses = (Array.isArray(chData?.verses) ? chData.verses : []).map((v, idx) =>
        Array.isArray(v)
          ? { num: Number(v[0]) || idx + 1, label: v[2] || String(v[0] || idx + 1), text: String(v[1] || '') }
          : { num: Number(v?.num) || idx + 1, label: String(v?.num || idx + 1), text: String(v?.text || '') }
      );
      const matched = rawVerses.filter((v) => v.num >= vStart && v.num <= vEnd);
      ui.versePopup = {
        bookId,
        bookName: b.name,
        ch,
        vStart,
        vEnd,
        verses: matched.length ? matched : rawVerses.slice(Math.max(0, vStart - 1), vEnd)
      };
      renderVersePopupOverlay();
    } catch {
      ctx.showToast('暂时无法读取该段经文');
    }
  }

  function renderVersePopupOverlay() {
    const existing = document.getElementById('bookVerseSheet');
    if (existing) existing.remove();
    if (!ui.versePopup) return;
    const vp = ui.versePopup;
    const rangeLbl = vp.vStart === vp.vEnd ? `${vp.ch}:${vp.vStart}` : `${vp.ch}:${vp.vStart}-${vp.vEnd}`;
    const versesHtml = vp.verses.length
      ? vp.verses
          .map((v) => `<div class="book-verse-line"><span class="book-verse-no">${escHtml(v.label || v.num)}</span><span>${escHtml(v.text || '')}</span></div>`)
          .join('')
      : '<div class="muted" style="padding:12px 0;">未找到对应节号，可前往圣经查看整章。</div>';

    const wrap = document.createElement('div');
    wrap.id = 'bookVerseSheet';
    wrap.className = 'book-sheet-mask';
    wrap.innerHTML = `
      <div class="book-sheet-panel">
        <div class="book-sheet-head">
          <strong>📖 ${escHtml(vp.bookName)} ${rangeLbl}</strong>
          <button type="button" class="btn btn-outline btn-sm" data-bact="close-verse-popup">关闭</button>
        </div>
        <div class="book-sheet-body">${versesHtml}</div>
        <div class="book-sheet-foot">
          <button type="button" class="btn btn-primary btn-sm" data-bact="jump-bible-ref" data-book-id="${vp.bookId}" data-ch="${vp.ch}" data-v="${vp.vStart}">
            在圣经中阅读本章 ›
          </button>
        </div>
      </div>
    `;
    wrap.addEventListener('click', (e) => {
      if (e.target === wrap) {
        ui.versePopup = null;
        wrap.remove();
      }
      const actBtn = e.target.closest('[data-bact]');
      if (!actBtn) return;
      if (actBtn.dataset.bact === 'close-verse-popup') {
        ui.versePopup = null;
        wrap.remove();
      } else if (actBtn.dataset.bact === 'jump-bible-ref') {
        const targetB = actBtn.dataset.bookId;
        const targetC = Number(actBtn.dataset.ch) || 1;
        const targetV = Number(actBtn.dataset.v) || 1;
        ui.versePopup = null;
        wrap.remove();
        setImmersiveBodyClass(false);
        ctx.navigateTab('bible', { bookId: targetB, chapter: targetC, focusVerse: targetV, planContext: null });
      }
    });
    document.body.appendChild(wrap);
  }

  function openSourcesModal() {
    const sources = getConfiguredBookSources();
    ctx.openModal({
      title: '在线书源线路',
      bodyHtml: `
        <p class="muted" style="font-size:13px;line-height:1.65;margin-top:0;">
          书籍按需联网拉取单本压缩包，打开一次后即自动永久离线缓存于本机。
        </p>
        <div style="margin:12px 0;">
          <label style="display:block;font-size:13px;font-weight:600;margin-bottom:6px;">书源地址列表（每行一个）</label>
          <textarea id="bookSourcesTextarea" class="input" rows="4" style="width:100%;font-family:monospace;font-size:12.5px;">${escHtml(sources.join('\n'))}</textarea>
        </div>
        <div id="bookSourceProbeBox" class="muted" style="font-size:12.5px;margin-bottom:8px;"></div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end;margin-top:12px;">
          <button type="button" class="btn btn-outline btn-sm" id="btnResetBookSources">恢复默认</button>
          <button type="button" class="btn btn-soft btn-sm" id="btnProbeBookSources">测试连通性</button>
          <button type="button" class="btn btn-primary btn-sm" id="btnSaveBookSources">保存线路</button>
        </div>
      `
    });
    const ta = document.getElementById('bookSourcesTextarea');
    const probeBox = document.getElementById('bookSourceProbeBox');
    document.getElementById('btnResetBookSources')?.addEventListener('click', () => {
      if (ta) ta.value = DEFAULT_REMOTE_SOURCES.join('\n');
    });
    document.getElementById('btnProbeBookSources')?.addEventListener('click', async () => {
      const urls = (ta?.value || '').split(/\r?\n/).map((s) => s.trim()).filter((s) => /^https?:\/\//i.test(s));
      if (!urls.length) {
        if (probeBox) probeBox.textContent = '请先输入至少一条 http(s) 书源地址。';
        return;
      }
      if (probeBox) probeBox.textContent = '正在测速…';
      const lines = [];
      for (const u of urls) {
        const res = await probeBookSource(u);
        lines.push(res.ok ? `✓ ${u}（${res.ms} ms）` : `✗ ${u}（暂不可达）`);
      }
      if (probeBox) probeBox.innerHTML = lines.map((l) => `<div>${escHtml(l)}</div>`).join('');
    });
    document.getElementById('btnSaveBookSources')?.addEventListener('click', async () => {
      const urls = (ta?.value || '').split(/\r?\n/).map((s) => s.trim()).filter((s) => /^https?:\/\//i.test(s));
      setConfiguredBookSources(urls);
      ctx.closeModal();
      ctx.showToast('书源线路已保存');
      await ensureCatalogLoaded(true);
      render();
    });
  }

  function getShelfItems(localState) {
    const shelfMap = localState.shelf || {};
    const recent = localState.recent || [];
    const localBooks = localState.localBooks || [];
    const positions = localState.positions || {};
    const mergedMap = new Map();

    for (const [id, entry] of Object.entries(shelfMap)) {
      const catMeta = findBookMeta(id);
      mergedMap.set(id, {
        ...(catMeta || {}),
        ...entry,
        id,
        t: entry.t || catMeta?.t || '未命名书籍',
        a: entry.a || catMeta?.a || '',
        topic: entry.topic || catMeta?.topic || catMeta?.c || '',
        status: entry.status || 'reading',
        pinned: Boolean(entry.pinned),
        isLocal: Boolean(catMeta?.isLocal || localBooks.some((b) => b.id === id)),
        pos: positions[id] || null
      });
    }
    // 兼容老版本 recent / localBooks 自动并入书架
    for (const r of recent) {
      if (!mergedMap.has(r.id)) {
        const catMeta = findBookMeta(r.id);
        mergedMap.set(r.id, {
          ...(catMeta || {}),
          id: r.id,
          t: r.t || catMeta?.t || '未命名书籍',
          a: r.a || catMeta?.a || '',
          topic: catMeta?.topic || catMeta?.c || '',
          status: 'reading',
          pinned: false,
          addedAt: r.updatedAt || '',
          updatedAt: r.updatedAt || '',
          isLocal: Boolean(localBooks.some((b) => b.id === r.id)),
          pos: positions[r.id] || null
        });
      }
    }
    for (const lb of localBooks) {
      if (!mergedMap.has(lb.id)) {
        mergedMap.set(lb.id, {
          ...lb,
          status: 'reading',
          pinned: false,
          isLocal: true,
          pos: positions[lb.id] || null
        });
      }
    }

    return [...mergedMap.values()].sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      const ta = a.pos?.updatedAt || a.updatedAt || a.addedAt || '';
      const tb = b.pos?.updatedAt || b.updatedAt || b.addedAt || '';
      return tb.localeCompare(ta);
    });
  }

  function renderMyShelfTabHtml(localState) {
    const defaultGuide = findBookMeta('b_guide_recommend');
    if (defaultGuide) ensureDefaultShelfSeeded(defaultGuide);
    const freshState = loadBooksLocalState();
    const allShelf = getShelfItems(freshState);
    const positions = freshState.positions || {};
    const recent = freshState.recent || [];
    const heroRecent = recent[0] ? allShelf.find((x) => x.id === recent[0].id) || allShelf[0] : allShelf[0];

    // 顶部「正在读」主视觉卡片
    let heroHtml = '';
    if (heroRecent) {
      const pos = positions[heroRecent.id] || heroRecent.pos;
      const pct = computeBookProgressPct(pos);
      const chName = pos?.chTitle || (pos?.chIdx > 0 ? `第 ${pos.chIdx + 1} 章` : '从第一章开始');
      heroHtml = `
        <section class="book-hero-card" data-bact="open-book" data-book-id="${escHtml(heroRecent.id)}" role="button" tabindex="0">
          ${renderBookCoverHtml(heroRecent, { size: 'hero', isOffline: ui.cachedIds.has(heroRecent.id) || isBundledFullLibrary() })}
          <div class="book-hero-info">
            <div class="book-hero-eyebrow">正在读</div>
            <h2 class="book-hero-title">${escHtml(heroRecent.t)}</h2>
            ${heroRecent.a ? `<div class="book-hero-author">${escHtml(heroRecent.a)}</div>` : ''}
            <div class="book-hero-chapter">${escHtml(chName)}</div>
            <div class="book-hero-prog-row">
              <div class="book-hero-prog-bar"><span style="width:${pct}%;"></span></div>
              <span class="book-hero-prog-pct">${pct}%</span>
            </div>
            <div class="book-hero-cta-row">
              <span class="btn btn-primary btn-sm">继续阅读 ›</span>
            </div>
          </div>
        </section>
      `;
    }

    const filteredShelf = allShelf.filter((b) => {
      if (ui.shelfFilter === 'reading') return b.status !== 'done';
      if (ui.shelfFilter === 'done') return b.status === 'done';
      if (ui.shelfFilter === 'local') return b.isLocal;
      return true;
    });

    const statusLabelMap = { reading: '在读', done: '已读完' };
    const isGrid = ui.shelfLayout !== 'list';

    const itemsHtml = filteredShelf.length
      ? filteredShelf
          .map((b) => {
            const pct = computeBookProgressPct(b.pos);
            const isOff = ui.cachedIds.has(b.id) || b.isLocal || isBundledFullLibrary();
            const manageBar = ui.shelfManageMode
              ? `
                <div class="book-shelf-manage-bar">
                  <button type="button" class="book-mng-btn ${b.pinned ? 'active' : ''}" data-bact="toggle-pin" data-book-id="${escHtml(b.id)}">${b.pinned ? '取消置顶' : '置顶'}</button>
                  <button type="button" class="book-mng-btn" data-bact="cycle-status" data-book-id="${escHtml(b.id)}">${statusLabelMap[b.status] || '在读'}</button>
                  <button type="button" class="book-mng-btn is-danger" data-bact="remove-shelf" data-book-id="${escHtml(b.id)}">${b.isLocal ? '删除' : '移出'}</button>
                </div>
              `
              : '';

            if (isGrid) {
              return `
                <div class="book-shelf-grid-item ${ui.shelfManageMode ? 'is-managing' : ''}">
                  <div class="book-shelf-cover-wrap" data-bact="open-book" data-book-id="${escHtml(b.id)}" role="button" tabindex="0">
                    ${renderBookCoverHtml(b, { pct, isOffline: isOff, isPinned: b.pinned })}
                    <div class="book-shelf-grid-title">${escHtml(b.t)}</div>
                    <div class="book-shelf-grid-sub">${escHtml(b.a || statusLabelMap[b.status] || '')}</div>
                  </div>
                  ${manageBar}
                </div>
              `;
            }
            return `
              <div class="book-shelf-list-item ${ui.shelfManageMode ? 'is-managing' : ''}">
                <div class="book-shelf-list-main" data-bact="open-book" data-book-id="${escHtml(b.id)}" role="button" tabindex="0">
                  ${renderBookCoverHtml(b, { size: 'mini', isOffline: isOff })}
                  <div class="book-shelf-list-body">
                    <div class="book-shelf-list-title">
                      ${b.pinned ? '<span class="book-inline-pin">置顶</span>' : ''}${escHtml(b.t)}
                    </div>
                    <div class="book-shelf-list-meta">
                      ${b.a ? `<span>${escHtml(b.a)}</span>` : ''}
                      <span>${statusLabelMap[b.status] || '在读'}</span>
                      ${pct > 0 ? `<span>已读 ${pct}%</span>` : ''}
                      ${isOff ? '<span>已离线</span>' : ''}
                    </div>
                  </div>
                </div>
                ${manageBar}
              </div>
            `;
          })
          .join('')
      : `
        <div class="empty-box" style="padding:36px 16px;">
          <div style="font-size:28px;margin-bottom:8px;">📚</div>
          <div style="font-weight:700;margin-bottom:6px;">书架里还没有符合条件的书籍</div>
          <p class="card-sub" style="margin:0 0 12px;">去「发现书库」浏览 1,400+ 本经典属灵书籍，或导入本地 EPUB / TXT。</p>
          <button type="button" class="btn btn-primary btn-sm" data-bact="switch-main-tab" data-tab="discover">去发现书库挑选 ›</button>
        </div>
      `;

    return `
      ${heroHtml}
      <div class="books-shelf-toolbar">
        <div class="books-shelf-filters">
          <button type="button" class="books-cat-pill ${ui.shelfFilter === 'all' ? 'active' : ''}" data-bact="shelf-filter" data-val="all">全部 (${allShelf.length})</button>
          <button type="button" class="books-cat-pill ${ui.shelfFilter === 'reading' ? 'active' : ''}" data-bact="shelf-filter" data-val="reading">在读</button>
          <button type="button" class="books-cat-pill ${ui.shelfFilter === 'done' ? 'active' : ''}" data-bact="shelf-filter" data-val="done">已读完</button>
          ${freshState.localBooks.length ? `<button type="button" class="books-cat-pill ${ui.shelfFilter === 'local' ? 'active' : ''}" data-bact="shelf-filter" data-val="local">本地 (${freshState.localBooks.length})</button>` : ''}
        </div>
        <div class="books-shelf-tools-right">
          <button type="button" class="btn btn-soft btn-sm" data-bact="toggle-shelf-layout" title="切换封面网格/极简列表">${isGrid ? '☰ 列表' : '⊞ 书封'}</button>
          <button type="button" class="btn btn-sm ${ui.shelfManageMode ? 'btn-primary' : 'btn-outline'}" data-bact="toggle-shelf-manage">${ui.shelfManageMode ? '完成' : '管理'}</button>
        </div>
      </div>
      <div class="${isGrid ? 'books-cover-grid' : 'books-shelf-list'}">
        ${itemsHtml}
      </div>
    `;
  }

  function computeBrowseModeCounts(localState) {
    const localBooks = localState.localBooks || [];
    const catalogBooks = ui.catalog?.books || [];
    const topicIds = new Set();
    const personIds = new Set();
    const offlineIds = new Set();
    const bundledAll = isBundledFullLibrary();
    for (const b of localBooks) {
      if (!b || !b.id) continue;
      offlineIds.add(b.id);
    }
    for (const b of catalogBooks) {
      if (!b || !b.id) continue;
      if (b.id !== 'b_guide_recommend' && Array.isArray(b.tp) && b.tp.length > 0) {
        topicIds.add(b.id);
      }
      if (Array.isArray(b.pp) && b.pp.length > 0) personIds.add(b.id);
      if (bundledAll || ui.cachedIds.has(b.id) || b.id === 'b_guide_recommend') {
        offlineIds.add(b.id);
      }
    }
    return {
      topicTotal: topicIds.size,
      personTotal: personIds.size,
      offlineTotal: offlineIds.size
    };
  }

  function renderDiscoverBookCardHtml(b, localState, opts = {}) {
    const onShelf = Boolean(localState.shelf?.[b.id]);
    const isOff = ui.cachedIds.has(b.id) || b.isLocal || isBundledFullLibrary();
    const searchKw = (opts.searchQuery || '').trim();
    const titleHtml = searchKw
      ? renderHighlightedBookTitle(b.t, searchKw)
      : escHtml(b.t);
    const isSinglePersonPage =
      !searchKw &&
      ui.viewMode === 'library' &&
      ui.browseMode === 'person' &&
      ui.selectedPerson &&
      ui.selectedPerson !== '全部' &&
      !ui.selectedPerson.includes('·') &&
      b.a === ui.selectedPerson;
    const authorPart = isSinglePersonPage ? '' : (b.a || '');
    const topicPart = Array.isArray(b.tp) && b.tp.length ? b.tp[0] : (b.c || '');
    const subParts = [authorPart, topicPart].filter(Boolean);
    const extraBtn = b.isLocal
      ? `<button type="button" class="book-card-del" data-bact="delete-local-book" data-book-id="${escHtml(b.id)}">删除</button>`
      : ui.viewMode === 'library' && ui.browseMode === 'cached' && ui.cachedIds.has(b.id)
      ? `<button type="button" class="book-card-del" data-bact="uncache-book" data-book-id="${escHtml(b.id)}">清缓存</button>`
      : `<button type="button" class="book-shelf-add-btn ${onShelf ? 'is-added' : ''}" data-bact="toggle-shelf-add" data-book-id="${escHtml(b.id)}">${onShelf ? '已在书架' : '＋ 书架'}</button>`;

    return `
      <div class="book-item-card book-discover-row" data-bact="open-book" data-book-id="${escHtml(b.id)}" role="button" tabindex="0">
        ${renderBookCoverHtml(b, { size: 'mini', isOffline: isOff })}
        <div class="book-item-body">
          <div class="book-item-title">${titleHtml}</div>
          ${subParts.length ? `<div class="book-item-sub">${escHtml(subParts.join(' · '))}</div>` : ''}
        </div>
        <div class="book-item-side-act">${extraBtn}</div>
      </div>
    `;
  }

  function renderScrollSentinelHtml(shownCount, totalCount) {
    if (!totalCount) return '';
    if (shownCount < totalCount) {
      return `<div class="books-scroll-sentinel" id="booksScrollSentinel" data-has-more="1"><span class="books-scroll-loading">正在加载更多书籍…</span></div>`;
    }
    return `<div class="books-scroll-sentinel is-end" id="booksScrollSentinel" data-has-more="0"><span class="books-scroll-end">已加载全部书籍</span></div>`;
  }

  function setupBooksInfiniteScroll(filtered, opts = {}) {
    disconnectBooksListObserver();
    booksListFiltered = Array.isArray(filtered) ? filtered : [];
    if (!mountedStage) return;
    const sentinel = mountedStage.querySelector('#booksScrollSentinel');
    const grid = mountedStage.querySelector('.books-grid');
    if (!sentinel || !grid || ui.visibleLimit >= booksListFiltered.length) return;

    const appendNextBatch = () => {
      if (booksAppendLock) return;
      if (ui.visibleLimit >= booksListFiltered.length) {
        sentinel.classList.add('is-end');
        sentinel.dataset.hasMore = '0';
        sentinel.innerHTML = '<span class="books-scroll-end">已加载全部书籍</span>';
        disconnectBooksListObserver();
        return;
      }
      booksAppendLock = true;
      const prevLimit = ui.visibleLimit;
      const nextLimit = Math.min(booksListFiltered.length, prevLimit + PAGE_SIZE);
      const localState = loadBooksLocalState();
      const batch = booksListFiltered.slice(prevLimit, nextLimit);
      const batchHtml = batch.map((b) => renderDiscoverBookCardHtml(b, localState, opts)).join('');
      grid.insertAdjacentHTML('beforeend', batchHtml);
      ui.visibleLimit = nextLimit;

      if (ui.visibleLimit >= booksListFiltered.length) {
        sentinel.classList.add('is-end');
        sentinel.dataset.hasMore = '0';
        sentinel.innerHTML = '<span class="books-scroll-end">已加载全部书籍</span>';
        disconnectBooksListObserver();
        return;
      }
      requestAnimationFrame(() => {
        booksAppendLock = false;
      });
    };

    if (typeof IntersectionObserver !== 'undefined') {
      booksListObserver = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) {
              appendNextBatch();
              break;
            }
          }
        },
        { root: null, rootMargin: '250px 0px', threshold: 0 }
      );
      booksListObserver.observe(sentinel);
    }
  }

  function renderDiscoverTabHtml(localState) {
    const localBooks = localState.localBooks || [];
    const { topicTotal, personTotal, offlineTotal } = computeBrowseModeCounts(localState);
    const filtered = getFilteredBooks();
    booksListFiltered = filtered;
    const shown = filtered.slice(0, ui.visibleLimit);

    const topicTree = ui.catalog?.topicTree || [];
    const personTree = ui.catalog?.personTree || [];
    const activeTopicNode = topicTree.find((n) => n.name === ui.selectedTopic);
    const activePersonNode = personTree.find((n) => n.name === ui.selectedPerson);

    let categoryBarHtml = '';
    if (ui.browseMode === 'topic') {
      categoryBarHtml = `
        <div class="books-cat-pills" role="tablist" aria-label="主题分类">
          <button type="button" class="books-cat-pill ${ui.selectedTopic === '全部' ? 'active' : ''}" data-bact="pick-topic" data-val="全部">全部</button>
          ${localBooks.length ? `<button type="button" class="books-cat-pill ${ui.selectedTopic === '本地导入' ? 'active' : ''}" data-bact="pick-topic" data-val="本地导入">本地导入 (${localBooks.length})</button>` : ''}
          ${topicTree
            .map(
              (t) =>
                `<button type="button" class="books-cat-pill ${ui.selectedTopic === t.name ? 'active' : ''}" data-bact="pick-topic" data-val="${escHtml(t.name)}">${escHtml(t.name)} <small>${t.count}</small></button>`
            )
            .join('')}
        </div>
        ${
          activeTopicNode && activeTopicNode.subs && activeTopicNode.subs.length
            ? `<div class="books-sub-pills">
                <button type="button" class="books-sub-pill ${!ui.selectedTopicSub ? 'active' : ''}" data-bact="pick-topic-sub" data-val="">全部${escHtml(activeTopicNode.name)}</button>
                ${activeTopicNode.subs
                  .map(
                    (s) =>
                      `<button type="button" class="books-sub-pill ${ui.selectedTopicSub === s.name ? 'active' : ''}" data-bact="pick-topic-sub" data-val="${escHtml(s.name)}">${escHtml(s.name)} (${s.count})</button>`
                  )
                  .join('')}
              </div>`
            : ''
        }
      `;
    } else if (ui.browseMode === 'person') {
      categoryBarHtml = `
        <div class="books-cat-pills" role="tablist" aria-label="人物分类">
          <button type="button" class="books-cat-pill ${ui.selectedPerson === '全部' ? 'active' : ''}" data-bact="pick-person" data-val="全部">全部人物</button>
          ${personTree
            .map(
              (p) =>
                `<button type="button" class="books-cat-pill ${ui.selectedPerson === p.name ? 'active' : ''}" data-bact="pick-person" data-val="${escHtml(p.name)}">${escHtml(p.name)} <small>${p.count}</small></button>`
            )
            .join('')}
        </div>
        ${
          activePersonNode && activePersonNode.subs && activePersonNode.subs.length
            ? `<div class="books-sub-pills">
                <button type="button" class="books-sub-pill ${!ui.selectedPersonSub ? 'active' : ''}" data-bact="pick-person-sub" data-val="">全部${escHtml(activePersonNode.name)}</button>
                ${activePersonNode.subs
                  .map(
                    (s) =>
                      `<button type="button" class="books-sub-pill ${ui.selectedPersonSub === s.name ? 'active' : ''}" data-bact="pick-person-sub" data-val="${escHtml(s.name)}">${escHtml(s.name)} (${s.count})</button>`
                  )
                  .join('')}
              </div>`
            : ''
        }
      `;
    } else if (ui.browseMode === 'cached') {
      const bundledAll = isBundledFullLibrary();
      categoryBarHtml = `
        <div class="books-cached-banner">
          <span>${
            bundledAll
              ? `全库 <b>${filtered.length}</b> 本书已内置离线，无需联网随时可读。`
              : `本机已离线缓存 <b>${filtered.length}</b> 本书，断网亦可随时阅读。`
          }</span>
          ${
            !bundledAll && ui.cachedIds.size > 0
              ? `<button type="button" class="btn btn-outline btn-sm" data-bact="clear-remote-cache">清理在线缓存</button>`
              : ''
          }
        </div>
      `;
    }

    const cardsHtml = shown.length
      ? shown.map((b) => renderDiscoverBookCardHtml(b, localState)).join('')
      : `<div class="empty-box" style="padding:36px 16px;">${
          ui.loadingCatalog ? '正在加载属灵书库目录…' : '当前分类下暂无书籍'
        }</div>`;

    return `
      <button type="button" class="books-search-bar books-search-trigger" data-bact="open-search-page" aria-label="进入属灵书籍搜索页">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
        <span class="books-search-placeholder">模糊搜索书名、作者或主题…</span>
      </button>

      <div class="sub-tabs books-mode-tabs" role="tablist">
        <button type="button" class="sub-tab-btn ${ui.browseMode === 'topic' ? 'active' : ''}" data-bact="switch-mode" data-mode="topic">主题分类 (${topicTotal})</button>
        <button type="button" class="sub-tab-btn ${ui.browseMode === 'person' ? 'active' : ''}" data-bact="switch-mode" data-mode="person">人物分类 (${personTotal})</button>
        <button type="button" class="sub-tab-btn ${ui.browseMode === 'cached' ? 'active' : ''}" data-bact="switch-mode" data-mode="cached">已离线 (${offlineTotal})</button>
      </div>

      ${categoryBarHtml}

      <div class="books-grid">${cardsHtml}</div>

      ${renderScrollSentinelHtml(shown.length, filtered.length)}
    `;
  }

  function renderBookSearchPageBodyHtml(localState) {
    const q = (ui.searchQuery || '').trim();
    if (!q) {
      booksListFiltered = [];
      const hist = loadBookSearchHistory();
      if (!hist.length) {
        ui.searchHistoryEditMode = false;
        return `<div class="books-search-empty-hint">输入书名、作者或主题关键词即可实时搜索</div>`;
      }
      const isEdit = Boolean(ui.searchHistoryEditMode);
      return `
        <div class="books-search-history ${isEdit ? 'is-editing' : ''}" id="booksSearchHistory">
          <div class="books-search-history-head">
            <div class="books-search-history-left">
              <button type="button" class="books-history-trash-btn ${isEdit ? 'is-active' : ''}" data-bact="toggle-search-history-edit" aria-label="管理搜索历史" title="管理搜索历史">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>
              </button>
              <span class="books-search-history-title">历史记录</span>
            </div>
            ${
              isEdit
                ? `<div class="books-search-history-right">
                    <button type="button" class="books-search-history-action is-danger" data-bact="clear-search-history">全部删除</button>
                    <button type="button" class="books-search-history-action is-done" data-bact="exit-search-history-edit">完成</button>
                  </div>`
                : ''
            }
          </div>
          <div class="books-search-history-list">
            ${hist
              .map((kw) =>
                isEdit
                  ? `<span class="books-history-chip is-editing">
                      <span class="books-history-chip-label">${escHtml(kw)}</span>
                      <button type="button" class="books-history-chip-del" data-bact="del-search-history" data-kw="${escHtml(kw)}" aria-label="删除记录">×</button>
                    </span>`
                  : `<span class="books-history-chip">
                      <button type="button" class="books-history-chip-btn" data-bact="use-search-history" data-kw="${escHtml(kw)}">${escHtml(kw)}</button>
                    </span>`
              )
              .join('')}
          </div>
        </div>
      `;
    }

    const filtered = getFilteredBooks();
    booksListFiltered = filtered;
    const shown = filtered.slice(0, ui.visibleLimit);
    const cardsHtml = shown.length
      ? shown.map((b) => renderDiscoverBookCardHtml(b, localState, { searchQuery: q })).join('')
      : `<div class="empty-box" style="padding:36px 16px;">未找到与「${escHtml(q)}」相关的书籍</div>`;

    return `
      <div class="books-search-summary">模糊匹配到 <b>${filtered.length}</b> 本相关书籍</div>
      <div class="books-grid">${cardsHtml}</div>
      ${renderScrollSentinelHtml(shown.length, filtered.length)}
    `;
  }

  function renderBookSearchPageHtml() {
    const localState = loadBooksLocalState();
    return `
      <div class="books-page books-search-page">
        <header class="books-search-page-head">
          <button type="button" class="books-search-back-btn" data-bact="exit-search-page" aria-label="返回书籍">‹ 返回</button>
          <div class="books-search-bar is-page">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
            <input type="search" id="booksSearchInput" placeholder="搜索书名、作者或主题…" value="${escHtml(ui.searchQuery)}" autocomplete="off" enterkeyhint="search">
            <button type="button" class="books-search-clear ${ui.searchQuery ? '' : 'is-hidden'}" id="booksSearchClearBtn" data-bact="clear-search" aria-label="清空输入">×</button>
          </div>
        </header>
        <div class="books-search-page-body" id="booksSearchPageBody">
          ${renderBookSearchPageBodyHtml(localState)}
        </div>
      </div>
    `;
  }

  function updateSearchPageBodyInPlace() {
    if (!mountedStage || ui.viewMode !== 'search') return;
    const bodyEl = mountedStage.querySelector('#booksSearchPageBody');
    const clearBtn = mountedStage.querySelector('#booksSearchClearBtn');
    if (clearBtn) {
      clearBtn.classList.toggle('is-hidden', !ui.searchQuery);
    }
    if (!bodyEl) return;
    const localState = loadBooksLocalState();
    bodyEl.innerHTML = renderBookSearchPageBodyHtml(localState);
    if (ui.searchQuery.trim()) {
      setupBooksInfiniteScroll(booksListFiltered, { searchQuery: ui.searchQuery });
    } else {
      disconnectBooksListObserver();
    }
  }

  function renderBookNotesTabHtml(localState) {
    const notes = localState.notes || [];
    const hls = Object.values(localState.highlights || {});
    const textGroups = getBookTextHighlightGroups('');
    const kw = (ui.notesSearchQuery || '').trim().toLowerCase();
    const filter = ui.notesFilter || 'all';

    const notedKeys = new Set(
      notes.filter((n) => n.type !== 'summary').map((n) => makeBookHighlightKey(n.bookId, n.chIdx, n.pIdx))
    );
    const hlByKey = new Map(hls.map((h) => [h.key, h]));

    const combined = [];
    for (const tg of textGroups) {
      const hasNote = Boolean(String(tg.note || '').trim());
      combined.push({
        kind: hasNote ? 'paragraph' : 'highlight',
        isTextRange: true,
        groupId: tg.groupId,
        id: tg.groupId,
        bookId: tg.bookId,
        bookTitle: tg.bookTitle,
        bookAuthor: tg.bookAuthor,
        chIdx: tg.chIdx,
        chTitle: tg.chTitle,
        pIdx: tg.paragraphIndex,
        quote: tg.quoteText,
        text: tg.note || '',
        color: tg.color || 'gold',
        updatedAt: tg.updatedAt || tg.createdAt || ''
      });
    }
    for (const n of notes) {
      const hl = n.type !== 'summary' ? hlByKey.get(makeBookHighlightKey(n.bookId, n.chIdx, n.pIdx)) : null;
      combined.push({ kind: n.type === 'summary' ? 'summary' : 'paragraph', isTextRange: false, color: hl?.color || 'gold', ...n });
    }
    for (const h of hls) {
      if (notedKeys.has(h.key)) continue;
      combined.push({ kind: 'highlight', isTextRange: false, ...h, text: '' });
    }
    combined.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));

    const filtered = combined.filter((item) => {
      if (filter === 'paragraph' && item.kind !== 'paragraph') return false;
      if (filter === 'highlight' && item.kind !== 'highlight') return false;
      if (filter === 'summary' && item.kind !== 'summary') return false;
      if (!kw) return true;
      const hay = `${item.bookTitle || ''} ${item.bookAuthor || ''} ${item.chTitle || ''} ${item.quote || ''} ${item.text || ''}`.toLowerCase();
      return hay.includes(kw);
    });

    // 按书籍分组
    const groups = new Map();
    for (const item of filtered) {
      if (!groups.has(item.bookId)) {
        const meta = findBookMeta(item.bookId);
        groups.set(item.bookId, {
          bookId: item.bookId,
          bookTitle: meta?.t || item.bookTitle || '属灵书籍',
          bookAuthor: meta?.a || item.bookAuthor || '',
          items: []
        });
      }
      groups.get(item.bookId).items.push(item);
    }

    const groupHtml = groups.size
      ? [...groups.values()]
          .map(
            (g) => `
              <section class="card book-notes-group">
                <div class="book-notes-group-head">
                  <div class="book-notes-group-title" data-bact="open-book" data-book-id="${escHtml(g.bookId)}" role="button" tabindex="0">
                    <strong>《${escHtml(g.bookTitle)}》</strong>
                    ${g.bookAuthor ? `<span class="muted">${escHtml(g.bookAuthor)}</span>` : ''}
                  </div>
                  <span class="badge">${g.items.length} 条</span>
                </div>
                <div class="book-notes-items">
                  ${g.items
                    .map((item) => {
                      const jumpAttrs =
                        item.kind === 'summary'
                          ? `data-bact="open-book" data-book-id="${escHtml(item.bookId)}"`
                          : item.isTextRange
                          ? `data-bact="open-book-hl-group" data-book-id="${escHtml(item.bookId)}" data-ch-idx="${item.chIdx}" data-p-idx="${item.pIdx}" data-hl-group="${escHtml(item.groupId)}"`
                          : `data-bact="open-book-para" data-book-id="${escHtml(item.bookId)}" data-ch-idx="${item.chIdx}" data-p-idx="${item.pIdx}"`;
                      const actBtnsHtml = item.isTextRange
                        ? `<button type="button" class="book-drawer-act" data-bact="edit-global-text-hl" data-hl-group="${escHtml(item.groupId)}">${item.text ? '编辑' : '写笔记'}</button>
                           <button type="button" class="book-drawer-del" data-bact="del-global-text-hl" data-hl-group="${escHtml(item.groupId)}">删除</button>`
                        : item.kind !== 'highlight'
                        ? `<button type="button" class="book-drawer-act" data-bact="edit-global-note" data-note-id="${escHtml(item.id)}" data-book-id="${escHtml(item.bookId)}">编辑</button>
                           <button type="button" class="book-drawer-del" data-bact="del-global-note" data-note-id="${escHtml(item.id)}">删除</button>`
                        : `<button type="button" class="book-drawer-del" data-bact="del-global-hl" data-book-id="${escHtml(item.bookId)}" data-ch-idx="${item.chIdx}" data-p-idx="${item.pIdx}">清除</button>`;
                      return `
                        <article class="book-note-card ${item.kind === 'summary' ? 'is-summary' : `hl-border-${escHtml(item.color || 'gold')}`}">
                          <div class="book-note-card-head">
                            <span class="book-note-card-ch" ${jumpAttrs} role="button" tabindex="0">${item.kind === 'summary' ? '📘 全书读后感' : escHtml(item.chTitle || `第 ${item.chIdx + 1} 章`)}</span>
                            <div class="book-drawer-card-acts">${actBtnsHtml}</div>
                          </div>
                          ${item.quote ? `<div class="book-note-card-quote" ${jumpAttrs} role="button" tabindex="0">“${escHtml(item.quote)}”</div>` : ''}
                          ${item.text ? `<div class="book-note-card-text">${escHtml(item.text)}</div>` : ''}
                          <div class="book-drawer-meta">${formatShortTime(item.updatedAt)}</div>
                        </article>
                      `;
                    })
                    .join('')}
                </div>
              </section>
            `
          )
          .join('')
      : `
        <div class="card empty-box" style="padding:36px 18px;">
          <div style="font-size:30px;margin-bottom:8px;">✍️</div>
          <div style="font-weight:700;margin-bottom:6px;">${combined.length ? '未找到匹配的读书笔记' : '还没有属灵书籍高亮或笔记'}</div>
          <p class="card-sub" style="margin:0;">打开任意一本书，直接<b>自由划选任意词或句子</b>即可多色高亮与写读书笔记，并支持一键导出 Markdown。</p>
        </div>
      `;

    return `
      <div class="book-notes-toolbar">
        <div class="books-search-bar" style="flex:1;margin:0;">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
          <input type="search" id="bookNotesSearchInput" placeholder="搜索书名、摘录或笔记…" value="${escHtml(ui.notesSearchQuery)}">
        </div>
        <button type="button" class="btn btn-soft btn-sm" data-bact="export-book-notes-md">⬇️ 导出 MD</button>
      </div>
      <div class="books-shelf-filters" style="margin-bottom:12px;">
        <button type="button" class="books-cat-pill ${filter === 'all' ? 'active' : ''}" data-bact="notes-filter" data-val="all">全部 (${combined.length})</button>
        <button type="button" class="books-cat-pill ${filter === 'paragraph' ? 'active' : ''}" data-bact="notes-filter" data-val="paragraph">批注笔记</button>
        <button type="button" class="books-cat-pill ${filter === 'highlight' ? 'active' : ''}" data-bact="notes-filter" data-val="highlight">纯高亮</button>
        <button type="button" class="books-cat-pill ${filter === 'summary' ? 'active' : ''}" data-bact="notes-filter" data-val="summary">全书读后感</button>
      </div>
      <div class="book-notes-groups">${groupHtml}</div>
    `;
  }

  function renderLibraryHtml() {
    const localState = loadBooksLocalState();
    const notesTotal =
      (localState.notes || []).length +
      Object.keys(localState.highlights || {}).length +
      getBookTextHighlightGroups('').length;
    const mainTab = ui.mainTab || 'shelf';

    let tabBodyHtml = '';
    if (mainTab === 'discover') {
      tabBodyHtml = renderDiscoverTabHtml(localState);
    } else if (mainTab === 'notes') {
      tabBodyHtml = renderBookNotesTabHtml(localState);
    } else {
      tabBodyHtml = renderMyShelfTabHtml(localState);
    }

    return `
      <div class="books-page">
        <header class="books-header">
          <div>
            <h1 class="page-title">属灵书籍</h1>
          </div>
          <div class="books-header-actions">
            <input type="file" id="localBookFileInput" accept=".epub,.txt,.md,application/epub+zip,text/plain" hidden>
            <button type="button" class="btn btn-soft btn-sm" data-bact="trigger-import">+ 导入</button>
            <button type="button" class="btn btn-outline btn-sm" data-bact="open-sources">书源</button>
          </div>
        </header>

        <div class="sub-tabs books-main-tabs" role="tablist">
          <button type="button" class="sub-tab-btn ${mainTab === 'shelf' ? 'active' : ''}" data-bact="switch-main-tab" data-tab="shelf">我的书架</button>
          <button type="button" class="sub-tab-btn ${mainTab === 'discover' ? 'active' : ''}" data-bact="switch-main-tab" data-tab="discover">发现书库</button>
          <button type="button" class="sub-tab-btn ${mainTab === 'notes' ? 'active' : ''}" data-bact="switch-main-tab" data-tab="notes">读书笔记${notesTotal ? ` (${notesTotal})` : ''}</button>
        </div>

        ${tabBodyHtml}
      </div>
    `;
  }

  function renderBookReaderHtml() {
    const prefs = ctx.getV2().readerPrefs || {};
    const fontSizePx = Number(prefs.fontSize) || 18;
    const lineHeightVal = Number.isFinite(Number(prefs.lineHeight)) ? Number(prefs.lineHeight) : 1.8;
    const letterSpacingPx = Number.isFinite(Number(prefs.letterSpacing)) ? Number(prefs.letterSpacing) : 0;
    const curFont = prefs.fontFamily === 'sans' ? 'sans' : prefs.fontFamily === 'wenkai' ? 'wenkai' : 'serif';
    const fontCls = curFont === 'wenkai' ? 'font-wenkai' : curFont === 'sans' ? 'font-sans' : 'font-serif';
    const fontFamilyCss = getBookFontStack(curFont);

    const title = ui.activeBookData?.title || ui.activeBookMeta?.t || '属灵书籍';
    const chapters = ui.activeBookData?.chapters || [];
    const totalCh = chapters.length;
    const activeCh = chapters[ui.activeChapterIdx];
    const bookId = ui.activeBookData?.id || ui.activeBookMeta?.id || '';
    const isBookmarked = bookId ? getBookBookmarks(bookId).some((b) => Number(b.chIdx) === Number(ui.activeChapterIdx)) : false;

    let bodyHtml = '';
    if (ui.loadingBook) {
      bodyHtml = `
        <div class="book-reader-loading">
          <div class="book-spinner"></div>
          <p id="bookLoadingStatusText">${escHtml(ui.loadingStatus || '正在打开书本…')}</p>
          <button type="button" class="btn btn-soft btn-sm" style="margin-top:16px;" data-bact="exit-reader">返回书架</button>
        </div>
      `;
    } else if (ui.loadError) {
      bodyHtml = `
        <div class="book-reader-error card">
          <h3>暂时无法加载本书</h3>
          <p class="muted">${escHtml(ui.loadError)}</p>
          <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;margin-top:14px;">
            <button type="button" class="btn btn-primary btn-sm" data-bact="retry-book">重新加载</button>
            <button type="button" class="btn btn-outline btn-sm" data-bact="open-sources">检查线路</button>
            <button type="button" class="btn btn-soft btn-sm" data-bact="exit-reader">返回书架</button>
          </div>
        </div>
      `;
    } else if (totalCh > 0) {
      if (ui.pageMode === 'horizontal') {
        const ch = activeCh || chapters[0];
        bodyHtml = `
          <div class="book-pager-viewport" id="bookPagerViewport">
            <div class="book-pager-stage" id="bookPagerStage">
              <article class="book-article book-pager-track ${fontCls}" id="bookPagerTrack" style="font-family:${escHtml(fontFamilyCss)};font-size:${fontSizePx}px;line-height:${lineHeightVal};letter-spacing:${letterSpacingPx}px;">
                ${renderSingleChapterSectionHtml(ch, ui.activeChapterIdx, bookId)}
                <span class="book-pager-sentinel" aria-hidden="true"></span>
              </article>
            </div>
          </div>
        `;
      } else {
        const start = Math.max(0, Math.min(totalCh - 1, ui.loadedStartIdx));
        const end = Math.max(start, Math.min(totalCh - 1, ui.loadedEndIdx));
        let sectionsHtml = '';
        for (let i = start; i <= end; i++) {
          sectionsHtml += renderSingleChapterSectionHtml(chapters[i], i, bookId);
        }
        bodyHtml = `
          <div class="book-reader-main" id="bookVerticalMain">
            <article class="book-article book-flow-stream ${fontCls}" id="bookFlowStream" style="font-family:${escHtml(fontFamilyCss)};font-size:${fontSizePx}px;line-height:${lineHeightVal};letter-spacing:${letterSpacingPx}px;">
              ${sectionsHtml}
            </article>
            <div class="book-flow-end" id="bookFlowEndMark" style="display:${end >= totalCh - 1 ? 'block' : 'none'};">— 全书完 —</div>
          </div>
        `;
      }
    }

    const progressFooterHtml =
      totalCh > 0 && !ui.loadingBook && !ui.loadError
        ? `
          <footer class="book-progress-footer" id="bookProgressFooter" aria-label="阅读状态栏">
            <span class="book-status-time" id="bookStatusTime">${formatNowHHmm()}</span>
            <span class="book-ch-pie-ring" id="bookChPieRing" style="--chapter-progress: 0%;" aria-hidden="true"><span class="book-ch-pie-fill"></span></span>
            <span class="book-progress-book-txt" id="bookTotalPctText">0%</span>
          </footer>
        `
        : '';

    return `
      <div class="book-reader-shell ${ui.pageMode === 'horizontal' ? 'mode-horizontal' : 'mode-vertical'} ${ui.controlsOpen ? 'controls-open' : ''} ${ui.settingsOpen ? 'settings-open' : ''} ${ui.annotateMode ? 'annotate-mode' : ''}">
        <!-- 全屏沉浸微页眉（轻淡不打扰，点击亦可呼出控制栏） -->
        <div class="book-pin-header" data-bact="toggle-controls">
          <span class="book-pin-title">${escHtml(title)}</span>
          <span class="book-pin-ch" id="bookPinChName">${escHtml(activeCh?.t || '')}</span>
        </div>

        ${
          ui.annotateMode
            ? `<div class="book-annotate-banner">
                <span>✎ 批注模式：轻点任意段落可划线或写笔记</span>
                <button type="button" class="btn btn-primary btn-sm" data-bact="toggle-annotate-mode">完成</button>
              </div>`
            : ''
        }

        <!-- 单点屏幕平滑呼出的极简顶部导航浮层（仅保留返回书架） -->
        <header class="book-float-top" id="bookFloatTop">
          <div class="reader-float-top-row">
            <div class="book-top-left-acts">
              <button type="button" class="btn btn-sm btn-outline" data-bact="exit-reader">‹ 返回书架</button>
            </div>
          </div>
        </header>

        <!-- 正文区（上下连续卷轴 / 左右翻页容器） -->
        ${bodyHtml}

        <!-- 沉浸态极简底栏：左侧时间 + 中间顺时针进度圆环 + 右侧全书百分比 -->
        ${progressFooterHtml}

        <!-- 单点屏幕平滑呼出的底部 4 栏阅读工具栏（目录 | 搜索 | 笔记 | 设置） -->
        <nav class="reader-bottom-toolbar book-bottom-toolbar" id="bookReadingNavBar" aria-label="属灵书籍阅读工具栏">
          <button type="button" class="reader-tool-btn" data-bact="open-toc-tab" ${!totalCh ? 'disabled' : ''}>
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><circle cx="3.5" cy="6" r="1"/><circle cx="3.5" cy="12" r="1"/><circle cx="3.5" cy="18" r="1"/></svg>
            <span>目录</span>
          </button>
          <button type="button" class="reader-tool-btn" data-bact="open-book-search" ${!totalCh ? 'disabled' : ''}>
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>
            <span>搜索</span>
          </button>
          <button type="button" class="reader-tool-btn" data-bact="open-notes-tab" ${!totalCh ? 'disabled' : ''}>
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
            <span>笔记</span>
          </button>
          <button type="button" class="reader-tool-btn ${ui.settingsOpen ? 'is-active' : ''}" id="bookNavSettingsBtn" data-bact="toggle-settings" aria-pressed="${ui.settingsOpen ? 'true' : 'false'}">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 .99-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51.99H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
            <span>设置</span>
          </button>
        </nav>

        <!-- 点击「设置」平滑弹出的排版设置浮层 -->
        <section class="book-float-bottom" id="bookFloatBottom" aria-label="阅读排版设置">
          ${ui.settingsOpen ? renderFloatBottomInnerHtml() : ''}
        </section>

        <!-- 选词/选句正上方紧凑悬浮操作条 -->
        <div id="bookTextSelBarMount"></div>

        <!-- 点击正文已有高亮词句的管理卡片 -->
        <div id="bookHlManageMount">${ui.activeHlGroupId ? renderHlManageSheetHtml() : ''}</div>

        <!-- 段落划线与笔记操作浮层 -->
        <div id="bookParaSheetMount">${ui.selectedPara ? renderParaActionSheetHtml() : ''}</div>

        <!-- 侧滑抽屉（目录 / 笔记） -->
        <div id="bookTocMount">${ui.tocOpen ? renderTocDrawerHtml() : ''}</div>

        <!-- 独立全屏书内搜索页（本章搜索 + 全书搜索） -->
        <div id="bookInSearchMount">${ui.inBookSearchOpen ? renderInBookSearchOverlayHtml() : ''}</div>
      </div>
    `;
  }

  function render() {
    if (!mountedStage) return;
    disconnectBooksListObserver();
    if (ui.viewMode === 'reader') {
      clearSearchTimers();
      setImmersiveBodyClass(true);
      mountedStage.innerHTML = renderBookReaderHtml();
      bindReaderEvents();
    } else if (ui.viewMode === 'search') {
      setImmersiveBodyClass(false);
      mountedStage.innerHTML = renderBookSearchPageHtml();
      bindLibraryEvents();
      if (ui.searchQuery.trim()) {
        setupBooksInfiniteScroll(booksListFiltered, { searchQuery: ui.searchQuery });
      }
    } else {
      clearSearchTimers();
      setImmersiveBodyClass(false);
      mountedStage.innerHTML = renderLibraryHtml();
      bindLibraryEvents();
      if (ui.mainTab === 'discover') {
        setupBooksInfiniteScroll(booksListFiltered);
      }
    }
  }

  function bindLibraryEvents() {
    const searchInp = mountedStage.querySelector('#booksSearchInput');
    if (searchInp) {
      isComposingSearch = false;
      const scheduleFilterAndAutoSave = () => {
        const rawVal = searchInp.value;
        ui.searchQuery = rawVal;
        ui.visibleLimit = PAGE_SIZE;
        clearTimeout(searchFilterTimer);
        searchFilterTimer = setTimeout(() => {
          if (ui.viewMode !== 'search') return;
          updateSearchPageBodyInPlace();
        }, 90);
        clearTimeout(searchAutoSaveTimer);
        const kw = rawVal.trim();
        if (kw && !isComposingSearch) {
          searchAutoSaveTimer = setTimeout(() => {
            if (!isComposingSearch && ui.viewMode === 'search' && ui.searchQuery.trim() === kw) {
              addBookSearchHistory(kw);
            }
          }, 700);
        }
      };
      searchInp.addEventListener('compositionstart', () => {
        isComposingSearch = true;
        clearTimeout(searchAutoSaveTimer);
      });
      searchInp.addEventListener('compositionend', () => {
        isComposingSearch = false;
        scheduleFilterAndAutoSave();
      });
      searchInp.addEventListener('input', () => {
        const clearBtn = mountedStage?.querySelector('#booksSearchClearBtn');
        if (clearBtn) clearBtn.classList.toggle('is-hidden', !searchInp.value);
        if (isComposingSearch) return;
        scheduleFilterAndAutoSave();
      });
      searchInp.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          if (isComposingSearch) return;
          clearTimeout(searchAutoSaveTimer);
          const kw = searchInp.value.trim();
          if (kw) {
            addBookSearchHistory(kw);
            ui.searchQuery = kw;
            ui.visibleLimit = PAGE_SIZE;
            updateSearchPageBodyInPlace();
          }
        }
      });
    }

    const notesSearchInp = mountedStage.querySelector('#bookNotesSearchInput');
    if (notesSearchInp) {
      let debounce = null;
      notesSearchInp.addEventListener('input', () => {
        clearTimeout(debounce);
        debounce = setTimeout(() => {
          ui.notesSearchQuery = notesSearchInp.value;
          const pos = notesSearchInp.selectionStart || ui.notesSearchQuery.length;
          render();
          const newInp = mountedStage.querySelector('#bookNotesSearchInput');
          if (newInp) {
            newInp.focus();
            try { newInp.setSelectionRange(pos, pos); } catch {}
          }
        }, 120);
      });
    }

    const fileInp = mountedStage.querySelector('#localBookFileInput');
    if (fileInp) {
      fileInp.addEventListener('change', async () => {
        const f = fileInp.files?.[0];
        if (!f) return;
        try {
          ctx.showToast('正在解析本地电子书…');
          const meta = await importLocalBookFile(f);
          ui.cachedIds.add(meta.id);
          upsertShelfBook(meta, 'reading');
          ctx.showToast(`已导入《${meta.t}》`);
          await openBookById(meta.id, 0);
        } catch (err) {
          ctx.showToast(err?.message || '导入失败');
        } finally {
          fileInp.value = '';
        }
      });
    }

    mountedStage.querySelector('.books-page')?.addEventListener('click', async (ev) => {
      const actEl = ev.target.closest('[data-bact]');
      if (!actEl) return;
      const act = actEl.dataset.bact;

      if (act === 'switch-main-tab') {
        ui.mainTab = actEl.dataset.tab || 'shelf';
        ui.shelfManageMode = false;
        render();
        return;
      }
      if (act === 'shelf-filter') {
        ui.shelfFilter = actEl.dataset.val || 'all';
        render();
        return;
      }
      if (act === 'toggle-shelf-layout') {
        ui.shelfLayout = ui.shelfLayout === 'list' ? 'grid' : 'list';
        saveBookReaderPrefs({ pageMode: ui.pageMode, volumeKeyPaging: ui.volumeKeyPaging, shelfLayout: ui.shelfLayout });
        render();
        return;
      }
      if (act === 'toggle-shelf-manage') {
        ui.shelfManageMode = !ui.shelfManageMode;
        render();
        return;
      }
      if (act === 'toggle-pin') {
        ev.stopPropagation();
        const pinned = toggleShelfPin(actEl.dataset.bookId);
        render();
        ctx.showToast(pinned ? '已置顶到书架首位' : '已取消置顶');
        return;
      }
      if (act === 'cycle-status') {
        ev.stopPropagation();
        const id = actEl.dataset.bookId;
        const st = loadBooksLocalState();
        const cur = st.shelf?.[id]?.status || 'reading';
        const next = cur === 'done' ? 'reading' : 'done';
        setShelfStatus(id, next);
        render();
        ctx.showToast(next === 'done' ? '已标记为「已读完」' : '已标记为「在读」');
        return;
      }
      if (act === 'remove-shelf') {
        ev.stopPropagation();
        const id = actEl.dataset.bookId;
        const meta = findBookMeta(id);
        if (meta?.isLocal) {
          if (confirm('确定删除这本本地导入的书籍吗？')) {
            deleteLocalImportedBook(id);
            ui.cachedIds.delete(id);
            render();
            ctx.showToast('已删除本地书籍');
          }
        } else {
          removeFromShelf(id);
          removeFromRecentBooks(id);
          render();
          ctx.showToast('已从我的书架移出');
        }
        return;
      }
      if (act === 'toggle-shelf-add') {
        ev.stopPropagation();
        const id = actEl.dataset.bookId;
        if (isBookOnShelf(id)) {
          removeFromShelf(id);
          ctx.showToast('已从我的书架移出');
        } else {
          const meta = findBookMeta(id) || { id, t: '属灵书籍' };
          upsertShelfBook(meta, 'reading');
          ctx.showToast(`已将《${meta.t}》加入我的书架`);
        }
        render();
        return;
      }
      if (act === 'open-sources') {
        openSourcesModal();
        return;
      }
      if (act === 'notes-filter') {
        ui.notesFilter = actEl.dataset.val || 'all';
        render();
        return;
      }
      if (act === 'export-book-notes-md') {
        exportAllBookNotesMarkdown();
        return;
      }
      if (act === 'edit-global-note') {
        ev.stopPropagation();
        const noteId = actEl.dataset.noteId;
        const bookId = actEl.dataset.bookId;
        const n = getBookNotes(bookId).find((x) => x.id === noteId);
        if (n) {
          openBookNoteModal({
            noteId: n.id,
            bookId: n.bookId,
            bookTitle: n.bookTitle,
            bookAuthor: n.bookAuthor,
            chIdx: n.chIdx,
            chTitle: n.chTitle,
            pIdx: n.pIdx,
            quote: n.quote,
            type: n.type,
            onSaved: () => render()
          });
        }
        return;
      }
      if (act === 'del-global-note') {
        ev.stopPropagation();
        if (confirm('确定删除这条读书笔记吗？')) {
          deleteBookNote(actEl.dataset.noteId);
          render();
          ctx.showToast('已删除读书笔记');
        }
        return;
      }
      if (act === 'del-global-hl') {
        ev.stopPropagation();
        removeBookHighlight(actEl.dataset.bookId, Number(actEl.dataset.chIdx), Number(actEl.dataset.pIdx));
        render();
        ctx.showToast('已清除该处划线');
        return;
      }
      if (act === 'edit-global-text-hl') {
        ev.stopPropagation();
        const gid = actEl.dataset.hlGroup;
        if (gid) {
          openTextHlNoteModal({ groupId: gid, onSaved: () => render() });
        }
        return;
      }
      if (act === 'del-global-text-hl') {
        ev.stopPropagation();
        const gid = actEl.dataset.hlGroup;
        if (gid && confirm('确定删除这条高亮/笔记吗？')) {
          deleteBookTextHighlightGroup(gid);
          render();
          ctx.showToast('已删除高亮与笔记');
        }
        return;
      }
      if (act === 'open-book-hl-group') {
        const bId = actEl.dataset.bookId;
        const cIdx = Number(actEl.dataset.chIdx) || 0;
        const pIdx = Number(actEl.dataset.pIdx);
        const gid = actEl.dataset.hlGroup || '';
        openBookById(bId, cIdx, 0, Number.isInteger(pIdx) ? pIdx : null, gid);
        return;
      }
      if (act === 'open-book-para') {
        const bId = actEl.dataset.bookId;
        const cIdx = Number(actEl.dataset.chIdx) || 0;
        const pIdx = Number(actEl.dataset.pIdx);
        openBookById(bId, cIdx, 0, Number.isInteger(pIdx) ? pIdx : null);
        return;
      }
      if (act === 'remove-recent') {
        ev.stopPropagation();
        removeFromRecentBooks(actEl.dataset.bookId);
        render();
        return;
      }
      if (act === 'delete-local-book') {
        ev.stopPropagation();
        if (confirm('确定删除这本本地导入的书籍吗？')) {
          deleteLocalImportedBook(actEl.dataset.bookId);
          ui.cachedIds.delete(actEl.dataset.bookId);
          render();
          ctx.showToast('已删除本地书籍');
        }
        return;
      }
      if (act === 'uncache-book') {
        ev.stopPropagation();
        await removeCachedBook(actEl.dataset.bookId);
        ui.cachedIds.delete(actEl.dataset.bookId);
        render();
        ctx.showToast('已清理该书离线缓存');
        return;
      }
      if (act === 'open-book') {
        if (ui.shelfManageMode) return;
        if (ui.searchQuery && ui.searchQuery.trim()) {
          addBookSearchHistory(ui.searchQuery.trim());
        }
        openBookById(actEl.dataset.bookId);
        return;
      }
      if (act === 'trigger-import') {
        mountedStage.querySelector('#localBookFileInput')?.click();
        return;
      }
      if (act === 'open-search-page') {
        ui.viewMode = 'search';
        ui.searchQuery = '';
        ui.searchHistoryEditMode = false;
        ui.visibleLimit = PAGE_SIZE;
        render();
        requestAnimationFrame(() => {
          mountedStage?.querySelector('#booksSearchInput')?.focus();
        });
        return;
      }
      if (act === 'exit-search-page') {
        clearSearchTimers();
        ui.viewMode = 'library';
        ui.searchQuery = '';
        ui.searchHistoryEditMode = false;
        ui.visibleLimit = PAGE_SIZE;
        render();
        try { window.scrollTo(0, 0); } catch {}
        return;
      }
      if (act === 'clear-search') {
        clearSearchTimers();
        ui.searchQuery = '';
        ui.visibleLimit = PAGE_SIZE;
        const inp = mountedStage?.querySelector('#booksSearchInput');
        if (inp) {
          inp.value = '';
          inp.focus();
          updateSearchPageBodyInPlace();
        } else {
          render();
        }
        return;
      }
      if (act === 'toggle-search-history-edit') {
        ui.searchHistoryEditMode = !ui.searchHistoryEditMode;
        if (ui.viewMode === 'search') {
          updateSearchPageBodyInPlace();
        } else {
          render();
        }
        return;
      }
      if (act === 'exit-search-history-edit') {
        ui.searchHistoryEditMode = false;
        if (ui.viewMode === 'search') {
          updateSearchPageBodyInPlace();
        } else {
          render();
        }
        return;
      }
      if (act === 'use-search-history') {
        if (ui.searchHistoryEditMode) return;
        const kw = (actEl.dataset.kw || '').trim();
        if (kw) {
          clearSearchTimers();
          addBookSearchHistory(kw);
          ui.searchQuery = kw;
          ui.visibleLimit = PAGE_SIZE;
          const inp = mountedStage?.querySelector('#booksSearchInput');
          if (inp && ui.viewMode === 'search') {
            inp.value = kw;
            updateSearchPageBodyInPlace();
          } else {
            render();
          }
        }
        return;
      }
      if (act === 'del-search-history') {
        ev.stopPropagation();
        const kw = actEl.dataset.kw || '';
        const remaining = removeBookSearchHistoryItem(kw);
        if (!remaining.length) {
          ui.searchHistoryEditMode = false;
        }
        if (ui.viewMode === 'search') {
          updateSearchPageBodyInPlace();
        } else {
          render();
        }
        return;
      }
      if (act === 'clear-search-history') {
        clearBookSearchHistory();
        ui.searchHistoryEditMode = false;
        if (ui.viewMode === 'search') {
          updateSearchPageBodyInPlace();
        } else {
          render();
        }
        return;
      }
      if (act === 'switch-mode') {
        ui.browseMode = actEl.dataset.mode;
        ui.visibleLimit = PAGE_SIZE;
        render();
        try { window.scrollTo(0, 0); } catch {}
        return;
      }
      if (act === 'pick-topic') {
        ui.selectedTopic = actEl.dataset.val;
        ui.selectedTopicSub = '';
        ui.visibleLimit = PAGE_SIZE;
        render();
        try { window.scrollTo(0, 0); } catch {}
        return;
      }
      if (act === 'pick-topic-sub') {
        ui.selectedTopicSub = actEl.dataset.val;
        ui.visibleLimit = PAGE_SIZE;
        render();
        try { window.scrollTo(0, 0); } catch {}
        return;
      }
      if (act === 'pick-person') {
        ui.selectedPerson = actEl.dataset.val;
        ui.selectedPersonSub = '';
        ui.visibleLimit = PAGE_SIZE;
        render();
        try { window.scrollTo(0, 0); } catch {}
        return;
      }
      if (act === 'pick-person-sub') {
        ui.selectedPersonSub = actEl.dataset.val;
        ui.visibleLimit = PAGE_SIZE;
        render();
        try { window.scrollTo(0, 0); } catch {}
        return;
      }
      if (act === 'clear-remote-cache') {
        if (confirm('确定清空所有在线下载的书籍离线缓存吗？（会保留续读位置与本地导入的书）')) {
          await clearAllRemoteBookCache();
          ui.cachedIds = await listCachedBookIds();
          render();
          ctx.showToast('已清理在线书籍缓存');
        }
        return;
      }
    });
  }

  function applyBookSpacing(field, rawVal) {
    if (field === 'lineHeight') {
      const val = Math.round(Math.max(1.4, Math.min(2.4, Number(rawVal) || 1.8)) * 10) / 10;
      ctx.updateV2((v2) => ({ ...v2, readerPrefs: { ...v2.readerPrefs, lineHeight: val } }), { silent: true });
      const b = mountedStage?.querySelector('[data-bpref-val="lineHeight"]');
      if (b) b.textContent = val.toFixed(1);
      const r = mountedStage?.querySelector('[data-bpref-range="lineHeight"]');
      if (r && Number(r.value) !== val) r.value = val.toFixed(1);
      syncReaderTypographyInPlace();
    } else if (field === 'letterSpacing') {
      const val = Math.round(Math.max(0, Math.min(4, Number(rawVal) || 0)) * 10) / 10;
      ctx.updateV2((v2) => ({ ...v2, readerPrefs: { ...v2.readerPrefs, letterSpacing: val } }), { silent: true });
      const b = mountedStage?.querySelector('[data-bpref-val="letterSpacing"]');
      if (b) b.textContent = `${val.toFixed(1)}px`;
      const r = mountedStage?.querySelector('[data-bpref-range="letterSpacing"]');
      if (r && Number(r.value) !== val) r.value = val.toFixed(1);
      syncReaderTypographyInPlace();
    }
  }

  function bindPrefsRangeInputs(container) {
    if (!container) return;
    container.querySelectorAll('[data-bpref-range]').forEach((inp) => {
      inp.addEventListener('input', () => {
        applyBookSpacing(inp.dataset.bprefRange, inp.value);
      });
    });
  }

  function bindTocSearchInput(container) {
    const tocSearch = container?.querySelector('#bookTocSearchInput');
    if (!tocSearch) return;
    tocSearch.addEventListener('input', () => {
      ui.tocQuery = tocSearch.value;
      const pos = tocSearch.selectionStart || ui.tocQuery.length;
      syncTocOverlayInPlace();
      const ni = mountedStage?.querySelector('#bookTocSearchInput');
      if (ni) {
        ni.focus();
        try { ni.setSelectionRange(pos, pos); } catch {}
      }
    });
  }

  /** 绑定左右翻页模式下的手指 1:1 跟手拖拽翻页手势 */
  function bindHorizontalSwipeGesture(viewportEl) {
    if (!viewportEl) return;
    let dragging = false;
    let locked = null; // 'h' | 'v' | null
    let sx = 0;
    let sy = 0;
    let st = 0;
    let lastDx = 0;

    viewportEl.addEventListener(
      'touchstart',
      (ev) => {
        if (ev.touches.length !== 1) return;
        if (ui.controlsOpen || ui.tocOpen || ui.versePopup) return;
        const t = ev.touches[0];
        dragging = true;
        locked = null;
        sx = t.clientX;
        sy = t.clientY;
        st = Date.now();
        lastDx = 0;
      },
      { passive: true }
    );

    viewportEl.addEventListener(
      'touchmove',
      (ev) => {
        if (!dragging || ev.touches.length !== 1) return;
        const t = ev.touches[0];
        const dx = t.clientX - sx;
        const dy = t.clientY - sy;
        if (!locked) {
          if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
          locked = Math.abs(dx) >= Math.abs(dy) * 1.1 ? 'h' : 'v';
        }
        if (locked !== 'h') return;
        ev.preventDefault();
        lastDx = dx;
        // 边缘阻尼：首章首页往右拉 / 末章末页往左拉加阻尼感
        const chapters = ui.activeBookData?.chapters || [];
        const atBookStart = ui.activeChapterIdx === 0 && ui.hPageIdx === 0 && dx > 0;
        const atBookEnd = ui.activeChapterIdx >= chapters.length - 1 && ui.hPageIdx >= ui.hTotalPages - 1 && dx < 0;
        const visualDx = atBookStart || atBookEnd ? dx * 0.28 : dx;
        applyHorizontalTransform(false, visualDx);
      },
      { passive: false }
    );

    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      if (locked !== 'h') return;
      suppressNextClickUntil = Date.now() + 360;
      const dt = Math.max(1, Date.now() - st);
      const velocity = Math.abs(lastDx) / dt;
      const threshold = Math.min(64, Math.max(36, window.innerWidth * 0.16));
      if (Math.abs(lastDx) > threshold || (Math.abs(lastDx) > 20 && velocity > 0.32)) {
        if (lastDx < 0) flipPage('next');
        else flipPage('prev');
      } else {
        applyHorizontalTransform(true, 0);
      }
    };

    viewportEl.addEventListener('touchend', endDrag, { passive: true });
    viewportEl.addEventListener('touchcancel', endDrag, { passive: true });
  }

  function bindReaderEvents() {
    const shell = mountedStage.querySelector('.book-reader-shell');
    if (!shell) return;

    // 触摸或滚轮介入时立刻取消正在运行的平滑翻屏动画，杜绝抢手
    shell.addEventListener('touchstart', () => cancelSmoothScrollAnim(), { passive: true });
    shell.addEventListener('wheel', () => cancelSmoothScrollAnim(), { passive: true });

    // 左右翻页模式绑定手指拖拽
    if (ui.pageMode === 'horizontal') {
      bindHorizontalSwipeGesture(shell.querySelector('#bookPagerViewport'));
    }

    // 兼容旧版整段划线面板（仅在开启「✎ 批注模式」或点击旧整段划线/笔记角标时触发，不劫持原生划选文本）
    const openParaSheetForEl = (paraEl) => {
      if (!paraEl || !ui.activeBookData) return;
      const chIdx = Number(paraEl.dataset.chIdx);
      const pIdx = Number(paraEl.dataset.pIdx);
      if (!Number.isInteger(chIdx) || !Number.isInteger(pIdx)) return;
      const clone = paraEl.cloneNode(true);
      clone.querySelectorAll('.book-para-note-badge').forEach((b) => b.remove());
      const quote = (clone.textContent || '').trim();
      if (!quote) return;
      const chTitle = ui.activeBookData.chapters?.[chIdx]?.t || `第 ${chIdx + 1} 章`;
      ui.selectedPara = { chIdx, pIdx, quote, chTitle };
      setControlsOpen(false);
      syncParaActionSheetInPlace();
    };

    // 监听正文区原生选区结束事件（桌面 mouseup 与手机 touchend），防抖同步底部悬浮操作栏
    const scheduleSelCheck = (delay = 90) => {
      clearTimeout(selectionDebounceTimer);
      selectionDebounceTimer = setTimeout(() => evaluateActiveBookSelection(), delay);
    };
    shell.addEventListener('mouseup', () => scheduleSelCheck(40));
    shell.addEventListener('touchend', () => scheduleSelCheck(180), { passive: true });
    // Web 层彻底拦截非输入区原生系统长按复制/分享/全选弹出菜单（防止空白处误触发震动与选字）
    shell.addEventListener('contextmenu', (e) => {
      if (!e.target?.closest?.('input, textarea, [contenteditable="true"]')) {
        e.preventDefault();
      }
    });

    // 初始化一次底部双侧进度条
    requestAnimationFrame(() => updateReaderProgressFooter());

    shell.addEventListener('click', (ev) => {
      // 1. 经文引用点击优先弹窗看本地《和合本》
      const refBtn = ev.target.closest('.book-verse-ref[data-bref]');
      if (refBtn) {
        const selNow = window.getSelection ? window.getSelection().toString().trim() : '';
        if (!selNow) {
          ev.stopPropagation();
          openScriptureRefPopup(refBtn.dataset.bref);
          return;
        }
      }

      // 2. 浮层内排版按钮与操作按钮
      const themeBtn = ev.target.closest('[data-bpref-theme]');
      if (themeBtn) {
        ctx.setTheme(themeBtn.dataset.bprefTheme);
        refreshFloatControlsContent();
        return;
      }

      const fontBtn = ev.target.closest('[data-bpref-font]');
      if (fontBtn) {
        const f = fontBtn.dataset.bprefFont;
        ctx.updateV2((v2) => ({ ...v2, readerPrefs: { ...v2.readerPrefs, fontFamily: f } }), { silent: true });
        syncReaderTypographyInPlace();
        refreshFloatControlsContent();
        return;
      }

      const actEl = ev.target.closest('[data-bact]');
      if (actEl) {
        const act = actEl.dataset.bact;
        if (act === 'exit-reader') {
          exitBookReader();
        } else if (act === 'retry-book' && ui.activeBookMeta?.id) {
          openBookById(ui.activeBookMeta.id);
        } else if (act === 'open-sources') {
          openSourcesModal();
        } else if (act === 'toggle-controls') {
          setControlsOpen(!ui.controlsOpen);
        } else if (act === 'toggle-toc' || act === 'open-toc-tab') {
          const curPos = detectCurrentVisibleChapter();
          ui.activeChapterIdx = curPos.chIdx;
          ui.drawerTab = 'toc';
          ui.tocOpen = true;
          setControlsOpen(false);
          syncTocOverlayInPlace();
        } else if (act === 'open-notes-tab') {
          const curPos = detectCurrentVisibleChapter();
          ui.activeChapterIdx = curPos.chIdx;
          ui.drawerTab = 'notes';
          ui.tocOpen = true;
          setControlsOpen(false);
          syncTocOverlayInPlace();
        } else if (act === 'open-book-search') {
          const curPos = detectCurrentVisibleChapter();
          ui.activeChapterIdx = curPos.chIdx;
          ui.inBookSearchOpen = true;
          setControlsOpen(false);
          syncInBookSearchOverlayInPlace();
        } else if (act === 'run-inbook-search') {
          ev.preventDefault();
          const inp = mountedStage?.querySelector('#bookInSearchInput');
          if (inp) ui.inBookSearchQuery = inp.value;
          const kw = ui.inBookSearchQuery.trim();
          if (kw) addInBookSearchHistory(kw);
          clearTimeout(inBookSearchTimer);
          executeInBookSearch();
          if (inp) { try { inp.blur(); } catch {} }
        } else if (act === 'close-book-search') {
          ui.inBookSearchOpen = false;
          ui.inBookSearchToken++;
          syncInBookSearchOverlayInPlace();
        } else if (act === 'clear-inbook-query') {
          ui.inBookSearchQuery = '';
          ui.inBookSearchResults = [];
          ui.inBookSearchTotal = 0;
          const inp = mountedStage?.querySelector('#bookInSearchInput');
          if (inp) { inp.value = ''; inp.focus(); }
          updateInBookSearchBodyInPlace();
        } else if (act === 'set-inbook-scope') {
          ui.inBookSearchScope = actEl.dataset.scope === 'book' ? 'book' : 'chapter';
          mountedStage?.querySelectorAll('.inbook-scope-tab').forEach((b) =>
            b.classList.toggle('active', b.dataset.scope === ui.inBookSearchScope)
          );
          if (ui.inBookSearchQuery.trim()) executeInBookSearch();
          else updateInBookSearchBodyInPlace();
        } else if (act === 'pick-inbook-hist') {
          const kw = actEl.dataset.kw || '';
          ui.inBookSearchHistoryEditMode = false;
          ui.inBookSearchQuery = kw;
          const inp = mountedStage?.querySelector('#bookInSearchInput');
          if (inp) inp.value = kw;
          executeInBookSearch();
        } else if (act === 'toggle-inbook-hist-edit') {
          ui.inBookSearchHistoryEditMode = !ui.inBookSearchHistoryEditMode;
          updateInBookSearchBodyInPlace();
        } else if (act === 'exit-inbook-hist-edit') {
          ui.inBookSearchHistoryEditMode = false;
          updateInBookSearchBodyInPlace();
        } else if (act === 'del-inbook-hist-item') {
          ev.stopPropagation();
          removeInBookSearchHistoryItem(actEl.dataset.kw || '');
          if (!loadInBookSearchHistory().length) ui.inBookSearchHistoryEditMode = false;
          updateInBookSearchBodyInPlace();
        } else if (act === 'clear-inbook-hist') {
          ui.inBookSearchHistoryEditMode = false;
          clearInBookSearchHistory();
          updateInBookSearchBodyInPlace();
        } else if (act === 'jump-inbook-hit') {
          const cIdx = Number(actEl.dataset.chIdx) || 0;
          const pIdx = Number(actEl.dataset.pIdx);
          const qNow = ui.inBookSearchQuery.trim();
          if (qNow) addInBookSearchHistory(qNow);
          ui.inBookSearchHistoryEditMode = false;
          ui.inBookSearchOpen = false;
          syncInBookSearchOverlayInPlace();
          jumpToChapter(cIdx, 0, Number.isInteger(pIdx) ? pIdx : null, '', qNow);
        } else if (act === 'toggle-book-notes-manage') {
          ui.notesManageMode = !ui.notesManageMode;
          syncTocOverlayInPlace();
        } else if (act === 'close-toc' || (act === 'close-toc-mask' && ev.target.id === 'bookTocMask')) {
          ui.notesManageMode = false;
          ui.tocOpen = false;
          syncTocOverlayInPlace();
        } else if (act === 'jump-ch') {
          ui.notesManageMode = false;
          jumpToChapter(Number(actEl.dataset.chIdx) || 0);
        } else if (act === 'switch-drawer-tab') {
          ui.notesManageMode = false;
          ui.drawerTab = actEl.dataset.tab || 'toc';
          syncTocOverlayInPlace();
        } else if (act === 'toggle-annotate-mode') {
          ui.annotateMode = !ui.annotateMode;
          setControlsOpen(false);
          render();
          if (ui.pageMode === 'horizontal') {
            requestAnimationFrame(() => layoutHorizontalPages(ui.hTotalPages > 1 ? ui.hPageIdx / (ui.hTotalPages - 1) : 0));
          }
          if (ui.annotateMode) ctx.showToast('已进入批注模式，轻点任意段落可划线或写笔记');
        } else if (act === 'toggle-settings') {
          setSettingsOpen(!ui.settingsOpen);
        } else if (act === 'close-settings') {
          setSettingsOpen(false);

        } else if (act === 'open-summary-modal') {
          if (ui.activeBookData) {
            openBookNoteModal({
              bookId: ui.activeBookData.id,
              bookTitle: ui.activeBookData.title || ui.activeBookMeta?.t || '',
              bookAuthor: ui.activeBookData.author || ui.activeBookMeta?.a || '',
              type: 'summary',
              onSaved: () => {
                if (ui.tocOpen) syncTocOverlayInPlace();
              }
            });
          }
        } else if (act === 'sel-hl-color') {
          ev.stopPropagation();
          const ps = ui.pendingSelection;
          if (ps && ps.segments?.length && ui.activeBookData) {
            const res = addBookTextHighlight({
              bookId: ui.activeBookData.id,
              bookTitle: ui.activeBookData.title || ui.activeBookMeta?.t || '',
              bookAuthor: ui.activeBookData.author || ui.activeBookMeta?.a || '',
              chIdx: ps.chIdx,
              chTitle: ps.chTitle,
              segments: ps.segments,
              fullQuote: ps.fullQuote,
              color: actEl.dataset.color || 'gold',
              note: ''
            });
            if (res?.records) refreshTextHlGroupDom(res.records);
            clearTextSelectionUi(true);
            suppressNextClickUntil = Date.now() + 260;
            ctx.showToast('已添加高亮');
          }
        } else if (act === 'sel-write-note') {
          ev.stopPropagation();
          const ps = ui.pendingSelection;
          if (ps && ps.segments?.length) {
            const snapshot = { ...ps, segments: ps.segments.map((s) => ({ ...s })) };
            clearTextSelectionUi(true);
            openTextHlNoteModal({
              pendingSelection: snapshot,
              onSaved: () => {
                if (ui.tocOpen) syncTocOverlayInPlace();
              }
            });
          }
        } else if (act === 'sel-copy') {
          ev.stopPropagation();
          const quote = ui.pendingSelection?.fullQuote || '';
          if (quote) {
            copyPlainText(quote).then((ok) => ctx.showToast(ok ? '已复制选中文本' : '复制失败'));
          }
          clearTextSelectionUi(true);
        } else if (act === 'sel-dismiss') {
          ev.stopPropagation();
          clearTextSelectionUi(true);
        } else if (act === 'close-hl-manage' || (act === 'close-hl-manage-mask' && ev.target.id === 'bookHlManageMask')) {
          ui.activeHlGroupId = '';
          syncHlManageSheetInPlace();
        } else if (act === 'hl-manage-recolor') {
          ev.stopPropagation();
          const gid = actEl.dataset.hlGroup;
          const color = actEl.dataset.color || 'gold';
          const grp = getBookTextHighlightGroupById(gid);
          if (grp) {
            updateBookTextHighlightGroup(gid, { color });
            refreshTextHlGroupDom(grp);
            syncHlManageSheetInPlace();
            if (ui.tocOpen) syncTocOverlayInPlace();
            ctx.showToast('已切换高亮颜色');
          }
        } else if (act === 'hl-manage-edit-note') {
          ev.stopPropagation();
          const gid = actEl.dataset.hlGroup;
          ui.activeHlGroupId = '';
          syncHlManageSheetInPlace();
          openTextHlNoteModal({
            groupId: gid,
            onSaved: () => {
              if (ui.tocOpen) syncTocOverlayInPlace();
            }
          });
        } else if (act === 'hl-manage-copy') {
          ev.stopPropagation();
          const grp = getBookTextHighlightGroupById(actEl.dataset.hlGroup);
          if (grp?.quoteText) {
            copyPlainText(grp.quoteText).then((ok) => ctx.showToast(ok ? '已复制高亮原文' : '复制失败'));
          }
          ui.activeHlGroupId = '';
          syncHlManageSheetInPlace();
        } else if (act === 'hl-manage-delete') {
          ev.stopPropagation();
          const gid = actEl.dataset.hlGroup;
          const grp = getBookTextHighlightGroupById(gid);
          if (grp) {
            const segs = grp.segments || [];
            deleteBookTextHighlightGroup(gid);
            refreshTextHlGroupDom(segs);
            ui.activeHlGroupId = '';
            syncHlManageSheetInPlace();
            if (ui.tocOpen) syncTocOverlayInPlace();
            ctx.showToast('已删除高亮与笔记');
          }
        } else if (act === 'jump-hl-group') {
          const chIdx = Number(actEl.dataset.chIdx) || 0;
          const pIdx = Number(actEl.dataset.pIdx);
          const gid = actEl.dataset.hlGroup || '';
          jumpToChapter(chIdx, 0, Number.isInteger(pIdx) ? pIdx : null, gid);
        } else if (act === 'edit-text-hl-note') {
          ev.stopPropagation();
          const gid = actEl.dataset.hlGroup;
          if (gid) {
            openTextHlNoteModal({ groupId: gid, onSaved: () => syncTocOverlayInPlace() });
          }
        } else if (act === 'del-text-hl-group') {
          ev.stopPropagation();
          const gid = actEl.dataset.hlGroup;
          const grp = getBookTextHighlightGroupById(gid);
          if (grp) {
            deleteBookTextHighlightGroup(gid);
            refreshTextHlGroupDom(grp);
            syncTocOverlayInPlace();
            ctx.showToast('已删除高亮与笔记');
          }
        } else if (act === 'jump-para') {
          const chIdx = Number(actEl.dataset.chIdx) || 0;
          const pIdx = Number(actEl.dataset.pIdx);
          jumpToChapter(chIdx, 0, Number.isInteger(pIdx) ? pIdx : null);
        } else if (act === 'edit-book-note') {
          ev.stopPropagation();
          const n = getBookNotes(ui.activeBookData?.id).find((x) => x.id === actEl.dataset.noteId);
          if (n) {
            openBookNoteModal({
              noteId: n.id,
              bookId: n.bookId,
              bookTitle: n.bookTitle,
              bookAuthor: n.bookAuthor,
              chIdx: n.chIdx,
              chTitle: n.chTitle,
              pIdx: n.pIdx,
              quote: n.quote,
              type: n.type,
              onSaved: () => syncTocOverlayInPlace()
            });
          }
        } else if (act === 'del-book-note') {
          ev.stopPropagation();
          const n = getBookNotes(ui.activeBookData?.id).find((x) => x.id === actEl.dataset.noteId);
          deleteBookNote(actEl.dataset.noteId);
          if (n && n.type !== 'summary') refreshParagraphDomStyle(n.chIdx, n.pIdx);
          syncTocOverlayInPlace();
          ctx.showToast('已删除读书笔记');
        } else if (act === 'del-book-hl') {
          ev.stopPropagation();
          const cIdx = Number(actEl.dataset.chIdx);
          const pIdx = Number(actEl.dataset.pIdx);
          removeBookHighlight(actEl.dataset.bookId, cIdx, pIdx);
          refreshParagraphDomStyle(cIdx, pIdx);
          syncTocOverlayInPlace();
          ctx.showToast('已清除划线');
        } else if (act === 'open-para-note') {
          ev.stopPropagation();
          const paraEl = actEl.closest('.book-para');
          if (paraEl) openParaSheetForEl(paraEl);
        } else if (act === 'close-para-sheet' || (act === 'close-para-sheet-mask' && ev.target.id === 'bookParaSheetMask')) {
          ui.selectedPara = null;
          syncParaActionSheetInPlace();
        } else if (act === 'apply-para-hl') {
          const sp = ui.selectedPara;
          if (sp && ui.activeBookData) {
            setBookHighlight({
              bookId: ui.activeBookData.id,
              bookTitle: ui.activeBookData.title || ui.activeBookMeta?.t || '',
              bookAuthor: ui.activeBookData.author || ui.activeBookMeta?.a || '',
              chIdx: sp.chIdx,
              chTitle: sp.chTitle,
              pIdx: sp.pIdx,
              color: actEl.dataset.color || 'gold',
              quote: sp.quote
            });
            refreshParagraphDomStyle(sp.chIdx, sp.pIdx);
            syncParaActionSheetInPlace();
            ctx.showToast('已添加划线');
          }
        } else if (act === 'clear-para-hl') {
          const sp = ui.selectedPara;
          if (sp && ui.activeBookData) {
            removeBookHighlight(ui.activeBookData.id, sp.chIdx, sp.pIdx);
            refreshParagraphDomStyle(sp.chIdx, sp.pIdx);
            syncParaActionSheetInPlace();
            ctx.showToast('已清除划线');
          }
        } else if (act === 'edit-selected-para-note') {
          const sp = ui.selectedPara;
          if (sp && ui.activeBookData) {
            ui.selectedPara = null;
            syncParaActionSheetInPlace();
            openBookNoteModal({
              bookId: ui.activeBookData.id,
              bookTitle: ui.activeBookData.title || ui.activeBookMeta?.t || '',
              bookAuthor: ui.activeBookData.author || ui.activeBookMeta?.a || '',
              chIdx: sp.chIdx,
              chTitle: sp.chTitle,
              pIdx: sp.pIdx,
              quote: sp.quote,
              type: 'paragraph',
              onSaved: () => {
                if (ui.tocOpen) syncTocOverlayInPlace();
              }
            });
          }
        } else if (act === 'copy-selected-para') {
          const sp = ui.selectedPara;
          if (sp?.quote) {
            const copyText = `${sp.quote}\n——《${ui.activeBookData?.title || ''}》`;
            if (navigator.clipboard && navigator.clipboard.writeText) {
              navigator.clipboard.writeText(copyText).then(() => ctx.showToast('已复制段落')).catch(() => ctx.showToast('复制失败'));
            } else {
              ctx.showToast('已复制段落');
            }
          }
          ui.selectedPara = null;
          syncParaActionSheetInPlace();
        } else if (act === 'set-pagemode') {
          switchPageMode(actEl.dataset.val);
        } else if (act === 'set-volkey') {
          ui.volumeKeyPaging = actEl.dataset.val === '1';
          saveBookReaderPrefs({ pageMode: ui.pageMode, volumeKeyPaging: ui.volumeKeyPaging, shelfLayout: ui.shelfLayout });
          syncNativeVolumeKeyPaging();
          refreshFloatControlsContent();
          ctx.showToast(ui.volumeKeyPaging ? '已开启音量键翻页' : '已关闭音量键翻页');
        } else if (act === 'set-fontsize') {
          const sz = Math.max(14, Math.min(28, Number(actEl.dataset.val) || 18));
          ctx.updateV2((v2) => ({ ...v2, readerPrefs: { ...v2.readerPrefs, fontSize: sz } }), { silent: true });
          syncReaderTypographyInPlace();
          refreshFloatControlsContent();
        } else if (act === 'step-lineheight') {
          const cur = Number.isFinite(Number(ctx.getV2().readerPrefs?.lineHeight)) ? Number(ctx.getV2().readerPrefs.lineHeight) : 1.8;
          applyBookSpacing('lineHeight', cur + (Number(actEl.dataset.delta) || 0));
        } else if (act === 'step-letterspacing') {
          const cur = Number.isFinite(Number(ctx.getV2().readerPrefs?.letterSpacing)) ? Number(ctx.getV2().readerPrefs.letterSpacing) : 0;
          applyBookSpacing('letterSpacing', cur + (Number(actEl.dataset.delta) || 0));
        }
        return;
      }

      // 若点在顶部/底部浮层面板、选区操作条、高亮管理卡片或目录抽屉内部，不触发正文三区翻页
      if (ev.target.closest('#bookFloatTop, #bookFloatBottom, #bookTocMount, #bookParaSheetMount, #bookTextSelBarMount, #bookHlManageMount, .book-annotate-banner, .book-reader-error, .book-reader-loading')) {
        return;
      }

      // 若刚刚拖过左右翻页手势，抑制误点击
      if (Date.now() < suppressNextClickUntil) return;

      // 若用户当前有非空文本选区，绝不触发翻页或旧面板
      const sel = window.getSelection ? window.getSelection().toString().trim() : '';
      if (sel.length > 0) return;

      const vh = window.innerHeight || 800;
      const vw = window.innerWidth || 390;
      const cy = ev.clientY;
      const cx = ev.clientX;

      // v6.8.4：明确划分边缘翻页热区（最上/最下/最左/最右边缘）与正文阅读区
      const edgeX = Math.max(34, Math.round(vw * 0.14));
      const edgeY = Math.max(54, Math.round(vh * 0.12));
      const canFlipNow = !ui.controlsOpen && Boolean(ui.activeBookData && !ui.loadingBook && !ui.loadError);
      const inEdgeFlipZone =
        canFlipNow &&
        (cx < edgeX || cx > vw - edgeX || cy < edgeY || cy > vh - edgeY);

      if (inEdgeFlipZone) {
        if (cx < edgeX || cy < edgeY) {
          flipPage('prev');
        } else {
          flipPage('next');
        }
        return;
      }

      // v6.8.4：点击已高亮字句（<mark>）规则：
      // 1) 落在翻页热区（含左右/上下翻页区）正常翻页，不被高亮拦截；
      // 2) 落在正文中间非翻页区不做任何响应（不弹高亮/笔记卡片，也不呼出工具栏；查看与管理统一走底部「笔记」面板）。
      const hlMark = ev.target.closest('mark.hl-range[data-hl-group], mark[data-hl-group], mark.hl-range');
      if (hlMark) {
        if (canFlipNow) {
          if (ui.pageMode === 'horizontal') {
            const inCenterX = cx >= vw * 0.28 && cx <= vw * 0.72;
            const inCenterY = cy >= vh * 0.26 && cy <= vh * 0.74;
            if (!(inCenterX && inCenterY)) {
              if (cx < vw * 0.28 || (inCenterX && cy < vh * 0.26)) {
                flipPage('prev');
              } else {
                flipPage('next');
              }
              return;
            }
          } else {
            if (cy < vh * 0.30) {
              flipPage('prev');
              return;
            } else if (cy > vh * 0.70) {
              flipPage('next');
              return;
            }
          }
        }
        ev.stopPropagation();
        return;
      }

      // 仅在显式批注模式下呼出整段划线/笔记操作条（普通阅读模式点击旧版划线段落不弹窗）
      const clickedPara = ev.target.closest('.book-para');
      if (clickedPara && ui.annotateMode) {
        ev.stopPropagation();
        setControlsOpen(false);
        openParaSheetForEl(clickedPara);
        return;
      }

      // 3. 正文区域三区智能触控：若控制面板开着，点正文任意位置先优雅收起控制面板
      if (ui.controlsOpen) {
        setControlsOpen(false);
        return;
      }

      if (!ui.activeBookData || ui.loadingBook || ui.loadError) return;

      if (ui.pageMode === 'horizontal') {
        // 左右翻页模式：中间核心区呼出排版，左侧或上方翻上一页，右侧或下方翻下一页
        const inCenterX = cx >= vw * 0.28 && cx <= vw * 0.72;
        const inCenterY = cy >= vh * 0.26 && cy <= vh * 0.74;
        if (inCenterX && inCenterY) {
          setControlsOpen(true);
        } else if (cx < vw * 0.28 || (inCenterX && cy < vh * 0.26)) {
          flipPage('prev');
        } else {
          flipPage('next');
        }
      } else {
        // 上下连续模式：点屏幕上方 30% 上翻一屏、下方 30% 下翻一屏、中间 40% 呼出排版调整工具
        if (cy < vh * 0.30) {
          flipPage('prev');
        } else if (cy > vh * 0.70) {
          flipPage('next');
        } else {
          setControlsOpen(true);
        }
      }
    });

    bindPrefsRangeInputs(shell.querySelector('#bookFloatBottom'));
    bindTocSearchInput(shell.querySelector('#bookTocMount'));
  }

  // 监听全局防抖 selectionchange（全面覆盖手机端拖动双游标调整选区与桌面端拖选）
  document.addEventListener('selectionchange', () => {
    if (ui.viewMode !== 'reader' || !ui.activeBookData || ui.loadingBook || ui.loadError) return;
    clearTimeout(selectionDebounceTimer);
    selectionDebounceTimer = setTimeout(() => {
      evaluateActiveBookSelection();
    }, 140);
  });

  // 注册 Android 音量键翻页全局回调
  window.__onBookVolumePage = (dir) => {
    if (ui.viewMode !== 'reader' || !ui.volumeKeyPaging) return;
    flipPage(dir === 'prev' ? 'prev' : 'next');
  };

  // 桌面键盘快捷键支持（PageUp/PageDown/方向键/空格），方便电脑阅读与测试
  window.addEventListener('keydown', (ev) => {
    if (ui.viewMode !== 'reader' || !ui.activeBookData || ui.tocOpen || ui.versePopup) return;
    const tag = (ev.target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea') return;
    if (ev.key === 'PageDown' || ev.key === ' ' || (ui.pageMode === 'horizontal' && ev.key === 'ArrowRight')) {
      ev.preventDefault();
      flipPage('next');
    } else if (ev.key === 'PageUp' || (ui.pageMode === 'horizontal' && ev.key === 'ArrowLeft')) {
      ev.preventDefault();
      flipPage('prev');
    }
  });

  // 窗口/屏幕旋转尺寸变化时自动无损重算左右分页
  window.addEventListener('resize', () => {
    if (ui.viewMode !== 'reader' || ui.pageMode !== 'horizontal' || !ui.activeBookData) return;
    const keepRatio = ui.hTotalPages > 1 ? ui.hPageIdx / (ui.hTotalPages - 1) : 0;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => layoutHorizontalPages(keepRatio), 120);
  });

  // 上下连续滚动监听：下拉无缝追加后续章节、上拉无缝衔接前面章节、自动收起浮层并保存续读进度（绝不入圣经打卡）
  window.addEventListener(
    'scroll',
    () => {
      if (ui.viewMode !== 'reader' || ui.pageMode !== 'vertical' || !ui.activeBookData) return;

      if (!scrollRafPending) {
        scrollRafPending = true;
        requestAnimationFrame(() => {
          scrollRafPending = false;
          if (ui.viewMode !== 'reader' || ui.pageMode !== 'vertical' || !ui.activeBookData) return;
          appendMoreChaptersIfNeeded();
          prependPrevChapterIfNeeded(false);
          updateReaderProgressFooter();
        });
      }

      clearTimeout(scrollSaveTimer);
      scrollSaveTimer = setTimeout(() => {
        if (ui.viewMode !== 'reader' || ui.pageMode !== 'vertical' || !ui.activeBookData) return;
        persistCurrentReadingPosition();
      }, 360);
    },
    { passive: true }
  );

  return {
    async mount(stage) {
      mountedStage = stage;
      render();
      if (!ui.catalog) {
        await ensureCatalogLoaded(false);
        if (mountedStage === stage) render();
      } else {
        ui.cachedIds = await listCachedBookIds();
        if (mountedStage === stage) render();
      }
      // 后台静默检查云端书库有没有新上传的书籍，无需更新 App 即可自动出现新书
      syncRemoteBooksCatalogInBackground((latestCat, diffCount) => {
        ui.catalog = latestCat;
        if (mountedStage === stage && ui.viewMode === 'library') {
          render();
        }
        if (diffCount > 0) {
          ctx.showToast(`书库已自动同步 ${diffCount} 本新书`);
        }
      });
    },
    unmount() {
      disconnectBooksListObserver();
      clearSearchTimers();
      cancelSmoothScrollAnim();
      if (ui.versePopup) {
        ui.versePopup = null;
        document.getElementById('bookVerseSheet')?.remove();
      }
      setImmersiveBodyClass(false);
      mountedStage = null;
    },
    resetToLibrary() {
      disconnectBooksListObserver();
      clearSearchTimers();
      cancelSmoothScrollAnim();
      ui.viewMode = 'library';
      ui.searchHistoryEditMode = false;
      ui.mainTab = 'shelf';
      ui.shelfFilter = 'all';
      ui.shelfManageMode = false;
      ui.browseMode = 'topic';
      ui.selectedTopic = '全部';
      ui.selectedTopicSub = '';
      ui.selectedPerson = '全部';
      ui.selectedPersonSub = '';
      ui.searchQuery = '';
      ui.notesSearchQuery = '';
      ui.notesFilter = 'all';
      ui.visibleLimit = PAGE_SIZE;
      ui.savedListScrollY = 0;
      ui.controlsOpen = false;
      ui.tocOpen = false;
      ui.versePopup = null;
      ui.selectedPara = null;
      ui.activeHlGroupId = '';
      clearTextSelectionUi(false);
      document.getElementById('bookVerseSheet')?.remove();
      setImmersiveBodyClass(false);
      try { window.scrollTo(0, 0); } catch {}
    },
    openNotesView() {
      ui.viewMode = 'library';
      ui.mainTab = 'notes';
      ui.controlsOpen = false;
      ui.tocOpen = false;
      ui.selectedPara = null;
      ui.activeHlGroupId = '';
      clearTextSelectionUi(false);
      setImmersiveBodyClass(false);
      if (mountedStage) render();
    },
    async openBookBookmark(bookId, chIdx = 0, scrollRatio = 0) {
      if (!ui.catalog) {
        await ensureCatalogLoaded(false);
      }
      await openBookById(bookId, Number(chIdx) || 0, Number(scrollRatio) || 0);
    },
    async openBookHighlight(bookId, chIdx = 0, groupId = '', pIdx = null) {
      if (!ui.catalog) {
        await ensureCatalogLoaded(false);
      }
      await openBookById(bookId, Number(chIdx) || 0, 0, Number.isInteger(Number(pIdx)) ? Number(pIdx) : null, groupId || '');
    },
    isReading() {
      return ui.viewMode === 'reader';
    },
    handleBack() {
      if (ui.activeHlGroupId) {
        ui.activeHlGroupId = '';
        syncHlManageSheetInPlace();
        return true;
      }
      if (ui.pendingSelection) {
        clearTextSelectionUi(true);
        return true;
      }
      if (ui.selectedPara) {
        ui.selectedPara = null;
        syncParaActionSheetInPlace();
        return true;
      }
      if (ui.versePopup) {
        ui.versePopup = null;
        document.getElementById('bookVerseSheet')?.remove();
        return true;
      }
      if (ui.inBookSearchOpen) {
        ui.inBookSearchOpen = false;
        ui.inBookSearchToken++;
        syncInBookSearchOverlayInPlace();
        return true;
      }
      if (ui.tocOpen) {
        ui.tocOpen = false;
        syncTocOverlayInPlace();
        return true;
      }
      if (ui.settingsOpen) {
        setSettingsOpen(false);
        return true;
      }
      if (ui.controlsOpen) {
        setControlsOpen(false);
        return true;
      }
      if (ui.viewMode === 'reader') {
        exitBookReader();
        return true;
      }
      return false;
    }
  };
}
