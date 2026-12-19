/**
 * 属灵书库核心数据引擎：
 * - 多源免 VPN 竞速拉取（本地同源 / Android 原生国内多源代理 / 公网镜像自动回退）
 * - 自动 Gzip 解压 + IndexedDB 永久离线缓存（首开一次，后续 0ms 离线秒翻章）
 * - 独立轻量续读进度定位（仅记录上次读到的章节与滚动位置，完全不写入圣经打卡记录）
 * - 纯前端原生 EPUB / TXT 本地电子书导入解析
 */

import { BOOK_ID_MIGRATION_MAP, resolveCanonicalBookId } from './books-id-migration.js?v=686';
import { normalizeHlColor } from './text-annotator.js?v=686';

export { BOOK_ID_MIGRATION_MAP, resolveCanonicalBookId };

const IDB_NAME = 'tongxing-spiritual-books-v1';
const IDB_STORE = 'books';
const REMOTE_CATALOG_IDB_KEY = '__remote_catalog__';
const STATE_KEY = 'tongxing-books-reader-v1';
const SOURCES_KEY = 'tongxing-books-sources-v1';

/** 默认在线书库镜像列表（APK 内自动优先走原生代理免 CORS，国内可补充 Gitee / GitCode 仓库） */
export const DEFAULT_REMOTE_SOURCES = [
  'https://manna-spiritual-books.netlify.app'
];

let idbPromise = null;
let catalogCache = null;
let lastCatalogSyncAt = 0;
const memBookCache = new Map();

function openBooksIdb() {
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

async function idbGet(id) {
  const db = await openBooksIdb();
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

async function idbPut(bookObj) {
  const db = await openBooksIdb();
  if (!db || !bookObj?.id) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(bookObj);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function idbDelete(id) {
  const db = await openBooksIdb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function listCachedBookIds() {
  const db = await openBooksIdb();
  if (!db) return new Set([...memBookCache.keys()]);
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).getAllKeys();
      req.onsuccess = () => {
        const keys = Array.isArray(req.result) ? req.result.filter((k) => k !== REMOTE_CATALOG_IDB_KEY) : [];
        resolve(new Set(keys));
      };
      req.onerror = () => resolve(new Set());
    } catch {
      resolve(new Set());
    }
  });
}

export async function removeCachedBook(bookId) {
  memBookCache.delete(bookId);
  await idbDelete(bookId);
  if (window.AndroidHost && typeof window.AndroidHost.clearBookCacheItem === 'function') {
    try { window.AndroidHost.clearBookCacheItem(bookId); } catch {}
  }
}

export async function clearAllRemoteBookCache() {
  const state = loadBooksLocalState();
  const localIds = new Set((state.localBooks || []).map((b) => b.id));
  const allIds = await listCachedBookIds();
  for (const id of allIds) {
    if (!localIds.has(id)) {
      memBookCache.delete(id);
      await idbDelete(id);
    }
  }
  if (window.AndroidHost && typeof window.AndroidHost.clearBookCacheAll === 'function') {
    try { window.AndroidHost.clearBookCacheAll(); } catch {}
  }
}

/* ==================== 独立续读定位、旧重复 ID 无损迁移与字符级高亮存储（绝不写入圣经打卡记录） ==================== */

const SHELF_STATUS_RANK = { want: 1, reading: 2, done: 3 };

/**
 * 将本地状态中可能残留的旧重复书籍 ID（removedBookId）无缝迁移合并到唯一主条目（canonicalBookId）。
 * 保证阅读进度、书架、书签、旧整段划线/笔记及新版字符级高亮/笔记 100% 不丢失且跨分类实时互通。
 */
function migrateBooksLocalStateInPlace(st) {
  let changed = false;

  // 1. positions：保留 updatedAt 更新的进度
  const nextPositions = {};
  for (const [rawId, pos] of Object.entries(st.positions || {})) {
    if (!rawId || !pos) continue;
    const cid = resolveCanonicalBookId(rawId);
    if (cid !== rawId) changed = true;
    const prev = nextPositions[cid];
    if (!prev || String(pos.updatedAt || '') > String(prev.updatedAt || '')) {
      nextPositions[cid] = { ...pos };
    }
  }
  st.positions = nextPositions;

  // 2. recent：重映射 id 并按唯一主 id 去重（保留最新）
  const seenRecent = new Set();
  const nextRecent = [];
  const sortedRecent = [...(st.recent || [])].sort((a, b) =>
    String(b?.updatedAt || '').localeCompare(String(a?.updatedAt || ''))
  );
  for (const item of sortedRecent) {
    if (!item || !item.id) continue;
    const cid = resolveCanonicalBookId(item.id);
    if (cid !== item.id) changed = true;
    if (seenRecent.has(cid)) {
      changed = true;
      continue;
    }
    seenRecent.add(cid);
    nextRecent.push({ ...item, id: cid });
  }
  st.recent = nextRecent.slice(0, 30);

  // 3. shelf：合并置顶、最高阅读状态、最早加入时间与最新更新时间
  const nextShelf = {};
  for (const [rawId, item] of Object.entries(st.shelf || {})) {
    if (!rawId || !item) continue;
    const cid = resolveCanonicalBookId(rawId);
    if (cid !== rawId || item.id !== cid) changed = true;
    const prev = nextShelf[cid];
    if (!prev) {
      nextShelf[cid] = { ...item, id: cid };
    } else {
      const prevRank = SHELF_STATUS_RANK[prev.status] || 1;
      const curRank = SHELF_STATUS_RANK[item.status] || 1;
      nextShelf[cid] = {
        ...prev,
        ...item,
        id: cid,
        t: String(item.updatedAt || '') >= String(prev.updatedAt || '') ? (item.t || prev.t) : (prev.t || item.t),
        a: item.a || prev.a || '',
        topic: prev.topic || item.topic || '',
        status: curRank >= prevRank ? (item.status || prev.status) : prev.status,
        pinned: Boolean(prev.pinned || item.pinned),
        addedAt: prev.addedAt && item.addedAt
          ? (prev.addedAt < item.addedAt ? prev.addedAt : item.addedAt)
          : (prev.addedAt || item.addedAt || ''),
        updatedAt: String(item.updatedAt || '') > String(prev.updatedAt || '') ? item.updatedAt : prev.updatedAt
      };
    }
  }
  st.shelf = nextShelf;

  // 4. highlights（旧版整段划线）：迁移 bookId 与 key
  const nextHighlights = {};
  for (const [rawKey, h] of Object.entries(st.highlights || {})) {
    if (!h || !h.bookId) continue;
    const cid = resolveCanonicalBookId(h.bookId);
    const nKey = `${cid}:${Number(h.chIdx) || 0}:${Number(h.pIdx) || 0}`;
    if (cid !== h.bookId || nKey !== rawKey) changed = true;
    const prev = nextHighlights[nKey];
    if (!prev || String(h.updatedAt || '') > String(prev.updatedAt || '')) {
      nextHighlights[nKey] = { ...h, key: nKey, bookId: cid };
    }
  }
  st.highlights = nextHighlights;

  // 5. textHighlights（v6.6.7 字符级选词/选句高亮与笔记）：迁移 bookId 并规范化颜色
  const seenHlIds = new Set();
  const nextTextHls = [];
  for (const item of st.textHighlights || []) {
    if (!item || !item.bookId) continue;
    const cid = resolveCanonicalBookId(item.bookId);
    const normColor = normalizeHlColor(item.color);
    if (cid !== item.bookId || normColor !== item.color) changed = true;
    const id = item.id || `bhl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    if (seenHlIds.has(id)) {
      changed = true;
      continue;
    }
    seenHlIds.add(id);
    nextTextHls.push({
      ...item,
      id,
      groupId: item.groupId || id,
      bookId: cid,
      color: normColor
    });
  }
  st.textHighlights = nextTextHls;

  // 6. notes（旧版整段笔记 & 全书读后感）：迁移 bookId
  const nextNotes = [];
  const seenNoteIds = new Set();
  for (const n of st.notes || []) {
    if (!n || !n.bookId) continue;
    const cid = resolveCanonicalBookId(n.bookId);
    if (cid !== n.bookId) changed = true;
    const nid = n.id || `bn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    if (seenNoteIds.has(nid)) continue;
    seenNoteIds.add(nid);
    nextNotes.push({ ...n, id: nid, bookId: cid });
  }
  st.notes = nextNotes;

  // 7. bookmarks：迁移 bookId 并按 (bookId, chIdx, scrollRatio) 去重
  const nextBookmarks = [];
  const seenBmKeys = new Set();
  for (const bm of st.bookmarks || []) {
    if (!bm || !bm.bookId) continue;
    const cid = resolveCanonicalBookId(bm.bookId);
    if (cid !== bm.bookId) changed = true;
    const dedupKey = `${cid}:${Number(bm.chIdx) || 0}:${Math.round((Number(bm.scrollRatio) || 0) * 50)}`;
    if (seenBmKeys.has(dedupKey)) {
      changed = true;
      continue;
    }
    seenBmKeys.add(dedupKey);
    nextBookmarks.push({ ...bm, bookId: cid });
  }
  st.bookmarks = nextBookmarks;

  return changed;
}

