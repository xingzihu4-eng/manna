/**
 * 圣经 66 卷新旧约目录元数据、文学分类与章节区间规范化计算模块。
 * 与旧版 personal.html (tongxing-reading-v1) 的 bookId 保持 100% 兼容。
 */

export const RAW_BOOKS = [
  ['GEN', '创世记', 50, '创', '摩西五经'],
  ['EXO', '出埃及记', 40, '出', '摩西五经'],
  ['LEV', '利未记', 27, '利', '摩西五经'],
  ['NUM', '民数记', 36, '民', '摩西五经'],
  ['DEU', '申命记', 34, '申', '摩西五经'],
  ['JOS', '约书亚记', 24, '书', '历史书'],
  ['JDG', '士师记', 21, '士', '历史书'],
  ['RUT', '路得记', 4, '得', '历史书'],
  ['1SA', '撒母耳记上', 31, '撒上', '历史书'],
  ['2SA', '撒母耳记下', 24, '撒下', '历史书'],
  ['1KI', '列王纪上', 22, '王上', '历史书'],
  ['2KI', '列王纪下', 25, '王下', '历史书'],
  ['1CH', '历代志上', 29, '代上', '历史书'],
  ['2CH', '历代志下', 36, '代下', '历史书'],
  ['EZR', '以斯拉记', 10, '拉', '历史书'],
  ['NEH', '尼希米记', 13, '尼', '历史书'],
  ['EST', '以斯帖记', 10, '斯', '历史书'],
  ['JOB', '约伯记', 42, '伯', '诗歌智慧书'],
  ['PSA', '诗篇', 150, '诗', '诗歌智慧书'],
  ['PRO', '箴言', 31, '箴', '诗歌智慧书'],
  ['ECC', '传道书', 12, '传', '诗歌智慧书'],
  ['SNG', '雅歌', 8, '歌', '诗歌智慧书'],
  ['ISA', '以赛亚书', 66, '赛', '大先知书'],
  ['JER', '耶利米书', 52, '耶', '大先知书'],
  ['LAM', '耶利米哀歌', 5, '哀', '大先知书'],
  ['EZK', '以西结书', 48, '结', '大先知书'],
  ['DAN', '但以理书', 12, '但', '大先知书'],
  ['HOS', '何西阿书', 14, '何', '小先知书'],
  ['JOL', '约珥书', 3, '珥', '小先知书'],
  ['AMO', '阿摩司书', 9, '摩', '小先知书'],
  ['OBA', '俄巴底亚书', 1, '俄', '小先知书'],
  ['JON', '约拿书', 4, '拿', '小先知书'],
  ['MIC', '弥迦书', 7, '弥', '小先知书'],
  ['NAM', '那鸿书', 3, '鸿', '小先知书'],
  ['HAB', '哈巴谷书', 3, '哈', '小先知书'],
  ['ZEP', '西番雅书', 3, '番', '小先知书'],
  ['HAG', '哈该书', 2, '该', '小先知书'],
  ['ZEC', '撒迦利亚书', 14, '亚', '小先知书'],
  ['MAL', '玛拉基书', 4, '玛', '小先知书'],
  ['MAT', '马太福音', 28, '太', '四福音书'],
  ['MRK', '马可福音', 16, '可', '四福音书'],
  ['LUK', '路加福音', 24, '路', '四福音书'],
  ['JHN', '约翰福音', 21, '约', '四福音书'],
  ['ACT', '使徒行传', 28, '徒', '教会历史'],
  ['ROM', '罗马书', 16, '罗', '保罗书信'],
  ['1CO', '哥林多前书', 16, '林前', '保罗书信'],
  ['2CO', '哥林多后书', 13, '林后', '保罗书信'],
  ['GAL', '加拉太书', 6, '加', '保罗书信'],
  ['EPH', '以弗所书', 6, '弗', '保罗书信'],
  ['PHP', '腓立比书', 4, '腓', '保罗书信'],
  ['COL', '歌罗西书', 4, '西', '保罗书信'],
  ['1TH', '帖撒罗尼迦前书', 5, '帖前', '保罗书信'],
  ['2TH', '帖撒罗尼迦后书', 3, '帖后', '保罗书信'],
  ['1TI', '提摩太前书', 6, '提前', '保罗书信'],
  ['2TI', '提摩太后书', 4, '提后', '保罗书信'],
  ['TIT', '提多书', 3, '多', '保罗书信'],
  ['PHM', '腓利门书', 1, '门', '保罗书信'],
  ['HEB', '希伯来书', 13, '来', '普通书信'],
  ['JAS', '雅各书', 5, '雅', '普通书信'],
  ['1PE', '彼得前书', 5, '彼前', '普通书信'],
  ['2PE', '彼得后书', 3, '彼后', '普通书信'],
  ['1JN', '约翰一书', 5, '约一', '普通书信'],
  ['2JN', '约翰二书', 1, '约二', '普通书信'],
  ['3JN', '约翰三书', 1, '约三', '普通书信'],
  ['JUD', '犹大书', 1, '犹', '普通书信'],
  ['REV', '启示录', 22, '启', '预言启示']
];

