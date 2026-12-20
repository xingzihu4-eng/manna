/**
 * 通用字符级任意选词 / 选句高亮与笔记引擎（供属灵书籍阅读器与圣经阅读器共用）
 * 核心保障：
 * - 基于段落/经节纯文本偏移（startOffset / endOffset）定位，不受已有 <mark> 或行内经文按钮嵌套影响
 * - 支持单个词（如 2 个字）、半句话、整句话及跨句/跨段自由划选
 * - 多区间与重叠区间采用事件点切分算法，严格保证零偏移错位、零丢字、零重字
 * - 笔记角标采用纯 CSS 伪元素渲染，绝不污染段落 textContent
 */

export const TEXT_HL_COLORS = [
  { id: 'gold', label: '暖黄', dot: '#e0b341' },
  { id: 'sage', label: '柔绿', dot: '#6aa375' },
  { id: 'sky', label: '浅蓝', dot: '#5c97c7' },
  { id: 'rose', label: '淡粉', dot: '#d97b84' }
];

const LEGACY_COLOR_ALIAS = {
  yellow: 'gold',
  gold: 'gold',
  green: 'sage',
  sage: 'sage',
  blue: 'sky',
  sky: 'sky',
  pink: 'rose',
  rose: 'rose',
  lavender: 'lavender'
};

/** 规范化高亮色值（兼容旧版书籍 yellow/green/blue/pink 与圣经 gold/sage/sky/rose/lavender） */
export function normalizeHlColor(color) {
  const key = String(color || '').trim().toLowerCase();
  return LEGACY_COLOR_ALIAS[key] || 'gold';
}

const IGNORE_SELECTOR = '[data-hl-ignore="1"], .book-para-note-badge, .verse-num, .hl-note-dot';

function isIgnoredTextNode(textNode, blockEl) {
  let cur = textNode?.parentElement;
  while (cur && cur !== blockEl) {
    if (cur.matches && cur.matches(IGNORE_SELECTOR)) return true;
    cur = cur.parentElement;
  }
  return false;
}

/** 收集块内所有有效正文文本节点及其 [start, end) 纯文本偏移 */
export function collectTextNodes(blockEl) {
  const entries = [];
  if (!blockEl) return { entries, plain: '' };
  const walker = document.createTreeWalker(blockEl, NodeFilter.SHOW_TEXT);
  let cursor = 0;
  let plainParts = [];
  let node;
  while ((node = walker.nextNode())) {
    if (isIgnoredTextNode(node, blockEl)) continue;
    const text = node.nodeValue || '';
    if (!text.length) continue;
    const start = cursor;
    const end = cursor + text.length;
    entries.push({ node, start, end, text });
    plainParts.push(text);
    cursor = end;
  }
  return { entries, plain: plainParts.join('') };
}

/** 获取块内不含装饰角标的纯净文本 */
export function getCleanBlockText(blockEl) {
  return collectTextNodes(blockEl).plain;
}

/** 计算给定 DOM (container, offset) 相对于块内纯文本的精确字符偏移 */
function resolveDomPointToBlockOffset(blockEl, container, offset) {
  const { entries, plain } = collectTextNodes(blockEl);
  if (!entries.length) return 0;

  if (container === blockEl) {
    // offset 是子元素索引：找该位置之后第一个正文文本节点起点
    const refChild = blockEl.childNodes[offset] || null;
    if (!refChild) return plain.length;
    for (const item of entries) {
      const pos = refChild.compareDocumentPosition(item.node);
      if (item.node === refChild || (pos & Node.DOCUMENT_POSITION_CONTAINED_BY) || (pos & Node.DOCUMENT_POSITION_FOLLOWING)) {
        return item.start;
      }
    }
    return plain.length;
  }

  if (container.nodeType === Node.TEXT_NODE) {
    for (const item of entries) {
      if (item.node === container) {
        return item.start + Math.max(0, Math.min(item.text.length, offset));
      }
    }
    // 如果落在被忽略节点内（如节号），定位到其后面的下一个正文节点起点
    for (const item of entries) {
      const pos = container.compareDocumentPosition(item.node);
      if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return item.start;
    }
    return plain.length;
  }

  // Element 节点内部偏移
  const refChild = container.childNodes[offset] || null;
  if (refChild) {
    for (const item of entries) {
      const pos = refChild.compareDocumentPosition(item.node);
      if (item.node === refChild || (pos & Node.DOCUMENT_POSITION_CONTAINED_BY) || (pos & Node.DOCUMENT_POSITION_FOLLOWING)) {
        return item.start;
      }
    }
    return plain.length;
  }
  // container 末尾之后：找第一个紧跟在 container 后面的正文节点起点
  for (const item of entries) {
    const pos = container.compareDocumentPosition(item.node);
    if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return item.start;
  }
  return plain.length;
}

