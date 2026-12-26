/**
 * 个人读经本地持久化存储与旧版数据无损迁移模块。
 * - 100% 兼容旧版键名 `tongxing-reading-v1`（含直接 JSON 与 uni-app {type, data} 包装结构）
 * - 扩展键名 `tongxing-personal-v2` 保存：多读经计划、多色划线、经文灵修笔记、书签、搜索历史、备份提醒、排版主题偏好、上次阅读位置与提醒配置
 * - 备份导出/恢复同时兼容旧版 v1 备份文件与新版 v2 全量备份文件
 */
import { BOOKS, BOOK_MAP, TOTAL_CHAPTERS, todayKey, addDays, normalizeRanges, countRangeChapters } from './books-meta.js?v=738';
import {
  BOOK_ID_MIGRATION_MAP,
  resolveCanonicalBookId,
  migrateBooksLocalState,
  exportBooksStateForBackup,
  mergeBooksStateFromBackup
} from './books-library.js?v=738';

export { BOOK_ID_MIGRATION_MAP, resolveCanonicalBookId };

export const LEGACY_V1_KEY = 'tongxing-reading-v1';
export const PERSONAL_V2_KEY = 'tongxing-personal-v2';
export const CANON_ID = 'protestant-66';

export const HIGHLIGHT_COLORS = [
  { id: 'gold', label: '暖金', bg: '#faecc8', darkBg: '#5c491e', dot: '#d9a441' },
  { id: 'sage', label: '嫩绿', bg: '#dfeedb', darkBg: '#274734', dot: '#5f9469' },
  { id: 'sky', label: '溪蓝', bg: '#dcebf7', darkBg: '#233f58', dot: '#548ab7' },
  { id: 'rose', label: '柔粉', bg: '#f9e1e0', darkBg: '#572c31', dot: '#c96f6d' },
  { id: 'lavender', label: '淡紫', bg: '#ebe2f8', darkBg: '#3e2d59', dot: '#8a6db8' }
];

export function emptyV1State() {
  return {
    schemaVersion: 1,
    canon: CANON_ID,
    revision: 0,
    records: []
  };
}

export function defaultV2State() {
  return {
    version: 2,
    readerPrefs: {
      theme: 'warmpaper', // 'paper' | 'warmpaper' | 'sepia' | 'night'
      fontSize: 20, // 16 | 18 | 20 | 22 | 24（默认 20px 对齐统一阅读观感）
      lineHeight: 1.8, // 1.4 ~ 2.4，步进 0.1
      letterSpacing: 0, // 0 ~ 4 (px)，步进 0.5
      fontFamily: 'serif', // 'serif' | 'sans' | 'wenkai'
      layoutMode: 'paragraph' // 'paragraph' (原版纸书排版) | 'verse' (逐节换行)
    },
    lastRead: {
      bookId: 'GEN',
      chapter: 1,
      verse: 1,
      updatedAt: ''
    },
    highlights: {}, // { "GEN:1:1": { color: "gold", updatedAt: ISO } }
    textHighlights: [], // [{ id, groupId, bookId, chapter, verse, startOffset, endOffset, quoteText, fullQuote, color, note, createdAt, updatedAt }]
    verseNotes: [], // [{ id, bookId, chapter, verses: [1,2], quote, content, createdAt, updatedAt }]
    bookmarks: [], // [{ id, bookId, chapter, verse, label, createdAt }]
    reflections: {}, // { "YYYY-MM-DD": { text: "...", updatedAt: ISO } }
    browseHistory: [], // [{ bookId, chapter, date: "YYYY-MM-DD", visitedAt: ISO }]
    searchHistory: [],
    bibleNotesSortMode: 'time', // 最近搜索关键词（最多 10 条）
    lastBackupAt: '', // 上次导出备份 ISO 时间戳
    backupReminderDismissedDate: '', // 当日已手动关闭备份提醒的日期
    plans: [], // 多读经计划实例数组（兼容旧单计划平滑迁移）
    activePlanId: '',
    reminder: {
      enabled: false,
      time: '20:00',
      lastNotifiedDate: ''
    }
  };
}

/** 规范化单日重复章次映射（仅保存当日阅读 >= 2 次的章节，保持与旧版 v1 100% 兼容） */
function sanitizeChapterCounts(rawCounts, ranges) {
  if (!rawCounts || typeof rawCounts !== 'object') return undefined;
  const present = new Set();
  for (const r of ranges || []) {
    for (let ch = r.start; ch <= r.end; ch++) {
      present.add(`${r.bookId}:${ch}`);
    }
  }
  const out = {};
  let hasAny = false;
  for (const [k, v] of Object.entries(rawCounts)) {
    const n = Math.floor(Number(v));
    if (present.has(k) && Number.isFinite(n) && n >= 2) {
      out[k] = Math.min(99, n);
      hasAny = true;
    }
  }
  return hasAny ? out : undefined;
}

