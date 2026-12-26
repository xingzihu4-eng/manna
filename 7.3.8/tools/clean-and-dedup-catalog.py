# -*- coding: utf-8 -*-
r"""
Manna v6.6.7 属灵书库一次性清洗与去重脚本：
1. 彻底分离「书名」与「作者」（剥离作者前缀/系列文集前缀/末尾作者，规范化异名与繁简，严防误删含人名真实书名与圣经卷名）；
2. 在清洗完成后，识别同名/同内容重复书籍，择优保留唯一主条目（Canonical Book），合并所有主题分类（tp/ts）与人物分类（pp/ps）；
3. 重算 topicTree / personTree 计数，更新 src/data/books/catalog.json、dist-web/data/books/catalog.json 以及对应 .gz 内元数据；
4. 生成前端平滑迁移映射模块 src/personal/books-id-migration.js（removedBookId -> canonicalBookId）与审计报告 JSON。

用法：
  python D:\6.5.7\tools\clean-and-dedup-catalog.py --dry-run
  python D:\6.5.7\tools\clean-and-dedup-catalog.py --apply
"""
import os
import re
import sys
import json
import gzip
import shutil
import datetime
from collections import defaultdict, Counter

SRC_CATALOG = r'D:\6.5.7\src\data\books\catalog.json'
DIST_CATALOG = r'D:\6.5.7\dist-web\data\books\catalog.json'
SRC_ITEMS_DIR = r'D:\6.5.7\src\data\books\items'
DIST_ITEMS_DIR = r'D:\6.5.7\dist-web\data\books\items'
MIGRATION_JS = r'D:\6.5.7\src\personal\books-id-migration.js'
REPORT_JSON = r'C:\Users\HCX\.gemini\antigravity\brain\74f5c4c4-e69d-4cd7-ad16-761dc4ed86e9\scratch\v667_cleaning_report.json'

# ==================== 1. 垃圾/占位作者与规范化作者映射 ====================

GARBAGE_AUTHORS = {
    '', '1', '11', 'qq', 'tr', 'li', 'zs', '吗哪', '闫姐', '传记', '初信',
    '福音', '主日学', '历史与三自', '其他弟兄信息', '神学类', '新增书籍',
    'unknown', 'calibre', 'admin', '佚名', '未知', '无名', '无', '程', '众',
    '教會工人培訓手冊', '教会工人培训手册'
}

