#!/usr/bin/env python3
"""
v6.6.6 属灵书库数据清洗与去重脚本：
1. 彻底分离书名 (t) 与作者 (a)，规范作者异名/繁体/多余括号与占位符；严格保护以人名开头的真实书名/传记/圣经卷名。
2. 挑出并合并同名重复书籍（保留字数/章节更完整的唯一主条目 canonicalId），合并其全部主题分类 (tp/ts) 与人物分类 (pp/ps)。
3. 重算 topicTree 与 personTree 的准确书籍计数，输出 removedId -> canonicalId 映射表供旧数据无损迁移。
"""
import json, re
from collections import defaultdict, Counter

CATALOG_PATH = 'src/data/books/catalog.json'
MAP_OUT_PATH = 'src/personal/book-id-migrations.js'

with open(CATALOG_PATH, 'r', encoding='utf-8') as f:
    cat = json.load(f)

orig_books = cat['books']

AUTHOR_MAP = {
    '倪柝聲': '倪柝声',
    '倪': '倪柝声',
    '王國顯': '王国显',
    '慕安得烈': '慕安德烈',
    '何曉東': '何晓东',
    'Frederick Brotherton Meyer': '迈尔',
    '蓝培德(Dr. Lance Lambert)': '蓝培德',
    '教會工人培訓手冊': '教会工人培训手册',
    '约翰．班扬': '约翰·班扬',
    '约翰本仁': '约翰·班扬',
    '福克斯John Fox': '福克斯',
    '约翰 加尔文': '加尔文',
    '1': '',
    'qq': '',
    '传记': '',
}

EXTRA_AUTHOR_PREFIXES = {
    '倪柝聲': '倪柝声', '倪柝声': '倪柝声',
    '王國顯': '王国显', '王国显': '王国显',
    '慕安得烈': '慕安德烈', '慕安德烈': '慕安德烈',
    '何曉東': '何晓东', '何晓东': '何晓东',
    '宾路易师母': '宾路易师母', '宾路易': '宾路易师母',
    '盖恩夫人': '盖恩夫人', '史百克': '史百克', '江守道': '江守道',
    '陈希曾': '陈希曾', '刘志雄': '刘志雄', '王明道': '王明道',
    '李慕圣': '李慕圣', '司布真': '司布真', '陶恕': '陶恕',
    '达秘': '达秘', '叨雷': '叨雷', '迈尔': '迈尔',
    '钟马田': '钟马田', '宣信': '宣信', '俞成华': '俞成华',
    '摩根': '摩根', '巴刻': '巴刻', '唐崇荣': '唐崇荣',
    '贾玉铭': '贾玉铭', '宋尚节': '宋尚节', '杨绍唐': '杨绍唐',
    '麦敬道': '麦敬道', '马太亨利': '马太亨利', '黄迦勒': '黄迦勒',
    '丁道尔': '丁道尔', '史伯诚': '史伯诚', '焦源濂': '焦源濂',
    '奥古斯丁': '奥古斯丁', '芬乃伦': '芬乃伦', '张郁岚': '张郁岚',
    '孙德生': '孙德生', '麦道卫': '麦道卫', '黄共明': '黄共明',
    '田雅各': '田雅各', '柏勒': '柏勒', '孙国铎': '孙国铎',
    '蓝培德': '蓝培德', '赵西门': '赵西门', '郑惠端': '郑惠端',
    '徐尔建': '徐尔建', '安克伯': '安克伯', '吴主光': '吴主光',
    '戴致进': '戴致进', '葛培理': '葛培理', '哈列斯比': '哈列斯比',
}

PROTECTED_TITLES = {
    '倪柝声 中流砥柱',
    '杨心斐自传：夜间的歌唱',
    '马太亨利祷告法',
    '劳伦斯属灵格言',
    '司布真复兴讲坛',
    '司布真杂文',
    '刘志雄文集（合集）',
    '以撒华滋：英国现代圣诗的先驱',
    '传记：丁道尔',
    '传记 席胜魔',
    '传记 贾艾梅',
    '改教领袖加尔文',
    '有关宣信',
    '神的仆人叶乃光',
    '二十世纪中国一位伟大布道家－赵世光牧师',
    '劬劳的祭司-豪威尔',
    '江守道福音丛书',
}