/** 计算单条日记录的真实阅读章次（支持同日重复读同一章） */
export function countDayRecordChapters(rec) {
  if (!rec || !Array.isArray(rec.ranges)) return 0;
  if (!rec.chapterCounts) return countRangeChapters(rec.ranges);
  let total = 0;
  for (const r of rec.ranges) {
    for (let ch = r.start; ch <= r.end; ch++) {
      const cnt = Number(rec.chapterCounts[`${r.bookId}:${ch}`]);
      total += Number.isFinite(cnt) && cnt >= 2 ? cnt : 1;
    }
  }
  return total;
}

/** 解包可能经过 uni.setStorageSync 封装的 JSON 字符串 */
function unwrapUniValue(rawStr) {
  if (rawStr == null || rawStr === '') return null;
  const parsed = typeof rawStr === 'string' ? JSON.parse(rawStr) : rawStr;
  if (
    parsed &&
    typeof parsed === 'object' &&
    !Array.isArray(parsed) &&
    'data' in parsed &&
    ['string', 'object'].includes(parsed.type) &&
    !('schemaVersion' in parsed)
  ) {
    return typeof parsed.data === 'string' ? JSON.parse(parsed.data) : parsed.data;
  }
  return parsed;
}

function validateDateStr(dateStr, maxDate = todayKey()) {
  if (
    typeof dateStr !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(dateStr) ||
    dateStr < '1900-01-01' ||
    !Number.isFinite(Date.parse(dateStr + 'T12:00:00Z')) ||
    new Date(dateStr + 'T12:00:00Z').toISOString().slice(0, 10) !== dateStr
  ) {
    throw new Error('请选择有效的阅读日期。');
  }
  if (maxDate && dateStr > maxDate) {
    throw new Error('不能登记未来的读经记录。');
  }
  return dateStr;
}

function sanitizeRecord(rec, existing, maxDate = todayKey()) {
  const d = validateDateStr(rec.date, maxDate);
  const note = typeof rec.note === 'string' ? rec.note.trim() : '';
  if (note.length > 2000) throw new Error('心得最多 2000 字。');
  const nowIso = new Date().toISOString();
  const normalized = normalizeRanges(rec.ranges);
  const rawCounts = 'chapterCounts' in rec ? rec.chapterCounts : existing?.chapterCounts;
  const chapterCounts = sanitizeChapterCounts(rawCounts, normalized);
  const out = {
    id: 'day-' + d,
    date: d,
    ranges: normalized,
    note,
    createdAt: (existing && existing.createdAt) || (typeof rec.createdAt === 'string' && rec.createdAt ? rec.createdAt : nowIso),
    updatedAt: nowIso
  };
  if (chapterCounts) out.chapterCounts = chapterCounts;
  return out;
}

/** 校验并规范化 v1 状态（宽容迁移旧数据，严格校验输出） */
export function validateAndMigrateV1(rawObj, allowAnyPastOrToday = true) {
  if (!rawObj || typeof rawObj !== 'object') return emptyV1State();
  const maxD = allowAnyPastOrToday ? todayKey() : null;
  const rawRecords = Array.isArray(rawObj.records) ? rawObj.records : [];
  const byDate = new Map();

  for (const item of rawRecords) {
    if (!item || typeof item !== 'object' || typeof item.date !== 'string') continue;
    try {
      const d = validateDateStr(item.date, maxD || '2199-12-31');
      const cleanedRanges = normalizeRanges(item.ranges);
      const note = typeof item.note === 'string' ? item.note.slice(0, 2000).trim() : '';
      const createdAt = typeof item.createdAt === 'string' && Number.isFinite(Date.parse(item.createdAt))
        ? item.createdAt
        : new Date().toISOString();
      const updatedAt = typeof item.updatedAt === 'string' && Number.isFinite(Date.parse(item.updatedAt))
        ? item.updatedAt
        : createdAt;

      if (byDate.has(d)) {
        const prev = byDate.get(d);
        prev.ranges = normalizeRanges([...prev.ranges, ...cleanedRanges]);
        const mergedCounts = { ...(prev.chapterCounts || {}), ...(item.chapterCounts || {}) };
        const cleanCounts = sanitizeChapterCounts(mergedCounts, prev.ranges);
        if (cleanCounts) prev.chapterCounts = cleanCounts;
        if (note && !prev.note.includes(note)) {
          prev.note = prev.note ? `${prev.note}\n${note}`.slice(0, 2000) : note;
        }
      } else {
        const cleanCounts = sanitizeChapterCounts(item.chapterCounts, cleanedRanges);
        const recObj = {
          id: 'day-' + d,
          date: d,
          ranges: cleanedRanges,
          note,
          createdAt,
          updatedAt
        };
        if (cleanCounts) recObj.chapterCounts = cleanCounts;
        byDate.set(d, recObj);
      }
    } catch {
      // 忽略单条损坏的极端脏数据，保护其余正常历史记录不丢失
    }
  }

  const revision = Number.isSafeInteger(rawObj.revision) && rawObj.revision >= 0 ? rawObj.revision : 0;
  const records = [...byDate.values()].sort((a, b) => b.date.localeCompare(a.date));
  return {
    schemaVersion: 1,
    canon: CANON_ID,
    revision,
    records
  };
}