AUTHOR_CANON_MAP = {
    '倪柝聲': '倪柝声', '倪': '倪柝声', 'nts': '倪柝声', '倪弟兄': '倪柝声', '倪柝声弟兄': '倪柝声',
    '王國顯': '王国显',
    '慕安得烈': '慕安德烈', '慕安德烈(Andrew Murray)': '慕安德烈', '慕安德烈（Andrew Murray）': '慕安德烈',
    'Frederick Brotherton Meyer': '迈尔', '迈尔Frederick Brotherton Meyer': '迈尔',
    'F.B.迈尔': '迈尔', '迈尔博士': '迈尔', '邁爾': '迈尔',
    '蓝培德(Dr. Lance Lambert)': '蓝培德', '藍培德': '蓝培德',
    '约翰．班扬': '约翰·班扬', '约翰本仁': '约翰·班扬', '约翰·本仁': '约翰·班扬', '本仁约翰': '约翰·班扬', '约翰班扬': '约翰·班扬',
    'Sauer索尔': '索尔', 'E.索尔': '索尔', '索爾': '索尔',
    '福克斯John Fox': '福克斯',
    '约翰 加尔文': '约翰·加尔文', '加尔文': '约翰·加尔文', '約翰·加爾文': '约翰·加尔文',
    '祁伯尔 B.K.Kuiper': '祁伯尔', '祁伯爾': '祁伯尔',
    '史达雷（Charles Stanley)': '史达雷', '史达雷': '史达雷',
    '兰美比（Pandita Ramabai）': '兰美比',
    '恩诺以斯帖（Esther E．Enock）': '恩诺以斯帖', '恩诺以斯帖（Esther E．Enock': '恩诺以斯帖',
    '巴姊妹（Elizabeth Fischbacher': '巴姊妹', '巴姊妹（Elizabeth Fischbacher）': '巴姊妹',
    '莫林.凯勒斯Merlin Carothers': '莫林·凯勒斯',
    '托玛斯 赫尔Thomas Hale': '托玛斯·赫尔',
    '马伯利Allan Maberly': '马伯利',
    'Eileen Crossman著·冉超智译': '艾琳·克罗斯曼',
    '施芬德?耳德华 Valetta Steel Crumley': '施芬德·耳德华',
    '史古鮑': '史古鲍', '史哈拿师母': '史哈拿', '史哈拿': '史哈拿',
    '何曉東': '何晓东',
    '賓路易師母': '宾路易师母', '宾路易': '宾路易师母',
    '盖恩': '盖恩夫人', '蓋恩夫人': '盖恩夫人', '盖恩夫': '盖恩夫人',
    '劳伦斯弟兄': '劳伦斯', '勞倫斯': '劳伦斯',
    '達秘': '达秘', '達祕': '达秘',
    '陶恕博士': '陶恕', '陶恕': '陶恕',
    '司布真牧师': '司布真', '查尔斯·司布真': '司布真', '司布真': '司布真',
    '鍾馬田': '钟马田', '马丁钟马田': '钟马田', '钟马田': '钟马田',
    '陳希曾': '陈希曾', '陳終道': '陈终道', '陳則信': '陈则信',
    '江守道弟兄': '江守道', '江守道': '江守道',
    '史百克弟兄': '史百克', 'T. Austin-Sparks': '史百克', '史百克': '史百克',
    '王明道先生': '王明道', '王明道': '王明道',
    '贾玉铭牧师': '贾玉铭', '賈玉銘': '贾玉铭', '贾玉铭': '贾玉铭',
    '馬太亨利': '马太亨利', '丁道爾': '丁道尔', '黃迦勒': '黄迦勒',
    '摩根博士': '摩根', 'G. Campbell Morgan': '摩根', '摩根': '摩根',
    '马金多什': '马金多', '馬金多': '马金多', '麦敬道': '马金多', '马金多': '马金多',
    '宣信博士': '宣信', '宣信': '宣信',
    '宋尚節': '宋尚节', '宋尚节': '宋尚节',
    '唐崇榮': '唐崇荣', '唐崇荣': '唐崇荣',
    '劉志雄': '刘志雄', '刘志雄': '刘志雄',
    '焦源濂牧师': '焦源濂', '焦源濂': '焦源濂',
    '穆勒': '慕勒', '乔治·慕勒': '慕勒', '乔治慕勒': '慕勒', '慕勒': '慕勒',
    'C.S.路易斯': 'C.S.路易斯', '鲁益师': 'C.S.路易斯', '路易斯': 'C.S.路易斯',
    '路德': '马丁·路德', '马丁路德': '马丁·路德', '马丁·路德': '马丁·路德',
    'S. M. Houghton': 'S.M.霍顿',
    'Dwight Pentecost': '潘德科',
    '爱德华兹': '爱德华滋', '约拿单·爱德华滋': '爱德华滋', '爱德华滋': '爱德华滋',
    '戴德生': '戴德生', '约翰卫斯理': '约翰·卫斯理', '约翰・卫斯理': '约翰·卫斯理', '约翰·卫斯理': '约翰·卫斯理',
    '孙德生': '孙德生', '孙国铎': '孙国铎', '李慕圣': '李慕圣',
    '俞成华': '俞成华', '杨绍唐': '杨绍唐', '杨腓力': '杨腓力',
    '史伯诚': '史伯诚', '柏勒': '柏勒', '黄共明': '黄共明', '田雅各': '田雅各',
    '巴刻': '巴刻', '叨雷': '叨雷', '托里': '叨雷',
    '劳威廉': '劳威廉', '亚丰索': '亚丰索', '芬乃伦': '芬乃伦', '罗宾森师母': '罗宾森师母',
    '奥古斯丁': '奥古斯丁', '安克伯': '安克伯', '吴主光': '吴主光', '葛培理': '葛培理',
    '于宏洁': '于宏洁', '于力工': '于力工', '康来昌': '康来昌', '林献羔': '林献羔',
    '马有澡': '马有澡', '滕近辉': '滕近辉', '吴勇': '吴勇', '寇世远': '寇世远',
    '史祈生': '史祈生', '林三纲': '林三纲', '边云波': '边云波', '远志明': '远志明',
    '张郁岚': '张郁岚', '里程': '里程', '蒋贻庆': '蒋贻庆', '栾非力': '栾非力',
    '陈鸽': '陈鸽', '陈铭慧': '陈铭慧', '李常受': '李常受', '张晤晨': '张晤晨',
    '陶美林': '陶美林', '王峙': '王峙', '王载': '王载',
    '芬尼': '芬尼', '邦兹': '邦兹', '莱尔': '莱尔', '卡森': '卡森', '牛顿': '牛顿',
    '司徒德': '斯托得', '斯托得': '斯托得', '麦道卫': '麦道卫', '华理克': '华理克',
    '派博': '约翰·派博', '约翰派博': '约翰·派博', '提摩太凯勒': '提摩太·凯勒', '凯勒': '提摩太·凯勒',
    '柴培尔': '柴培尔', '司布尔': '史普罗', '史普罗': '史普罗',
    '华腓德': '华腓德', '伯克富': '伯克富', '古德恩': '古德恩', '章伯斯': '章伯斯',
    '海恩波': '海恩波', '李迪亚': '李迪亚', '杨心斐': '杨心斐', '李景沆': '李景沆',
    '何卫中': '何卫中', '蔡丽贞': '蔡丽贞', '周功和': '周功和', '苏颖智': '苏颖智',
    '张慕皑': '张慕皑', '庄祖鲲': '庄祖鲲', '黄彼得': '黄彼得', '梁家麟': '梁家麟',
    '曾霖芳': '曾霖芳', '周联华': '周联华', '沈保罗': '沈保罗', '林道亮': '林道亮',
    '胡恩德': '胡恩德', '鲍会园': '鲍会园', '陈终道': '陈终道', '陈则信': '陈则信',
    '陈希曾': '陈希曾', '马太亨利': '马太亨利', '丁道尔': '丁道尔', '黄迦勒': '黄迦勒',
    '兰姆': '兰姆', '海德': '海德', '赖桑': '赖桑', '邓敏': '邓敏', '古道': '古道',
    '巴新': '巴新', '亚察': '亚察', '夏炎': '夏炎', '麦子': '麦子', 'L.史博特': 'L.史博特',
    '杨宓贵灵': '杨宓贵灵', '葛普斯': '葛普斯', '黄得恩': '黄得恩', '戴致进': '戴致进',
    '蓝莲花': '蓝莲花', '金东焕': '金东焕', '麦雅各': '麦雅各', '大卫潘汤': '大卫潘汤',
    '刘传章': '刘传章', '邸摩西': '邸摩西', '哈列斯比': '哈列斯比',
    '汤姆华森': '汤姆·华森', '汤姆 华森': '汤姆·华森', '汤姆·华森': '汤姆·华森',
    '唐佑之 译': '唐佑之', '唐佑之': '唐佑之',
    '郑慧端': '郑惠端', '郑慧端姊妹': '郑惠端', '郑惠端': '郑惠端',
    '赵西门': '赵西门', '肯培': '托马斯·厄·肯培', '托马斯·厄·肯培': '托马斯·厄·肯培',
    '台）郑丽津': '郑丽津', '（台）郑丽津': '郑丽津',
    '约翰?毕克顿?威廉斯': '约翰·毕克顿·威廉斯',
    '迈伦．霍斯特': '迈伦·霍斯特',
    '詹姆斯 斯奈德': '詹姆斯·斯奈德',
    '迈克尔＆黛比 珀尔': '迈克尔·珀尔、黛比·珀尔',
    '金弥珥': '金弥珥',
}

NON_PERSON_CATS = {'传记', '初信', '福音', '主日学', '历史与三自', '神学类', '其他弟兄信息', '新增书籍'}

BIBLE_BOOK_OR_FIGURE_NAMES = {
    '创世记', '创世纪', '出埃及记', '利未记', '民数记', '申命记', '摩西五经', '约书亚记', '约书亚',
    '士师记', '路得记', '路得', '撒母耳记上', '撒母耳记下', '撒母耳记', '撒母耳', '列王纪上', '列王纪下', '列王记上', '列王记下',
    '历代志上', '历代志下', '以斯拉记', '以斯拉', '尼希米记', '尼希米', '以斯帖记', '以斯帖', '约伯记', '约伯',
    '诗篇', '箴言', '传道书', '雅歌', '以赛亚书', '以赛亚', '耶利米书', '耶利米哀歌', '耶利米', '以西结书', '以西结',
    '但以理书', '但以理', '何西阿书', '何西阿', '约珥书', '约珥', '阿摩司书', '阿摩司', '俄巴底亚书', '约拿书', '约拿',
    '弥迦书', '弥迦', '那鸿书', '哈巴谷书', '西番雅书', '哈该书', '撒迦利亚书', '撒迦利亚', '玛拉基书',
    '马太福音', '马可福音', '路加福音', '约翰福音', '使徒行传', '罗马书', '哥林多前书', '哥林多后书',
    '加拉太书', '以弗所书', '腓立比书', '歌罗西书', '帖撒罗尼迦前书', '帖撒罗尼迦后书',
    '提摩太前书', '提摩太后书', '提摩太', '提多书', '腓利门书', '希伯来书', '雅各书', '雅各',
    '彼得前书', '彼得后书', '彼得', '约翰一书', '约翰二书', '约翰三书', '约翰壹书', '约翰贰书', '约翰叁书',
    '犹大书', '启示录', '摩西', '大卫', '所罗门', '以利亚', '以利沙', '亚伯拉罕', '以撒', '约瑟', '保罗', '耶稣', '基督', '圣灵', '圣经',
    '初信', '福音', '祷告', '敬拜', '事奉', '教会', '传记', '信仰', '神学', '历史'
}