export function loadBooksLocalState() {
  let st = { recent: [], positions: {}, localBooks: [], shelf: {}, highlights: {}, textHighlights: [], notes: [], bookmarks: [] };
  try {
    const raw = localStorage.getItem(STATE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      st = {
        recent: Array.isArray(parsed.recent) ? parsed.recent : [],
        positions: parsed.positions && typeof parsed.positions === 'object' ? parsed.positions : {},
        localBooks: Array.isArray(parsed.localBooks) ? parsed.localBooks : [],
        shelf: parsed.shelf && typeof parsed.shelf === 'object' ? parsed.shelf : {},
        highlights: parsed.highlights && typeof parsed.highlights === 'object' ? parsed.highlights : {},
        textHighlights: Array.isArray(parsed.textHighlights) ? parsed.textHighlights : [],
        notes: Array.isArray(parsed.notes) ? parsed.notes : [],
        bookmarks: Array.isArray(parsed.bookmarks) ? parsed.bookmarks : []
      };
    }
  } catch {}
  if (migrateBooksLocalStateInPlace(st)) {
    saveBooksLocalState(st);
  }
  return st;
}

/** 供应用启动时主动执行一次书库旧重复 ID 迁移校验 */
export function migrateBooksLocalState() {
  return loadBooksLocalState();
}

/** 使用清洗后的目录同步更新本地书架/最近阅读/笔记中缓存的纯净书名与规范作者 */
export function syncStoredBookTitlesFromCatalog(catalog) {
  if (!catalog || !Array.isArray(catalog.books) || !catalog.books.length) return;
  const byId = new Map(catalog.books.map((b) => [b.id, b]));
  const st = loadBooksLocalState();
  let changed = false;

  for (const r of st.recent || []) {
    const meta = byId.get(r.id);
    if (meta && (r.t !== meta.t || r.a !== meta.a)) {
      r.t = meta.t;
      r.a = meta.a;
      changed = true;
    }
  }
  for (const item of Object.values(st.shelf || {})) {
    const meta = byId.get(item.id);
    if (meta && (item.t !== meta.t || item.a !== meta.a)) {
      item.t = meta.t;
      item.a = meta.a;
      changed = true;
    }
  }
  for (const h of Object.values(st.highlights || {})) {
    const meta = byId.get(h.bookId);
    if (meta && (h.bookTitle !== meta.t || h.bookAuthor !== meta.a)) {
      h.bookTitle = meta.t;
      h.bookAuthor = meta.a;
      changed = true;
    }
  }
  for (const h of st.textHighlights || []) {
    const meta = byId.get(h.bookId);
    if (meta && (h.bookTitle !== meta.t || h.bookAuthor !== meta.a)) {
      h.bookTitle = meta.t;
      h.bookAuthor = meta.a;
      changed = true;
    }
  }
  for (const n of st.notes || []) {
    const meta = byId.get(n.bookId);
    if (meta && (n.bookTitle !== meta.t || n.bookAuthor !== meta.a)) {
      n.bookTitle = meta.t;
      n.bookAuthor = meta.a;
      changed = true;
    }
  }
  for (const bm of st.bookmarks || []) {
    const meta = byId.get(bm.bookId);
    if (meta && bm.bookTitle !== meta.t) {
      bm.bookTitle = meta.t;
      changed = true;
    }
  }

  if (changed) saveBooksLocalState(st);
}

function saveBooksLocalState(st) {
  try {
    localStorage.setItem(STATE_KEY, JSON.stringify(st));
  } catch {}
}

/** 仅保存纯阅读器续读位置（不计入任何读经统计或打卡记录） */
export function saveBookReadingPosition(bookMeta, chIdx, totalCh, scrollRatio = 0, chTitle = '') {
  if (!bookMeta?.id) return;
  const canonicalId = resolveCanonicalBookId(bookMeta.id);
  const st = loadBooksLocalState();
  const safeIdx = Math.max(0, Math.min(Math.max(0, totalCh - 1), Number(chIdx) || 0));
  const safeRatio = Math.max(0, Math.min(1, Number(scrollRatio) || 0));
  const nowIso = new Date().toISOString();

  st.positions[canonicalId] = {
    chIdx: safeIdx,
    totalCh: Math.max(1, Number(totalCh) || 1),
    scrollRatio: Math.round(safeRatio * 1000) / 1000,
    chTitle: chTitle || '',
    updatedAt: nowIso
  };

  const entry = {
    id: canonicalId,
    t: bookMeta.t || bookMeta.title || '未命名书籍',
    a: bookMeta.a || bookMeta.author || '',
    chIdx: safeIdx,
    totalCh: Math.max(1, Number(totalCh) || 1),
    chTitle: chTitle || '',
    updatedAt: nowIso
  };
  st.recent = [entry, ...st.recent.filter((x) => x.id !== canonicalId)].slice(0, 30);
  if (!st.shelf[canonicalId]) {
    st.shelf[canonicalId] = {
      id: canonicalId,
      t: entry.t,
      a: entry.a,
      topic: bookMeta.topic || bookMeta.c || '',
      status: 'reading',
      pinned: false,
      addedAt: nowIso,
      updatedAt: nowIso
    };
  } else {
    st.shelf[canonicalId].t = entry.t;
    st.shelf[canonicalId].a = entry.a;
    st.shelf[canonicalId].updatedAt = nowIso;
    if (!st.shelf[canonicalId].status || st.shelf[canonicalId].status === 'want') {
      st.shelf[canonicalId].status = 'reading';
    }
  }
  saveBooksLocalState(st);
}

export function getBookReadingPosition(bookId) {
  const cid = resolveCanonicalBookId(bookId);
  const st = loadBooksLocalState();
  return st.positions[cid] || { chIdx: 0, totalCh: 1, scrollRatio: 0, chTitle: '' };
}

export function removeFromRecentBooks(bookId) {
  const cid = resolveCanonicalBookId(bookId);
  const st = loadBooksLocalState();
  st.recent = st.recent.filter((x) => x.id !== cid);
  saveBooksLocalState(st);
}

export function deleteLocalImportedBook(bookId) {
  const st = loadBooksLocalState();
  st.localBooks = st.localBooks.filter((x) => x.id !== bookId);
  st.recent = st.recent.filter((x) => x.id !== bookId);
  delete st.positions[bookId];
  delete st.shelf[bookId];
  saveBooksLocalState(st);
  removeCachedBook(bookId);
}

/* ==================== 在线书源地址管理（支持国内 Gitee/GitCode 多源免 VPN） ==================== */

