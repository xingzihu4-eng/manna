/**
 * 外部 Excel / CSV 读经计划智能解析与导入引擎 (Manna v6.5.3)
 * - 默认格式：第一栏「序号」、第二栏「章节」（同时兼容含日期列或单列章节表）
 * - 兼容 66 卷全称、简称、常见教会别称（如 约一/约壹、林前、诗篇、太5:1-7:29 自动归并到章等）
 * - 导入后自动按序号排好每日计划，支持逐日修改、删除、新增及异常行实时校对
 * - 生成一等公民计划实例（复用 createRecordSharePlanInstance，完整支持跳天、调速、左滑提前看明天与 TXDJ2 二维码分享）
 */
import { BOOKS, BOOK_MAP, todayKey, diffDays, formatRange, countRangeChapters } from './books-meta.js?v=686';
import { createRecordSharePlanInstance } from './plan-engine.js?v=686';
import { readSpreadsheetFile, excelSerialToDateStr } from './vendor/mini-xlsx.js?v=686';

/* ==================== 66 卷中文全称 / 简称 / 教会常见别称词典 ==================== */
const EXTRA_ALIASES = {
  GEN: ['创世', '创世纪', '创'],
  EXO: ['出埃及', '出'],
  LEV: ['利未', '利'],
  NUM: ['民数', '民'],
  DEU: ['申命', '申'],
  JOS: ['约书亚', '书'],
  JDG: ['士师', '士'],
  RUT: ['路得', '得'],
  '1SA': ['撒母耳上', '撒上', '撒母耳记上'],
  '2SA': ['撒母耳下', '撒下', '撒母耳记下'],
  '1KI': ['列王上', '王上', '列王纪上', '列王记上'],
  '2KI': ['列王下', '王下', '列王纪下', '列王记下'],
  '1CH': ['历代志上', '历代上', '代上', '历上'],
  '2CH': ['历代志下', '历代下', '代下', '历下'],
  EZR: ['以斯拉', '拉'],
  NEH: ['尼希米', '尼'],
  EST: ['以斯帖', '斯'],
  JOB: ['约伯', '伯'],
  PSA: ['诗篇', '诗'],
  PRO: ['箴言', '箴'],
  ECC: ['传道书', '传道', '传'],
  SNG: ['雅歌', '歌'],
  ISA: ['以赛亚', '赛'],
  JER: ['耶利米书', '耶利米', '耶'],
  LAM: ['耶利米哀歌', '哀歌', '哀'],
  EZK: ['以西结', '结'],
  DAN: ['但以理', '但'],
  HOS: ['何西阿', '何'],
  JOL: ['约珥', '珥'],
  AMO: ['阿摩司', '摩'],
  OBA: ['俄巴底亚', '俄巴底', '俄'],
  JON: ['约拿', '拿'],
  MIC: ['弥迦', '弥'],
  NAH: ['那鸿', '鸿'],
  HAB: ['哈巴谷', '哈'],
  ZEP: ['西番雅', '番'],
  HAG: ['哈该', '该'],
  ZEC: ['撒迦利亚', '亚'],
  MAL: ['玛拉基', '玛'],
  MAT: ['马太福音', '马太', '太'],
  MRK: ['马可福音', '马可', '可'],
  LUK: ['路加福音', '路加', '路'],
  JHN: ['约翰福音', '约翰', '约'],
  ACT: ['使徒行传', '使徒', '徒'],
  ROM: ['罗马书', '罗马', '罗'],
  '1CO': ['哥林多前书', '哥林多前', '林前'],
  '2CO': ['哥林多后书', '哥林多后', '林后'],
  GAL: ['加拉太书', '加拉太', '加'],
  EPH: ['以弗所书', '以弗所', '弗'],
  PHP: ['腓立比书', '腓立比', '腓'],
  COL: ['歌罗西书', '歌罗西', '西'],
  '1TH': ['帖撒罗尼迦前书', '帖撒罗尼迦前', '帖前'],
  '2TH': ['帖撒罗尼迦后书', '帖撒罗尼迦后', '帖后'],
  '1TI': ['提摩太前书', '提摩太前', '提前'],
  '2TI': ['提摩太后书', '提摩太后', '提后'],
  TIT: ['提多书', '提多', '多'],
  PHM: ['腓利门书', '腓利门', '门'],
  HEB: ['希伯来书', '希伯来', '来'],
  JAS: ['雅各书', '雅各', '雅'],
  '1PE': ['彼得前书', '彼得前', '彼前'],
  '2PE': ['彼得后书', '彼得后', '彼后'],
  '1JN': ['约翰一书', '约翰壹书', '约一', '约壹', '约1'],
  '2JN': ['约翰二书', '约翰贰书', '约二', '约贰', '约2'],
  '3JN': ['约翰三书', '约翰叁书', '约三', '约叁', '约3'],
  JUD: ['犹大书', '犹大', '犹'],
  REV: ['启示录', '启示', '启']
};