export const BOOKS = RAW_BOOKS.map(([id, name, chapters, abbr, category], idx) => ({
  id,
  order: idx + 1,
  name,
  abbr,
  chapters,
  category,
  testament: idx < 39 ? '旧约' : '新约',
  unit: id === 'PSA' ? '篇' : '章',
  file: `${String(idx + 1).padStart(2, '0')}_${id.toLowerCase()}.json`
}));

export const BOOK_MAP = Object.fromEntries(BOOKS.map((b) => [b.id, b]));
export const TOTAL_CHAPTERS = BOOKS.reduce((sum, b) => sum + b.chapters, 0); // 1189
export const OT_CATEGORIES = ['全部旧约', '摩西五经', '历史书', '诗歌智慧书', '大先知书', '小先知书'];
export const NT_CATEGORIES = ['全部新约', '四福音书', '教会历史', '保罗书信', '普通书信', '预言启示'];

/** 获取北京时间 YYYY-MM-DD */
export function todayKey(d = new Date()) {
  return new Date(d.getTime() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

/** 日期加减天数 */
export function addDays(dateStr, delta) {
  const d = new Date(dateStr + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

/** 计算两个 YYYY-MM-DD 之间的自然日差 (b - a) */
export function diffDays(a, b) {
  return Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / 86400000);
}

/** 获取星期索引：周一为 1 ... 周日为 7 */
export function isoWeekday(dateStr) {
  const w = new Date(dateStr + 'T12:00:00Z').getUTCDay();
  return w === 0 ? 7 : w;
}

export function formatFullDate(dateStr) {
  const d = new Date(dateStr + 'T12:00:00Z');
  return `${d.getUTCFullYear()}年${d.getUTCMonth() + 1}月${d.getUTCDate()}日 · 周${'日一二三四五六'[d.getUTCDay()]}`;
}

export function formatShortDate(dateStr, today = todayKey()) {
  const m = Number(dateStr.slice(5, 7));
  const day = Number(dateStr.slice(8, 10));
  return `${m}月${day}日${dateStr === today ? ' · 今天' : ''}`;
}

/** 格式化单段章节范围，如「创世记 1—3章」、「诗篇 23篇」或带分节的「诗篇 119:1—40」 */
export function formatRange(r) {
  const b = BOOK_MAP[r.bookId];
  if (!b) return '';
  if (r.start === r.end && Number.isInteger(r.vStart) && Number.isInteger(r.vEnd)) {
    return `${b.name} ${r.start}:${r.vStart}—${r.vEnd}`;
  }
  return `${b.name} ${r.start}${r.end === r.start ? '' : '—' + r.end}${b.unit}`;
}

export function formatRangeShort(r) {
  const b = BOOK_MAP[r.bookId];
  if (!b) return '';
  if (r.start === r.end && Number.isInteger(r.vStart) && Number.isInteger(r.vEnd)) {
    return `${b.abbr} ${r.start}:${r.vStart}-${r.vEnd}`;
  }
  return `${b.abbr} ${r.start}${r.end === r.start ? '' : '-' + r.end}`;
}

/**
 * 极简纯章节分行格式化函数（供「今日打卡一键复制」与计划栏「生成读经打卡」严格共用）：
 * - 仅输出「书卷名 + 空格 + 章节」，绝不带任何序号、日期标题、问候语或进度文案；
 * - 同卷连续章节自动合并为区间（如「创世记 1-6章」），不同卷或不连续段落各自独立占一行。
 * 示例：
 *   创世记 1-6章
 *   马太福音 7章
 */
export function formatPlainChaptersCopyText(ranges) {
  if (!Array.isArray(ranges) || !ranges.length) return '';
  let normalized;
  try {
    normalized = normalizeRanges(ranges);
  } catch {
    return '';
  }
  // v6.6.8: 同卷不连续区间以顿号「、」合并于同卷内，不同书卷之间以中文逗号「，」单行拼接
  const grouped = new Map();
  for (const r of normalized) {
    const b = BOOK_MAP[r.bookId];
    if (!b) continue;
    const span = r.start === r.end ? `${r.start}` : `${r.start}-${r.end}`;
    if (!grouped.has(r.bookId)) {
      grouped.set(r.bookId, { book: b, spans: [] });
    }
    grouped.get(r.bookId).spans.push(span);
  }
  const parts = [];
  for (const { book, spans } of grouped.values()) {
    parts.push(`${book.name} ${spans.join('、')}${book.unit}`);
  }
  return parts.join('，');
}

/** 规范化并合并重叠/相邻章节范围（严格兼容旧版 uh() 行为） */
export function normalizeRanges(ranges) {
  if (!Array.isArray(ranges) || ranges.length === 0 || ranges.length > 500) {
    throw new Error('请添加至少一段有效经文章节。');
  }
  const byBook = new Map();
  for (const item of ranges) {
    if (!item || typeof item !== 'object') throw new Error('经文范围格式不正确。');
    const b = Object.prototype.hasOwnProperty.call(BOOK_MAP, item.bookId) ? BOOK_MAP[item.bookId] : null;
    const s = Number(item.start);
    const e = Number(item.end ?? item.start);
    if (!b || !Number.isInteger(s) || !Number.isInteger(e) || s < 1 || e < s || e > b.chapters) {
      throw new Error('经文章节范围不正确，请检查开始章和结束章。');
    }
    if (!byBook.has(b.id)) byBook.set(b.id, new Set());
    const set = byBook.get(b.id);
    for (let ch = s; ch <= e; ch++) set.add(ch);
  }
  const out = [];
  for (const b of BOOKS) {
    const sorted = [...(byBook.get(b.id) || [])].sort((x, y) => x - y);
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

/** 计算章节范围的总章数 */
export function countRangeChapters(ranges) {
  if (!Array.isArray(ranges) || !ranges.length) return 0;
  return normalizeRanges(ranges).reduce((sum, r) => sum + (r.end - r.start + 1), 0);
}

/** 获取给定书卷与章节的上一章 / 下一章定位 */
export function getAdjacentChapter(bookId, chapter, dir) {
  const b = BOOK_MAP[bookId];
  if (!b) return null;
  const nextCh = chapter + dir;
  if (nextCh >= 1 && nextCh <= b.chapters) {
    return { bookId: b.id, chapter: nextCh };
  }
  const nextBookIdx = b.order - 1 + (dir > 0 ? 1 : -1);
  if (nextBookIdx < 0 || nextBookIdx >= BOOKS.length) return null;
  const nb = BOOKS[nextBookIdx];
  return { bookId: nb.id, chapter: dir > 0 ? 1 : nb.chapters };
}

/** 搜索书卷匹配（支持简繁异体「壹/一」与拼音缩写） */
export function matchBookQuery(book, rawQuery) {
  const q = String(rawQuery || '')
    .trim()
    .replace(/壹/g, '一')
    .replace(/[贰貳]/g, '二')
    .replace(/[叁參]/g, '三');
  if (!q) return true;
  return (
    book.name.includes(q) ||
    book.abbr.includes(q) ||
    book.category.includes(q) ||
    book.id.toLowerCase().includes(q.toLowerCase())
  );
}