SUFFIX_AUTHOR_IDS = {
    'b_f3b751c95cde', # 神的雕刻 赵西门
    'b_832c1a0421ed', # 奇异恩典 郑惠端
    'b_071343f38a78', # 福州复兴讲地方教会 徐尔建
}

known_authors = set(EXTRA_AUTHOR_PREFIXES.values())
for b in orig_books:
    a = AUTHOR_MAP.get(b.get('a', '').strip(), b.get('a', '').strip())
    if a and len(a) >= 2 and a not in ('吗哪', '福音书房', '书目导读', '教会工人培训手册'):
        known_authors.add(a)

def clean_title_author(b):
    orig_t = b['t'].strip()
    orig_a = b.get('a', '').strip()
    a = AUTHOR_MAP.get(orig_a, orig_a)
    a = re.sub(r'\s*[（(][A-Za-z0-9\s\.\-]+[)）]\s*$', '', a).strip()
    t = orig_t

    if orig_t in PROTECTED_TITLES:
        return t, a

    # 1. Collection prefixes: 倪全集21— / 陶恕文集08—— / 史百克文集07—— / 江守道拾珍集33—— / N12
    m_col = re.match(r'^(?:倪全集|陶恕文集|史百克文集|江守道拾珍集|王明道文库|N)\s*\d+\s*[—\-–:：\s]+(.+)$', t)
    if m_col:
        cand = m_col.group(1).strip()
        if len(cand) >= 2:
            t = cand
            return t, a

    # 2. Bracketed author prefix: 【作者】书名 / [作者]书名
    m_brk = re.match(r'^[【\[]([^】\]]{2,8})[】\]]\s*(.+)$', t)
    if m_brk:
        p_auth = m_brk.group(1).strip()
        rest = m_brk.group(2).strip()
        if p_auth in known_authors or p_auth in EXTRA_AUTHOR_PREFIXES or (a and p_auth == a):
            if not a or a == '吗哪':
                a = EXTRA_AUTHOR_PREFIXES.get(p_auth, p_auth)
            t = rest
            return t, a

    # 3. Leading author + separator or 《 (including unclosed 《 like 丁道尔《以弗所书)
    cand_authors = []
    if a and len(a) >= 2: cand_authors.append(a)
    if orig_a and orig_a != a and len(orig_a) >= 2: cand_authors.append(orig_a)
    for ka in sorted(EXTRA_AUTHOR_PREFIXES.keys(), key=len, reverse=True):
        if ka not in cand_authors:
            cand_authors.append(ka)

    for ca in cand_authors:
        if t.startswith(ca) and len(t) > len(ca):
            after = t[len(ca):]
            norm_ca = EXTRA_AUTHOR_PREFIXES.get(ca, ca)
            allowed = (norm_ca == a or orig_a == after.strip() or a in ('', '吗哪', '福音书房') or ca == orig_a)
            if not allowed:
                continue
            m_sep = re.match(r'^[\s　\-—–:：/·•]+(.+)$', after)
            if m_sep:
                rest = m_sep.group(1).strip()
                if len(rest) >= 2 and not rest.startswith(('传记', '自传', '生平')):
                    a = norm_ca
                    t = rest
                    break
            m_book = re.match(r'^《([^》]+)》?$', after.strip())
            if m_book:
                a = norm_ca
                t = m_book.group(1).strip()
                break

    # 4. Explicit suffix author
    if b['id'] in SUFFIX_AUTHOR_IDS and a and t.endswith(' ' + a):
        t = t[:-(len(a) + 1)].strip()

    # 5. Strip outer 《...》 or dangling leading 《
    if t.startswith('《') and t.endswith('》') and t.count('《') == 1 and t.count('》') == 1:
        t = t[1:-1].strip()
    elif t.startswith('《') and '》' not in t:
        t = t[1:].strip()

    return t, a

