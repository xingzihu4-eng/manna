# -*- coding: utf-8 -*-
r"""
属灵书库全量清洗、去重、双维分类索引与紧凑在线书包构建器
输入: D:\6.1.72 (主题分类 + 人物书籍)
输出:
  1. D:\6.5.7\src\data\books\catalog.json       (内置于网页与 APK 的超轻量全量书目索引)
  2. D:\6.5.7\dist-web\data\books\catalog.json  (同步网页端在线索引)
  3. D:\6.5.7\dist-web\data\books\items\*.gz    (按书分包的 Gzip 压缩纯净结构化在线阅读文件，不打入 APK)
"""
import os
import re
import sys
import gzip
import json
import zlib
import struct
import hashlib
import zipfile
from datetime import datetime
from html import escape, unescape
from html.parser import HTMLParser
from urllib.parse import unquote
import xml.etree.ElementTree as ET
from concurrent.futures import ProcessPoolExecutor, as_completed

BOOKS_SRC_ROOT = r'D:\6.1.72'
PROJECT_ROOT = r'D:\6.5.7'
SRC_CATALOG_DIR = os.path.join(PROJECT_ROOT, 'src', 'data', 'books')
DIST_BOOKS_DIR = os.path.join(PROJECT_ROOT, 'dist-web', 'data', 'books')
DIST_ITEMS_DIR = os.path.join(DIST_BOOKS_DIR, 'items')

TOPIC_ORDER = [
    '属灵灵修', '福音真理', '传扬福音', '认识圣灵',
    '生命追求', '读经祷告', '基督与十架', '教会与历史',
    '婚姻与家庭', '属灵人物', '信仰诗歌', '末世预言',
    '抵制异端', '儿童青年', '工人侍奉', '各卷查经'
]

PERSON_NAME_FIX = {
    '倪': '倪柝声',
}


def clean_topic_cat(raw_dir):
    # "1、有关属灵灵修的书籍" -> "属灵灵修", "7、有关基督与十架书籍" -> "基督与十架"
    s = re.sub(r'^\d+[、.．\s]*', '', raw_dir.strip())
    s = re.sub(r'^有关', '', s)
    s = re.sub(r'的?书籍$', '', s)
    return s.strip() or raw_dir.strip()


def clean_sub_cat(raw_dir):
    s = re.sub(r'^\d+\s*', '', raw_dir.strip())
    return s.strip() or raw_dir.strip()


def clean_person_cat(raw_dir):
    s = re.sub(r'^\d+\s*', '', raw_dir.strip())
    s = PERSON_NAME_FIX.get(s, s)
    # 多个作者名用中点连接更雅致: "陶恕 达秘 叨雷" -> "陶恕 · 达秘 · 叨雷"
    if ' ' in s:
        parts = [p for p in s.split() if p]
        if len(parts) > 1:
            s = ' · '.join(parts)
    return s.strip() or raw_dir.strip()