export function normalizeSourceBaseUrl(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

export function getConfiguredBookSources() {
  let list = [];
  try {
    const raw = localStorage.getItem(SOURCES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        list = parsed.map(normalizeSourceBaseUrl).filter((u) => /^https?:\/\//i.test(u));
      }
    }
  } catch {}
  if (!list.length && window.AndroidHost && typeof window.AndroidHost.getBookSources === 'function') {
    try {
      const nativeRaw = window.AndroidHost.getBookSources();
      const parsed = JSON.parse(nativeRaw || '[]');
      if (Array.isArray(parsed)) {
        list = parsed.map(normalizeSourceBaseUrl).filter((u) => /^https?:\/\//i.test(u));
      }
    } catch {}
  }
  const merged = [...new Set([...list, ...DEFAULT_REMOTE_SOURCES])].filter(
    (u) => u !== 'https://tongxing-dujing-bible.netlify.app/data/books'
  );
  return merged;
}

export function setConfiguredBookSources(urls) {
  const cleaned = [...new Set((urls || []).map(normalizeSourceBaseUrl).filter((u) => /^https?:\/\//i.test(u)))];
  const finalUrls = cleaned.length ? cleaned : [...DEFAULT_REMOTE_SOURCES];
  try {
    localStorage.setItem(SOURCES_KEY, JSON.stringify(finalUrls));
  } catch {}
  if (window.AndroidHost && typeof window.AndroidHost.setBookSources === 'function') {
    try {
      window.AndroidHost.setBookSources(JSON.stringify(finalUrls));
    } catch {}
  }
  return finalUrls;
}

function isNativeApkHost() {
  return Boolean(window.AndroidHost || location.hostname === 'appassets.local');
}

/** 当前 APK 是否已内置全量离线书库 */
export function isBundledFullLibrary() {
  try {
    if (window.AndroidHost && typeof window.AndroidHost.isBundledFullLibrary === 'function') {
      return Boolean(window.AndroidHost.isBundledFullLibrary());
    }
  } catch {}
  return false;
}

/** 兼容旧版手机浏览器的 Promise.any 实现 */
function firstFulfilled(promises) {
  return new Promise((resolve, reject) => {
    const list = Array.from(promises || []);
    if (!list.length) {
      reject(new Error('无可用请求'));
      return;
    }
    let pending = list.length;
    const errors = [];
    list.forEach((p, idx) => {
      Promise.resolve(p).then(
        (val) => resolve(val),
        (err) => {
          errors[idx] = err;
          pending -= 1;
          if (pending === 0) {
            reject(errors[0] || new Error('所有书源均请求失败'));
          }
        }
      );
    });
  });
}

/* ==================== 零依赖纯 JS RFC-1951/1952 Deflate/Gzip 解压兜底 ==================== */
const INFLATE_CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
const INFLATE_LEN_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31,
  35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258
];
const INFLATE_LEN_EXTRA = [
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2,
  3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0
];
const INFLATE_DIST_BASE = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193,
  257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577
];
const INFLATE_DIST_EXTRA = [
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6,
  7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13
];

function buildHuffTable(lengths, count) {
  let maxBits = 0;
  const blCount = new Int32Array(16);
  for (let i = 0; i < count; i++) {
    const len = lengths[i];
    if (len > 0) {
      blCount[len]++;
      if (len > maxBits) maxBits = len;
    }
  }
  if (maxBits === 0) return { table: new Int32Array(1), maxBits: 1 };
  const nextCode = new Int32Array(16);
  let code = 0;
  for (let bits = 1; bits <= maxBits; bits++) {
    code = (code + blCount[bits - 1]) << 1;
    nextCode[bits] = code;
  }
  const size = 1 << maxBits;
  const table = new Int32Array(size);
  table.fill(-1);
  for (let sym = 0; sym < count; sym++) {
    const len = lengths[sym];
    if (len === 0) continue;
    let c = nextCode[len]++;
    // 反转低 len 位以便按 LSB-first 查表
    let rev = 0;
    for (let b = 0; b < len; b++) {
      rev = (rev << 1) | (c & 1);
      c >>>= 1;
    }
    const entry = (sym << 5) | len;
    const step = 1 << len;
    for (let idx = rev; idx < size; idx += step) {
      table[idx] = entry;
    }
  }
  return { table, maxBits };
}

let FIXED_LIT_TABLE = null;
let FIXED_DIST_TABLE = null;

function ensureFixedTables() {
  if (FIXED_LIT_TABLE) return;
  const litLens = new Uint8Array(288);
  for (let i = 0; i <= 143; i++) litLens[i] = 8;
  for (let i = 144; i <= 255; i++) litLens[i] = 9;
  for (let i = 256; i <= 279; i++) litLens[i] = 7;
  for (let i = 280; i <= 287; i++) litLens[i] = 8;
  FIXED_LIT_TABLE = buildHuffTable(litLens, 288);
  const distLens = new Uint8Array(32);
  distLens.fill(5);
  FIXED_DIST_TABLE = buildHuffTable(distLens, 32);
}

/** 纯 JS 解压 raw deflate (RFC-1951)，兼容所有旧版 Android WebView / 微信 / iOS Safari */
function inflateRawJs(src) {
  let pos = 0;
  let bitBuf = 0;
  let bitCnt = 0;

  function ensureBits(n) {
    while (bitCnt < n) {
      if (pos >= src.length) throw new Error('压缩数据提前结束');
      bitBuf |= src[pos++] << bitCnt;
      bitCnt += 8;
    }
  }
  function readBits(n) {
    if (n === 0) return 0;
    ensureBits(n);
    const val = bitBuf & ((1 << n) - 1);
    bitBuf >>>= n;
    bitCnt -= n;
    return val;
  }
  function readSym(ht) {
    while (bitCnt < ht.maxBits && pos < src.length) {
      bitBuf |= src[pos++] << bitCnt;
      bitCnt += 8;
    }
    const entry = ht.table[bitBuf & ((1 << ht.maxBits) - 1)];
    if (entry < 0) throw new Error('无效的 Huffman 编码');
    const len = entry & 31;
    bitBuf >>>= len;
    bitCnt -= len;
    return entry >>> 5;
  }

  let out = new Uint8Array(Math.max(1024, src.length * 4));
  let outPos = 0;
  function grow(need) {
    if (outPos + need <= out.length) return;
    let nextLen = out.length * 2;
    while (nextLen < outPos + need) nextLen *= 2;
    const next = new Uint8Array(nextLen);
    next.set(out.subarray(0, outPos));
    out = next;
  }

  let bfinal = 0;
  while (!bfinal) {
    bfinal = readBits(1);
    const btype = readBits(2);
    if (btype === 0) {
      bitBuf = 0;
      bitCnt = 0;
      if (pos + 4 > src.length) throw new Error('无压缩块损坏');
      const len = src[pos] | (src[pos + 1] << 8);
      pos += 4;
      grow(len);
      out.set(src.subarray(pos, pos + len), outPos);
      pos += len;
      outPos += len;
    } else if (btype === 1 || btype === 2) {
      let litHt;
      let distHt;
      if (btype === 1) {
        ensureFixedTables();
        litHt = FIXED_LIT_TABLE;
        distHt = FIXED_DIST_TABLE;
      } else {
        const hlit = readBits(5) + 257;
        const hdist = readBits(5) + 1;
        const hclen = readBits(4) + 4;
        const clLens = new Uint8Array(19);
        for (let i = 0; i < hclen; i++) clLens[INFLATE_CL_ORDER[i]] = readBits(3);
        const clHt = buildHuffTable(clLens, 19);
        const total = hlit + hdist;
        const allLens = new Uint8Array(total);
        let idx = 0;
        while (idx < total) {
          const sym = readSym(clHt);
          if (sym < 16) {
            allLens[idx++] = sym;
          } else if (sym === 16) {
            const rep = readBits(2) + 3;
            const prev = idx > 0 ? allLens[idx - 1] : 0;
            for (let r = 0; r < rep && idx < total; r++) allLens[idx++] = prev;
          } else if (sym === 17) {
            const rep = readBits(3) + 3;
            idx += rep;
          } else if (sym === 18) {
            const rep = readBits(7) + 11;
            idx += rep;
          }
        }
        litHt = buildHuffTable(allLens.subarray(0, hlit), hlit);
        distHt = buildHuffTable(allLens.subarray(hlit, total), hdist);
      }

      while (true) {
        const sym = readSym(litHt);
        if (sym < 256) {
          grow(1);
          out[outPos++] = sym;
        } else if (sym === 256) {
          break;
        } else {
          const lIdx = sym - 257;
          const length = INFLATE_LEN_BASE[lIdx] + readBits(INFLATE_LEN_EXTRA[lIdx]);
          const dSym = readSym(distHt);
          const dist = INFLATE_DIST_BASE[dSym] + readBits(INFLATE_DIST_EXTRA[dSym]);
          grow(length);
          let copySrc = outPos - dist;
          for (let i = 0; i < length; i++) {
            out[outPos++] = out[copySrc++];
          }
        }
      }
    } else {
      throw new Error('不支持的 Deflate 压缩块类型');
    }
  }
  return out.subarray(0, outPos);
}

/** 纯 JS 解压标准 Gzip (RFC-1952) */
function gunzipJs(bytes) {
  if (bytes.length < 18 || bytes[0] !== 0x1f || bytes[1] !== 0x8b || bytes[2] !== 8) {
    throw new Error('非有效 Gzip 书包');
  }
  const flg = bytes[3];
  let offset = 10;
  if (flg & 4) {
    const xlen = bytes[offset] | (bytes[offset + 1] << 8);
    offset += 2 + xlen;
  }
  if (flg & 8) {
    while (offset < bytes.length && bytes[offset] !== 0) offset++;
    offset++;
  }
  if (flg & 16) {
    while (offset < bytes.length && bytes[offset] !== 0) offset++;
    offset++;
  }
  if (flg & 2) offset += 2;
  return inflateRawJs(bytes.subarray(offset, bytes.length - 8));
}

/** 通用二进制/JSON 解压读取（兼容已由服务端自动解压的 JSON、DecompressionStream 与纯 JS Gzip 解压兜底） */
async function decodeBookResponse(resp) {
  const buf = await resp.arrayBuffer();
  const bytes = new Uint8Array(buf);
  if (bytes.length < 2) throw new Error('书包内容为空');

  // 检测 Gzip 魔数 0x1F 0x8B
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    // 优先使用原生 DecompressionStream（若浏览器支持且 Blob.stream 可用）
    if (typeof DecompressionStream !== 'undefined' && typeof Blob !== 'undefined' && typeof Blob.prototype.stream === 'function') {
      try {
        const ds = new DecompressionStream('gzip');
        const stream = new Blob([bytes]).stream().pipeThrough(ds);
        const text = await new Response(stream).text();
        return JSON.parse(text);
      } catch {
        // 降级到纯 JS 解压兜底
      }
    }
    const plain = gunzipJs(bytes);
    const text = new TextDecoder('utf-8').decode(plain);
    return JSON.parse(text);
  }
  const text = new TextDecoder('utf-8').decode(bytes);
  return JSON.parse(text);
}

async function fetchWithTimeout(url, timeoutMs = 12000) {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const resp = await fetch(url, { cache: 'no-cache', signal: ctrl?.signal });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return resp;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/* ==================== 书库目录加载与在线书籍多源拉取 ==================== */

function isValidCatalog(obj) {
  return Boolean(obj && Array.isArray(obj.books) && obj.books.length > 0);
}

function normalizeCatalogVersionKey(ver) {
  return String(ver || '').trim().replace(/[.\-_\s]/g, '').toLowerCase();
}

function isRemoteCatalogNewer(candidate, current) {
  if (!isValidCatalog(candidate)) return false;
  if (!isValidCatalog(current)) return true;
  const vNew = normalizeCatalogVersionKey(candidate.version);
  const vCur = normalizeCatalogVersionKey(current.version);
  // 严格按规范化时间戳版本号单调递增判断，严禁云端旧版本书目倒覆写本地较新书目
  if (vNew && vCur) {
    return vNew > vCur;
  }
  return Boolean(vNew && !vCur);
}

function sanitizeBookTitleAndAuthor(b, bundledById) {
  if (!b || typeof b !== 'object') return;
  if (b.id === 'b_guide_recommend') {
    b.tp = [];
    b.ts = [];
    return;
  }
  const bundled = bundledById?.get(b.id);
  if (bundled) {
    if (bundled.t) b.t = bundled.t;
    if (typeof bundled.a === 'string') b.a = bundled.a;
    return;
  }
  let t = String(b.t || '').trim();
  let a = String(b.a || '').trim();
  // 去掉书名前置序号（保留 1995年/2019/102本 等真实书名数字）
  if (/^\d{1,2}(?!\d|年|本|集|册|卷|篇|题|个|首)/.test(t)) {
    const stripped = t.replace(/^\d{1,2}[\s.、\-—–]*/, '').trim();
    if (stripped.length >= 2) t = stripped;
  }
  // 分离「作者-书名」「作者：书名」「作者 书名」「【作者】书名」
  const mBrk = t.match(/^[【\[]([^】\]]{2,8})[】\]]\s*(.+)$/);
  if (mBrk && mBrk[2].trim().length >= 2) {
    if (!a) a = mBrk[1].trim();
    t = mBrk[2].trim();
  }
  if (a && a.length >= 2 && t.startsWith(a) && t.length > a.length) {
    const after = t.slice(a.length);
    const mSep = after.match(/^[\s\u3000\-—–:：/·•]+(.+)$/);
    if (mSep && mSep[1].trim().length >= 2 && !/^(传记|自传|生平)/.test(mSep[1].trim())) {
      t = mSep[1].trim();
    } else {
      const mBook = after.trim().match(/^《([^》]+)》?$/);
      if (mBook && mBook[1].trim().length >= 2) {
        t = mBook[1].trim();
      }
    }
  }
  if (t.startsWith('《') && t.endsWith('》') && t.indexOf('《', 1) === -1 && t.indexOf('》') === t.length - 1) {
    t = t.slice(1, -1).trim();
  }
  b.t = t;
  b.a = a;
}

let bundledCatalogSnapshot = null;

function normalizeCatalogData(data, bundledData) {
  if (!data || typeof data !== 'object') return data;
  const refBundled = bundledData || bundledCatalogSnapshot;
  const bundledById = Array.isArray(refBundled?.books)
    ? new Map(refBundled.books.map((b) => [b.id, b]))
    : null;
  const guideOrderMap = data.topicOrder || refBundled?.topicOrder || null;
  const guideTreeOrder = (refBundled?.topicTree || []).map((t) => t.name);
  if (Array.isArray(data.books)) {
    for (const b of data.books) {
      sanitizeBookTitleAndAuthor(b, bundledById);
    }
  }
  if (guideOrderMap) {
    data.topicOrder = guideOrderMap;
  }
  if (Array.isArray(data.topicTree) && Array.isArray(data.books)) {
    const countMap = new Map();
    for (const b of data.books) {
      if (!b || b.id === 'b_guide_recommend' || !Array.isArray(b.tp)) continue;
      for (const tp of b.tp) {
        countMap.set(tp, (countMap.get(tp) || 0) + 1);
      }
    }
    data.topicTree = data.topicTree.map((t) => ({
      ...t,
      count: countMap.has(t.name) ? countMap.get(t.name) : t.count
    }));
    if (guideTreeOrder.length) {
      const rankIdx = new Map(guideTreeOrder.map((name, i) => [name, i]));
      data.topicTree.sort((a, b) => {
        const ra = rankIdx.has(a.name) ? rankIdx.get(a.name) : 999;
        const rb = rankIdx.has(b.name) ? rankIdx.get(b.name) : 999;
        return ra - rb;
      });
    }
  }
  return data;
}

export async function loadBooksCatalog(forceRefresh = false) {
  if (catalogCache && !forceRefresh) return catalogCache;

  let bundledData = null;
  // 1. 读取内置目录快照（0ms 秒开，绝不白屏）
  try {
    const resp = await fetch('./data/books/catalog.json', { cache: 'no-cache' });
    if (resp.ok) {
      const parsed = await resp.json();
      if (isValidCatalog(parsed)) bundledData = parsed;
    }
  } catch {}

  // 2. 读取上次从云端热更新持久化的最新书目（若比内置目录更新则优先采用）
  let savedRemote = null;
  try {
    const rec = await idbGet(REMOTE_CATALOG_IDB_KEY);
    if (rec && isValidCatalog(rec.data)) savedRemote = rec.data;
  } catch {}

  let data = bundledData;
  if (savedRemote && (!data || isRemoteCatalogNewer(savedRemote, data))) {
    data = savedRemote;
  }

  // 3. 若强制刷新或本地无目录，立即向云端拉取最新 catalog.json
  if (!data || forceRefresh) {
    const remote = await fetchRemoteCatalog();
    if (isValidCatalog(remote)) {
      data = remote;
      idbPut({ id: REMOTE_CATALOG_IDB_KEY, data: remote, updatedAt: Date.now() });
      lastCatalogSyncAt = Date.now();
    }
  }

  if (!data) {
    data = { version: 'empty', totalBooks: 0, topicTree: [], personTree: [], books: [] };
  }
  if (bundledData) bundledCatalogSnapshot = bundledData;
  normalizeCatalogData(data, bundledData);
  catalogCache = data;
  syncStoredBookTitlesFromCatalog(data);
  return data;
}

/**
 * 后台静默检查云端最新书目（Stale-While-Revalidate）：
 * 以后新增书籍只需上传云端书库，App 无需升级版本即可自动同步出新书
 */
export async function syncRemoteBooksCatalogInBackground(onUpdated = null, force = false) {
  const now = Date.now();
  if (!force && now - lastCatalogSyncAt < 3 * 60 * 1000) return false;
  lastCatalogSyncAt = now;
  try {
    const remote = await fetchRemoteCatalog();
    if (!isValidCatalog(remote)) return false;
    const prev = catalogCache;
    if (!isRemoteCatalogNewer(remote, prev)) return false;

    normalizeCatalogData(remote, bundledCatalogSnapshot);
    const prevCount = isValidCatalog(prev) ? prev.books.length : 0;
    const diffCount = Math.max(0, remote.books.length - prevCount);
    catalogCache = remote;
    syncStoredBookTitlesFromCatalog(remote);
    await idbPut({ id: REMOTE_CATALOG_IDB_KEY, data: remote, updatedAt: Date.now() });
    if (typeof onUpdated === 'function') {
      onUpdated(remote, diffCount);
    }
    return true;
  } catch {
    return false;
  }
}

async function fetchRemoteCatalog() {
  const bust = `_t=${Date.now()}`;
  // 在 APK 中优先走原生直连代理（免 CORS、支持国内 Gitee/GitCode 与 Netlify）
  if (isNativeApkHost()) {
    try {
      const resp = await fetchWithTimeout(`https://appassets.local/remote-books/catalog.json?${bust}`, 10000);
      return await resp.json();
    } catch {}
  }
  const sources = getConfiguredBookSources();
  if (!sources.length) return null;
  try {
    return await firstFulfilled(
      sources.map(async (base) => {
        const resp = await fetchWithTimeout(`${base}/catalog.json?${bust}`, 10000);
        return await resp.json();
      })
    );
  } catch {
    return null;
  }
}

/**
 * 加载完整书籍内容（内存 -> 本地 IndexedDB -> 本地/APK同源静态包 -> Android原生多源代理 -> Web多源竞速）
 * 拉取成功后自动落盘 IndexedDB，后续永久离线秒开
 */
export async function loadSpiritualBook(rawBookId, onStatus = null) {
  const bookId = resolveCanonicalBookId(rawBookId);
  if (!bookId) throw new Error('缺少书籍编号');

  if (memBookCache.has(bookId)) {
    return memBookCache.get(bookId);
  }

  // 1. 优先命中本机 IndexedDB 缓存（含用户导入的本地书）
  const cached = await idbGet(bookId);
  if (cached && Array.isArray(cached.chapters) && cached.chapters.length) {
    memBookCache.set(bookId, cached);
    return cached;
  }

  // 2. 尝试读取同源 ./data/books/items/<id>.gz（APK 全量内置书库 / 本地预览 / 网页部署直接 0ms 秒开）
  if (onStatus) onStatus('正在打开书本…');
  let localErrMsg = '';
  try {
    const localResp = await fetchWithTimeout(`./data/books/items/${encodeURIComponent(bookId)}.gz`, 15000);
    const bookObj = await decodeBookResponse(localResp);
    if (bookObj && Array.isArray(bookObj.chapters) && bookObj.chapters.length) {
      memBookCache.set(bookId, bookObj);
      // APK 已内置该书包时直接走原生 assets 秒解，不再重复写入 IndexedDB 浪费双倍存储空间
      if (!isNativeApkHost()) {
        await idbPut(bookObj);
      }
      return bookObj;
    }
  } catch (e) {
    localErrMsg = e?.message || '';
    // 非内置或未命中本地文件，继续走在线书源拉取
  }

  // 3. 在 Android APK 容器内，优先走原生多源免 VPN 直连代理（Java 端自动用 GZIPInputStream 解压并缓存）
  if (isNativeApkHost()) {
    if (onStatus) onStatus('正在从在线书库获取…');
    try {
      const nativeResp = await fetchWithTimeout(
        `https://appassets.local/remote-books/items/${encodeURIComponent(bookId)}.gz`,
        15000
      );
      const bookObj = await decodeBookResponse(nativeResp);
      if (bookObj && Array.isArray(bookObj.chapters) && bookObj.chapters.length) {
        memBookCache.set(bookId, bookObj);
        await idbPut(bookObj);
        return bookObj;
      }
    } catch {
      // 回退到 Web 直接多源竞速
    }
  }

  // 4. Web 端多源并发竞速（兼容旧浏览器）
  const sources = getConfiguredBookSources();
  if (!sources.length) {
    throw new Error('未配置可用的在线书库地址，请先在「书源设置」中添加书源或导入本地 EPUB/TXT 文件。');
  }
  if (onStatus) onStatus('正在并发连接最快书源…');
  try {
    const bookObj = await firstFulfilled(
      sources.map(async (base) => {
        const resp = await fetchWithTimeout(`${base}/items/${encodeURIComponent(bookId)}.gz`, 14000);
        const parsed = await decodeBookResponse(resp);
        if (!parsed || !Array.isArray(parsed.chapters) || !parsed.chapters.length) {
          throw new Error('书包格式异常');
        }
        return parsed;
      })
    );
    memBookCache.set(bookId, bookObj);
    await idbPut(bookObj);
    return bookObj;
  } catch (err) {
    const detail = err?.message || localErrMsg;
    const hint = isNativeApkHost()
      ? '在线书库暂未联通（若尚未将 1409 册书包上传公网，请点下方「检查书源线路」填入公网 Gitee/Netlify 或局域网电脑书源地址）。'
      : `书籍加载失败${detail ? `（${detail}）` : ''}，请检查网络或在「检查书源线路」中核对地址。`;
    throw new Error(hint);
  }
}

/** 测速当前各在线书源延迟 */
export async function probeBookSource(baseUrl) {
  const clean = normalizeSourceBaseUrl(baseUrl);
  const t0 = performance.now();
  try {
    if (isNativeApkHost() && window.AndroidHost && typeof window.AndroidHost.probeBookSource === 'function') {
      const ms = Number(window.AndroidHost.probeBookSource(clean));
      return ms >= 0 ? { ok: true, ms } : { ok: false, ms: -1 };
    }
    const resp = await fetchWithTimeout(`${clean}/catalog.json`, 7000);
    if (!resp.ok) return { ok: false, ms: -1 };
    return { ok: true, ms: Math.round(performance.now() - t0) };
  } catch {
    return { ok: false, ms: -1 };
  }
}

/* ==================== 纯前端本地 EPUB / TXT 电子书导入解析器 ==================== */

function escapeHtmlBasic(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** 读取 ZIP 中所有条目（支持 Stored 与 Deflate，基于浏览器原生 DecompressionStream） */
async function unzipBuffer(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(arrayBuffer);
  const map = new Map();

  // 寻找 End of Central Directory (EOCD: 0x06054b50)
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65558); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }

  async function extractEntry(method, compSlice) {
    if (method === 0) return compSlice;
    if (method === 8) {
      if (typeof DecompressionStream !== 'undefined' && typeof Blob !== 'undefined' && typeof Blob.prototype.stream === 'function') {
        try {
          const ds = new DecompressionStream('deflate-raw');
          const stream = new Blob([compSlice]).stream().pipeThrough(ds);
          const ab = await new Response(stream).arrayBuffer();
          return new Uint8Array(ab);
        } catch {
          // 降级纯 JS 解压
        }
      }
      return inflateRawJs(compSlice);
    }
    return null;
  }

  if (eocd >= 0) {
    const cdSize = view.getUint32(eocd + 12, true);
    const cdOffset = view.getUint32(eocd + 16, true);
    let ptr = cdOffset;
    const end = Math.min(bytes.length, cdOffset + cdSize);
    const dec = new TextDecoder('utf-8');
    while (ptr + 46 <= end && view.getUint32(ptr, true) === 0x02014b50) {
      const method = view.getUint16(ptr + 10, true);
      const compSize = view.getUint32(ptr + 20, true);
      const nameLen = view.getUint16(ptr + 28, true);
      const extraLen = view.getUint16(ptr + 30, true);
      const commentLen = view.getUint16(ptr + 32, true);
      const localOffset = view.getUint32(ptr + 42, true);
      const name = dec.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen)).replace(/\\/g, '/').replace(/^\/+/, '');
      ptr += 46 + nameLen + extraLen + commentLen;
      if (!name || name.endsWith('/')) continue;
      if (localOffset + 30 > bytes.length) continue;
      const lNameLen = view.getUint16(localOffset + 26, true);
      const lExtraLen = view.getUint16(localOffset + 28, true);
      const dataStart = localOffset + 30 + lNameLen + lExtraLen;
      if (dataStart + compSize > bytes.length) continue;
      try {
        const raw = await extractEntry(method, bytes.subarray(dataStart, dataStart + compSize));
        if (raw) map.set(name, raw);
      } catch {}
    }
  }
  return map;
}

