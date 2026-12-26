/**
 * 《和合本》圣经分卷懒加载、IndexedDB 离线缓存与全文检索引擎。
 * - 按需请求 ./data/bible/01_gen.json ... 66_rev.json，首屏零阻塞
 * - 自动写入 IndexedDB (tongxing-bible-cuv-v1)，离线/弱网秒开
 * - 支持全本 / 旧约 / 新约多关键词极速检索
 */
import { BOOKS, BOOK_MAP } from './books-meta.js?v=738';

const IDB_NAME = 'tongxing-bible-cuv-v17';
const IDB_STORE = 'books';
const DATA_BASE = './data/bible/';
const DATA_VER = '?v=738';

const memBooks = new Map();
const inFlightBooks = new Map();
let indexMetaCache = null;
let ntOtQuotesCache = null;
let ntOtQuotesPromise = null;
let idbPromise = null;

function openBibleIdb() {
  if (idbPromise) return idbPromise;
  idbPromise = new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return idbPromise;
}

async function idbGetBook(id) {
  const db = await openBibleIdb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbPutBook(bookData) {
  const db = await openBibleIdb();
  if (!db || !bookData?.id) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(bookData);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

/** 加载 66 卷章节字数/节数索引（用于智能均分自定义读经计划） */
export async function loadBibleIndex() {
  if (indexMetaCache) return indexMetaCache;
  try {
    const res = await fetch(`${DATA_BASE}index.json${DATA_VER}`, { cache: 'no-cache' });
    if (res.ok) {
      indexMetaCache = await res.json();
      return indexMetaCache;
    }
  } catch {
    // 降级使用静态章数估算
  }
  return null;
}

/** 加载新约引用旧约经文静态索引（离线可用，兼容根级平铺对象与 .quotes 包装结构） */
export async function loadNtOtQuotes() {
  if (ntOtQuotesCache) return ntOtQuotesCache;
  if (ntOtQuotesPromise) return ntOtQuotesPromise;
  ntOtQuotesPromise = (async () => {
    try {
      const res = await fetch(`${DATA_BASE}nt-ot-quotes.json${DATA_VER}`, { cache: 'default' });
      if (res.ok) {
        const data = await res.json();
        const rawMap =
          data && typeof data.quotes === 'object' && data.quotes && !Array.isArray(data.quotes)
            ? data.quotes
            : data && typeof data === 'object' && !Array.isArray(data)
              ? data
              : {};
        ntOtQuotesCache = rawMap;
        return ntOtQuotesCache;
      }
    } catch {
      // 离线且未缓存时静默降级为空映射，不影响正常读经
    }
    return {};
  })().finally(() => {
    ntOtQuotesPromise = null;
  });
  return ntOtQuotesPromise;
}

function isValidBookPayload(data, meta) {
  return Boolean(
    data &&
    Array.isArray(data.chapters) &&
    data.chapters.length === meta.chapters &&
    data.chapters.every((ch) => Array.isArray(ch) && ch.length > 0)
  );
}

async function fetchBookJsonWithRetry(url, metaName, maxAttempts = 2) {
  let lastErr = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch(url, { cache: 'default' });
      if (!res.ok) {
        throw new Error(`加载《${metaName}》经文失败（HTTP ${res.status}）`);
      }
      return await res.json();
    } catch (err) {
      lastErr = err;
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 320 * attempt));
      }
    }
  }
  throw lastErr || new Error(`加载《${metaName}》经文失败，请检查网络后重试。`);
}

/** 按卷懒加载整卷经文（内存缓存 -> 并发去重 -> IndexedDB -> 网络按卷 JSON 自动重试） */
export async function loadBook(bookId) {
  const normId = String(bookId || '').trim().toUpperCase();
  const meta = BOOK_MAP[normId];
  if (!meta) throw new Error('未知书卷：' + bookId);

  if (memBooks.has(normId)) {
    return memBooks.get(normId);
  }
  if (inFlightBooks.has(normId)) {
    return inFlightBooks.get(normId);
  }

  const task = (async () => {
    const cached = await idbGetBook(normId);
    if (
      cached &&
      cached.version === 'CUV-JD-V3' &&
      isValidBookPayload(cached, meta) &&
      Array.isArray(cached.chapterBlocks)
    ) {
      memBooks.set(normId, cached);
      return cached;
    }

    try {
      const data = await fetchBookJsonWithRetry(`${DATA_BASE}${meta.file}${DATA_VER}`, meta.name, 2);
      if (!isValidBookPayload(data, meta)) {
        throw new Error(`《${meta.name}》经文数据不完整，请稍后重试。`);
      }
      memBooks.set(normId, data);
      idbPutBook(data);
      return data;
    } catch (netErr) {
      // 弱网/断网时若 IndexedDB 中存在结构完整的旧版缓存，兜底使用，避免白屏卡死
      if (cached && isValidBookPayload(cached, meta)) {
        memBooks.set(normId, cached);
        return cached;
      }
      throw netErr;
    }
  })().finally(() => {
    inFlightBooks.delete(normId);
  });

  inFlightBooks.set(normId, task);
  return task;
}