/** 读取本机全部个人读经数据（自动完成旧版 uni-app 数据无损迁移） */
export function loadAllState() {
  let v1 = emptyV1State();
  let v1Error = '';
  try {
    const rawV1 = localStorage.getItem(LEGACY_V1_KEY);
    if (rawV1 != null && rawV1 !== '') {
      const unwrapped = unwrapUniValue(rawV1);
      v1 = validateAndMigrateV1(unwrapped);
      // 若原数据是 uni 包装结构，无损规范化写回纯 JSON 字符串以确保统一兼容
      if (typeof rawV1 === 'string' && rawV1.includes('"type":') && !rawV1.includes('"schemaVersion":')) {
        localStorage.setItem(LEGACY_V1_KEY, JSON.stringify(v1));
      }
    }
  } catch (e) {
    v1Error = '本机历史打卡数据读取异常：' + (e.message || String(e));
  }

  let v2 = defaultV2State();
  try {
    const rawV2 = localStorage.getItem(PERSONAL_V2_KEY);
    if (rawV2) {
      const parsed = unwrapUniValue(rawV2);
      if (parsed && typeof parsed === 'object') {
        const def = defaultV2State();
        const rawPrefs = { ...def.readerPrefs, ...(parsed.readerPrefs || {}) };
        // 分别校验并独立持久化行距与字间距
        const rawLh = Number(rawPrefs.lineHeight);
        rawPrefs.lineHeight = Number.isFinite(rawLh) ? Math.round(Math.max(1.4, Math.min(2.4, rawLh)) * 10) / 10 : 1.8;
        const rawLs = Number(rawPrefs.letterSpacing);
        rawPrefs.letterSpacing = Number.isFinite(rawLs) ? Math.round(Math.max(0, Math.min(4, rawLs)) * 10) / 10 : 0;

        // 兼容平滑迁移旧单计划结构（如 activePlans / activePlan / plan）至统一多计划数组 plans
        let migratedPlans = [];
        if (Array.isArray(parsed.plans)) {
          migratedPlans = parsed.plans;
        } else if (Array.isArray(parsed.activePlans)) {
          migratedPlans = parsed.activePlans;
        } else if (parsed.activePlan && typeof parsed.activePlan === 'object') {
          migratedPlans = [parsed.activePlan];
        } else if (parsed.plan && typeof parsed.plan === 'object') {
          migratedPlans = [parsed.plan];
        }
        migratedPlans = migratedPlans
          .filter((p) => p && typeof p === 'object' && Array.isArray(p.schedule))
          .map((p, idx) => ({
            ...p,
            id: p.id || `pl_mig_${idx}_${Date.now().toString(36)}`,
            status: p.status || 'active',
            speed: Number(p.speed) > 0 ? Number(p.speed) : 1,
            completedTasks: p.completedTasks && typeof p.completedTasks === 'object' ? p.completedTasks : {}
          }));

        const cleanBookmarks = Array.isArray(parsed.bookmarks)
          ? parsed.bookmarks.filter((bm) => bm && BOOK_MAP[bm.bookId] && Number(bm.chapter) >= 1)
          : [];
        const cleanBrowseHistory = Array.isArray(parsed.browseHistory)
          ? parsed.browseHistory
              .filter((h) => h && BOOK_MAP[h.bookId] && Number(h.chapter) >= 1 && /^\d{4}-\d{2}-\d{2}$/.test(String(h.date || '')))
              .map((h) => ({
                bookId: h.bookId,
                chapter: Number(h.chapter),
                date: String(h.date),
                visitedAt: typeof h.visitedAt === 'string' ? h.visitedAt : ''
              }))
              .slice(0, 300)
          : [];
        const cleanReflections = {};
        if (parsed.reflections && typeof parsed.reflections === 'object' && !Array.isArray(parsed.reflections)) {
          for (const [dt, val] of Object.entries(parsed.reflections)) {
            if (!/^\d{4}-\d{2}-\d{2}$/.test(dt)) continue;
            const txt = typeof val === 'string' ? val : (val && typeof val.text === 'string' ? val.text : '');
            if (txt.trim()) {
              cleanReflections[dt] = {
                text: txt.slice(0, 8000),
                updatedAt: (val && typeof val.updatedAt === 'string' && val.updatedAt) || ''
              };
            }
          }
        }
                const cleanSearchHistory = Array.isArray(parsed.searchHistory)
          ? parsed.searchHistory.filter((s) => typeof s === 'string' && s.trim()).slice(0, 10)
          : [];

        v2 = {
          version: 2,
          readerPrefs: rawPrefs,
          lastRead: { ...def.lastRead, ...(parsed.lastRead || {}) },
          highlights: parsed.highlights && typeof parsed.highlights === 'object' ? parsed.highlights : {},
          textHighlights: Array.isArray(parsed.textHighlights)
            ? parsed.textHighlights.filter((h) => h && BOOK_MAP[h.bookId] && Number(h.chapter) >= 1 && Number(h.verse) >= 1)
            : [],
          verseNotes: Array.isArray(parsed.verseNotes) ? parsed.verseNotes : [],
          bookmarks: cleanBookmarks,
          reflections: cleanReflections,
          browseHistory: cleanBrowseHistory,
          searchHistory: cleanSearchHistory,
          bibleNotesSortMode: parsed.bibleNotesSortMode === 'chapter' ? 'chapter' : 'time',
          lastBackupAt: typeof parsed.lastBackupAt === 'string' ? parsed.lastBackupAt : '',
          backupReminderDismissedDate:
            typeof parsed.backupReminderDismissedDate === 'string' ? parsed.backupReminderDismissedDate : '',
          plans: migratedPlans,
          activePlanId: typeof parsed.activePlanId === 'string' ? parsed.activePlanId : migratedPlans[0]?.id || '',
          reminder: { ...def.reminder, ...(parsed.reminder || {}) }
        };
      }
    }
  } catch {
    v2 = defaultV2State();
  }

  if (!BOOK_MAP[v2.lastRead.bookId]) {
    v2.lastRead = { bookId: 'GEN', chapter: 1, verse: 1, updatedAt: '' };
  }

  // v6.6.5: 自动无损迁移旧版「手动登记阅读感想 (rec.note)」至统一每日「默想 / 读经心得 (v2.reflections)」
  let migratedLegacyNotes = false;
  if (Array.isArray(v1.records) && v1.records.length) {
    const nextRefl = { ...(v2.reflections || {}) };
    const nextRecords = v1.records.map((rec) => {
      const legacyNote = typeof rec?.note === 'string' ? rec.note.trim() : '';
      if (!legacyNote) return rec;
      migratedLegacyNotes = true;
      const curEntry = nextRefl[rec.date];
      const curText = typeof curEntry === 'string' ? curEntry.trim() : String(curEntry?.text || '').trim();
      let mergedText = legacyNote;
      if (curText) {
        if (curText.includes(legacyNote)) {
          mergedText = curText;
        } else if (legacyNote.includes(curText)) {
          mergedText = legacyNote;
        } else {
          mergedText = `${curText}\n${legacyNote}`.slice(0, 8000);
        }
      }
      nextRefl[rec.date] = {
        text: mergedText.slice(0, 8000),
        updatedAt: (curEntry && typeof curEntry === 'object' && curEntry.updatedAt) || rec.updatedAt || new Date().toISOString()
      };
      return { ...rec, note: '' };
    });
    if (migratedLegacyNotes) {
      v2 = { ...v2, reflections: nextRefl };
      v1 = { ...v1, records: nextRecords };
      try {
        persistV2(v2);
        v1 = persistV1(v1);
      } catch {
        // 忽略无痕模式或配额限制下的写入异常，内存态已完成迁移
      }
    }
  }

  // v6.6.7: 启动时自动平滑迁移属灵书库中被去重合并的旧书籍 ID（removedBookId -> canonicalBookId），严禁丢失旧记录
  try {
    migrateBooksLocalState();
  } catch {}

  // v7.1.6: 温和迁移本地已有计划标题中的旧称至「史考基」（保留原计划 ID、templateId 与全部打卡进度）
  const LEGACY_SCOFIELD_TEST_RE = /\u53f2\u767e\u57fa/;
  const LEGACY_SCOFIELD_REPLACE_RE = /\u53f2\u767e\u57fa/g;
  if (Array.isArray(v2.plans) && v2.plans.some((p) => typeof p?.title === 'string' && LEGACY_SCOFIELD_TEST_RE.test(p.title))) {
    v2 = {
      ...v2,
      plans: v2.plans.map((p) =>
        typeof p?.title === 'string'
          ? { ...p, title: p.title.replace(LEGACY_SCOFIELD_REPLACE_RE, '史考基') }
          : p
      )
    };
    try {
      persistV2(v2);
    } catch {
      // 忽略无痕模式或配额限制下的写入异常，内存态已完成迁移
    }
  }

  return { v1, v2, v1Error };
}