function cleanImportedHtml(rawHtml) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(rawHtml, 'text/html');
  doc.querySelectorAll('script, style, img, svg, audio, video, iframe, link, meta').forEach((el) => el.remove());
  const out = [];
  let chars = 0;
  let firstHeading = '';
  const blocks = doc.body ? doc.body.querySelectorAll('h1, h2, h3, h4, p, blockquote, li') : [];
  if (blocks.length) {
    blocks.forEach((el) => {
      if (el.closest('p, blockquote, li') && el.closest('p, blockquote, li') !== el) return;
      const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!txt) return;
      const tag = /^H[1-4]$/.test(el.tagName) ? (el.tagName === 'H1' ? 'h2' : el.tagName.toLowerCase()) : el.tagName === 'BLOCKQUOTE' ? 'blockquote' : 'p';
      if (tag !== 'p' && !firstHeading && txt.length <= 60) firstHeading = txt;
      chars += txt.replace(/\s+/g, '').length;
      out.push(`<${tag}>${escapeHtmlBasic(txt)}</${tag}>`);
    });
  } else if (doc.body) {
    const lines = (doc.body.textContent || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    lines.forEach((ln) => {
      chars += ln.replace(/\s+/g, '').length;
      out.push(`<p>${escapeHtmlBasic(ln)}</p>`);
    });
  }
  return { html: out.join(''), chars, firstHeading };
}