/** 加载指定书卷与单章经文，并做严格章号与正文非空校验 */
export async function loadChapter(bookId, chapterNum) {
  const normId = String(bookId || '').trim().toUpperCase();
  const chNum = Math.round(Number(chapterNum));
  const book = await loadBook(normId);
  const idx = chNum - 1;
  if (!Number.isInteger(chNum) || idx < 0 || idx >= book.chapters.length) {
    throw new Error(`${book.name}没有第 ${chapterNum} ${book.unit}`);
  }
  const verses = book.chapters[idx];
  if (!Array.isArray(verses) || verses.length === 0) {
    throw new Error(`《${book.name}》第 ${chNum} ${book.unit}正文数据异常，请点击重新加载`);
  }
  return {
    book,
    chapter: chNum,
    verses, // [[verseNo, plainText, vLabel?], ...]
    blocks: Array.isArray(book.chapterBlocks?.[idx]) ? book.chapterBlocks[idx] : []
  };
}

/**
 * 全文搜索《和合本》经文
 * @param {string} query 关键词（支持空格分隔多个词同时命中）
 * @param {'all'|'旧约'|'新约'} scope 搜索范围
 * @param {(done:number, total:number)=>void} onProgress 加载进度回调
 * @param {number} limit 最大返回条数
 */
export async function searchBible(query, scope = 'all', onProgress = null, limit = 150) {
  const keywords = String(query || '')
    .replace(/\u3000/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!keywords.length) return { totalMatches: 0, results: [] };

  const targetBooks = BOOKS.filter((b) => scope === 'all' || b.testament === scope);
  let loadedCount = 0;

  // 并发 6 路预热所需书卷至内存/IndexedDB
  let cursor = 0;
  async function worker() {
    while (cursor < targetBooks.length) {
      const b = targetBooks[cursor++];
      await loadBook(b.id);
      loadedCount += 1;
      if (onProgress) onProgress(loadedCount, targetBooks.length);
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, targetBooks.length) }, () => worker()));

  const results = [];
  let totalMatches = 0;

  for (const b of targetBooks) {
    const bookData = memBooks.get(b.id);
    if (!bookData) continue;
    for (let chIdx = 0; chIdx < bookData.chapters.length; chIdx++) {
      const verses = bookData.chapters[chIdx];
      for (let vIdx = 0; vIdx < verses.length; vIdx++) {
        const [vNum, vText] = verses[vIdx];
        const matchTarget = vText.replace(/\u3000/g, '');
        if (keywords.every((kw) => matchTarget.includes(kw))) {
          totalMatches += 1;
          if (results.length < limit) {
            results.push({
              bookId: b.id,
              bookName: b.name,
              abbr: b.abbr,
              unit: b.unit,
              chapter: chIdx + 1,
              verse: vNum,
              text: vText
            });
          }
        }
      }
    }
  }

  return { totalMatches, results, keywords };
}

/** 统计当前已离线缓存到 IndexedDB 的书卷数量 */
export async function countCachedBooks() {
  const db = await openBibleIdb();
  if (!db) return memBooks.size;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).count();
      req.onsuccess = () => resolve(req.result || 0);
      req.onerror = () => resolve(memBooks.size);
    } catch {
      resolve(memBooks.size);
    }
  });
}

/** 一键下载缓存整本 66 卷《和合本》至本地 IndexedDB 供纯离线灵修使用 */
export async function cacheEntireBibleOffline(onProgress) {
  let done = 0;
  let cursor = 0;
  async function worker() {
    while (cursor < BOOKS.length) {
      const b = BOOKS[cursor++];
      await loadBook(b.id);
      done += 1;
      if (onProgress) onProgress(done, BOOKS.length);
    }
  }
  await Promise.all(Array.from({ length: 6 }, () => worker()));
  return done;
}