/**
 * 从当前浏览器原生 Selection 捕获精确字符级选区（支持单字/词/句/跨段选区）
 * @param {Selection} selection
 * @param {HTMLElement} containerEl 阅读正文容器
 * @param {string} blockSelector 段落或经节块选择器，例如 '[data-book-para]' 或 '[data-verse-block]'
 * @param {string} blockAttr 块索引属性名，例如 'data-book-para' 或 'data-verse-block'
 * @returns {{ segments: Array<{blockKey:string, startOffset:number, endOffset:number, quoteText:string}>, fullQuote:string, rect:DOMRect|null } | null}
 */
export function captureSelectionSegments(selection, containerEl, blockSelector, blockAttr) {
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed || !containerEl) {
    return null;
  }
  const range = selection.getRangeAt(0);
  if (!range || range.collapsed) return null;

  // 确认选区与目标正文容器有交集（至少一端在容器内）
  const commonInside = containerEl.contains(range.commonAncestorContainer);
  const startInside = containerEl.contains(range.startContainer);
  const endInside = containerEl.contains(range.endContainer);
  if (!commonInside && !startInside && !endInside) return null;

  const blocks = [...containerEl.querySelectorAll(blockSelector)];
  if (!blocks.length) return null;

  const segments = [];
  for (const block of blocks) {
    // 快速判断该块是否与选区相交
    let intersects = false;
    try {
      intersects = range.intersectsNode(block);
    } catch {
      intersects = false;
    }
    if (!intersects) continue;

    const { plain } = collectTextNodes(block);
    if (!plain) continue;

    let startOffset = 0;
    let endOffset = plain.length;

    if (block.contains(range.startContainer)) {
      startOffset = resolveDomPointToBlockOffset(block, range.startContainer, range.startOffset);
    }
    if (block.contains(range.endContainer)) {
      endOffset = resolveDomPointToBlockOffset(block, range.endContainer, range.endOffset);
    }

    // 去除首尾纯空白字符，避免拖选过头带出首尾空格偏移
    while (startOffset < endOffset && /\s/.test(plain[startOffset])) startOffset++;
    while (endOffset > startOffset && /\s/.test(plain[endOffset - 1])) endOffset--;

    if (endOffset <= startOffset) continue;
    const quoteText = plain.slice(startOffset, endOffset);
    if (!quoteText.trim()) continue;

    const blockKey = block.getAttribute(blockAttr);
    if (blockKey == null || blockKey === '') continue;
    segments.push({
      blockKey: String(blockKey),
      startOffset,
      endOffset,
      quoteText
    });
  }

  if (!segments.length) return null;

  let rect = null;
  try {
    rect = range.getBoundingClientRect();
  } catch {}

  const fullQuote = segments.map((s) => s.quoteText).join('\n').trim().slice(0, 1200);
  return { segments, fullQuote, rect };
}

/** 展开并移除块内所有旧有 <mark class="hl-range">，使 DOM 恢复为干净初始文本节点 */
export function unwrapHighlightsInBlock(blockEl) {
  if (!blockEl) return;
  const marks = blockEl.querySelectorAll('mark.hl-range');
  if (!marks.length) return;
  marks.forEach((mark) => {
    const parent = mark.parentNode;
    if (!parent) return;
    while (mark.firstChild) {
      parent.insertBefore(mark.firstChild, mark);
    }
    parent.removeChild(mark);
  });
  blockEl.normalize();
}