/** 解析用户选择的本地 .epub 或 .txt 文件并存入 IndexedDB */
export async function importLocalBookFile(file) {
  if (!file) throw new Error('未选择文件');
  const lowerName = (file.name || '').toLowerCase();
  const stem = (file.name || '本地书籍').replace(/\.[^.]+$/, '').trim();
  const id = `local_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

  let title = stem;
  let author = '本地导入';
  let chapters = [];
  let totalWords = 0;

  if (lowerName.endsWith('.epub')) {
    const ab = await file.arrayBuffer();
    const files = await unzipBuffer(ab);
    if (!files.size) throw new Error('无法读取该 EPUB 文件（可能已加密或损坏）');
    const dec = new TextDecoder('utf-8');
    const htmlKeys = [...files.keys()]
      .filter((k) => /\.(xhtml|html|htm)$/i.test(k) && !/nav\.xhtml$/i.test(k))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

    // 尝试从 opf 读书名作者与 spine 顺序
    const opfKey = [...files.keys()].find((k) => k.toLowerCase().endsWith('.opf'));
    let ordered = htmlKeys;
    if (opfKey) {
      const opfText = dec.decode(files.get(opfKey));
      const tMatch = opfText.match(/<(?:dc:)?title[^>]*>([^<]+)<\/(?:dc:)?title>/i);
      const aMatch = opfText.match(/<(?:dc:)?creator[^>]*>([^<]+)<\/(?:dc:)?creator>/i);
      if (tMatch && tMatch[1].trim().length > 1) title = tMatch[1].trim();
      if (aMatch && aMatch[1].trim()) author = aMatch[1].trim();
      const opfDir = opfKey.includes('/') ? opfKey.slice(0, opfKey.lastIndexOf('/') + 1) : '';
      const idHref = new Map();
      for (const m of opfText.matchAll(/<item\b[^>]*>/gi)) {
        const idm = m[0].match(/\bid=["']([^"']+)["']/i);
        const hm = m[0].match(/\bhref=["']([^"']+)["']/i);
        if (idm && hm) idHref.set(idm[1], decodeURIComponent(opfDir + hm[1]).replace(/^\//, ''));
      }
      const spineOrder = [];
      for (const m of opfText.matchAll(/<itemref\b[^>]*idref=["']([^"']+)["']/gi)) {
        const target = idHref.get(m[1]);
        if (target && files.has(target)) spineOrder.push(target);
      }
      if (spineOrder.length) ordered = spineOrder;
    }

    for (const k of ordered) {
      const rawBytes = files.get(k);
      if (!rawBytes) continue;
      let text = '';
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(rawBytes);
      } catch {
        text = new TextDecoder('gb18030').decode(rawBytes);
      }
      const { html, chars, firstHeading } = cleanImportedHtml(text);
      if (chars < 5) continue;
      totalWords += chars;
      chapters.push({
        t: firstHeading || `第 ${chapters.length + 1} 章`,
        h: html
      });
    }
  } else if (lowerName.endsWith('.txt') || lowerName.endsWith('.md')) {
    const ab = await file.arrayBuffer();
    let text = '';
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(ab);
    } catch {
      text = new TextDecoder('gb18030').decode(ab);
    }
    const lines = text.split(/\r?\n/);
    const chRe = /^(?:第[零一二三四五六七八九十百千万0-9]+[章篇回讲节卷部]|序言|前言|导言|引论|目录|附录|Chapter\s+\d+)/i;
    let curTitle = '正文';
    let curParas = [];
    const flush = () => {
      if (!curParas.length) return;
      const html = curParas.map((p) => `<p>${escapeHtmlBasic(p)}</p>`).join('');
      const w = curParas.reduce((s, p) => s + p.replace(/\s+/g, '').length, 0);
      totalWords += w;
      chapters.push({ t: curTitle, h: html });
      curParas = [];
    };
    for (const rawLn of lines) {
      const ln = rawLn.trim();
      if (!ln) continue;
      if (ln.length <= 45 && chRe.test(ln) && curParas.length) {
        flush();
        curTitle = ln;
      } else {
        curParas.push(ln);
      }
    }
    flush();
  } else {
    throw new Error('暂仅支持导入 .epub、.txt 或 .md 格式的电子书');
  }

  if (!chapters.length) throw new Error('未能从该文件中解析出有效正文内容');

  const bookObj = { id, title, author, chapters };
  memBookCache.set(id, bookObj);
  await idbPut(bookObj);

  const meta = {
    id,
    t: title,
    a: author,
    ch: chapters.length,
    w: totalWords,
    sz: Math.max(1, Math.round(file.size / 1024)),
    tp: ['本地导入'],
    ts: [],
    pp: [],
    ps: [],
    isLocal: true
  };
  const st = loadBooksLocalState();
  st.localBooks = [meta, ...st.localBooks.filter((b) => b.id !== id)];
  saveBooksLocalState(st);
  return meta;
}


/* ==================== 我的书架管理（收藏 / 状态 / 置顶） ==================== */

export function ensureDefaultShelfSeeded(defaultBookMeta) {
  const st = loadBooksLocalState();
  const hasAny = Object.keys(st.shelf).length > 0 || st.recent.length > 0 || st.localBooks.length > 0;
  if (!hasAny && defaultBookMeta && defaultBookMeta.id) {
    const nowIso = new Date().toISOString();
    st.shelf[defaultBookMeta.id] = {
      id: defaultBookMeta.id,
      t: defaultBookMeta.t || defaultBookMeta.title || '属灵书籍推荐导读',
      a: defaultBookMeta.a || defaultBookMeta.author || '',
      topic: defaultBookMeta.topic || defaultBookMeta.c || '属灵灵修',
      status: 'reading',
      pinned: false,
      addedAt: nowIso,
      updatedAt: nowIso
    };
    saveBooksLocalState(st);
  }
  return st;
}

export function isBookOnShelf(bookId) {
  const cid = resolveCanonicalBookId(bookId);
  if (!cid) return false;
  const st = loadBooksLocalState();
  return Boolean(st.shelf[cid]);
}

export function upsertShelfBook(bookMeta, status = 'reading') {
  if (!bookMeta?.id) return null;
  const cid = resolveCanonicalBookId(bookMeta.id);
  const st = loadBooksLocalState();
  const nowIso = new Date().toISOString();
  const prev = st.shelf[cid] || {};
  const validStatus = status === 'done' ? 'done' : 'reading';
  st.shelf[cid] = {
    id: cid,
    t: bookMeta.t || bookMeta.title || prev.t || '未命名书籍',
    a: bookMeta.a || bookMeta.author || prev.a || '',
    topic: bookMeta.topic || bookMeta.c || prev.topic || '',
    status: prev.status || validStatus,
    pinned: Boolean(prev.pinned),
    addedAt: prev.addedAt || nowIso,
    updatedAt: nowIso
  };
  saveBooksLocalState(st);
  return st.shelf[cid];
}

export function removeFromShelf(bookId) {
  const cid = resolveCanonicalBookId(bookId);
  if (!cid) return;
  const st = loadBooksLocalState();
  delete st.shelf[cid];
  saveBooksLocalState(st);
}

export function toggleShelfPin(bookId) {
  const cid = resolveCanonicalBookId(bookId);
  if (!cid) return false;
  const st = loadBooksLocalState();
  if (!st.shelf[cid]) return false;
  st.shelf[cid].pinned = !st.shelf[cid].pinned;
  st.shelf[cid].updatedAt = new Date().toISOString();
  saveBooksLocalState(st);
  return st.shelf[cid].pinned;
}

export function setShelfStatus(bookId, status) {
  const cid = resolveCanonicalBookId(bookId);
  if (!cid) return;
  const st = loadBooksLocalState();
  if (!st.shelf[cid]) return;
  const validStatus = status === 'done' ? 'done' : 'reading';
  st.shelf[cid].status = validStatus;
  st.shelf[cid].updatedAt = new Date().toISOString();
  saveBooksLocalState(st);
}

/* ==================== 书籍划线、字符级精准高亮、批注笔记与书签 ==================== */

export function makeBookHighlightKey(bookId, chIdx, pIdx) {
  return `${resolveCanonicalBookId(bookId)}:${Number(chIdx) || 0}:${Number(pIdx) || 0}`;
}

export function setBookHighlight({ bookId, bookTitle, bookAuthor, chIdx, chTitle, pIdx, color, quote }) {
  const cid = resolveCanonicalBookId(bookId);
  if (!cid) return null;
  const st = loadBooksLocalState();
  const key = makeBookHighlightKey(cid, chIdx, pIdx);
  const entry = {
    key,
    bookId: cid,
    bookTitle: bookTitle || '',
    bookAuthor: bookAuthor || '',
    chIdx: Number(chIdx) || 0,
    chTitle: chTitle || '',
    pIdx: Number(pIdx) || 0,
    color: normalizeHlColor(color),
    quote: String(quote || '').trim().slice(0, 800),
    updatedAt: new Date().toISOString()
  };
  st.highlights[key] = entry;
  saveBooksLocalState(st);
  return entry;
}

export function removeBookHighlight(bookId, chIdx, pIdx) {
  const cid = resolveCanonicalBookId(bookId);
  const st = loadBooksLocalState();
  const key = makeBookHighlightKey(cid, chIdx, pIdx);
  delete st.highlights[key];
  saveBooksLocalState(st);
}

export function getBookHighlights(bookId) {
  const cid = bookId ? resolveCanonicalBookId(bookId) : '';
  const st = loadBooksLocalState();
  return Object.values(st.highlights || {})
    .filter((h) => !cid || h.bookId === cid)
    .sort((a, b) => (a.chIdx - b.chIdx) || (a.pIdx - b.pIdx));
}

/**
 * 新增字符级精准选词/选句高亮（可同时携带笔记；跨段选区按段落拆分并共享同一 groupId）
 */
export function addBookTextHighlight({
  bookId,
  bookTitle = '',
  bookAuthor = '',
  chIdx = 0,
  chTitle = '',
  segments = [],
  fullQuote = '',
  color = 'gold',
  note = ''
}) {
  const cid = resolveCanonicalBookId(bookId);
  if (!cid || !Array.isArray(segments) || !segments.length) return null;
  const st = loadBooksLocalState();
  const nowIso = new Date().toISOString();
  const groupId = `bhg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const normColor = normalizeHlColor(color);
  const cleanNote = String(note || '').trim().slice(0, 6000);
  const cleanFullQuote = String(fullQuote || segments.map((s) => s.quoteText || '').join('\n')).trim().slice(0, 1200);

  const created = [];
  segments.forEach((seg, idx) => {
    const pIdx = Number(seg.paragraphIndex ?? seg.blockKey);
    const startOffset = Number(seg.startOffset);
    const endOffset = Number(seg.endOffset);
    if (!Number.isFinite(pIdx) || !Number.isFinite(startOffset) || !Number.isFinite(endOffset) || endOffset <= startOffset) {
      return;
    }
    const rec = {
      id: `${groupId}_${idx}`,
      groupId,
      bookId: cid,
      bookTitle: String(bookTitle || ''),
      bookAuthor: String(bookAuthor || ''),
      chIdx: Number(chIdx) || 0,
      chTitle: String(chTitle || ''),
      paragraphIndex: pIdx,
      startOffset,
      endOffset,
      quoteText: String(seg.quoteText || '').slice(0, 800),
      fullQuote: cleanFullQuote,
      color: normColor,
      note: cleanNote,
      createdAt: nowIso,
      updatedAt: nowIso
    };
    st.textHighlights.push(rec);
    created.push(rec);
  });

  if (!created.length) return null;
  saveBooksLocalState(st);
  return { groupId, records: created, primary: created[0] };
}