export function persistV1(nextV1) {
  const payload = {
    schemaVersion: 1,
    canon: CANON_ID,
    revision: (nextV1.revision || 0) + 1,
    records: [...nextV1.records].sort((a, b) => b.date.localeCompare(a.date))
  };
  localStorage.setItem(LEGACY_V1_KEY, JSON.stringify(payload));
  return payload;
}

export function persistV2(nextV2) {
  localStorage.setItem(PERSONAL_V2_KEY, JSON.stringify(nextV2));
  return nextV2;
}

/** v6.8.4：已取消 JSON 备份自动提醒弹窗/横幅（保留设置页手动导出与导入） */
export function shouldShowBackupReminder() {
  return false;
}

/** 保存或覆盖指定日期的打卡记录（用于手动打卡/编辑弹窗） */
export function saveDayRecord(v1State, { date, ranges, note, chapterCounts }) {
  const existing = v1State.records.find((r) => r.date === date);
  const payload = { date, ranges, note };
  if (chapterCounts !== undefined) payload.chapterCounts = chapterCounts;
  const rec = sanitizeRecord(payload, existing);
  const others = v1State.records.filter((r) => r.date !== rec.date);
  return persistV1({
    ...v1State,
    records: [...others, rec]
  });
}

/**
 * 将阅读器或读经计划中刚完成的章节范围增量合并到指定日期记录中（保留原有章节与心得）
 * - 支持同日重复读同一章计数：若传入 opts.countRepeat = true（如浸泡式同日二遍精读），将在 chapterCounts 中累加次数
 */
