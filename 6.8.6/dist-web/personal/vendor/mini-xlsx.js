/**
 * 轻量零依赖纯前端 Excel (.xlsx) & CSV 离线读写引擎（供 Manna 个人版使用）
 * - 读取：支持标准 OOXML .xlsx（含 deflate 压缩解压、sharedStrings、内联字符串、合并单元格自动展开、Excel 日期序列号自动转 YYYY-MM-DD）及 UTF-8 / GB18030 CSV
 * - 写入：生成 100% 兼容 Excel / WPS / Numbers / openpyxl 的多工作表 .xlsx 文件（含表头样式与自动列宽）
 */

/* ==================== CRC32 校验表（ZIP 写入必需） ==================== */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

const utf8Enc = new TextEncoder();
const utf8Dec = new TextDecoder('utf-8', { fatal: false });

function escXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function unescXml(str) {
  return String(str || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&amp;/g, '&');
}

/* ==================== 轻量 deflate-raw 解压（优先原生 DecompressionStream，兼容 Node 环境） ==================== */
async function inflateRawBytes(compressed) {
  // Node.js 环境直接使用原生 zlib
  if (typeof process !== 'undefined' && process.versions?.node) {
    const zlib = await import('node:zlib');
    return new Uint8Array(zlib.inflateRawSync(compressed));
  }
  // 现代浏览器与 Android WebView (Chrome 103+ / Safari 16.4+ / Firefox 113+)
  if (typeof DecompressionStream === 'function') {
    try {
      const ds = new DecompressionStream('deflate-raw');
      const writer = ds.writable.getWriter();
      writer.write(compressed);
      writer.close();
      const reader = ds.readable.getReader();
      const chunks = [];
      let total = 0;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        chunks.push(value);
        total += value.byteLength;
      }
      const out = new Uint8Array(total);
      let offset = 0;
      for (const ch of chunks) {
        out.set(ch, offset);
        offset += ch.byteLength;
      }
      return out;
    } catch {
      // 落入友好提示
    }
  }
  throw new Error('当前浏览器内核版本较旧，不支持直接解压 .xlsx，请另存为 .csv 格式后导入。');
}

/* ==================== ZIP 读取器（支持 Central Directory 定位） ==================== */
async function unzipEntries(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // 逆向查找 End of Central Directory (0x06054b50)
  let eocd = -1;
  const minPos = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minPos; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) {
    throw new Error('不是有效的 .xlsx 文件（ZIP 结构损坏）。');
  }
  const cdSize = view.getUint32(eocd + 12, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  const entries = new Map();

  let pos = cdOffset;
  const cdEnd = cdOffset + cdSize;
  while (pos + 46 <= cdEnd) {
    if (view.getUint32(pos, true) !== 0x02014b50) break;
    const method = view.getUint16(pos + 10, true);
    const compSize = view.getUint32(pos + 20, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localHeaderOffset = view.getUint32(pos + 42, true);
    const name = utf8Dec.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
    pos += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith('/')) continue;
    const lhNameLen = view.getUint16(localHeaderOffset + 26, true);
    const lhExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    const rawData = bytes.subarray(dataStart, dataStart + compSize);

    entries.set(name, { method, rawData });
  }

  return {
    has: (k) => entries.has(k),
    async getText(k) {
      const e = entries.get(k);
      if (!e) return '';
      let data;
      if (e.method === 0) {
        data = e.rawData;
      } else if (e.method === 8) {
        data = await inflateRawBytes(e.rawData);
      } else {
        throw new Error(`不支持的 ZIP 压缩方式 (${e.method})。`);
      }
      return utf8Dec.decode(data);
    }
  };
}