/** 更新某条字符级高亮/笔记组的颜色或笔记正文 */
export function updateBookTextHighlightGroup(groupId, { color, note } = {}) {
  if (!groupId) return null;
  const st = loadBooksLocalState();
  const nowIso = new Date().toISOString();
  let matched = [];
  for (const item of st.textHighlights || []) {
    if (item.groupId === groupId || item.id === groupId) {
      if (color !== undefined) item.color = normalizeHlColor(color);
      if (note !== undefined) item.note = String(note || '').trim().slice(0, 6000);
      item.updatedAt = nowIso;
      matched.push(item);
    }
  }
  if (!matched.length) return null;
  saveBooksLocalState(st);
  return matched[0];
}

/** 删除整组字符级高亮/笔记 */
export function deleteBookTextHighlightGroup(groupId) {
  if (!groupId) return false;
  const st = loadBooksLocalState();
  const before = (st.textHighlights || []).length;
  st.textHighlights = (st.textHighlights || []).filter((item) => item.groupId !== groupId && item.id !== groupId);
  if (st.textHighlights.length === before) return false;
  saveBooksLocalState(st);
  return true;
}

/** 获取指定书或全书库的原始字符级高亮片段 */
export function getBookTextHighlights(bookId) {
  const cid = bookId ? resolveCanonicalBookId(bookId) : '';
  const st = loadBooksLocalState();
  return (st.textHighlights || []).filter((h) => !cid || h.bookId === cid);
}