T2S = str.maketrans(
    '屬靈書記傳啟經講詩約馬羅歷國會義愛榮樂豐滿勝戰爭師僕寶願應贖賜靜內裏裡當於與為無從來進開門見聽說話語讀寫認識論證讚潔淨華歡導長貴許這個們體頭點線節註釋訓綱覽綜紀亞彌猶撒迦達穌爾實對學問題選錄預異兒婦親終顯誠謙順歸離難舊示禱頌獻祭壇殿座聲顯東體廣萬歲際當處實話語眾',
    '属灵书记传启经讲诗约马罗历国会义爱荣乐丰满胜战争师仆宝愿应赎赐静内里里当于与为无从来进开门见听说话语读写认识论证赞洁净华欢导长贵许这个们体头点线节注释训纲览综纪亚弥犹撒迦达稣尔实对学问题选录预异儿妇亲终显诚谦顺归离难旧示祷颂献祭坛殿座声显东体广万岁际当处实话语众'
)

def norm_key(s):
    s = s.translate(T2S).lower()
    s = re.sub(r'[\s　·•・《》〈〉「」『』（）()【】\[\]、，,。.；;：:！!？?\-_—–~～"\'`‘’“”]', '', s)
    return s

# Step 1: Clean all titles and authors
cleaned_list = []
title_changed = 0
author_changed = 0
samples = []
for b in orig_books:
    nt, na = clean_title_author(b)
    if nt != b['t']:
        title_changed += 1
        if len(samples) < 20:
            samples.append((b['id'], b['t'], b.get('a', ''), nt, na))
    if na != b.get('a', ''):
        author_changed += 1
    nb = dict(b)
    nb['t'] = nt
    nb['a'] = na
    cleaned_list.append(nb)

# Check remaining titles starting with own author
still_start = [(b['id'], b['t'], b['a']) for b in cleaned_list if b['a'] and len(b['a']) >= 2 and b['t'].startswith(b['a'])]

# Step 2: Group duplicates
# Primary key: (norm_key(t), norm_key(a))
# Also merge exact same norm_key(t) if one has generic/empty author ('', '吗哪') and word count is within 20%
groups = defaultdict(list)
for b in cleaned_list:
    tk = norm_key(b['t'])
    ak = norm_key(b['a'])
    if ak in ('', '吗哪'):
        # Check if same title exists with generic/empty author
        groups[(tk, '__generic__')].append(b)
    else:
        groups[(tk, ak)].append(b)

# Choose canonical book per group (prefer more words, more chapters, larger sz, and simplified title if tied)
def pick_canonical(grp):
    def score(b):
        # Prefer larger word count, then chapters, then sz, then having tp, then simplified title
        has_trad = sum(1 for c in b['t'] if c in '屬靈書記傳啟經講詩約馬羅歷國會義愛榮樂豐滿勝戰爭師僕寶願應贖賜靜內裏裡當於與為無從來進開門見聽說話語讀寫認識論證讚潔淨華歡導長貴許這個們體頭點線節註釋訓綱覽綜紀亞彌猶撒迦達穌爾實對學問題選錄預異兒婦親終顯誠謙順歸離難舊示禱頌獻祭壇殿座聲東體廣萬歲際眾')
        return (b.get('w', 0), b.get('ch', 0), b.get('sz', 0), len(b.get('tp', [])), -has_trad)
    ranked = sorted(grp, key=score, reverse=True)
    return ranked[0], ranked[1:]

deduped_books = []
removed_to_canonical = {}
merge_report = []