/* ==================== 列号/单元格坐标转换 ==================== */
function colLettersToIndex(letters) {
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

function indexToColLetters(idx) {
  let s = '';
  let n = idx + 1;
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function parseCellRef(ref) {
  const m = /^([A-Z]+)(\d+)$/i.exec(String(ref || ''));
  if (!m) return null;
  return { col: colLettersToIndex(m[1].toUpperCase()), row: Number(m[2]) - 1 };
}

/** Excel 1900 序列号转 YYYY-MM-DD */
export function excelSerialToDateStr(serial) {
  const n = Number(serial);
  if (!Number.isFinite(n) || n < 1 || n > 100000) return '';
  // Excel 错误地把 1900 当闰年，序列号 >= 60 需减 1 天
  const days = Math.floor(n) - (n >= 60 ? 2 : 1);
  const base = Date.UTC(1900, 0, 1) + days * 86400000;
  const d = new Date(base);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/* ==================== 解析 styles.xml 中的日期样式索引 ==================== */
const BUILTIN_DATE_NUMFMTS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);

function parseDateStyleIndices(stylesXml) {
  const dateStyleSet = new Set();
  if (!stylesXml) return dateStyleSet;
  const customDateFmtIds = new Set();
  const fmtRe = /<numFmt\b[^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"/gi;
  let m;
  while ((m = fmtRe.exec(stylesXml))) {
    const id = Number(m[1]);
    const code = m[2].toLowerCase().replace(/"[^"]*"/g, '');
    if (/[ymd]/.test(code) && !/^[#0.,%\s]+$/.test(code)) {
      customDateFmtIds.add(id);
    }
  }
  const cellXfsMatch = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/i.exec(stylesXml);
  if (cellXfsMatch) {
    const xfRe = /<xf\b([^>]*)\/?>/gi;
    let idx = 0;
    while ((m = xfRe.exec(cellXfsMatch[1]))) {
      const attrs = m[1];
      const numFmtM = /numFmtId="(\d+)"/i.exec(attrs);
      if (numFmtM) {
        const fid = Number(numFmtM[1]);
        if (BUILTIN_DATE_NUMFMTS.has(fid) || customDateFmtIds.has(fid)) {
          dateStyleSet.add(idx);
        }
      }
      idx++;
    }
  }
  return dateStyleSet;
}

/* ==================== 解析 sharedStrings.xml ==================== */
function parseSharedStrings(xml) {
  if (!xml) return [];
  const out = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/gi;
  let m;
  while ((m = siRe.exec(xml))) {
    const body = m[1];
    const parts = [];
    const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/gi;
    let tm;
    while ((tm = tRe.exec(body))) {
      parts.push(unescXml(tm[1]));
    }
    out.push(parts.join(''));
  }
  return out;
}

/* ==================== 解析单个工作表 XML（含合并单元格展开） ==================== */
function parseWorksheetXml(xml, sharedStrings, dateStyleSet) {
  const rowMap = new Map();
  let maxRow = -1;
  let maxCol = -1;

  const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/gi;
  let m;
  let curRowAuto = 0;
  let curColAuto = 0;

  while ((m = cellRe.exec(xml))) {
    const attrs = m[1];
    const inner = m[2] || '';
    const refM = /\br="([A-Z]+\d+)"/i.exec(attrs);
    let rIdx = curRowAuto;
    let cIdx = curColAuto;
    if (refM) {
      const parsed = parseCellRef(refM[1]);
      if (parsed) {
        rIdx = parsed.row;
        cIdx = parsed.col;
        curRowAuto = rIdx;
        curColAuto = cIdx + 1;
      }
    }
    const typeM = /\bt="([^"]+)"/i.exec(attrs);
    const cellType = typeM ? typeM[1] : '';
    const styleM = /\bs="(\d+)"/i.exec(attrs);
    const styleIdx = styleM ? Number(styleM[1]) : -1;

    let val = '';
    if (cellType === 'inlineStr') {
      const parts = [];
      const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/gi;
      let tm;
      while ((tm = tRe.exec(inner))) parts.push(unescXml(tm[1]));
      val = parts.join('');
    } else {
      const vM = /<v\b[^>]*>([\s\S]*?)<\/v>/i.exec(inner);
      const rawV = vM ? unescXml(vM[1]).trim() : '';
      if (cellType === 's') {
        const sIdx = Number(rawV);
        val = Number.isFinite(sIdx) && sharedStrings[sIdx] != null ? sharedStrings[sIdx] : '';
      } else if (cellType === 'b') {
        val = rawV === '1' ? 'TRUE' : 'FALSE';
      } else if (cellType === 'str' || cellType === 'e') {
        val = rawV;
      } else if (rawV !== '') {
        // 数值或日期序列号
        if (dateStyleSet.has(styleIdx) && Number.isFinite(Number(rawV))) {
          val = excelSerialToDateStr(Number(rawV)) || rawV;
        } else {
          val = rawV;
        }
      }
    }

    if (val !== '') {
      if (!rowMap.has(rIdx)) rowMap.set(rIdx, new Map());
      rowMap.get(rIdx).set(cIdx, val);
      if (rIdx > maxRow) maxRow = rIdx;
      if (cIdx > maxCol) maxCol = cIdx;
    }
  }

  // 自动展开合并单元格（如教会读经表常合并“月份/周次/日期”单元格）
  const mergeRe = /<mergeCell\b[^>]*ref="([A-Z]+\d+):([A-Z]+\d+)"/gi;
  while ((m = mergeRe.exec(xml))) {
    const start = parseCellRef(m[1]);
    const end = parseCellRef(m[2]);
    if (!start || !end) continue;
    const baseVal = rowMap.get(start.row)?.get(start.col);
    if (!baseVal) continue;
    const rMax = Math.min(end.row, start.row + 400);
    const cMax = Math.min(end.col, start.col + 20);
    for (let r = start.row; r <= rMax; r++) {
      if (!rowMap.has(r)) rowMap.set(r, new Map());
      for (let c = start.col; c <= cMax; c++) {
        if (!rowMap.get(r).has(c)) {
          rowMap.get(r).set(c, baseVal);
        }
      }
      if (r > maxRow) maxRow = r;
      if (cMax > maxCol) maxCol = cMax;
    }
  }

  if (maxRow < 0 || maxCol < 0) return [];
  const rows = [];
  for (let r = 0; r <= maxRow; r++) {
    const rMap = rowMap.get(r);
    const rowArr = new Array(maxCol + 1).fill('');
    if (rMap) {
      for (const [c, v] of rMap.entries()) {
        if (c <= maxCol) rowArr[c] = String(v ?? '').trim();
      }
    }
    rows.push(rowArr);
  }
  return rows;
}

/** 解析 .xlsx 二进制缓冲区 -> { sheets: [{ name, rows }] } */
export async function parseXlsxBuffer(uint8Array) {
  const bytes = uint8Array instanceof Uint8Array ? uint8Array : new Uint8Array(uint8Array);
  const zip = await unzipEntries(bytes);
  const sharedStrings = parseSharedStrings(await zip.getText('xl/sharedStrings.xml'));
  const dateStyleSet = parseDateStyleIndices(await zip.getText('xl/styles.xml'));

  // 读取工作表清单与关系映射
  const wbXml = await zip.getText('xl/workbook.xml');
  const relsXml = await zip.getText('xl/_rels/workbook.xml.rels');
  const relMap = new Map();
  if (relsXml) {
    const rRe = /<Relationship\b[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/gi;
    let rm;
    while ((rm = rRe.exec(relsXml))) {
      const target = rm[2].replace(/^\/+/, '');
      relMap.set(rm[1], target.startsWith('xl/') ? target : `xl/${target}`);
    }
  }

  const sheetDefs = [];
  if (wbXml) {
    const sRe = /<sheet\b([^>]+)\/?>/gi;
    let sm;
    while ((sm = sRe.exec(wbXml))) {
      const a = sm[1];
      const nameM = /\bname="([^"]+)"/i.exec(a);
      const ridM = /\br:id="([^"]+)"/i.exec(a);
      const name = nameM ? unescXml(nameM[1]) : `Sheet${sheetDefs.length + 1}`;
      const path = (ridM && relMap.get(ridM[1])) || `xl/worksheets/sheet${sheetDefs.length + 1}.xml`;
      sheetDefs.push({ name, path });
    }
  }
  if (!sheetDefs.length && zip.has('xl/worksheets/sheet1.xml')) {
    sheetDefs.push({ name: 'Sheet1', path: 'xl/worksheets/sheet1.xml' });
  }

  const sheets = [];
  for (const def of sheetDefs) {
    const sXml = await zip.getText(def.path);
    if (!sXml) continue;
    const rows = parseWorksheetXml(sXml, sharedStrings, dateStyleSet);
    sheets.push({ name: def.name, rows });
  }
  if (!sheets.length) {
    throw new Error('Excel 文件中未找到可读工作表。');
  }
  return { sheets };
}