class CleanHTMLBuilder(HTMLParser):
    """将任意杂乱 EPUB XHTML 清洗为纯净、无内联样式污染的语义阅读 HTML"""
    SKIP_TAGS = {'head', 'style', 'script', 'svg', 'img', 'image', 'audio', 'video', 'iframe', 'object', 'noscript', 'meta', 'link', 'title'}
    BLOCK_TAGS = {'p', 'div', 'section', 'article', 'blockquote', 'pre', 'li', 'dt', 'dd', 'tr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'}
    HEADING_MAP = {'h1': 'h2', 'h2': 'h2', 'h3': 'h3', 'h4': 'h4', 'h5': 'h4', 'h6': 'h4'}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.skip_depth = 0
        self.blocks = []  # list of (tag, text_or_inline_html)
        self.cur_tag = 'p'
        self.cur_buf = []
        self.in_quote = False
        self.first_heading = ''

    def _flush_block(self):
        if not self.cur_buf:
            return
        raw_html = ''.join(self.cur_buf).strip()
        self.cur_buf = []
        # 合并多余空白但保留 <br>
        raw_html = re.sub(r'(?:<br>\s*){3,}', '<br><br>', raw_html)
        raw_html = re.sub(r'^(?:<br>\s*)+|(?:<br>\s*)+$', '', raw_html).strip()
        plain = re.sub(r'<[^>]+>', '', raw_html).strip()
        # 清理纯无意义页码或空字符
        plain_no_space = re.sub(r'[\s\u3000\xa0]+', '', plain)
        if not plain_no_space:
            return
        tag = self.cur_tag
        if self.in_quote and tag == 'p':
            tag = 'blockquote'
        if tag in ('h2', 'h3', 'h4') and not self.first_heading and len(plain) <= 60:
            self.first_heading = plain
        self.blocks.append((tag, raw_html, plain))
        self.cur_tag = 'p'

    def handle_starttag(self, tag, attrs):
        t = tag.lower().split(':')[-1]
        if self.skip_depth > 0:
            if t in self.SKIP_TAGS:
                self.skip_depth += 1
            return
        if t in self.SKIP_TAGS:
            self.skip_depth = 1
            return
        if t == 'blockquote':
            self._flush_block()
            self.in_quote = True
            self.cur_tag = 'blockquote'
        elif t in self.HEADING_MAP:
            self._flush_block()
            self.cur_tag = self.HEADING_MAP[t]
        elif t in self.BLOCK_TAGS:
            self._flush_block()
            self.cur_tag = 'blockquote' if self.in_quote else 'p'
        elif t == 'br':
            self.cur_buf.append('<br>')
        elif t == 'hr':
            self._flush_block()
            self.blocks.append(('hr', '', ''))
        elif t in ('strong', 'b'):
            self.cur_buf.append('<strong>')
        elif t in ('em', 'i'):
            self.cur_buf.append('<em>')
        elif t == 'sup':
            self.cur_buf.append('<sup>')

    def handle_endtag(self, tag):
        t = tag.lower().split(':')[-1]
        if self.skip_depth > 0:
            if t in self.SKIP_TAGS:
                self.skip_depth -= 1
            return
        if t == 'blockquote':
            self._flush_block()
            self.in_quote = False
        elif t in self.HEADING_MAP or t in self.BLOCK_TAGS:
            self._flush_block()
        elif t in ('strong', 'b'):
            self.cur_buf.append('</strong>')
        elif t in ('em', 'i'):
            self.cur_buf.append('</em>')
        elif t == 'sup':
            self.cur_buf.append('</sup>')

    def handle_data(self, data):
        if self.skip_depth > 0:
            return
        if not data:
            return
        # 清洗控制字符，保留正常中英文空格
        cleaned = re.sub(r'[\x00-\x08\x0b\x0c\x0e-\x1f]', '', data)
        cleaned = re.sub(r'[ \t\r\n]+', ' ', cleaned)
        if cleaned:
            self.cur_buf.append(escape(cleaned, quote=False))

    def finish(self):
        self._flush_block()
        return self.blocks, self.first_heading


def fix_unbalanced_inline(html_str):
    for tag in ('strong', 'em', 'sup'):
        opens = len(re.findall(f'<{tag}>', html_str))
        closes = len(re.findall(f'</{tag}>', html_str))
        if opens > closes:
            html_str += f'</{tag}>' * (opens - closes)
        elif closes > opens:
            html_str = re.sub(f'</{tag}>', '', html_str, count=(closes - opens))
    return html_str


def blocks_to_html_and_chars(blocks, drop_leading_title=None):
    parts = []
    char_cnt = 0
    dropped = False
    for idx, (tag, inner, plain) in enumerate(blocks):
        if tag == 'hr':
            parts.append('<hr>')
            continue
        inner = fix_unbalanced_inline(inner)
        # 若首段标题与章节标题完全重复，去掉首段重复标题避免双标题
        if idx == 0 and not dropped and drop_leading_title and tag in ('h2', 'h3', 'h4', 'p'):
            norm_a = re.sub(r'[\s\u3000·•:：\-—_]+', '', plain)
            norm_b = re.sub(r'[\s\u3000·•:：\-—_]+', '', drop_leading_title)
            if norm_a and norm_a == norm_b:
                dropped = True
                continue
        char_cnt += len(re.sub(r'\s+', '', plain))
        parts.append(f'<{tag}>{inner}</{tag}>')
    return ''.join(parts), char_cnt