# 逐条精准人工覆写（针对极少数书名含传记主角而非作者的特殊边界）
EXACT_BOOK_OVERRIDES = {
    # 金弥珥著《中流砥柱》（倪柝声传），前缀“倪柝声”是传记主角而非作者，保留准确书名与原作者金弥珥
    'b_92239839ee26': ('中流砥柱（倪柝声传）', '金弥珥'),
    # 蒋贻庆老弟兄殉道传记（与另一本自传《乳香岗》完全不同，括号里是传记主角并非作者）
    'b_a62646f7dffc': ('乳香岗（蒋贻庆传）', ''),
    # 戴致进《灵命进深》三份同书（原误标宾路易师母的一份实为戴致进同一本书）
    'b_9fc7e67d51f5': ('灵命进深', '戴致进'),
    # 《圣灵的引导》两份正文一字不差（实为同一本书，统一归宾路易师母名下并合并双入口分类）
    'b_2735ff3aff4a': ('圣灵的引导', '宾路易师母'),
    # 《灵修神学发展史》三份正文一字不差（作者蓝莲花 / 教会工人培训手册）
    'b_0ad64531df20': ('灵修神学发展史', '蓝莲花'),
    'b_2825636b3942': ('灵修神学发展史', '蓝莲花'),
    'b_fbab1af32900': ('灵修神学发展史', '蓝莲花'),
    # 《王明道文库精选11》正文实为《忠告守望的人》一字不差
    'b_aee1e77fe264': ('忠告守望的人', '王明道'),
    # 《江守道拾珍集56——惟独见耶稣》原书包误打成与《55——合乎主用》完全一字不差的正文
    'b_f96445a0700c': ('合乎主用', '江守道'),
    # 《江守道 切切仰望神的日子来到》与《江守道拾珍集57——切切仰望神的日子》正文完全一致
    'b_7409d7e5d7b5': ('切切仰望神的日子', '江守道'),
    # 《史哈拿 信徒快乐秘诀》与《史哈拿师母 基督徒快乐秘诀》正文一字不差
    'b_4dab7524d460': ('基督徒快乐秘诀', '史哈拿'),
    'b_cb1a0a168221': ('基督徒快乐秘诀', '史哈拿'),
    # 郑惠端自传《奇异恩典》（两份一为《奇异恩典 郑惠端》，一为《奇异恩典 郑慧端姊妹》）
    'b_832c1a0421ed': ('奇异恩典', '郑惠端'),
    'b_ba24efd5e6f9': ('奇异恩典', '郑惠端'),
    # 赵西门《神的雕刻》末尾带作者名
    'b_f3b751c95cde': ('神的雕刻', '赵西门'),
}