/* ==================== CSV / TSV 解析（兼容 UTF-8 BOM 与 GB18030 中文编码） ==================== */
export function parseCsvBytes(uint8Array) {
  const bytes = uint8Array instanceof Uint8Array ? uint8Array : new Uint8Array(uint8Array);
  let text = utf8Dec.decode(bytes);
  // 若出现 UTF-8 解码替换字符，尝试 GB18030（Windows Excel 默认中文 CSV 编码）
  if (text.includes('\uFFFD')) {
    try {
      text = new TextDecoder('gb18030').decode(bytes);
    } catch {
      // ignore
    }
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);

  // 自动判断分隔符（逗号 vs 制表符）
  const firstLine = text.split(/\r?\n/)[0] || '';
  const delim = (firstLine.match(/\t/g) || []).length > (firstLine.match(/,/g) || []).length ? '\t' : ',';

  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delim) {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      row.push(cell.trim());
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
      cell = '';
    } else if (ch === '\n') {
      row.push(cell.trim());
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell.trim());
    if (row.some((c) => c !== '')) rows.push(row);
  }
  return { sheets: [{ name: 'CSV', rows }] };
}

/** 统一读取浏览器 File 对象（自动区分 .xlsx 与 .csv/.tsv） */
export async function readSpreadsheetFile(file) {
  if (!file) throw new Error('请选择要导入的 Excel 或 CSV 文件。');
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  // ZIP 魔数 PK\x03\x04 -> .xlsx
  const isZip = bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
  if (isZip || /\.xlsx$/i.test(file.name || '')) {
    return parseXlsxBuffer(bytes);
  }
  if (/\.xls$/i.test(file.name || '') && !isZip) {
    throw new Error('暂不支持旧版二进制 .xls 格式，请用 Excel / WPS 另存为 .xlsx 或 .csv 后导入。');
  }
  return parseCsvBytes(bytes);
}