export function mergeRangesIntoDay(v1State, dateStr, newRanges, appendNote = '', opts = {}) {
  const d = validateDateStr(dateStr, todayKey());
  const existing = v1State.records.find((r) => r.date === d);
  const nextCounts = { ...(existing?.chapterCounts || {}) };

  if (existing && opts.countRepeat) {
    const existingSet = new Set();
    for (const r of existing.ranges || []) {
      for (let ch = r.start; ch <= r.end; ch++) {
        existingSet.add(`${r.bookId}:${ch}`);
      }
    }
    const normalizedNew = normalizeRanges(newRanges);
    for (const r of normalizedNew) {
      for (let ch = r.start; ch <= r.end; ch++) {
        const key = `${r.bookId}:${ch}`;
        if (existingSet.has(key)) {
          const prevCnt = Math.max(1, Number(nextCounts[key]) || 1);
          nextCounts[key] = Math.min(99, prevCnt + 1);
        }
      }
    }
  }

  const combinedRanges = existing
    ? normalizeRanges([...existing.ranges, ...newRanges])
    : normalizeRanges(newRanges);
  let nextNote = existing ? existing.note : '';
  if (appendNote && !nextNote.includes(appendNote)) {
    nextNote = nextNote ? `${nextNote}\n${appendNote}`.slice(0, 2000) : appendNote;
  }
  return saveDayRecord(v1State, {
    date: d,
    ranges: combinedRanges,
    note: nextNote,
    chapterCounts: nextCounts
  });
}

/** 从指定日期的打卡记录中移除某一章（用于阅读器底部「本章已读 ✓」再次点击取消误点） */
export function removeChapterFromDay(v1State, dateStr, bookId, chapter) {
  const d = validateDateStr(dateStr, todayKey());
  const existing = v1State.records.find((r) => r.date === d);
  if (!existing) return v1State;

  const chNum = Number(chapter);
  const nextRanges = [];
  for (const r of existing.ranges) {
    if (r.bookId !== bookId || chNum < r.start || chNum > r.end) {
      nextRanges.push({ ...r });
    } else {
      if (chNum > r.start) nextRanges.push({ bookId: r.bookId, start: r.start, end: chNum - 1 });
      if (chNum < r.end) nextRanges.push({ bookId: r.bookId, start: chNum + 1, end: r.end });
    }
  }

  if (!nextRanges.length) {
    return deleteDayRecord(v1State, d);
  }
  const nextCounts = { ...(existing.chapterCounts || {}) };
  delete nextCounts[`${bookId}:${chNum}`];
  return saveDayRecord(v1State, {
    date: d,
    ranges: nextRanges,
    note: existing.note || '',
    chapterCounts: nextCounts
  });
}

/** 删除某天的读经记录 */
export function deleteDayRecord(v1State, dateStr) {
  return persistV1({
    ...v1State,
    records: v1State.records.filter((r) => r.date !== dateStr)
  });
}