# 广覆盖繁简转换表（仅用于归一化去重比对 key）
TRAD_TO_SIMP = str.maketrans({
    '屬': '属', '靈': '灵', '冊': '册', '報': '报', '復': '复', '興': '兴', '講': '讲',
    '經': '经', '記': '记', '錄': '录', '彙': '汇', '問': '问', '開': '开', '門': '门',
    '談': '谈', '話': '话', '會': '会', '關': '关', '於': '于', '執': '执', '帶': '带',
    '導': '导', '歷': '历', '國': '国', '義': '义', '愛': '爱', '榮': '荣', '樂': '乐',
    '豐': '丰', '滿': '满', '勝': '胜', '戰': '战', '爭': '争', '師': '师', '僕': '仆',
    '寶': '宝', '願': '愿', '應': '应', '贖': '赎', '賜': '赐', '靜': '静', '內': '内',
    '裏': '里', '裡': '里', '當': '当', '與': '与', '為': '为', '無': '无', '從': '从',
    '來': '来', '進': '进', '見': '见', '聽': '听', '說': '说', '語': '语', '讀': '读',
    '寫': '写', '認': '认', '識': '识', '論': '论', '證': '证', '讚': '赞', '潔': '洁',
    '淨': '净', '華': '华', '歡': '欢', '長': '长', '貴': '贵', '許': '许', '這': '这',
    '個': '个', '們': '们', '體': '体', '頭': '头', '點': '点', '線': '线', '節': '节',
    '註': '注', '釋': '释', '訓': '训', '綱': '纲', '覽': '览', '綜': '综', '紀': '纪',
    '亞': '亚', '彌': '弥', '猶': '犹', '達': '达', '穌': '稣', '爾': '尔', '實': '实',
    '對': '对', '學': '学', '題': '题', '選': '选', '預': '预', '異': '异', '兒': '儿',
    '婦': '妇', '親': '亲', '終': '终', '顯': '显', '誠': '诚', '謙': '谦', '順': '顺',
    '歸': '归', '離': '离', '難': '难', '舊': '旧', '啟': '启', '禱': '祷', '頌': '颂',
    '獻': '献', '壇': '坛', '聲': '声', '傳': '传', '廣': '广', '嚴': '严', '權': '权',
    '萬': '万', '處': '处', '樣': '样', '氣': '气', '稱': '称', '號': '号', '軍': '军',
    '託': '托', '聖': '圣', '職': '职', '禱': '祷', '詩': '诗', '書': '书', '禮': '礼',
    '賓': '宾', '釘': '钉', '滅': '灭', '絕': '绝', '續': '续', '統': '统', '約': '约',
    '純': '纯', '級': '级', '紛': '纷', '紙': '纸', '細': '细', '紹': '绍', '組': '组',
    '結': '结', '給': '给', '絡': '络', '維': '维', '綿': '绵', '緊': '紧', '總': '总',
    '績': '绩', '織': '织', '繞': '绕', '繪': '绘', '繼': '继', '羅': '罗', '罰': '罚',
    '習': '习', '聯': '联', '聰': '聪', '臨': '临', '舉': '举', '簡': '简', '糧': '粮',
    '類': '类', '覺': '觉', '觀': '观', '觸': '触', '計': '计', '訊': '讯', '討': '讨',
    '訴': '诉', '評': '评', '詞': '词', '試': '试', '該': '该', '詳': '详', '誇': '夸',
    '誌': '志', '誤': '误', '誰': '谁', '課': '课', '調': '调', '請': '请', '諒': '谅',
    '謀': '谋', '謊': '谎', '謝': '谢', '謹': '谨', '譯': '译', '議': '议', '護': '护',
    '譽': '誉', '變': '变', '讓': '让', '貞': '贞', '負': '负', '財': '财', '貢': '贡',
    '貧': '贫', '責': '责', '買': '买', '費': '费', '貿': '贸', '賀': '贺', '資': '资',
    '賈': '贾', '賞': '赏', '賢': '贤', '賣': '卖', '賦': '赋', '質': '质', '賴': '赖',
    '賽': '赛', '贊': '赞', '贈': '赠', '贏': '赢', '趕': '赶', '趙': '赵', '趨': '趋',
    '躍': '跃', '踐': '践', '蹤': '踪', '軀': '躯', '車': '车', '較': '较', '載': '载',
    '輔': '辅', '輕': '轻', '輝': '辉', '輩': '辈', '輪': '轮', '輯': '辑', '輸': '输',
    '轉': '转', '辦': '办', '辭': '辞', '辯': '辩', '農': '农', '連': '连', '週': '周',
    '運': '运', '過': '过', '違': '违', '遙': '遥', '遠': '远', '適': '适', '遷': '迁',
    '遺': '遗', '邁': '迈', '還': '还', '邊': '边', '鄰': '邻', '鄭': '郑', '醫': '医',
    '銀': '银', '鋪': '铺', '銷': '销', '鎖': '锁', '銳': '锐', '錯': '错', '錢': '钱',
    '錦': '锦', '鋼': '钢', '鍵': '键', '鍾': '钟', '鎮': '镇', '鏡': '镜', '鐘': '钟',
    '鐵': '铁', '鑑': '鉴', '鑒': '鉴', '鑰': '钥', '閃': '闪', '閉': '闭', '間': '间',
    '閱': '阅', '闡': '阐', '際': '际', '陸': '陆', '陳': '陈', '陰': '阴', '陽': '阳',
    '階': '阶', '隨': '随', '險': '险', '隱': '隐', '隻': '只', '雖': '虽', '雙': '双',
    '雜': '杂', '雲': '云', '電': '电', '響': '响', '頁': '页', '頂': '顶', '項': '项',
    '須': '须', '顧': '顾', '頓': '顿', '頒': '颁', '領': '领', '頻': '频', '額': '额',
    '顏': '颜', '風': '风', '飄': '飘', '飛': '飞', '飲': '饮', '飯': '饭', '飾': '饰',
    '飽': '饱', '養': '养', '餘': '余', '館': '馆', '馬': '马', '駐': '驻', '駕': '驾',
    '駛': '驶', '驗': '验', '驚': '惊', '驅': '驱', '驕': '骄', '魚': '鱼', '魯': '鲁',
    '鮮': '鲜', '鳥': '鸟', '鳴': '鸣', '鴻': '鸿', '鹽': '盐', '麗': '丽', '麥': '麦',
    '黃': '黄', '黨': '党', '齊': '齐', '齋': '斋', '齒': '齿', '龍': '龙', '龜': '龟',
    '價': '价', '儉': '俭', '兩': '两', '別': '别', '創': '创', '劇': '剧', '劉': '刘',
    '劍': '剑', '勸': '劝', '務': '务', '動': '动', '勞': '劳', '勢': '势', '勵': '励',
    '區': '区', '協': '协', '單': '单', '衛': '卫', '卻': '却', '壓': '压', '參': '参',
    '叢': '丛', '吳': '吴', '員': '员', '喚': '唤', '喪': '丧', '團': '团', '園': '园',
    '圓': '圆', '圖': '图', '堅': '坚', '場': '场', '塊': '块', '墮': '堕', '墳': '坟',
    '壞': '坏', '壯': '壮', '壽': '寿', '夢': '梦', '奪': '夺', '獎': '奖', '奮': '奋',
    '媽': '妈', '嬰': '婴', '孫': '孙', '寧': '宁', '審': '审', '寬': '宽', '寵': '宠',
    '將': '将', '專': '专', '尋': '寻', '塵': '尘', '層': '层', '岡': '岗', '島': '岛',
    '嶺': '岭', '帳': '帐', '幫': '帮', '幹': '干', '幾': '几', '庫': '库', '廢': '废',
    '廳': '厅', '張': '张', '強': '强', '彈': '弹', '彎': '弯', '徹': '彻', '徑': '径',
    '後': '后', '惡': '恶', '悅': '悦', '悶': '闷', '惱': '恼', '憑': '凭', '態': '态',
    '慘': '惨', '慣': '惯', '慶': '庆', '憂': '忧', '憐': '怜', '憲': '宪', '憶': '忆',
    '懇': '恳', '懷': '怀', '懸': '悬', '懼': '惧', '戀': '恋', '戲': '戏', '戶': '户',
    '掙': '挣', '掛': '挂', '採': '采', '揀': '拣', '揚': '扬', '換': '换', '揮': '挥',
    '損': '损', '搖': '摇', '搜': '搜', '搶': '抢', '撐': '撑', '撫': '抚', '擁': '拥',
    '擇': '择', '擊': '击', '擋': '挡', '擔': '担', '據': '据', '擠': '挤', '擬': '拟',
    '擴': '扩', '擺': '摆', '擾': '扰', '攝': '摄', '敵': '敌', '數': '数', '斷': '断',
    '時': '时', '暫': '暂', '曉': '晓', '曠': '旷', '東': '东', '條': '条', '楊': '杨',
    '極': '极', '構': '构', '標': '标', '樓': '楼', '樹': '树', '橋': '桥', '機': '机',
    '橫': '横', '檔': '档', '檢': '检', '歲': '岁', '殘': '残', '殺': '杀', '毀': '毁',
    '畢': '毕', '決': '决', '沒': '没', '溝': '沟', '溫': '温', '準': '准', '漁': '渔',
    '漢': '汉', '漸': '渐', '潛': '潜', '潤': '润', '澤': '泽', '濟': '济', '濤': '涛',
    '濱': '滨', '灣': '湾', '災': '灾', '烏': '乌', '煉': '炼', '熱': '热', '燈': '灯',
    '燒': '烧', '營': '营', '燦': '灿', '燭': '烛', '爺': '爷', '牆': '墙', '牽': '牵',
    '犧': '牺', '獄': '狱', '獅': '狮', '獨': '独', '現': '现', '瑪': '玛', '環': '环',
    '產': '产', '畫': '画', '療': '疗', '發': '发', '盡': '尽', '監': '监', '盤': '盘',
    '盧': '卢', '眾': '众', '睜': '睁', '瞞': '瞒', '矚': '瞩', '矯': '矫', '礦': '矿',
    '碼': '码', '確': '确', '礙': '碍', '禍': '祸', '祿': '禄', '種': '种', '積': '积',
    '穩': '稳', '穫': '获', '窮': '穷', '窺': '窥', '竅': '窍', '競': '竞', '筆': '笔',
    '築': '筑', '簽': '签', '籌': '筹', '籃': '篮', '糾': '纠', '紅': '红', '紡': '纺',
    '紮': '扎', '綠': '绿', '網': '网', '緒': '绪', '編': '编', '緩': '缓', '練': '练',
    '緣': '缘', '縛': '缚', '縫': '缝', '縮': '缩', '縱': '纵', '繩': '绳', '繫': '系',
    '繳': '缴', '纏': '缠', '罵': '骂', '罷': '罢', '聞': '闻', '肅': '肃', '脫': '脱',
    '腦': '脑', '腳': '脚', '腸': '肠', '膚': '肤', '膠': '胶', '膽': '胆', '臉': '脸',
    '臟': '脏', '臺': '台', '艦': '舰', '艱': '艰', '葉': '叶', '蓋': '盖', '蓮': '莲',
    '蔭': '荫', '蕩': '荡', '蕭': '萧', '薦': '荐', '薩': '萨', '藉': '借', '藍': '蓝',
    '藝': '艺', '藥': '药', '蘆': '芦', '蘇': '苏', '蘊': '蕴', '蘋': '苹', '蘭': '兰',
    '虛': '虚', '虧': '亏', '蟲': '虫', '蠻': '蛮', '衝': '冲', '補': '补', '裝': '装',
    '製': '制', '複': '复', '襲': '袭', '規': '规', '視': '视', '謄': '誊', '艷': '艳',
    '豬': '猪', '貓': '猫', '賠': '赔', '賬': '账', '賭': '赌', '賺': '赚', '購': '购',
    '贅': '赘', '跡': '迹', '踴': '踊', '輿': '舆', '轄': '辖', '鄉': '乡', '醜': '丑',
    '釀': '酿', '釐': '厘', '針': '针', '釣': '钓', '鈍': '钝', '鈴': '铃', '銅': '铜',
    '銘': '铭', '銜': '衔', '鋒': '锋', '鋤': '锄', '錫': '锡', '鍋': '锅', '鍛': '锻',
    '鑄': '铸', '闢': '辟', '陣': '阵', '隊': '队', '隸': '隶', '雞': '鸡', '飢': '饥',
    '餅': '饼', '馳': '驰', '駁': '驳', '駝': '驼', '騎': '骑', '騙': '骗', '騰': '腾',
    '騷': '骚', '驟': '骤', '髮': '发', '鬆': '松', '鬥': '斗', '鬧': '闹', '鬱': '郁',
    '鳳': '凤', '鵝': '鹅', '鷹': '鹰', '麵': '面', '齡': '龄', '慧': '惠'
})