/* ==================== 标准多工作表 .xlsx 写入器（STORE ZIP，100% 离线兼容） ==================== */
function buildZipStore(files) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, content } of files) {
    const nameBytes = utf8Enc.encode(name);
    const dataBytes = content instanceof Uint8Array ? content : utf8Enc.encode(String(content));
    const crc = crc32(dataBytes);
    const size = dataBytes.length;

    // Local File Header (30 bytes + name)
    const lh = new Uint8Array(30 + nameBytes.length);
    const lhv = new DataView(lh.buffer);
    lhv.setUint32(0, 0x04034b50, true);
    lhv.setUint16(4, 20, true); // version needed
    lhv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lhv.setUint16(8, 0, true); // STORE
    lhv.setUint16(10, 0, true);
    lhv.setUint16(12, 0x5421, true);
    lhv.setUint32(14, crc, true);
    lhv.setUint32(18, size, true);
    lhv.setUint32(22, size, true);
    lhv.setUint16(26, nameBytes.length, true);
    lhv.setUint16(28, 0, true);
    lh.set(nameBytes, 30);

    localParts.push(lh, dataBytes);

    // Central Directory Header (46 bytes + name)
    const ch = new Uint8Array(46 + nameBytes.length);
    const chv = new DataView(ch.buffer);
    chv.setUint32(0, 0x02014b50, true);
    chv.setUint16(4, 20, true);
    chv.setUint16(6, 20, true);
    chv.setUint16(8, 0x0800, true);
    chv.setUint16(10, 0, true);
    chv.setUint16(12, 0, true);
    chv.setUint16(14, 0x5421, true);
    chv.setUint32(16, crc, true);
    chv.setUint32(20, size, true);
    chv.setUint32(24, size, true);
    chv.setUint16(28, nameBytes.length, true);
    chv.setUint16(30, 0, true);
    chv.setUint16(32, 0, true);
    chv.setUint16(34, 0, true);
    chv.setUint16(36, 0, true);
    chv.setUint32(38, 0, true);
    chv.setUint32(42, offset, true);
    ch.set(nameBytes, 46);
    centralParts.push(ch);

    offset += lh.length + dataBytes.length;
  }

  const cdOffset = offset;
  let cdSize = 0;
  for (const p of centralParts) cdSize += p.length;

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, cdOffset, true);
  ev.setUint16(20, 0, true);

  const totalLen = offset + cdSize + eocd.length;
  const out = new Uint8Array(totalLen);
  let ptr = 0;
  for (const p of localParts) {
    out.set(p, ptr);
    ptr += p.length;
  }
  for (const p of centralParts) {
    out.set(p, ptr);
    ptr += p.length;
  }
  out.set(eocd, ptr);
  return out;
}