/** 获取指定书指定章节的所有字符级高亮片段 */
export function getBookChapterTextHighlights(bookId, chIdx) {
  const cid = resolveCanonicalBookId(bookId);
  const safeCh = Number(chIdx) || 0;
  const st = loadBooksLocalState();
  return (st.textHighlights || []).filter((h) => h.bookId === cid && Number(h.chIdx) === safeCh);
}

/** 按 groupId 聚合字符级高亮/笔记条目（用于笔记中心与管理弹窗） */
export function getBookTextHighlightGroups(bookId) {
  const list = getBookTextHighlights(bookId);
  const map = new Map();
  for (const item of list) {
    const gid = item.groupId || item.id;
    const prev = map.get(gid);
    if (!prev) {
      map.set(gid, {
        groupId: gid,
        id: item.id,
        bookId: item.bookId,
        bookTitle: item.bookTitle || '',
        bookAuthor: item.bookAuthor || '',
        chIdx: Number(item.chIdx) || 0,
        chTitle: item.chTitle || '',
        paragraphIndex: Number(item.paragraphIndex) || 0,
        startOffset: Number(item.startOffset) || 0,
        endOffset: Number(item.endOffset) || 0,
        quoteText: item.fullQuote || item.quoteText || '',
        color: normalizeHlColor(item.color),
        note: String(item.note || ''),
        createdAt: item.createdAt || item.updatedAt || '',
        updatedAt: item.updatedAt || item.createdAt || '',
        segments: [item]
      });
    } else {
      prev.segments.push(item);
      if (item.paragraphIndex < prev.paragraphIndex) {
        prev.paragraphIndex = item.paragraphIndex;
        prev.startOffset = item.startOffset;
        prev.endOffset = item.endOffset;
      }
      if (!prev.quoteText && (item.fullQuote || item.quoteText)) {
        prev.quoteText = item.fullQuote || item.quoteText;
      }
      if (String(item.updatedAt || '') > String(prev.updatedAt || '')) {
        prev.updatedAt = item.updatedAt;
      }
    }
  }
  return [...map.values()].sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
}

export function getBookTextHighlightGroupById(groupId) {
  if (!groupId) return null;
  const groups = getBookTextHighlightGroups('');
  return groups.find((g) => g.groupId === groupId || g.id === groupId) || null;
}