def normalize_author(raw):
    if not raw:
        return ''
    s = str(raw).strip()
    s = re.sub(r'^[\s【\[\(（]+|[\s】\]\)）]+$', '', s).strip()
    if s.lower() in GARBAGE_AUTHORS or s in GARBAGE_AUTHORS:
        return ''
    if s in AUTHOR_CANON_MAP:
        return AUTHOR_CANON_MAP[s]
    s2 = re.sub(r'(?:编著|著|讲|译|牧师|博士|弟兄|先生|姊妹)$', '', s).strip()
    if s2 in AUTHOR_CANON_MAP:
        return AUTHOR_CANON_MAP[s2]
    m_en = re.match(r'^([\u4e00-\u9fff·•]{2,8})\s*[（(][A-Za-z.\s·•]+[)）]?$', s)
    if m_en:
        cn = m_en.group(1).strip()
        return AUTHOR_CANON_MAP.get(cn, cn)
    return s

def norm_title_key(s):
    s = (s or '').translate(TRAD_TO_SIMP).lower()
    return re.sub(r'[\s·•・《》〈〉「」『』（）()【】\[\]、，,。.；;：:！!？?\-_—–~～"\'‘’“”]', '', s)

def is_traditional_heavy(s):
    return sum(1 for ch in (s or '') if ch != ch.translate(TRAD_TO_SIMP))

def build_known_authors(cat):
    known = set(AUTHOR_CANON_MAP.keys()) | set(AUTHOR_CANON_MAP.values())
    for b in cat['books']:
        na = normalize_author(b.get('a', ''))
        if na and len(na) >= 2 and na not in {'书目导读', '福音书房', '众弟兄'}:
            known.add(na)
        raw_a = (b.get('a', '') or '').strip()
        if raw_a and raw_a.lower() not in GARBAGE_AUTHORS and raw_a not in {'书目导读', '福音书房', '众弟兄'}:
            known.add(raw_a)
    for p in cat.get('personTree', []):
        nm = p['name']
        if nm in NON_PERSON_CATS:
            continue
        for part in re.split(r'\s*[·•]\s*', nm):
            if part:
                known.add(part)
    return {x for x in known if len(x) >= 2 and x not in BIBLE_BOOK_OR_FIGURE_NAMES}