/** 使用 quoteText 对偏移进行兜底校验校准，防止章节细微修订造成偏移漂移 */
function reconcileOffset(plain, rawStart, rawEnd, quoteText) {
  const len = plain.length;
  if (!len) return null;
  let start = Math.max(0, Math.min(len, Number(rawStart) || 0));
  let end = Math.max(start, Math.min(len, Number(rawEnd) || 0));
  const q = String(quoteText || '');

  if (end > start && (!q || plain.slice(start, end) === q)) {
    return { start, end };
  }
  if (q && q.length >= 1) {
    // 优先在原偏移附近查找最接近的匹配
    let bestIdx = -1;
    let bestDist = Infinity;
    let searchFrom = 0;
    while (searchFrom < len) {
      const idx = plain.indexOf(q, searchFrom);
      if (idx < 0) break;
      const dist = Math.abs(idx - start);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = idx;
      }
      searchFrom = idx + 1;
    }
    if (bestIdx >= 0) {
      return { start: bestIdx, end: bestIdx + q.length };
    }
  }
  return end > start ? { start, end } : null;
}

/**
 * 将同一段落/经节内的多条字符级高亮安全渲染为 <mark class="hl-range">
 * - 支持任意数量高亮、紧邻高亮、部分重叠或嵌套重叠高亮
 * - 零偏移错位、零丢字、零重字，保留行内按钮与强调标签
 * @param {HTMLElement} blockEl
 * @param {Array<{id:string, groupId:string, startOffset:number, endOffset:number, quoteText?:string, color?:string, note?:string, updatedAt?:string}>} ranges
 */