export function saveBookNote({ id, bookId, bookTitle, bookAuthor, chIdx = -1, chTitle = '', pIdx = -1, quote = '', text = '', type = 'paragraph' }) {
  const cid = resolveCanonicalBookId(bookId);
  if (!cid) return null;
  const cleanedText = String(text || '').trim().slice(0, 6000);
  if (!cleanedText) return null;
  const st = loadBooksLocalState();
  const nowIso = new Date().toISOString();
  let existingIdx = -1;
  if (id) {
    existingIdx = st.notes.findIndex((n) => n.id === id);
  } else if (type === 'summary') {
    existingIdx = st.notes.findIndex((n) => n.bookId === cid && n.type === 'summary');
  } else if (chIdx >= 0 && pIdx >= 0) {
    existingIdx = st.notes.findIndex((n) => n.bookId === cid && n.type === 'paragraph' && n.chIdx === Number(chIdx) && n.pIdx === Number(pIdx));
  }

  const record = {
    id: existingIdx >= 0 ? st.notes[existingIdx].id : `bn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    bookId: cid,
    bookTitle: bookTitle || (existingIdx >= 0 ? st.notes[existingIdx].bookTitle : ''),
    bookAuthor: bookAuthor || (existingIdx >= 0 ? st.notes[existingIdx].bookAuthor : ''),
    chIdx: type === 'summary' ? -1 : Number(chIdx) || 0,
    chTitle: type === 'summary' ? '全书读后感' : (chTitle || ''),
    pIdx: type === 'summary' ? -1 : Number(pIdx) || 0,
    quote: String(quote || (existingIdx >= 0 ? st.notes[existingIdx].quote : '')).trim().slice(0, 800),
    text: cleanedText,
    type: type === 'summary' ? 'summary' : 'paragraph',
    updatedAt: nowIso
  };

  if (existingIdx >= 0) {
    st.notes[existingIdx] = record;
  } else {
    st.notes.unshift(record);
  }
  saveBooksLocalState(st);
  return record;
}

export function deleteBookNote(noteId) {
  if (!noteId) return;
  const st = loadBooksLocalState();
  st.notes = st.notes.filter((n) => n.id !== noteId);
  saveBooksLocalState(st);
}

export function getBookNotes(bookId) {
  const cid = bookId ? resolveCanonicalBookId(bookId) : '';
  const st = loadBooksLocalState();
  return (st.notes || [])
    .filter((n) => !cid || n.bookId === cid)
    .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
}

export function addBookBookmark({ bookId, bookTitle, chIdx, chTitle, scrollRatio = 0, excerpt = '' }) {
  const cid = resolveCanonicalBookId(bookId);
  if (!cid) return null;
  const st = loadBooksLocalState();
  const safeCh = Number(chIdx) || 0;
  const safeRatio = Math.max(0, Math.min(1, Number(scrollRatio) || 0));
  const list = Array.isArray(st.bookmarks) ? st.bookmarks : [];
  // 同书同章自动去重并清理历史重复书签，确保书签切换状态 1:1 稳定
  const existItem = list.find(
    (b) => b && resolveCanonicalBookId(b.bookId) === cid && Number(b.chIdx) === safeCh
  );
  const cleaned = list.filter(
    (b) => !(b && resolveCanonicalBookId(b.bookId) === cid && Number(b.chIdx) === safeCh)
  );
  const bm = {
    id: existItem ? existItem.id : `bbm_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    bookId: cid,
    bookTitle: bookTitle || '',
    chIdx: safeCh,
    chTitle: chTitle || `第 ${safeCh + 1} 章`,
    scrollRatio: Math.round(safeRatio * 1000) / 1000,
    excerpt: String(excerpt || '').trim().slice(0, 120),
    createdAt: new Date().toISOString()
  };
  cleaned.unshift(bm);
  st.bookmarks = cleaned;
  saveBooksLocalState(st);
  return bm;
}

export function removeBookBookmark(bmId) {
  if (!bmId) return false;
  const targetId = String(bmId);
  const st = loadBooksLocalState();
  const list = Array.isArray(st.bookmarks) ? st.bookmarks : [];
  const next = list.filter((b) => b && String(b.id) !== targetId);
  const removed = list.length - next.length;
  st.bookmarks = next;
  saveBooksLocalState(st);
  return removed > 0;
}

export function removeBookChapterBookmarks(bookId, chIdx) {
  const cid = resolveCanonicalBookId(bookId);
  const targetCh = Number(chIdx);
  if (!cid || !Number.isFinite(targetCh)) return 0;
  const st = loadBooksLocalState();
  const list = Array.isArray(st.bookmarks) ? st.bookmarks : [];
  const next = list.filter(
    (b) => !(b && resolveCanonicalBookId(b.bookId) === cid && Number(b.chIdx) === targetCh)
  );
  const removed = list.length - next.length;
  st.bookmarks = next;
  saveBooksLocalState(st);
  return removed;
}

export function getBookBookmarks(bookId) {
  const cid = bookId ? resolveCanonicalBookId(bookId) : '';
  const st = loadBooksLocalState();
  return (st.bookmarks || [])
    .filter((b) => b && (!cid || resolveCanonicalBookId(b.bookId) === cid))
    .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
}

/* ==================== 全量备份与恢复桥接 ==================== */

export function exportBooksStateForBackup() {
  const st = loadBooksLocalState();
  return {
    recent: st.recent || [],
    positions: st.positions || {},
    shelf: st.shelf || {},
    highlights: st.highlights || {},
    textHighlights: st.textHighlights || [],
    notes: st.notes || [],
    bookmarks: st.bookmarks || []
  };
}

export function mergeBooksStateFromBackup(incoming) {
  if (!incoming || typeof incoming !== 'object') return { restoredNotes: 0, restoredHighlights: 0, restoredShelf: 0 };
  const st = loadBooksLocalState();
  let restoredNotes = 0;
  let restoredHighlights = 0;
  let restoredShelf = 0;

  if (incoming.shelf && typeof incoming.shelf === 'object') {
    for (const [rawId, item] of Object.entries(incoming.shelf)) {
      const id = resolveCanonicalBookId(rawId);
      if (id && item && !st.shelf[id]) {
        st.shelf[id] = { ...item, id };
        restoredShelf += 1;
      }
    }
  }
  if (incoming.positions && typeof incoming.positions === 'object') {
    for (const [rawId, pos] of Object.entries(incoming.positions)) {
      const id = resolveCanonicalBookId(rawId);
      if (!id || !pos) continue;
      const cur = st.positions[id];
      if (!cur || String(pos.updatedAt || '') > String(cur.updatedAt || '')) {
        st.positions[id] = { ...pos };
      }
    }
  }
  if (Array.isArray(incoming.recent)) {
    const seen = new Set(st.recent.map((r) => r.id));
    for (const r of incoming.recent) {
      const cid = resolveCanonicalBookId(r?.id);
      if (r && cid && !seen.has(cid)) {
        st.recent.push({ ...r, id: cid });
        seen.add(cid);
      }
    }
    st.recent = st.recent.slice(0, 30);
  }
  if (incoming.highlights && typeof incoming.highlights === 'object') {
    for (const [, h] of Object.entries(incoming.highlights)) {
      if (!h || !h.bookId) continue;
      const cid = resolveCanonicalBookId(h.bookId);
      const k = makeBookHighlightKey(cid, h.chIdx, h.pIdx);
      if (!st.highlights[k]) {
        st.highlights[k] = { ...h, key: k, bookId: cid };
        restoredHighlights += 1;
      }
    }
  }
  if (Array.isArray(incoming.textHighlights)) {
    const existingIds = new Set((st.textHighlights || []).map((x) => x.id));
    for (const h of incoming.textHighlights) {
      if (!h || !h.bookId || !h.id || existingIds.has(h.id)) continue;
      const cid = resolveCanonicalBookId(h.bookId);
      st.textHighlights.push({ ...h, bookId: cid, color: normalizeHlColor(h.color) });
      existingIds.add(h.id);
      restoredHighlights += 1;
      if (String(h.note || '').trim()) restoredNotes += 1;
    }
  }
  if (Array.isArray(incoming.notes)) {
    const noteIds = new Set(st.notes.map((n) => n.id));
    for (const n of incoming.notes) {
      if (n && n.id && !noteIds.has(n.id)) {
        st.notes.push({ ...n, bookId: resolveCanonicalBookId(n.bookId) });
        noteIds.add(n.id);
        restoredNotes += 1;
      }
    }
    st.notes.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  }
  if (Array.isArray(incoming.bookmarks)) {
    const bmIds = new Set(st.bookmarks.map((b) => b.id));
    for (const b of incoming.bookmarks) {
      if (b && b.id && !bmIds.has(b.id)) {
        st.bookmarks.push({ ...b, bookId: resolveCanonicalBookId(b.bookId) });
        bmIds.add(b.id);
      }
    }
    st.bookmarks.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  }

  migrateBooksLocalStateInPlace(st);
  saveBooksLocalState(st);
  return { restoredNotes, restoredHighlights, restoredShelf };
}