def clean_title_and_author(book, known_authors):
    bid = book['id']
    if bid in EXACT_BOOK_OVERRIDES:
        return EXACT_BOOK_OVERRIDES[bid]

    orig_t = (book.get('t') or '').strip()
    orig_a = (book.get('a') or '').strip()
    author = normalize_author(orig_a)
    t = orig_t

    person_single = ''
    pps = book.get('pp') or []
    if len(pps) == 1 and pps[0] not in NON_PERSON_CATS and '·' not in pps[0]:
        person_single = normalize_author(pps[0])

    # Step 0: 清理孤立残缺右书名号
    if '》' in t and '《' not in t:
        t = t.replace('》', '')

    # Step 0.5: 清理教会工人培训手册的 "(1)圣经与救赎" 编号前缀
    if orig_a in {'教會工人培訓手冊', '教会工人培训手册'}:
        m_num = re.match(r'^\(\d{1,2}\)\s*(.+)$', t)
        if m_num and len(m_num.group(1).strip()) >= 2:
            t = m_num.group(1).strip()

    # Step 1: 系列文集编号前缀 ("倪全集21—真理的圣灵", "史百克文集01——...", "江守道拾珍集33——...", "陶恕文集08——...")
    m_series = re.match(r'^([\u4e00-\u9fff]{1,5}?)(?:全集|文集|拾珍集|文选|丛书)\s*\d*\s*[-—–－:：]+\s*(.+)$', t)
    if m_series:
        cand_a = m_series.group(1).strip()
        rest = m_series.group(2).strip()
        norm_ca = normalize_author(cand_a)
        if (norm_ca in known_authors or cand_a == '倪') and len(rest) >= 2:
            author = norm_ca
            t = rest

    # Step 1.5: 作者+数字+空格 前缀（如 "索尔1 世界救贖的黎明曙光"）
    m_anum = re.match(r'^([^\s\d]{2,6})\d+\s+(.+)$', t)
    if m_anum:
        cand_a, rest = m_anum.group(1).strip(), m_anum.group(2).strip()
        norm_ca = normalize_author(cand_a)
        if (norm_ca in known_authors or (author and norm_ca == author)) and len(rest) >= 2 and not re.search(r'(?:文库|文集|全集|自传|卷|册|集|要义|讲座|丛书)$', cand_a):
            author = norm_ca
            t = rest

    # Step 2: Nxx 系列编号前缀（如 "N12 屬靈人（上冊）"）
    m_ncode = re.match(r'^N\d{2}\s+(.+)$', t)
    if m_ncode:
        t = m_ncode.group(1).strip()
        if not author and person_single:
            author = person_single

    # Step 3: 「作者《书名》」/ 「作者 《书名」
    m_guil = re.match(r'^([^\s《》]{2,10}?)\s*《([^《》]+?)》?$', t)
    if m_guil:
        pre, inner = m_guil.group(1).strip(), m_guil.group(2).strip()
        norm_pre = normalize_author(pre)
        if pre == '圣经' and len(inner) >= 4:
            t = inner
        elif (norm_pre in known_authors or pre in known_authors) and len(inner) >= 1:
            if not author or norm_pre == author:
                author = norm_pre
            t = inner

    # Step 4: 【作者】书名 / [作者]书名
    m_brk = re.match(r'^[【\[]([^】\]]{2,10})[】\]]\s*(.+)$', t)
    if m_brk:
        cand_a, rest = m_brk.group(1).strip(), m_brk.group(2).strip()
        norm_ca = normalize_author(cand_a)
        if (norm_ca in known_authors or cand_a in known_authors) and len(rest) >= 1:
            if not author or norm_ca == author:
                author = norm_ca
            t = rest

    # Step 5: 「已知作者 + 明确分隔符（空格 / ： / : / - / — / / / _）+ 书名」
    m_sep = re.match(r'^([^\s：:－—\-/_]{2,10}?)\s*(?:[：:－—\-/_]+|\s+)\s*(.+)$', t)
    if m_sep:
        cand_a = m_sep.group(1).strip()
        rest = m_sep.group(2).strip()
        cand_a_clean = re.sub(r'(?:编著|著|讲|译)$', '', cand_a).strip()
        norm_ca = normalize_author(cand_a_clean)
        is_bio_subtitle = bool(
            re.search(r'(?:自传|传记|先驱|伟人|传教|夫妇|的一生|生平|文集|文库|全集|选集|合集|拾珍集)$', cand_a)
            or (re.search(r'(?:传|传记|自传|先驱|伟人|夫妇|生平)$', rest) and norm_ca != author and '传记' in (book.get('pp') or []))
            or (('：' in t or ':' in t) and ('传记' in (book.get('pp') or []) or '属灵人物' in (book.get('tp') or [])) and norm_ca != author)
        )
        bad_rest = bool(
            rest in {'传', '传记', '自传', '小传', '日记', '文集', '选集', '全集', '合集', '总目录', '生平'}
            or re.match(r'^(?:的|之|总目录)', rest)
        )
        if not is_bio_subtitle and not bad_rest and len(rest) >= 1 and (
            (author and norm_ca == author)
            or (norm_ca in known_authors and cand_a_clean not in BIBLE_BOOK_OR_FIGURE_NAMES)
        ):
            # 若原已有不同规范作者（例如传记作者），不要覆盖原作者
            if not author or norm_ca == author:
                author = norm_ca
            t = rest.lstrip('《').rstrip('》') if rest.startswith('《') and (rest.endswith('》') or '》' not in rest) else rest

    # Step 6: 末尾括号夹带作者（如 "黑暗中的曙光(叨雷)"、"青年与婚姻(王明道文选)"）
    m_tail_p = re.search(r'\s*[（(]([^（）()]{2,12})[）)]$', t)
    if m_tail_p:
        inner = m_tail_p.group(1).strip()
        inner_clean = re.sub(r'(?:文选|文集|选集|编著|著|讲|译)$', '', inner).strip()
        norm_in = normalize_author(inner_clean)
        if (norm_in in known_authors or (author and norm_in == author)) and inner not in {'上', '下', '上册', '下册', '中册', '旧约', '新约', '合集', '全集'}:
            new_t = t[:m_tail_p.start()].strip()
            if len(new_t) >= 2:
                author = norm_in
                t = new_t

    # Step 7: 末尾 "— 作者著" / " 作者著" / " 已知作者"
    m_tail_a = re.search(r'(?:\s*[-—–/]\s*|\s+)([\u4e00-\u9fff]{2,6}?)(?:编著|著|讲|译)$', t)
    if m_tail_a:
        cand_a = normalize_author(m_tail_a.group(1))
        new_t = t[:m_tail_a.start()].strip()
        if len(new_t) >= 2 and cand_a:
            author = cand_a
            t = new_t
    elif author:
        # 检查末尾直接空格拼接本条作者名（如 "神的雕刻 赵西门"）
        m_tail_same = re.search(r'\s+([^\s]{2,8})$', t)
        if m_tail_same:
            tail_norm = normalize_author(m_tail_same.group(1))
            if tail_norm == author:
                new_t = t[:m_tail_same.start()].strip()
                if len(new_t) >= 2:
                    t = new_t

    # Step 8: 清理外框书名号与多余空白
    t = re.sub(r'\s+', ' ', t).strip()
    if t.startswith('《') and t.endswith('》') and t.count('《') == 1 and t.count('》') == 1:
        t = t[1:-1].strip()
    if t.startswith('《') and '》' not in t:
        t = t[1:].strip()

    if not author and person_single:
        author = person_single

    return t, author


def inspect_gz_quality(book_id):
    """检查实际 .gz 文件完整性：有效章节数、纯中文字数、字节大小"""
    p = os.path.join(DIST_ITEMS_DIR, f'{book_id}.gz')
    if not os.path.exists(p):
        p = os.path.join(SRC_ITEMS_DIR, f'{book_id}.gz')
    if not os.path.exists(p):
        return (0, 0, 0)
    fsize = os.path.getsize(p)
    try:
        with gzip.open(p, 'rt', encoding='utf-8') as f:
            data = json.load(f)
        chs = data.get('chapters') or []
        real_chs = 0
        total_chars = 0
        for ch in chs:
            txt = re.sub(r'<[^>]+>', '', ch.get('h') or '')
            n = len(re.sub(r'\s+', '', txt))
            total_chars += n
            if n >= 60:
                real_chs += 1
        return (real_chs, total_chars, fsize)
    except Exception:
        return (0, 0, fsize)