def read_zip_entries_resilient(fp):
    """支持标准 ZIP 与尾部截断 EPUB 的容错读取，返回 dict: norm_path -> bytes"""
    entries = {}
    try:
        with zipfile.ZipFile(fp, 'r') as zf:
            for info in zf.infolist():
                if info.is_dir():
                    continue
                k = info.filename.replace('\\', '/').lstrip('/')
                try:
                    entries[k] = zf.read(info)
                except Exception:
                    pass
        if entries:
            return entries
    except Exception:
        pass

    # 流式扫描 PK\x03\x04 抢救尾部截断的 EPUB
    with open(fp, 'rb') as f:
        data = f.read()
    pos = 0
    n = len(data)
    while pos + 30 <= n:
        if data[pos:pos+4] != b'PK\x03\x04':
            nxt = data.find(b'PK\x03\x04', pos + 1)
            if nxt == -1:
                break
            pos = nxt
            continue
        ver, flag, method, mtime, mdate, crc, csize, usize, fnlen, exlen = struct.unpack('<HHHHHIIIHH', data[pos+4:pos+30])
        fn = data[pos+30:pos+30+fnlen].decode('utf-8', 'replace').replace('\\', '/').lstrip('/')
        dstart = pos + 30 + fnlen + exlen
        dend = dstart + csize
        if csize == 0 or dend > n:
            pos = dstart if csize == 0 else n
            continue
        comp = data[dstart:dend]
        try:
            raw = comp if method == 0 else zlib.decompress(comp, -15)
            entries[fn] = raw
        except Exception:
            pass
        pos = dend
    return entries


def decode_bytes_smart(raw_bytes):
    if raw_bytes.startswith(b'\xef\xbb\xbf'):
        raw_bytes = raw_bytes[3:]
    for enc in ('utf-8', 'gb18030', 'utf-16'):
        try:
            return raw_bytes.decode(enc)
        except Exception:
            continue
    return raw_bytes.decode('utf-8', 'replace')


def resolve_rel_path(base_dir, href):
    href = unquote(href.split('#')[0]).replace('\\', '/')
    if not href:
        return ''
    joined = (base_dir + '/' + href) if base_dir else href
    parts = []
    for seg in joined.split('/'):
        if not seg or seg == '.':
            continue
        if seg == '..':
            if parts:
                parts.pop()
        else:
            parts.append(seg)
    return '/'.join(parts)


def strip_xml_namespaces(xml_str):
    """清除所有 XML 命名空间声明、标签前缀与属性前缀（如 opf:scheme="ISBN"），彻底避免 unbound prefix 异常"""
    s = re.sub(r'\sxmlns(?::[A-Za-z_][\w.-]*)?=(["\']).*?\1', '', xml_str, flags=re.S)
    s = re.sub(r'<(/?)[A-Za-z_][\w.-]*:([A-Za-z_][\w.-]*)', r'<\1\2', s)
    s = re.sub(r'(\s)[A-Za-z_][\w.-]*:([A-Za-z_][\w.-]*\s*=)', r'\1\2', s)
    return s


def natural_sort_key(text):
    """自然数字排序键：确保 ch2.html 排在 ch10.html 之前"""
    return [int(tok) if tok.isdigit() else tok.lower() for tok in re.split(r'(\d+)', str(text or ''))]


def parse_ncx_titles(ncx_xml_str, ncx_dir):
    """返回 ordered list of (path_no_frag, label) 与 path_to_label 映射"""
    title_map = {}
    try:
        root = ET.fromstring(strip_xml_namespaces(ncx_xml_str))
        for np in root.iter():
            if np.tag.split('}')[-1].lower() == 'navpoint':
                lbl = ''
                src = ''
                for child in np:
                    ctag = child.tag.split('}')[-1].lower()
                    if ctag == 'navlabel':
                        lbl = ''.join(child.itertext()).strip()
                    elif ctag == 'content':
                        src = child.attrib.get('src', '').strip()
                if src and lbl:
                    full_p = resolve_rel_path(ncx_dir, src)
                    if full_p and full_p not in title_map:
                        title_map[full_p] = lbl
    except Exception:
        pass
    return title_map