/** 计算个人全维度阅读进度统计（供首页、记录页进度统计共用） */
export function computeReadingStats(records, today = todayKey()) {
  const byBook = new Map(BOOKS.map((b) => [b.id, new Set()]));
  const chapterPlayCount = new Map(BOOKS.map((b) => [b.id, new Uint16Array(b.chapters + 1)]));
  let totalVolume = 0;

  for (const rec of records) {
    for (const r of rec.ranges) {
      const set = byBook.get(r.bookId);
      const cntArr = chapterPlayCount.get(r.bookId);
      if (!set || !cntArr) continue;
      for (let ch = r.start; ch <= r.end; ch++) {
        const times = Math.max(1, Number(rec.chapterCounts?.[`${r.bookId}:${ch}`]) || 1);
        set.add(ch);
        cntArr[ch] += times;
        totalVolume += times;
      }
    }
  }

  const bookProgress = BOOKS.map((b) => {
    const readSet = byBook.get(b.id);
    const counts = chapterPlayCount.get(b.id);
    const read = readSet.size;
    return {
      ...b,
      read,
      unread: b.chapters - read,
      done: read === b.chapters,
      pct: Math.round((read / b.chapters) * 100),
      readSet,
      counts
    };
  });

  const covered = bookProgress.reduce((s, b) => s + b.read, 0);
  const otCovered = bookProgress.filter((b) => b.testament === '旧约').reduce((s, b) => s + b.read, 0);
  const ntCovered = bookProgress.filter((b) => b.testament === '新约').reduce((s, b) => s + b.read, 0);

  // 计算本周（周一起始）与本月统计
  const dow = new Date(today + 'T12:00:00Z').getUTCDay();
  const weekStart = addDays(today, -((dow + 6) % 7));
  const weekRecords = records.filter((r) => r.date >= weekStart && r.date <= today);
  const monthPrefix = today.slice(0, 7);
  const monthRecords = records.filter((r) => r.date.startsWith(monthPrefix));

  // 计算连续打卡天数 Streak（今天已打卡则从今天算，今天未打卡但昨天打卡了则延续昨天）
  const dateSet = new Set(records.map((r) => r.date));
  let streak = 0;
  let cursor = dateSet.has(today) ? today : addDays(today, -1);
  while (dateSet.has(cursor)) {
    streak += 1;
    cursor = addDays(cursor, -1);
  }

  return {
    volume: totalVolume,
    covered,
    otCovered,
    ntCovered,
    days: records.length,
    streak,
    percent: ((covered / TOTAL_CHAPTERS) * 100).toFixed(1),
    completedBooks: bookProgress.filter((b) => b.done).length,
    bookProgress,
    weekStart,
    weekDays: weekRecords.length,
    weekVolume: weekRecords.reduce((s, r) => s + countDayRecordChapters(r), 0),
    monthDays: monthRecords.length,
    monthVolume: monthRecords.reduce((s, r) => s + countDayRecordChapters(r), 0)
  };
}

/** 按时间维度（全部 / 周 / 月 / 年 / 自定义）计算 66 卷真实累计打卡进度（允许突破 100%，支持同日重复章次） */
export function computePeriodProgressStats(records, { startDate = '', endDate = '' } = {}) {
  const scopedRecords = (records || []).filter((r) => {
    if (startDate && r.date < startDate) return false;
    if (endDate && r.date > endDate) return false;
    return true;
  });

  const byBookSet = new Map(BOOKS.map((b) => [b.id, new Set()]));
  const byBookVolume = new Map(BOOKS.map((b) => [b.id, 0]));
  const chapterPlayCount = new Map(BOOKS.map((b) => [b.id, new Uint16Array(b.chapters + 1)]));
  let totalVolume = 0;

  for (const rec of scopedRecords) {
    for (const r of rec.ranges || []) {
      const set = byBookSet.get(r.bookId);
      const cntArr = chapterPlayCount.get(r.bookId);
      if (!set || !cntArr) continue;
      let rangeSum = 0;
      for (let ch = r.start; ch <= r.end; ch++) {
        const times = Math.max(1, Number(rec.chapterCounts?.[`${r.bookId}:${ch}`]) || 1);
        set.add(ch);
        if (ch < cntArr.length) cntArr[ch] += times;
        rangeSum += times;
      }
      totalVolume += rangeSum;
      byBookVolume.set(r.bookId, (byBookVolume.get(r.bookId) || 0) + rangeSum);
    }
  }

  const bookProgress = BOOKS.map((b) => {
    const readSet = byBookSet.get(b.id);
    const counts = chapterPlayCount.get(b.id);
    const readCount = byBookVolume.get(b.id) || 0;
    const rawPct = b.chapters > 0 ? (readCount / b.chapters) * 100 : 0;
    const pct = Math.round(rawPct);
    const barPct = Math.min(100, rawPct);
    const done = readCount >= b.chapters;
    const overDone = readCount > b.chapters;
    return {
      ...b,
      read: readSet.size,
      readCount,
      unread: Math.max(0, b.chapters - readSet.size),
      done,
      overDone,
      pct,
      barPct: Number(barPct.toFixed(1)),
      readSet,
      counts
    };
  });

  const otVolume = bookProgress.filter((b) => b.testament === '旧约').reduce((s, b) => s + b.readCount, 0);
  const ntVolume = bookProgress.filter((b) => b.testament === '新约').reduce((s, b) => s + b.readCount, 0);
  const covered = bookProgress.reduce((s, b) => s + b.read, 0);
  const completedBooks = bookProgress.filter((b) => b.done).length;
  const overallRawPct = (totalVolume / TOTAL_CHAPTERS) * 100;

  return {
    volume: totalVolume,
    covered,
    days: scopedRecords.length,
    percent: overallRawPct.toFixed(1),
    barPercent: Math.min(100, overallRawPct).toFixed(1),
    otVolume,
    otPct: ((otVolume / 929) * 100).toFixed(1),
    ntVolume,
    ntPct: ((ntVolume / 260) * 100).toFixed(1),
    completedBooks,
    bookProgress
  };
}