def choose_canonical(group):
    """
    从同一重复书籍组中择优选定唯一主条目（Canonical Book）：
    优先级：
    1. 正文完整性（实际有效字数高出 8% 以上者优先，避免误选残本）；
    2. 有效章节数更细/完整；
    3. 标题为简体优先于纯繁体；
    4. 原先已有主题分类（tp 非空）的优先；
    5. 压缩包体积较大者优先，最后按 id 稳定排序。
    """
    scored = []
    qualities = {b['id']: inspect_gz_quality(b['id']) for b in group}
    max_chars = max((q[1] for q in qualities.values()), default=1) or 1
    PREFERRED_CANONICAL_IDS = {'b_9285a40462ee', 'b_103ab025c3c9'}
    for b in group:
        real_chs, total_chars, fsize = qualities[b['id']]
        # 若字数达到最高版本的 92% 以上，视为同等完整度，再按简体/章节/主题/字数细比
        is_full = 1 if total_chars >= max_chars * 0.92 else 0
        is_preferred = 1 if b['id'] in PREFERRED_CANONICAL_IDS else 0
        is_simp = 1 if is_traditional_heavy(b['t']) == 0 else 0
        has_tp = 1 if b.get('tp') else 0
        score = (is_full, total_chars if not is_full else 0, is_preferred, is_simp, has_tp, total_chars, real_chs, fsize, b['id'])
        scored.append((score, b, qualities[b['id']]))
    scored.sort(key=lambda x: x[0], reverse=True)
    return scored[0][1], [x[1] for x in scored[1:]], qualities


def merge_unique_list(*lists):
    out = []
    seen = set()
    for lst in lists:
        for item in (lst or []):
            if item and item not in seen:
                seen.add(item)
                out.append(item)
    return out


def rebuild_trees(cat, final_books):
    # 保持原有 topicTree / personTree 顺序与分组结构，重新统计 count 并补全可能存在的新分类
    tp_counts = Counter()
    ts_counts = defaultdict(Counter)
    pp_counts = Counter()
    ps_counts = defaultdict(Counter)

    for b in final_books:
        for tp in b.get('tp') or []:
            tp_counts[tp] += 1
        for ts in b.get('ts') or []:
            for tp in b.get('tp') or []:
                ts_counts[tp][ts] += 1
        for pp in b.get('pp') or []:
            pp_counts[pp] += 1
        for ps in b.get('ps') or []:
            for pp in b.get('pp') or []:
                ps_counts[pp][ps] += 1

    new_topic_tree = []
    for node in cat.get('topicTree', []):
        nm = node['name']
        cnt = tp_counts.get(nm, 0)
        if cnt == 0:
            continue
        subs = []
        for sub in node.get('subs') or []:
            sc = ts_counts[nm].get(sub['name'], 0)
            if sc > 0:
                subs.append({'name': sub['name'], 'count': sc})
        new_topic_tree.append({'name': nm, 'count': cnt, 'subs': subs})

    new_person_tree = []
    for node in cat.get('personTree', []):
        nm = node['name']
        cnt = pp_counts.get(nm, 0)
        if cnt == 0:
            continue
        subs = []
        for sub in node.get('subs') or []:
            sc = ps_counts[nm].get(sub['name'], 0)
            if sc > 0:
                subs.append({'name': sub['name'], 'count': sc})
        new_person_tree.append({'name': nm, 'count': cnt, 'subs': subs})

    return new_topic_tree, new_person_tree


def update_gz_meta(gz_path, new_title, new_author):
    if not os.path.exists(gz_path):
        return False
    with gzip.open(gz_path, 'rt', encoding='utf-8') as f:
        data = json.load(f)
    if data.get('title') == new_title and data.get('author') == new_author:
        return False
    data['title'] = new_title
    data['author'] = new_author
    tmp_path = gz_path + '.tmp'
    with gzip.open(tmp_path, 'wt', encoding='utf-8', compresslevel=6) as f:
        json.dump(data, f, ensure_ascii=False, separators=(',', ':'))
    os.replace(tmp_path, gz_path)
    return True