def parse_nav_titles(nav_html_str, nav_dir):
    title_map = {}
    for m in re.finditer(r'<a[^>]+href=["\']([^"\']+)["\'][^>]*>(.*?)</a>', nav_html_str, flags=re.I | re.S):
        href, inner = m.group(1), m.group(2)
        lbl = unescape(re.sub(r'<[^>]+>', '', inner)).strip()
        full_p = resolve_rel_path(nav_dir, href)
        if full_p and lbl and full_p not in title_map:
            title_map[full_p] = lbl
    return title_map


def split_giant_chapter_if_needed(ch_title, blocks):
    """若单个 HTML 文件超过 18000 字且内部包含多个明确章节标题，自动拆分为多章"""
    total_len = sum(len(p) for _, _, p in blocks)
    if total_len < 18000:
        return [(ch_title, blocks)]

    heading_indices = [
        i for i, (tag, _, plain) in enumerate(blocks)
        if (tag in ('h2', 'h3') and 1 <= len(plain) <= 50)
        or (tag == 'p' and len(plain) <= 38 and re.match(r'^(?:第[零一二三四五六七八九十百千万0-9]+[章篇回讲节部卷]|序言|前言|导言|附录)', plain))
    ]
    if len(heading_indices) < 2:
        return [(ch_title, blocks)]

    sub_chapters = []
    if heading_indices[0] > 0:
        pre_blocks = blocks[:heading_indices[0]]
        if sum(len(p) for _, _, p in pre_blocks) > 40:
            sub_chapters.append((ch_title, pre_blocks))

    for idx_pos, start_i in enumerate(heading_indices):
        end_i = heading_indices[idx_pos + 1] if idx_pos + 1 < len(heading_indices) else len(blocks)
        sub_title = blocks[start_i][2].strip()
        seg_blocks = blocks[start_i:end_i]
        sub_chapters.append((sub_title, seg_blocks))
    return sub_chapters if len(sub_chapters) >= 2 else [(ch_title, blocks)]


def clean_book_title_and_author(meta_title, meta_author, file_stem, person_hints):
    stem = re.sub(r'^[\d._\-、\s]+(?=[A-Za-z\u4e00-\u9fff《])', '', file_stem).strip()
    # 去掉文件名常见书名号外框
    stem = stem.strip('《》')
    bad_titles = {'', 'untitled', 'unknown', 'index', 'book', '未知', '无标题', '目录', '封面'}

    t = (meta_title or '').strip().strip('《》')
    if t.lower() in bad_titles or len(t) <= 1 or re.fullmatch(r'[\d_\-.]+', t):
        t = stem or file_stem

    a = (meta_author or '').strip()
    if a.lower() in {'', 'unknown', 'admin', 'calibre', '未知', '佚名', 'none', 'null'} or 'calibre' in a.lower():
        a = ''

    # 尝试从形如 "乳香岗(蒋贻庆)" 或 "史祈生 耶稣十二门徒" 推断作者
    if not a:
        paren_m = re.search(r'[（(]([\u4e00-\u9fff·•]{2,8})[)）]$', stem)
        if paren_m:
            a = paren_m.group(1)
            t = re.sub(r'\s*[（(][\u4e00-\u9fff·•]{2,8}[)）]$', '', t).strip()
    if not a and person_hints:
        first_p = person_hints[0]
        if first_p not in {'传记', '初信', '福音', '主日学', '历史与三自', '其他弟兄信息', '神学类', '新增书籍'} and '·' not in first_p:
            a = first_p
    if not a and ' ' in stem:
        sp = stem.split()
        if len(sp) == 2 and 2 <= len(sp[0]) <= 5 and re.fullmatch(r'[\u4e00-\u9fff]+', sp[0]):
            a = sp[0]
            if t == stem:
                t = sp[1]

    return t or file_stem, a