function sanitizeSheetName(name, fallbackIdx) {
  const clean = String(name || `Sheet${fallbackIdx + 1}`)
    .replace(/[\\/*?:[\]]/g, '')
    .trim()
    .slice(0, 31);
  return clean || `Sheet${fallbackIdx + 1}`;
}

function estimateDisplayWidth(val) {
  const s = String(val ?? '');
  let w = 0;
  for (let i = 0; i < s.length; i++) {
    w += s.charCodeAt(i) > 255 ? 2.1 : 1.1;
  }
  return Math.min(54, Math.max(10, Math.ceil(w) + 3));
}

/**
 * 生成标准多工作表 .xlsx 二进制数据
 * @param {Array<{ name: string, rows: Array<Array<string|number>> }>} sheets
 * @returns {Uint8Array}
 */
export function writeXlsxWorkbook(sheets) {
  const safeSheets = (sheets || []).map((s, idx) => ({
    name: sanitizeSheetName(s.name, idx),
    rows: Array.isArray(s.rows) ? s.rows : []
  }));
  if (!safeSheets.length) {
    safeSheets.push({ name: 'Sheet1', rows: [[]] });
  }

  const contentTypesOverrides = safeSheets
    .map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
    .join('');

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  ${contentTypesOverrides}
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const wbSheetsXml = safeSheets
    .map((s, i) => `<sheet name="${escXml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
    .join('');

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>${wbSheetsXml}</sheets>
</workbook>`;

  const wbRelsList = safeSheets
    .map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
    .join('');

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${wbRelsList}
  <Relationship Id="rId${safeSheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  // 样式 0：普通正文（自动换行+垂直居中）；样式 1：表头（加粗 + 柔和暖绿底）
  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2">
    <font><sz val="11"/><name val="Microsoft YaHei"/></font>
    <font><b/><sz val="11"/><color rgb="FF1F3D33"/><name val="Microsoft YaHei"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFE8F1ED"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFD8D3C8"/></left>
      <right style="thin"><color rgb="FFD8D3C8"/></right>
      <top style="thin"><color rgb="FFD8D3C8"/></top>
      <bottom style="thin"><color rgb="FFD8D3C8"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="2">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" horizontal="left" wrapText="1"/></xf>
  </cellXfs>
</styleSheet>`;

  const files = [
    { name: '[Content_Types].xml', content: contentTypesXml },
    { name: '_rels/.rels', content: rootRelsXml },
    { name: 'xl/workbook.xml', content: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', content: workbookRelsXml },
    { name: 'xl/styles.xml', content: stylesXml }
  ];

  safeSheets.forEach((sheet, idx) => {
    const colWidths = [];
    sheet.rows.forEach((row) => {
      (row || []).forEach((cell, cIdx) => {
        const w = estimateDisplayWidth(cell);
        colWidths[cIdx] = Math.max(colWidths[cIdx] || 10, w);
      });
    });
    const colsXml = colWidths.length
      ? `<cols>${colWidths.map((w, c) => `<col min="${c + 1}" max="${c + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`
      : '';

    const rowsXml = sheet.rows
      .map((row, rIdx) => {
        const styleId = rIdx === 0 ? 1 : 0;
        const cellsXml = (row || [])
          .map((val, cIdx) => {
            const ref = `${indexToColLetters(cIdx)}${rIdx + 1}`;
            if (typeof val === 'number' && Number.isFinite(val)) {
              return `<c r="${ref}" s="${styleId}"><v>${val}</v></c>`;
            }
            const text = String(val ?? '');
            return `<c r="${ref}" t="inlineStr" s="${styleId}"><is><t xml:space="preserve">${escXml(text)}</t></is></c>`;
          })
          .join('');
        return `<row r="${rIdx + 1}"${rIdx === 0 ? ' ht="24" customHeight="1"' : ''}>${cellsXml}</row>`;
      })
      .join('');

    const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  ${colsXml}
  <sheetData>${rowsXml}</sheetData>
</worksheet>`;

    files.push({ name: `xl/worksheets/sheet${idx + 1}.xml`, content: sheetXml });
  });

  return buildZipStore(files);
}