// 按名称长度降序排列，防止“约”先于“约一/约书亚记/约翰福音”误匹配
const BOOK_TOKENS = (() => {
  const entries = [];
  const seen = new Set();
  for (const b of BOOKS) {
    const names = [b.name, b.abbr, ...(EXTRA_ALIASES[b.id] || [])];
    for (const raw of names) {
      const token = String(raw || '').trim();
      if (!token) continue;
      const key = `${token}::${b.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push({ token, book: b });
    }
  }
  entries.sort((a, b) => b.token.length - a.token.length);
  return entries;
})();

/** 将全角数字与常见标点归一化 */
function normalizeReadingText(raw) {
  return String(raw || '')
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[：]/g, ':')
    .replace(/[—–～~－至到]/g, '-')
    .replace(/[《》「」『』【】()（）]/g, ' ')
    .replace(/\u3000/g, ' ')
    .trim();
}

/**
 * 从单元格文本中解析出书卷章节数组
 * 支持示例：
 * - "创世记 1-3章" / "创1-3" / "创1～3"
 * - "创1-3、诗篇23篇、太5:1-7:29"
 * - "诗篇 1, 2, 3" / "创1-2; 3-4"
 * @returns {{ ranges: Array<{bookId, start, end}>, warnings: string[] }}
 */
export function parseBibleRangesFromText(rawText) {
  const normalized = normalizeReadingText(rawText);
  if (!normalized) return { ranges: [], warnings: [] };

  // 忽略常见“休息/休读/复习/自由读经”占位文案
  if (/^(休息|休读|复盘|复习|主日休息|自由读经|无|—|-|\/)$/i.test(normalized)) {
    return { ranges: [], warnings: [] };
  }

  // 按常见段落分隔符切分（保留内部逗号待后续判断是否为同卷多章）
  const rawParts = normalized
    .split(/[、;；\n\r+/|&]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  // 进一步按逗号切分，但兼容同卷连续逗号如 "创1,2,3"
  const segments = [];
  for (const part of rawParts) {
    part.split(/[,，]+/).forEach((sub) => {
      const t = sub.trim();
      if (t) segments.push(t);
    });
  }

  const ranges = [];
  const warnings = [];
  let lastBook = null;

  for (const seg of segments) {
    let matchedBook = null;
    let rest = seg;

    // 1. 尝试在开头匹配书卷名/简称
    for (const item of BOOK_TOKENS) {
      if (seg.startsWith(item.token)) {
        matchedBook = item.book;
        rest = seg.slice(item.token.length).trim();
        break;
      }
    }

    // 2. 若未匹配到新书卷，但以数字或“第X章”开头且前面已有书卷，则沿用上一书卷（如 "创1-3、5"）
    if (!matchedBook && lastBook && /^(?:第\s*)?\d+/.test(seg)) {
      matchedBook = lastBook;
      rest = seg;
    }

    if (!matchedBook) {
      warnings.push(`无法识别书卷：「${seg}」`);
      continue;
    }

    lastBook = matchedBook;

    // 去掉“第”、“章”、“篇”及空白
    const cleanedRest = rest.replace(/^第\s*/, '').replace(/[章篇节]/g, '').trim();

    // 仅有书卷名（如单章书卷“俄巴底亚书”、“腓利门书”、“犹大书”、“约二”、“约三”）
    if (!cleanedRest) {
      if (matchedBook.chapters === 1) {
        ranges.push({ bookId: matchedBook.id, start: 1, end: 1 });
      } else {
        warnings.push(`「${seg}」缺少章号`);
      }
      continue;
    }

    // 匹配 “章:节 - 章:节” 或 “章 - 章” 或 “单章(:节)”
    const rangeMatch = /^(\d+)(?::\d+(?:-\d+)?)?\s*-\s*(\d+)(?::\d+)?$/.exec(cleanedRest);
    const singleVerseRangeMatch = /^(\d+):\d+\s*-\s*\d+$/.exec(cleanedRest);
    const singleChapterMatch = /^(\d+)(?::\d+)?$/.exec(cleanedRest);

    let startCh = 0;
    let endCh = 0;

    if (singleVerseRangeMatch) {
      // 如 "太5:1-20" -> 归并到第 5 章
      startCh = Number(singleVerseRangeMatch[1]);
      endCh = startCh;
    } else if (rangeMatch) {
      startCh = Number(rangeMatch[1]);
      endCh = Number(rangeMatch[2]);
    } else if (singleChapterMatch) {
      startCh = Number(singleChapterMatch[1]);
      endCh = startCh;
    } else {
      warnings.push(`无法解析章号：「${seg}」`);
      continue;
    }

    if (startCh > endCh) [startCh, endCh] = [endCh, startCh];
    if (startCh < 1 || endCh > matchedBook.chapters) {
      warnings.push(`「${matchedBook.name}」共 ${matchedBook.chapters} ${matchedBook.unit}，「${seg}」超出范围`);
      continue;
    }

    ranges.push({ bookId: matchedBook.id, start: startCh, end: endCh });
  }

  return { ranges, warnings };
}

/* ==================== 序号与灵活日期解析 ==================== */
export function parseSequenceCell(rawCell) {
  const s = String(rawCell ?? '')
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .trim();
  if (!s) return null;

  // 纯序号 1, 2, 01, 365（排除 5 位 Excel 日期序列号）
  if (/^\d{1,4}$/.test(s)) {
    const n = Number(s);
    return n >= 1 ? n : null;
  }
  // 第1天 / 第 12 天 / Day 1 / D1 / #1 / No.1
  const m = /^(?:第\s*(\d{1,4})\s*[天日次]?|(?:day|d|no\.?|#)\s*(\d{1,4}))$/i.exec(s);
  if (m) {
    const n = Number(m[1] || m[2]);
    return n >= 1 ? n : null;
  }
  return null;
}

export function parseFlexibleDateCell(rawCell, fallbackYear = new Date().getFullYear()) {
  const s = String(rawCell ?? '').trim();
  if (!s) return '';

  // 1. 纯数字 Excel 日期序列号（如 45658 ~ 55000，对应 2025–2050 年）
  if (/^\d{5}(?:\.\d+)?$/.test(s)) {
    const n = Number(s);
    if (n >= 36526 && n <= 73050) {
      return excelSerialToDateStr(n);
    }
  }

  // 2. 标准 YYYY-MM-DD / YYYY/M/D / YYYY.M.D / YYYY年M月D日
  let m = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?/.exec(s);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }

  // 3. 无年份月日：12月1日 / 12/1 / 12.1 / 12-1
  m = /^(\d{1,2})[-/.月](\d{1,2})日?$/.exec(s);
  if (m) {
    const mo = Number(m[1]);
    const d = Number(m[2]);
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      return `${fallbackYear}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }

  return '';
}

/* ==================== 智能列探测与整表分析（默认：第一栏序号，第二栏章节） ==================== */
export function analyzeExcelSheet(rows, opts = {}) {
  const cleanRows = (rows || []).filter((r) => Array.isArray(r) && r.some((c) => String(c || '').trim() !== ''));
  if (!cleanRows.length) {
    throw new Error('表格内容为空，请检查文件后再试。');
  }

  const maxCols = Math.max(...cleanRows.map((r) => r.length));
  const firstRow = cleanRows[0] || [];

  // 判断第 0 行是否为表头
  const headerKeywords = /序号|编号|顺序|天数|第几天|日期|时间|no|#|id|day|date|章节|经文|读经|内容|书卷|范围|reading|passage|备注|说明|导读|提示|remark|note|memo|comment/i;
  const hasHeader =
    typeof opts.hasHeader === 'boolean'
      ? opts.hasHeader
      : firstRow.some((c) => headerKeywords.test(String(c || ''))) &&
        parseSequenceCell(firstRow[0]) === null &&
        !parseFlexibleDateCell(firstRow[0]) &&
        parseBibleRangesFromText(firstRow.join(' ')).ranges.length === 0;

  const colHeaders = Array.from({ length: maxCols }, (_, c) => {
    const rawH = hasHeader ? String(firstRow[c] || '').trim() : '';
    return rawH ? `第${c + 1}列（${rawH}）` : `第${c + 1}列`;
  });

  const dataRows = hasHeader ? cleanRows.slice(1) : cleanRows;

  // 自动评分探测：优先识别「第一栏序号、第二栏章节」，同时兼容日期列
  let autoSeqCol = -1;
  let autoReadingCol = -1;
  let bestSeqScore = 0;
  let bestReadingScore = 0;
  const sampleN = Math.min(dataRows.length, 25);

  for (let c = 0; c < maxCols; c++) {
    let sScore = 0;
    let rScore = 0;
    const hName = hasHeader ? String(firstRow[c] || '') : '';
    if (/序号|编号|顺序|天数|第几天|no|#|id|day/i.test(hName)) sScore += 5;
    if (/日期|时间|date/i.test(hName)) sScore += 4;
    if (/章节|经文|读经|内容|书卷|范围|reading|passage/i.test(hName)) rScore += 5;

    for (let i = 0; i < sampleN; i++) {
      const cell = String(dataRows[i]?.[c] || '').trim();
      if (!cell) continue;
      if (parseSequenceCell(cell) !== null) sScore += 2.2;
      else if (parseFlexibleDateCell(cell)) sScore += 2;
      const parsed = parseBibleRangesFromText(cell);
      if (parsed.ranges.length > 0) rScore += 2.5;
    }

    if (sScore > bestSeqScore) {
      bestSeqScore = sScore;
      autoSeqCol = c;
    }
    if (rScore > bestReadingScore) {
      bestReadingScore = rScore;
      autoReadingCol = c;
    }
  }

  // 默认回退：多列时第一列序号、第二列章节；单列时第一列章节
  if (autoReadingCol < 0) {
    autoReadingCol = maxCols >= 2 ? 1 : 0;
  }
  if (autoSeqCol < 0 && maxCols >= 2) {
    autoSeqCol = autoReadingCol === 0 ? 1 : 0;
  }
  if (autoSeqCol === autoReadingCol) {
    autoSeqCol = maxCols >= 2 ? (autoReadingCol === 0 ? 1 : 0) : -1;
  }

  const seqCol =
    typeof opts.seqCol === 'number'
      ? opts.seqCol
      : typeof opts.dateCol === 'number'
        ? opts.dateCol
        : autoSeqCol;
  const readingCol = typeof opts.readingCol === 'number' ? opts.readingCol : autoReadingCol;

  // 自动识别第 3 栏「备注」列（优先表头关键词匹配，其次回退到除序号/章节外的第 3 列）
  let autoRemarkCol = -1;
  const remarkHeaderRe = /备注|说明|导读|提示|remark|note|memo|comment/i;
  if (hasHeader) {
    for (let c = 0; c < maxCols; c++) {
      if (c === seqCol || c === readingCol) continue;
      if (remarkHeaderRe.test(String(firstRow[c] || ''))) {
        autoRemarkCol = c;
        break;
      }
    }
  }
  if (autoRemarkCol < 0 && maxCols >= 3) {
    const candidateCols = [];
    for (let c = 0; c < maxCols; c++) {
      if (c !== seqCol && c !== readingCol) candidateCols.push(c);
    }
    // 优先第 3 列（索引 2），其次首个含非空文本的剩余列
    if (candidateCols.includes(2)) {
      autoRemarkCol = 2;
    } else {
      for (const c of candidateCols) {
        if (dataRows.slice(0, sampleN).some((r) => String(r?.[c] ?? '').trim() !== '')) {
          autoRemarkCol = c;
          break;
        }
      }
    }
  }
  const remarkCol = typeof opts.remarkCol === 'number' ? opts.remarkCol : autoRemarkCol;

  const fallbackYear = Number(todayKey().slice(0, 4));
  let validCount = 0;
  let errorCount = 0;
  let blankCount = 0;
  let totalChapters = 0;

  let items = dataRows.map((row, idx) => {
    const rawSeq = seqCol >= 0 ? String(row[seqCol] || '').trim() : '';
    const seqNum = parseSequenceCell(rawSeq);
    const parsedDate = seqNum === null ? parseFlexibleDateCell(rawSeq, fallbackYear) : '';
    const rawText = readingCol >= 0 ? String(row[readingCol] || '').trim() : '';
    const rawRemark = remarkCol >= 0 ? String(row[remarkCol] ?? '').replace(/\r\n?/g, '\n').trim() : '';
    const { ranges, warnings } = parseBibleRangesFromText(rawText);

    let status = 'ok';
    let errorMsg = '';
    if (!rawText || (ranges.length === 0 && warnings.length === 0)) {
      status = 'blank';
      blankCount++;
    } else if (warnings.length > 0 && ranges.length === 0) {
      status = 'error';
      errorMsg = warnings.join('；');
      errorCount++;
    } else if (warnings.length > 0) {
      status = 'warn';
      errorMsg = warnings.join('；');
      validCount++;
      totalChapters += countRangeChapters(ranges);
    } else {
      validCount++;
      totalChapters += countRangeChapters(ranges);
    }

    return {
      rowIndex: idx + (hasHeader ? 2 : 1),
      origIdx: idx,
      rawSeq,
      seqNum,
      rawDate: rawSeq,
      parsedDate,
      rawText,
      remark: rawRemark,
      displayText: ranges.length > 0 && warnings.length === 0 ? ranges.map((r) => formatRange(r)).join('、') : rawText,
      ranges,
      status,
      errorMsg
    };
  });

  // 若有效行中包含数字序号，自动按序号升序排好计划（稳定排序）
  const seqNums = items.filter((it) => it.seqNum !== null).map((it) => it.seqNum);
  if (seqNums.length >= 2 && new Set(seqNums).size >= 2) {
    items = [...items].sort((a, b) => {
      const sa = a.seqNum === null ? Number.MAX_SAFE_INTEGER : a.seqNum;
      const sb = b.seqNum === null ? Number.MAX_SAFE_INTEGER : b.seqNum;
      if (sa !== sb) return sa - sb;
      return a.origIdx - b.origIdx;
    });
  }

  const firstParsedDate = items.find((it) => it.parsedDate && it.ranges.length > 0)?.parsedDate || '';

  return {
    hasHeader,
    colHeaders,
    seqCol,
    dateCol: seqCol,
    readingCol,
    remarkCol,
    firstParsedDate,
    items,
    validCount,
    errorCount,
    blankCount,
    totalChapters
  };
}

/**
 * 将已自动排期并由用户确认/修改后的条目转换为一等公民读经计划实例
 */
export function buildPlanFromExcelItems({ title, startDate = todayKey(), items = [], skipBlankDays = true }) {
  const validItems = (items || []).filter((it) => it && Array.isArray(it.ranges) && it.ranges.length > 0);
  if (!validItems.length) {
    throw new Error('没有可导入的有效读经章节，请先修正异常行或检查所选章节列。');
  }

  const baseParsedDate = validItems[0].parsedDate || '';
  const dayEntries = validItems.map((it, idx) => {
    let offset = idx;
    if (!skipBlankDays && baseParsedDate && it.parsedDate) {
      const d = diffDays(baseParsedDate, it.parsedDate);
      if (Number.isFinite(d) && d >= 0) offset = d;
    }
    const cleanRemark = typeof it.remark === 'string' ? it.remark.replace(/\r\n?/g, '\n').trim() : '';
    const entry = {
      offset,
      ranges: it.ranges.map((r) => ({ bookId: r.bookId, start: r.start, end: r.end }))
    };
    if (cleanRemark) entry.remark = cleanRemark;
    return entry;
  });

  return createRecordSharePlanInstance({
    title: String(title || 'Excel 导入读经计划').trim().slice(0, 40),
    startDate: /^\d{4}-\d{2}-\d{2}$/.test(startDate) ? startDate : todayKey(),
    dayEntries,
    source: 'external_import'
  });
}

/** 读取外部表格文件并直接返回 sheets */
export async function loadSpreadsheetForImport(file) {
  return readSpreadsheetFile(file);
}

export { formatRange };