/** 导出全量 JSON 备份（顶层完全向后兼容 v1 结构，附带 personalV2 扩展数据） */
export function exportFullBackup(v1State, v2State) {
  return JSON.stringify(
    {
      app: '同行读经',
      exportedAt: new Date().toISOString(),
      schemaVersion: 1,
      canon: CANON_ID,
      revision: v1State.revision,
      records: v1State.records,
      personalV2: v2State,
      spiritualBooksState: exportBooksStateForBackup()
    },
    null,
    2
  );
}

/** 导入恢复备份（支持旧版 v1 备份与新版全量备份无损合并） */
export function importFullBackup(rawText, curV1, curV2) {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    throw new Error('请选择备份文件或粘贴 JSON 备份内容。');
  }
  if (rawText.length > 8_000_000) {
    throw new Error('备份文件超过 8MB 上限。');
  }
  let parsed;
  try {
    parsed = JSON.parse(rawText.replace(/^\uFEFF/, '').trim());
  } catch {
    throw new Error('备份不是有效的 JSON 文件。');
  }

  if (!parsed || parsed.schemaVersion !== 1 || parsed.canon !== CANON_ID || !Array.isArray(parsed.records)) {
    throw new Error('文件格式或版本不兼容，当前数据未改变。');
  }

  const incomingV1 = validateAndMigrateV1(parsed, false);
  const existingDates = new Set(curV1.records.map((r) => r.date));
  const migratedNotesByDate = new Map();
  const addedRecords = incomingV1.records
    .filter((r) => !existingDates.has(r.date))
    .map((r) => {
      const legacyNote = typeof r.note === 'string' ? r.note.trim() : '';
      if (legacyNote) {
        migratedNotesByDate.set(r.date, { text: legacyNote, updatedAt: r.updatedAt || new Date().toISOString() });
        return { ...r, note: '' };
      }
      return r;
    });
  const mergedV1 = addedRecords.length
    ? persistV1({ ...curV1, records: [...curV1.records, ...addedRecords] })
    : curV1;

  let mergedV2 = { ...curV2 };
  let restoredPlans = 0;
  let restoredNotes = 0;
  if (migratedNotesByDate.size > 0) {
    const nextRefl = { ...(mergedV2.reflections || {}) };
    for (const [dt, info] of migratedNotesByDate.entries()) {
      const curEntry = nextRefl[dt];
      const curText = typeof curEntry === 'string' ? curEntry.trim() : String(curEntry?.text || '').trim();
      if (!curText) {
        nextRefl[dt] = { text: info.text.slice(0, 8000), updatedAt: info.updatedAt };
      } else if (!curText.includes(info.text)) {
        nextRefl[dt] = { text: `${curText}\n${info.text}`.slice(0, 8000), updatedAt: info.updatedAt };
      }
    }
    mergedV2.reflections = nextRefl;
    persistV2(mergedV2);
  }

  if (parsed.personalV2 && typeof parsed.personalV2 === 'object') {
    const inc = parsed.personalV2;
    if (inc.highlights && typeof inc.highlights === 'object') {
      mergedV2.highlights = { ...inc.highlights, ...mergedV2.highlights };
    }
    if (Array.isArray(inc.textHighlights)) {
      const existingList = Array.isArray(mergedV2.textHighlights) ? [...mergedV2.textHighlights] : [];
      const existingIds = new Set(existingList.map((h) => h.id));
      for (const h of inc.textHighlights) {
        if (h && h.id && BOOK_MAP[h.bookId] && !existingIds.has(h.id)) {
          existingList.push(h);
          existingIds.add(h.id);
          if (String(h.note || '').trim()) restoredNotes += 1;
        }
      }
      mergedV2.textHighlights = existingList;
    }
    if (Array.isArray(inc.verseNotes)) {
      const noteIds = new Set(mergedV2.verseNotes.map((n) => n.id));
      for (const n of inc.verseNotes) {
        if (n && n.id && !noteIds.has(n.id)) {
          mergedV2.verseNotes.push(n);
          noteIds.add(n.id);
          restoredNotes += 1;
        }
      }
      mergedV2.verseNotes.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
    }
    if (Array.isArray(inc.bookmarks)) {
      const bmList = Array.isArray(mergedV2.bookmarks) ? [...mergedV2.bookmarks] : [];
      const bmKeys = new Set(bmList.map((b) => `${b.bookId}:${b.chapter}:${b.verse || 1}`));
      for (const bm of inc.bookmarks) {
        const key = bm && `${bm.bookId}:${bm.chapter}:${bm.verse || 1}`;
        if (bm && BOOK_MAP[bm.bookId] && !bmKeys.has(key)) {
          bmList.push(bm);
          bmKeys.add(key);
        }
      }
      mergedV2.bookmarks = bmList;
    }
    if (inc.reflections && typeof inc.reflections === 'object') {
      const nextRefl = { ...(mergedV2.reflections || {}) };
      for (const [dt, val] of Object.entries(inc.reflections)) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dt)) continue;
        const txt = typeof val === 'string' ? val : (val && typeof val.text === 'string' ? val.text : '');
        if (txt.trim() && !nextRefl[dt]) {
          nextRefl[dt] = { text: txt.slice(0, 8000), updatedAt: (val && val.updatedAt) || new Date().toISOString() };
        }
      }
      mergedV2.reflections = nextRefl;
    }
    if (Array.isArray(inc.browseHistory)) {
      const existingHist = Array.isArray(mergedV2.browseHistory) ? [...mergedV2.browseHistory] : [];
      const seenKey = new Set(existingHist.map((h) => `${h.date}:${h.bookId}:${h.chapter}`));
      for (const h of inc.browseHistory) {
        if (!h || !BOOK_MAP[h.bookId] || Number(h.chapter) < 1 || !/^\d{4}-\d{2}-\d{2}$/.test(String(h.date || ''))) continue;
        const k = `${h.date}:${h.bookId}:${h.chapter}`;
        if (!seenKey.has(k)) {
          seenKey.add(k);
          existingHist.push({
            bookId: h.bookId,
            chapter: Number(h.chapter),
            date: String(h.date),
            visitedAt: typeof h.visitedAt === 'string' ? h.visitedAt : ''
          });
        }
      }
      existingHist.sort((a, b) => (b.visitedAt || b.date).localeCompare(a.visitedAt || a.date));
      mergedV2.browseHistory = existingHist.slice(0, 300);
    }
    if (Array.isArray(inc.plans)) {
      const planIds = new Set(mergedV2.plans.map((p) => p.id));
      for (const p of inc.plans) {
        if (p && p.id && !planIds.has(p.id)) {
          mergedV2.plans.push(p);
          planIds.add(p.id);
          restoredPlans += 1;
        }
      }
      if (!mergedV2.activePlanId && mergedV2.plans.length) {
        mergedV2.activePlanId = mergedV2.plans[0].id;
      }
    }
    persistV2(mergedV2);
  }

  if (parsed.spiritualBooksState && typeof parsed.spiritualBooksState === 'object') {
    const bookRes = mergeBooksStateFromBackup(parsed.spiritualBooksState);
    restoredNotes += bookRes.restoredNotes || 0;
  }

  return {
    v1: mergedV1,
    v2: mergedV2,
    addedDays: addedRecords.length,
    skippedDays: incomingV1.records.length - addedRecords.length,
    restoredPlans,
    restoredNotes
  };
}