# Preserve original order as much as possible
canonical_map = {}
for k, grp in groups.items():
    if len(grp) == 1:
        canonical_map[grp[0]['id']] = grp[0]
        continue
    canon, dups = pick_canonical(grp)
    canon = dict(canon)
    # Merge tp, ts, pp, ps cleanly preserving order & deduplicating
    for field in ('tp', 'ts', 'pp', 'ps'):
        merged = list(canon.get(field) or [])
        for d in dups:
            for val in (d.get(field) or []):
                if val not in merged:
                    merged.append(val)
        canon[field] = merged
    # Prefer simplified title if canonical had traditional but a dup had simplified
    if any(c in '屬靈書記傳啟經講詩約馬羅歷國會義愛榮樂豐滿勝戰爭師僕寶願應贖賜靜內裏裡當於與為無從來進開門見聽說話語讀寫認識論證讚潔淨華歡導長貴許這個們體頭點線節註釋訓綱覽綜紀亞彌猶撒迦達穌爾實對學問題選錄預異兒婦親終顯誠謙順歸離難舊示禱頌獻祭壇殿座聲東體廣萬歲際眾' for c in canon['t']):
        for d in dups:
            if not any(c in '屬靈書記傳啟經講詩約馬羅歷國會義愛榮樂豐滿勝戰爭師僕寶願應贖賜靜內裏裡當於與為無從來進開門見聽說話語讀寫認識論證讚潔淨華歡導長貴許這個們體頭點線節註釋訓綱覽綜紀亞彌猶撒迦達穌爾實對學問題選錄預異兒婦親終顯誠謙順歸離難舊示禱頌獻祭壇殿座聲東體廣萬歲際眾' for c in d['t']):
                canon['t'] = d['t']
                break
    # Prefer non-empty author
    if not canon['a']:
        for d in dups:
            if d['a']:
                canon['a'] = d['a']
                break
    canonical_map[canon['id']] = canon
    for d in dups:
        removed_to_canonical[d['id']] = canon['id']
    merge_report.append({
        'canon_id': canon['id'],
        'title': canon['t'],
        'author': canon['a'],
        'removed': [(d['id'], d['t']) for d in dups],
        'tp': canon['tp'],
        'pp': canon['pp']
    })

for b in cleaned_list:
    if b['id'] in removed_to_canonical:
        continue
    deduped_books.append(canonical_map[b['id']])

# Step 3: Recalculate topicTree and personTree counts accurately
tp_counts = Counter()
ts_counts = Counter()
pp_counts = Counter()
ps_counts = Counter()
for b in deduped_books:
    for x in set(b.get('tp') or []): tp_counts[x] += 1
    for x in set(b.get('ts') or []): ts_counts[x] += 1
    for x in set(b.get('pp') or []): pp_counts[x] += 1
    for x in set(b.get('ps') or []): ps_counts[x] += 1

for node in cat['topicTree']:
    node['count'] = tp_counts.get(node['name'], 0)
    for sub in node.get('subs') or []:
        sub['count'] = ts_counts.get(f"{node['name']}/{sub['name']}", 0)

for node in cat['personTree']:
    node['count'] = pp_counts.get(node['name'], 0)
    for sub in node.get('subs') or []:
        sub['count'] = ps_counts.get(f"{node['name']}/{sub['name']}", 0)

cat['version'] = '20261216v666'
cat['totalBooks'] = len(deduped_books)
cat['books'] = deduped_books

with open(CATALOG_PATH, 'w', encoding='utf-8') as f:
    json.dump(cat, f, ensure_ascii=False, separators=(',', ':'))

# Write JS migration map for books-library.js & storage.js
with open(MAP_OUT_PATH, 'w', encoding='utf-8') as f:
    f.write('/** v6.6.6 同名重复书籍合并映射表（removedBookId -> canonicalBookId），用于老数据无缝迁移 */\n')
    f.write('export const REMOVED_TO_CANONICAL_BOOK_ID = ')
    f.write(json.dumps(removed_to_canonical, ensure_ascii=False, indent=2))
    f.write(';\n')

print(f"=== CLEAN & DEDUP SUMMARY ===")
print(f"Original books: {len(orig_books)}")
print(f"Titles cleaned: {title_changed}, Authors normalized: {author_changed}")
print(f"Remaining titles starting with own author ({len(still_start)}): {still_start[:15]}")
print(f"Duplicate groups merged: {len(merge_report)}, Duplicate entries removed: {len(removed_to_canonical)}")
print(f"Final unique books: {len(deduped_books)}")
print("\nSample cleaned titles (before -> after):")
for s in samples[:12]:
    print(f"  {s[0]}: {s[1]!r} (a={s[2]!r}) -> {s[3]!r} (a={s[4]!r})")
print("\nAll merged duplicate groups:")
for m in merge_report:
    rem_str = ', '.join(f"{rid}({rt})" for rid, rt in m['removed'])
    print(f"  [{rem_str}] -> {m['canon_id']} 《{m['title']}》({m['author']}) | 主题:{m['tp']} | 人物:{m['pp']}")