def main():
    apply_mode = '--apply' in sys.argv
    with open(SRC_CATALOG, 'r', encoding='utf-8') as f:
        cat = json.load(f)

    orig_books = cat['books']
    known_authors = build_known_authors(cat)

    # ===== 阶段一：全量分离书名与作者 =====
    cleaned_books = []
    clean_changes = []
    title_cleaned_cnt = 0
    author_cleaned_cnt = 0

    for b in orig_books:
        nt, na = clean_title_and_author(b, known_authors)
        if nt != b['t']:
            title_cleaned_cnt += 1
        if na != b['a']:
            author_cleaned_cnt += 1
        if nt != b['t'] or na != b['a']:
            clean_changes.append({
                'id': b['id'],
                'oldTitle': b['t'],
                'oldAuthor': b['a'],
                'newTitle': nt,
                'newAuthor': na
            })
        nb = dict(b)
        nb['_orig_t'] = b['t']
        nb['_orig_a'] = b['a']
        nb['t'] = nt
        nb['a'] = na
        cleaned_books.append(nb)

    # 校验：是否仍有任何书名以“作者名 + 明确分隔符”开头（必须为 0！豁免完整真实书名如《倪柝声《复兴》报资料》）
    WHITELIST_WHOLE_TITLES = {'倪柝声《复兴》报资料'}
    residual_prefixed = []
    for b in cleaned_books:
        if b['t'] in WHITELIST_WHOLE_TITLES:
            continue
        if b['a'] and len(b['a']) >= 2:
            if re.match(r'^' + re.escape(b['a']) + r'(?:\s+|[:：\-—/《])', b['t']):
                residual_prefixed.append((b['id'], b['t'], b['a']))

    # ===== 阶段二：同名同作者去重与元数据合并（必须在分离书名与作者后执行！） =====
    # 按 (norm_title_key(title), author) 精准分组：
    # - 同名且同作者（含都为空作者）的必合并；
    # - 不同作者的同名解经书（如丁道尔 vs 马太亨利 vs 摩根《以赛亚书》）各自独立保留！
    groups = defaultdict(list)
    for b in cleaned_books:
        key = (norm_title_key(b['t']), b['a'])
        groups[key].append(b)

    final_books = []
    migration_map = {}   # removedId -> canonicalId
    dedup_records = []
    kept_order = {b['id']: idx for idx, b in enumerate(cleaned_books)}

    for (ntk, auth), grp in sorted(groups.items(), key=lambda kv: min(kept_order[x['id']] for x in kv[1])):
        if len(grp) == 1:
            item = dict(grp[0])
            item.pop('_orig_t', None)
            item.pop('_orig_a', None)
            final_books.append(item)
            continue

        canonical, removed_list, qualities = choose_canonical(grp)
        merged_tp = merge_unique_list(canonical.get('tp'), *[r.get('tp') for r in removed_list])
        merged_ts = merge_unique_list(canonical.get('ts'), *[r.get('ts') for r in removed_list])
        merged_pp = merge_unique_list(canonical.get('pp'), *[r.get('pp') for r in removed_list])
        merged_ps = merge_unique_list(canonical.get('ps'), *[r.get('ps') for r in removed_list])
        merged_a = canonical['a'] or next((r['a'] for r in removed_list if r['a']), '')

        # 若保留主条目的标题含繁体而某个副本有完全对应的简体标题，优选简体展示标题
        best_title = canonical['t']
        if is_traditional_heavy(best_title) > 0:
            for r in removed_list:
                if is_traditional_heavy(r['t']) == 0:
                    best_title = r['t']
                    break

        canon_clean = dict(canonical)
        canon_clean.pop('_orig_t', None)
        canon_clean.pop('_orig_a', None)
        canon_clean['t'] = best_title
        canon_clean['a'] = merged_a
        canon_clean['tp'] = merged_tp
        canon_clean['ts'] = merged_ts
        canon_clean['pp'] = merged_pp
        canon_clean['ps'] = merged_ps
        final_books.append(canon_clean)

        rem_summaries = []
        for r in removed_list:
            migration_map[r['id']] = canonical['id']
            rq = qualities[r['id']]
            rem_summaries.append({
                'id': r['id'],
                'origTitle': r['_orig_t'],
                'cleanedTitle': r['t'],
                'origAuthor': r['_orig_a'],
                'tp': r.get('tp') or [],
                'pp': r.get('pp') or [],
                'chars': rq[1],
                'ch': r.get('ch', 0)
            })
        cq = qualities[canonical['id']]
        dedup_records.append({
            'canonicalId': canonical['id'],
            'title': best_title,
            'author': merged_a,
            'canonicalOrigTitle': canonical['_orig_t'],
            'canonicalChars': cq[1],
            'mergedTp': merged_tp,
            'mergedPp': merged_pp,
            'removed': rem_summaries
        })

    # 保持原目录顺序稳定
    final_books.sort(key=lambda b: kept_order[b['id']])
    new_topic_tree, new_person_tree = rebuild_trees(cat, final_books)

    # 验证最终书库里不再有任何 (norm_title, author) 重复
    check_keys = Counter((norm_title_key(b['t']), b['a']) for b in final_books)
    remaining_dups = {k: v for k, v in check_keys.items() if v > 1}

    print(f"=== Manna v6.6.7 Catalog Clean & Dedup ({'APPLY' if apply_mode else 'DRY-RUN'}) ===")
    print(f"Original books: {len(orig_books)}")
    print(f"Total changed (title or author): {len(clean_changes)}")
    print(f"  Titles cleaned: {title_cleaned_cnt}")
    print(f"  Authors normalized/extracted: {author_cleaned_cnt}")
    print(f"Residual author-prefixed titles (MUST be 0): {len(residual_prefixed)}")
    for rp in residual_prefixed:
        print("  [WARN RESIDUAL]", rp)
    print(f"Duplicate groups merged: {len(dedup_records)}")
    print(f"Duplicate books removed: {len(migration_map)}")
    print(f"Final unique books: {len(final_books)}")
    print(f"Remaining same-title+same-author duplicates (MUST be 0): {len(remaining_dups)}")

    print("\n=== Complete Deduplication List ===")
    for idx, rec in enumerate(dedup_records, 1):
        rem_str = '; '.join(
            f"{r['id']}「{r['origTitle']}」({r['chars']}字, tp={r['tp']}, pp={r['pp']})"
            for r in rec['removed']
        )
        print(f"  {idx:02d}. {rem_str}")
        print(f"      ==> 保留主条目: {rec['canonicalId']}《{rec['title']}》[{rec['author'] or '无作者'}] ({rec['canonicalChars']}字) | 主题={rec['mergedTp']} | 人物={rec['mergedPp']}")

    report = {
        'generatedAt': datetime.datetime.now().isoformat(),
        'originalCount': len(orig_books),
        'finalCount': len(final_books),
        'totalChanged': len(clean_changes),
        'titleCleanedCount': title_cleaned_cnt,
        'authorCleanedCount': author_cleaned_cnt,
        'duplicateGroupsCount': len(dedup_records),
        'removedBooksCount': len(migration_map),
        'residualPrefixed': residual_prefixed,
        'sampleChanges': clean_changes[:60],
        'dedupRecords': dedup_records,
        'migrationMap': migration_map
    }
    os.makedirs(os.path.dirname(REPORT_JSON), exist_ok=True)
    with open(REPORT_JSON, 'w', encoding='utf-8') as f:
        json.dump(report, f, ensure_ascii=False, indent=2)

    if not apply_mode:
        print(f"\n[DRY-RUN] Report written to {REPORT_JSON}. Re-run with --apply to write files.")
        return

    assert len(residual_prefixed) == 0, f"Residual author prefixes found: {residual_prefixed}"
    assert len(remaining_dups) == 0, f"Remaining duplicates found: {remaining_dups}"

    # 写入新 catalog.json（版本时间戳递增）
    new_cat = {
        'version': datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%d%H%M%S'),
        'totalBooks': len(final_books),
        'topicTree': new_topic_tree,
        'personTree': new_person_tree,
        'books': final_books
    }
    for out_path in (SRC_CATALOG, DIST_CATALOG):
        with open(out_path, 'w', encoding='utf-8') as f:
            json.dump(new_cat, f, ensure_ascii=False, separators=(',', ':'))
        print(f"[WRITE] {out_path} ({len(final_books)} books, version={new_cat['version']})")

    # 同步更新保留书籍的 .gz 内部 title / author 元数据（确保打开阅读器时书包内字段与目录 100% 一致）
    gz_updated = 0
    for b in final_books:
        u1 = update_gz_meta(os.path.join(SRC_ITEMS_DIR, f"{b['id']}.gz"), b['t'], b['a'])
        u2 = update_gz_meta(os.path.join(DIST_ITEMS_DIR, f"{b['id']}.gz"), b['t'], b['a'])
        if u1 or u2:
            gz_updated += 1
    print(f"[SYNC] Updated .gz metadata for {gz_updated} books.")

    # 生成前端旧重复 ID 无损迁移模块 src/personal/books-id-migration.js
    js_lines = [
        '/**',
        ' * 属灵书库 v6.6.7 去重合并后的旧书籍 ID 映射表（removedBookId -> canonicalBookId）。',
        ' * 启动与恢复备份时用于无缝迁移用户 localStorage 中已有的阅读进度、书架、书签、划线与笔记，严禁丢失历史记录。',
        ' */',
        'export const BOOK_ID_MIGRATION_MAP = Object.freeze(' + json.dumps(migration_map, ensure_ascii=False, indent=2) + ');',
        '',
        '/** 将任意书籍 ID 规范解析为当前唯一主条目 ID */',
        'export function resolveCanonicalBookId(bookId) {',
        '  let cur = String(bookId || "").trim();',
        '  if (!cur) return "";',
        '  const visited = new Set();',
        '  while (Object.prototype.hasOwnProperty.call(BOOK_ID_MIGRATION_MAP, cur) && !visited.has(cur)) {',
        '    visited.add(cur);',
        '    cur = BOOK_ID_MIGRATION_MAP[cur];',
        '  }',
        '  return cur;',
        '}',
        ''
    ]
    with open(MIGRATION_JS, 'w', encoding='utf-8') as f:
        f.write('\n'.join(js_lines))
    print(f"[WRITE] {MIGRATION_JS} ({len(migration_map)} mappings)")


if __name__ == '__main__':
    main()