// ==================== v6.6.8 属灵书籍搜索记录持久化 ====================
const BOOK_SEARCH_HISTORY_KEY = 'tongxing-book-search-history-v1';
const BOOK_SEARCH_HISTORY_MAX = 15;

export function loadBookSearchHistory() {
  try {
    const raw = localStorage.getItem(BOOK_SEARCH_HISTORY_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    const seen = new Set();
    const cleaned = [];
    for (const item of arr) {
      const kw = String(item || '').trim();
      if (!kw || seen.has(kw)) continue;
      seen.add(kw);
      cleaned.push(kw);
      if (cleaned.length >= BOOK_SEARCH_HISTORY_MAX) break;
    }
    return cleaned;
  } catch {
    return [];
  }
}

export function addBookSearchHistory(keyword) {
  const kw = String(keyword || '').trim();
  if (!kw) return loadBookSearchHistory();
  const list = loadBookSearchHistory().filter((x) => x !== kw);
  list.unshift(kw);
  const trimmed = list.slice(0, BOOK_SEARCH_HISTORY_MAX);
  try {
    localStorage.setItem(BOOK_SEARCH_HISTORY_KEY, JSON.stringify(trimmed));
  } catch {}
  return trimmed;
}

export function removeBookSearchHistoryItem(keyword) {
  const kw = String(keyword || '').trim();
  const next = loadBookSearchHistory().filter((x) => x !== kw);
  try {
    localStorage.setItem(BOOK_SEARCH_HISTORY_KEY, JSON.stringify(next));
  } catch {}
  return next;
}

export function clearBookSearchHistory() {
  try {
    localStorage.removeItem(BOOK_SEARCH_HISTORY_KEY);
  } catch {}
  return [];
}