export function applyRangeHighlightsToBlock(blockEl, ranges) {
  if (!blockEl) return;
  unwrapHighlightsInBlock(blockEl);
  if (!Array.isArray(ranges) || !ranges.length) return;

  const { entries, plain } = collectTextNodes(blockEl);
  if (!entries.length || !plain) return;

  // 1. 校准每条区间偏移
  const valid = [];
  for (const r of ranges) {
    if (!r) continue;
    const pos = reconcileOffset(plain, r.startOffset, r.endOffset, r.quoteText);
    if (!pos || pos.end <= pos.start) continue;
    valid.push({
      id: String(r.id || r.groupId || ''),
      groupId: String(r.groupId || r.id || ''),
      start: pos.start,
      end: pos.end,
      color: normalizeHlColor(r.color),
      hasNote: Boolean(String(r.note || '').trim()),
      updatedAt: String(r.updatedAt || r.createdAt || '')
    });
  }
  if (!valid.length) return;

  // 2. 事件点区间切分：得到互不重叠的原子渲染区间
  const pointSet = new Set();
  for (const item of valid) {
    pointSet.add(item.start);
    pointSet.add(item.end);
  }
  const points = [...pointSet].sort((a, b) => a - b);

  // 记录每条带笔记的高亮在本段中的最末结束偏移，用于在末尾展示克制笔记角标
  const noteGroupEndMap = new Map();
  for (const item of valid) {
    if (item.hasNote) {
      const prevEnd = noteGroupEndMap.get(item.groupId) || 0;
      if (item.end > prevEnd) noteGroupEndMap.set(item.groupId, item.end);
    }
  }

  const atomicSegments = [];
  for (let i = 0; i < points.length - 1; i++) {
    const segStart = points[i];
    const segEnd = points[i + 1];
    if (segEnd <= segStart) continue;
    const covering = valid.filter((item) => item.start <= segStart && item.end >= segEnd);
    if (!covering.length) continue;

    // 同一重叠区域按最新更新优先展示颜色（若相同则按加入顺序后者优先）
    covering.sort((a, b) => (a.updatedAt || '').localeCompare(b.updatedAt || ''));
    const top = covering[covering.length - 1];
    const hasNote = covering.some((c) => c.hasNote);
    const groupIds = [...new Set(covering.map((c) => c.groupId))];
    const isNoteEnd = covering.some((c) => c.hasNote && noteGroupEndMap.get(c.groupId) === segEnd);

    atomicSegments.push({
      start: segStart,
      end: segEnd,
      id: top.id,
      groupId: top.groupId,
      color: top.color,
      hasNote,
      isNoteEnd,
      groupIds
    });
  }
  if (!atomicSegments.length) return;

  // 3. 逐个文本节点切分包裹，绝不破坏原本的父标签结构（如 <strong>、<button class="book-ref-link">）
  let segCursor = 0;
  for (const entry of entries) {
    const { node, start: nodeStart, end: nodeEnd, text } = entry;
    while (segCursor < atomicSegments.length && atomicSegments[segCursor].end <= nodeStart) {
      segCursor++;
    }
    if (segCursor >= atomicSegments.length || atomicSegments[segCursor].start >= nodeEnd) {
      continue;
    }

    const parent = node.parentNode;
    if (!parent) continue;
    const frag = document.createDocumentFragment();
    let localPos = 0;
    let scan = segCursor;

    while (scan < atomicSegments.length && atomicSegments[scan].start < nodeEnd) {
      const seg = atomicSegments[scan];
      const ovStart = Math.max(nodeStart, seg.start) - nodeStart;
      const ovEnd = Math.min(nodeEnd, seg.end) - nodeStart;
      if (ovStart > localPos) {
        frag.appendChild(document.createTextNode(text.slice(localPos, ovStart)));
      }
      if (ovEnd > ovStart) {
        const mark = document.createElement('mark');
        mark.className = `hl-range hl-c-${seg.color}${seg.hasNote ? ' has-note' : ''}${seg.isNoteEnd && seg.end <= nodeEnd ? ' is-note-end' : ''}`;
        mark.setAttribute('data-hl-id', seg.id);
        mark.setAttribute('data-hl-group', seg.groupId);
        if (seg.groupIds.length > 1) {
          mark.setAttribute('data-hl-ids', seg.groupIds.join(','));
        }
        mark.textContent = text.slice(ovStart, ovEnd);
        frag.appendChild(mark);
        localPos = ovEnd;
      }
      if (seg.end <= nodeEnd) {
        scan++;
      } else {
        break;
      }
    }

    if (localPos < text.length) {
      frag.appendChild(document.createTextNode(text.slice(localPos)));
    }
    parent.replaceChild(frag, node);
  }
}

/** 定位到指定高亮组并触发短暂高亮闪烁提示 */
export function flashHighlightGroup(containerEl, groupId) {
  if (!containerEl || !groupId) return false;
  const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(groupId) : String(groupId).replace(/"/g, '\\"');
  let marks = [...containerEl.querySelectorAll(`mark.hl-range[data-hl-group="${escaped}"]`)];
  if (!marks.length) {
    // 兼容被其他高亮重叠覆盖的情况（检索 data-hl-ids）
    marks = [...containerEl.querySelectorAll('mark.hl-range[data-hl-ids]')].filter((el) =>
      String(el.getAttribute('data-hl-ids') || '').split(',').includes(groupId)
    );
  }
  if (!marks.length) return false;
  const first = marks[0];
  try {
    first.scrollIntoView({ behavior: 'smooth', block: 'center' });
  } catch {
    first.scrollIntoView();
  }
  marks.forEach((m) => {
    m.classList.remove('hl-flash-pulse');
    void m.offsetWidth;
    m.classList.add('hl-flash-pulse');
  });
  setTimeout(() => {
    marks.forEach((m) => m.classList.remove('hl-flash-pulse'));
  }, 2400);
  return true;
}

/** 通用复制到剪贴板（兼容 Android WebView / 非 HTTPS 环境） */
export async function copyPlainText(text) {
  const str = String(text || '');
  if (!str) return false;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(str);
      return true;
    }
  } catch {}
  try {
    const ta = document.createElement('textarea');
    ta.value = str;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return Boolean(ok);
  } catch {
    return false;
  }
}