def process_single_epub(task):
    book_id, fp, file_stem, person_hints = task
    entries = read_zip_entries_resilient(fp)
    if not entries:
        return None

    lower_lookup = {k.lower(): k for k in entries.keys()}

    opf_path = ''
    if 'meta-inf/container.xml' in lower_lookup:
        c_xml = decode_bytes_smart(entries[lower_lookup['meta-inf/container.xml']])
        m = re.search(r'full-path=["\']([^"\']+)["\']', c_xml, flags=re.I)
        if m:
            cand = m.group(1).replace('\\', '/').lstrip('/')
            opf_path = lower_lookup.get(cand.lower(), cand)

    if not opf_path or opf_path not in entries:
        for k in entries.keys():
            if k.lower().endswith('.opf'):
                opf_path = k
                break

    meta_title = ''
    meta_author = ''
    ordered_html_paths = []
    toc_titles = {}

    if opf_path and opf_path in entries:
        opf_dir = os.path.dirname(opf_path).replace('\\', '/')
        opf_str = decode_bytes_smart(entries[opf_path])
        try:
            opf_clean = strip_xml_namespaces(opf_str)
            root = ET.fromstring(opf_clean)
            for el in root.iter():
                tg = el.tag.split('}')[-1].lower()
                if tg == 'title' and not meta_title:
                    meta_title = ''.join(el.itertext()).strip()
                elif tg == 'creator' and not meta_author:
                    meta_author = ''.join(el.itertext()).strip()

            manifest = {}
            ncx_href = ''
            nav_href = ''
            for el in root.iter():
                if el.tag.split('}')[-1].lower() == 'item':
                    iid = el.attrib.get('id', '')
                    href = el.attrib.get('href', '')
                    mtype = el.attrib.get('media-type', '').lower()
                    props = el.attrib.get('properties', '').lower()
                    full_h = resolve_rel_path(opf_dir, href)
                    actual_k = lower_lookup.get(full_h.lower(), full_h)
                    manifest[iid] = (actual_k, mtype)
                    if 'ncx' in mtype or href.lower().endswith('.ncx'):
                        ncx_href = actual_k
                    if 'nav' in props:
                        nav_href = actual_k

            if nav_href and nav_href in entries:
                toc_titles.update(parse_nav_titles(decode_bytes_smart(entries[nav_href]), os.path.dirname(nav_href)))
            if ncx_href and ncx_href in entries:
                for k_p, v_t in parse_ncx_titles(decode_bytes_smart(entries[ncx_href]), os.path.dirname(ncx_href)).items():
                    ak = lower_lookup.get(k_p.lower(), k_p)
                    toc_titles.setdefault(ak, v_t)

            for el in root.iter():
                if el.tag.split('}')[-1].lower() == 'itemref':
                    idref = el.attrib.get('idref', '')
                    if idref in manifest:
                        ak, mtype = manifest[idref]
                        if ak in entries and (ak.lower().endswith(('.html', '.xhtml', '.htm', '.xml')) or 'html' in mtype):
                            if ak not in ordered_html_paths:
                                ordered_html_paths.append(ak)
        except Exception:
            # 正则兜底解析不规范 OPF XML，依然严格遵照 <spine><itemref> 顺序
            manifest_re = {}
            ncx_href = ''
            for m in re.finditer(r'<item\b([^>]+?)/?>', opf_str, flags=re.I | re.S):
                attrs = dict(re.findall(r'([A-Za-z_][\w:-]*)\s*=\s*["\']([^"\']*)["\']', m.group(1)))
                iid = attrs.get('id', '')
                href = attrs.get('href', '')
                mtype = attrs.get('media-type', '').lower()
                full_h = resolve_rel_path(opf_dir, href)
                actual_k = lower_lookup.get(full_h.lower(), full_h)
                if iid:
                    manifest_re[iid] = (actual_k, mtype)
                if 'ncx' in mtype or href.lower().endswith('.ncx'):
                    ncx_href = actual_k
            if ncx_href and ncx_href in entries:
                for k_p, v_t in parse_ncx_titles(decode_bytes_smart(entries[ncx_href]), os.path.dirname(ncx_href)).items():
                    ak = lower_lookup.get(k_p.lower(), k_p)
                    toc_titles.setdefault(ak, v_t)
            for m in re.finditer(r'<itemref\b[^>]*\bidref=["\']([^"\']+)["\']', opf_str, flags=re.I):
                idref = m.group(1)
                if idref in manifest_re:
                    ak, mtype = manifest_re[idref]
                    if ak in entries and (ak.lower().endswith(('.html', '.xhtml', '.htm', '.xml')) or 'html' in mtype):
                        if ak not in ordered_html_paths:
                            ordered_html_paths.append(ak)

    if not ordered_html_paths:
        # 容错回退：按自然数字序扫描所有 HTML/XHTML
        for k in sorted(entries.keys(), key=natural_sort_key):
            if k.lower().endswith(('.html', '.xhtml', '.htm')) and not k.lower().endswith('nav.xhtml'):
                ordered_html_paths.append(k)
            elif k.lower().endswith('.ncx') and not toc_titles:
                toc_titles.update(parse_ncx_titles(decode_bytes_smart(entries[k]), os.path.dirname(k)))

    chapters = []
    total_chars = 0

    for h_path in ordered_html_paths:
        raw_html = decode_bytes_smart(entries[h_path])
        parser = CleanHTMLBuilder()
        try:
            parser.feed(raw_html)
            blocks, first_h = parser.finish()
        except Exception:
            continue
        if not blocks:
            continue

        ch_label = toc_titles.get(h_path) or toc_titles.get(lower_lookup.get(h_path.lower(), ''), '') or first_h
        ch_label = re.sub(r'\s+', ' ', ch_label).strip()
        if not ch_label:
            ch_label = f'第 {len(chapters) + 1} 部分'

        for sub_title, sub_blocks in split_giant_chapter_if_needed(ch_label, blocks):
            clean_h, ch_chars = blocks_to_html_and_chars(sub_blocks, drop_leading_title=sub_title)
            if ch_chars < 3:
                continue
            total_chars += ch_chars
            chapters.append({
                't': sub_title[:80],
                'h': clean_h
            })

    if not chapters or total_chars < 20:
        return None

    title, author = clean_book_title_and_author(meta_title, meta_author, file_stem, person_hints)
    book_payload = {
        'id': book_id,
        'title': title,
        'author': author,
        'chapters': chapters
    }
    os.makedirs(DIST_ITEMS_DIR, exist_ok=True)
    out_fp = os.path.join(DIST_ITEMS_DIR, f'{book_id}.gz')
    json_bytes = json.dumps(book_payload, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    gz_bytes = gzip.compress(json_bytes, compresslevel=6, mtime=0)
    with open(out_fp, 'wb') as f:
        f.write(gz_bytes)

    return {
        'id': book_id,
        'title': title,
        'author': author,
        'chCount': len(chapters),
        'wordCount': total_chars,
        'sizeKb': max(1, round(len(gz_bytes) / 1024))
    }


def build_docx_guide_book():
    r"""将 D:\6.1.72\人物书籍\书.docx（《谨慎你所阅读的书｜属灵份量的书籍推荐》）一并转为首推导读书"""
    docx_fp = os.path.join(BOOKS_SRC_ROOT, '人物书籍', '书.docx')
    if not os.path.isfile(docx_fp):
        return None
    try:
        with zipfile.ZipFile(docx_fp, 'r') as zf:
            xml_data = zf.read('word/document.xml')
        root = ET.fromstring(xml_data)
        paras = []
        for p in root.iter():
            if p.tag.split('}')[-1] == 'p':
                txt = ''.join(p.itertext()).strip()
                if txt:
                    paras.append(txt)
        if not paras:
            return None
        chapters = []
        cur_title = '导读与推荐总览'
        cur_ps = []
        total_w = 0
        for line in paras:
            if re.match(r'^(?:\d+[、.．]|一、|二、|三、|四、|五、|六、|七、|八、)', line) and len(line) <= 42 and cur_ps:
                chapters.append({'t': cur_title, 'h': ''.join(f'<p>{escape(x)}</p>' for x in cur_ps)})
                cur_title = line
                cur_ps = []
            else:
                cur_ps.append(line)
                total_w += len(line)
        if cur_ps:
            chapters.append({'t': cur_title, 'h': ''.join(f'<p>{escape(x)}</p>' for x in cur_ps)})
        book_id = 'b_guide_recommend'
        payload = {
            'id': book_id,
            'title': '谨慎你所阅读的书 · 属灵书籍推荐导读',
            'author': '书目导读',
            'chapters': chapters
        }
        os.makedirs(DIST_ITEMS_DIR, exist_ok=True)
        raw_b = json.dumps(payload, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
        gz_b = gzip.compress(raw_b, compresslevel=6, mtime=0)
        with open(os.path.join(DIST_ITEMS_DIR, f'{book_id}.gz'), 'wb') as f:
            f.write(gz_b)
        src_items_dir = os.path.join(SRC_CATALOG_DIR, 'items')
        os.makedirs(src_items_dir, exist_ok=True)
        with open(os.path.join(src_items_dir, f'{book_id}.gz'), 'wb') as f:
            f.write(gz_b)
        return {
            'id': book_id,
            't': payload['title'],
            'a': payload['author'],
            'ch': len(chapters),
            'w': total_w,
            'sz': max(1, round(len(gz_b) / 1024)),
            'tp': ['属灵灵修'],
            'ts': [],
            'pp': [],
            'ps': []
        }
    except Exception:
        return None


def main():
    os.makedirs(SRC_CATALOG_DIR, exist_ok=True)
    os.makedirs(DIST_ITEMS_DIR, exist_ok=True)

    # 1. 扫描并按 SHA1 去重，同时聚合每本书在「主题分类」与「人物书籍」中的所有归属路径
    by_hash = {}
    for dp, _, fns in os.walk(BOOKS_SRC_ROOT):
        for fn in sorted(fns):
            if fn.startswith('._') or fn.startswith('.'):
                continue
            if not fn.lower().endswith('.epub'):
                continue
            fp = os.path.join(dp, fn)
            rel = os.path.relpath(fp, BOOKS_SRC_ROOT)
            parts = rel.split(os.sep)
            top_group = parts[0] if parts else ''

            with open(fp, 'rb') as f:
                h = hashlib.sha1(f.read()).hexdigest()[:12]
            book_id = f'b_{h}'

            if book_id not in by_hash:
                by_hash[book_id] = {
                    'id': book_id,
                    'fp': fp,
                    'stem': os.path.splitext(fn)[0],
                    'topics': set(),
                    'topic_subs': set(),
                    'people': set(),
                    'person_subs': set()
                }
            rec = by_hash[book_id]
            if top_group == '主题分类' and len(parts) >= 3:
                t_cat = clean_topic_cat(parts[1])
                rec['topics'].add(t_cat)
                if len(parts) >= 4:
                    sub_label = ' · '.join(clean_sub_cat(x) for x in parts[2:-1])
                    if sub_label:
                        rec['topic_subs'].add(f'{t_cat}/{sub_label}')
            elif top_group == '人物书籍' and len(parts) >= 3:
                p_cat = clean_person_cat(parts[1])
                rec['people'].add(p_cat)
                if len(parts) >= 4:
                    sub_label = ' · '.join(clean_sub_cat(x) for x in parts[2:-1])
                    if sub_label:
                        rec['person_subs'].add(f'{p_cat}/{sub_label}')

    print(f'Discovered {len(by_hash)} unique EPUB books. Converting in parallel...')

    tasks = [
        (bid, info['fp'], info['stem'], sorted(info['people']))
        for bid, info in by_hash.items()
    ]

    results = {}
    failed = []
    with ProcessPoolExecutor(max_workers=min(8, os.cpu_count() or 4)) as ex:
        fut_map = {ex.submit(process_single_epub, t): t for t in tasks}
        done_cnt = 0
        for fut in as_completed(fut_map):
            done_cnt += 1
            t = fut_map[fut]
            try:
                res = fut.result()
                if res:
                    results[t[0]] = res
                else:
                    failed.append(t[1])
            except Exception as e:
                failed.append(f'{t[1]} ({e})')
            if done_cnt % 300 == 0 or done_cnt == len(tasks):
                print(f'  Progress: {done_cnt}/{len(tasks)} converted (ok={len(results)}, fail={len(failed)})')

    books_list = []
    guide = build_docx_guide_book()
    if guide:
        books_list.append(guide)

    for bid, info in by_hash.items():
        if bid not in results:
            continue
        r = results[bid]
        books_list.append({
            'id': bid,
            't': r['title'],
            'a': r['author'],
            'ch': r['chCount'],
            'w': r['wordCount'],
            'sz': r['sizeKb'],
            'tp': sorted(info['topics'], key=lambda x: TOPIC_ORDER.index(x) if x in TOPIC_ORDER else 999),
            'ts': sorted(info['topic_subs']),
            'pp': sorted(info['people']),
            'ps': sorted(info['person_subs'])
        })

    # 排序：导读书置顶，其余按主题优先级 + 书名排序
    def sort_key(item):
        if item['id'] == 'b_guide_recommend':
            return (-1, '')
        t_idx = TOPIC_ORDER.index(item['tp'][0]) if item['tp'] and item['tp'][0] in TOPIC_ORDER else 99
        return (t_idx, item['t'])

    books_list.sort(key=sort_key)

    # 构建主题分类树与人物分类树统计
    topic_counts = {}
    topic_subs_map = {}
    person_counts = {}
    person_subs_map = {}

    for b in books_list:
        for tp in b['tp']:
            topic_counts[tp] = topic_counts.get(tp, 0) + 1
        for ts in b['ts']:
            cat, sub = ts.split('/', 1)
            topic_subs_map.setdefault(cat, {})
            topic_subs_map[cat][sub] = topic_subs_map[cat].get(sub, 0) + 1
        for pp in b['pp']:
            person_counts[pp] = person_counts.get(pp, 0) + 1
        for ps in b['ps']:
            cat, sub = ps.split('/', 1)
            person_subs_map.setdefault(cat, {})
            person_subs_map[cat][sub] = person_subs_map[cat].get(sub, 0) + 1

    topic_tree = []
    for tp in TOPIC_ORDER:
        if tp in topic_counts:
            subs = [{'name': k, 'count': v} for k, v in sorted(topic_subs_map.get(tp, {}).items())]
            topic_tree.append({'name': tp, 'count': topic_counts[tp], 'subs': subs})
    for tp, cnt in sorted(topic_counts.items()):
        if tp not in TOPIC_ORDER:
            subs = [{'name': k, 'count': v} for k, v in sorted(topic_subs_map.get(tp, {}).items())]
            topic_tree.append({'name': tp, 'count': cnt, 'subs': subs})

    # 人物排序：按原文件夹编号习惯与书籍数量兼顾
    PREFERRED_PEOPLE = [
        '王国显', '倪柝声', '江守道', '陈希曾', '刘志雄', '王明道 · 李慕圣',
        '孙国铎 · 孙德生', '史百克', '陶恕 · 达秘 · 叨雷', '迈尔 · 司布真',
        '慕安德烈', '钟马田 · 宣信', '宾路易师母 · 索尔', '田雅各 · 贾玉铭',
        '盖恩 · 劳伦斯 · 俞成华', '摩根 · 马金多 · 巴刻', '焦源濂 · 杨绍唐',
        '杨腓力 · 蓝培德', '史伯诚 · 柏勒', '陈则信 · 陈终道', '黄共明',
        '传记', '初信', '福音', '主日学', '历史与三自', '神学类', '其他弟兄信息', '新增书籍'
    ]
    person_tree = []
    for pp in PREFERRED_PEOPLE:
        if pp in person_counts:
            subs = [{'name': k, 'count': v} for k, v in sorted(person_subs_map.get(pp, {}).items())]
            person_tree.append({'name': pp, 'count': person_counts[pp], 'subs': subs})
    for pp, cnt in sorted(person_counts.items()):
        if pp not in PREFERRED_PEOPLE:
            subs = [{'name': k, 'count': v} for k, v in sorted(person_subs_map.get(pp, {}).items())]
            person_tree.append({'name': pp, 'count': cnt, 'subs': subs})

    catalog = {
        'version': datetime.now().strftime('%Y%m%d%H%M%S'),
        'totalBooks': len(books_list),
        'topicTree': topic_tree,
        'personTree': person_tree,
        'books': books_list
    }

    cat_bytes = json.dumps(catalog, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    for out_cat in [
        os.path.join(SRC_CATALOG_DIR, 'catalog.json'),
        os.path.join(DIST_BOOKS_DIR, 'catalog.json')
    ]:
        os.makedirs(os.path.dirname(out_cat), exist_ok=True)
        with open(out_cat, 'wb') as f:
            f.write(cat_bytes)

    total_items_bytes = sum(
        os.path.getsize(os.path.join(DIST_ITEMS_DIR, fn))
        for fn in os.listdir(DIST_ITEMS_DIR)
        if fn.endswith('.gz')
    )
    print(f'\nDONE! Total books={len(books_list)}, catalog_size={len(cat_bytes)/1024:.1f}KB, items_gz_total={total_items_bytes/1048576:.2f}MB')
    if failed:
        print('FAILED_FILES:', len(failed))
        for x in failed[:15]:
            print(' -', x)


if __name__ == '__main__':
    main()
