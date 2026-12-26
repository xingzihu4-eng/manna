/**
 * 经典预设读经计划库（「发现计划」广场）与整卷平滑排期构建器（v7.1.6）。
 * 五大分类体系（融合 BiblePlan.org 低压力弹性理念与救赎史纲要读经体系）：
 *   1. 经典一年：史考基圣经救赎史(363天)、一年通读全本、麦琴四轨、罗伯茨三轨、以琳双遍、按历史时间顺序一年读经、一年读完旧约
 *   2. 纲要读经：史考基圣经救赎史(363天) + 5 大救赎史分期专题（大卫的宝藏、列王先知智慧、四福音合参主生平、使徒保罗书信 A/B 版），全部附每日核心纲要
 *   3. 每日一章：每日一章读新约(260天)、每日一章读旧约(929天)、每日一章读全本(1189天)、每日一篇诗篇(150天)、每日一章读约翰福音(21天)
 *   4. 短期冲刺：90天通读全本、30天读完新约、30天读完四福音、90天读完新约、31天诗篇与箴言
 */
import { BOOKS, BOOK_MAP } from './books-meta.js?v=738';
import {
  SHIBAIJI_REDEMPTION_REMARKS,
  buildShibaijiRedemptionDays,
  buildShibaijiChapterRemarkMap,
  DAVID_TREASURE_40_REMARKS,
  buildDavidTreasure40Days,
  buildDavidTreasure40ChapterRemarkMap,
  KINGS_PROPHETS_WISDOM_120_REMARKS,
  buildKingsProphetsWisdom120Days,
  buildKingsProphetsWisdom120ChapterRemarkMap,
  GOSPELS_HARMONY_40_REMARKS,
  buildGospelsHarmony40Days,
  buildGospelsHarmony40ChapterRemarkMap,
  PAUL_ACTS_CHRONO_38_REMARKS,
  buildPaulActsChrono38Days,
  buildPaulActsChrono38ChapterRemarkMap,
  PAUL_13_CHRONO_27_REMARKS,
  buildPaul13Chrono27Days,
  buildPaul13Chrono27ChapterRemarkMap,
  buildRoberts365Days,
  buildElim364Days
} from './preset-plans-data.js?v=738';

export const PLAN_CATEGORIES = ['全部', '经典一年', '纲要读经', '每日一章', '短期冲刺'];

/** 判断某个预设计划模板是否归属于指定分类（支持单个计划同时挂接多个分类，如史考基同时归属「经典一年」与「纲要读经」） */
export function planMatchesCategory(tpl, category) {
  if (!tpl) return false;
  if (!category || category === '全部') return true;
  if (Array.isArray(tpl.categories) && tpl.categories.length) {
    return tpl.categories.includes(category);
  }
  return tpl.category === category;
}

/** 将一组书卷 ID 或 [bookId, start, end] 规格拆解为逐章原子数组 [{ bookId, chapter }] */
export function expandSpecsToChapters(specs) {
  const list = [];
  for (const sp of specs) {
    if (typeof sp === 'string') {
      const b = BOOK_MAP[sp];
      if (!b) continue;
      for (let c = 1; c <= b.chapters; c++) list.push({ bookId: b.id, chapter: c });
    } else if (Array.isArray(sp)) {
      const [id, s, e] = sp;
      const b = BOOK_MAP[id];
      if (!b) continue;
      for (let c = s; c <= e; c++) list.push({ bookId: b.id, chapter: c });
    }
  }
  return list;
}

/** 将同一天内连续同卷单章合并为紧凑范围 [{ bookId, start, end }]（保持原有阅读先后顺序，绝不拆散展示） */
export function compactOrderedChapters(chList) {
  const out = [];
  for (const item of chList) {
    const last = out[out.length - 1];
    if (last && last.bookId === item.bookId && last.end === item.chapter - 1) {
      last.end = item.chapter;
    } else {
      out.push({ bookId: item.bookId, start: item.chapter, end: item.chapter });
    }
  }
  return out;
}

/**
 * 整章连续 + 整卷边界平滑收尾分配算法（Book-Boundary Snapping）：
 * - 绝不拆分单章，每天至少 1 章；
 * - 同一轨道内严格保持输入书卷从第 1 章到末章的连续顺序；
 * - 当一卷书临近结尾（只剩 1~2 章可读完）或当天刚好只切进下一卷开头 1 章时，
 *   在日均负荷附近自动微调吸附到卷尾，优先让整卷书在同一天完整收尾，大幅减少跨卷硬切；
 * - 1 章极短书卷（如俄巴底亚书、腓利门书、约二、约三、犹大书）自然顺接，避免单日阅读量过少。
 *
 * @param {Array<{bookId:string, chapter:number}>} chapters
 * @param {number} daysCount 目标有效读经日数
 * @param {Map<string, number>|null} weightMap key="BOOK:CH" -> charCount
 * @param {object} opts { snapBookEnds?: boolean }
 * @returns {Array<Array<{bookId:string, start:number, end:number}>>}
 */
export function distributeChaptersEvenly(chapters, daysCount, weightMap = null, opts = {}) {
  const total = chapters.length;
  if (total === 0) return [];
  const days = Math.max(1, Math.min(Math.round(daysCount), total));
  const snapBookEnds = opts.snapBookEnds !== false;

  // 若章数与天数相等（例如每日一章），直接一天一章无需跨卷微调
  if (total === days) {
    return chapters.map((c) => [{ bookId: c.bookId, start: c.chapter, end: c.chapter }]);
  }

  // 构建每章权重：若有字数表则采用温和压缩后的字数权重，否则按等章权重 1000
  const weights = chapters.map((c) => {
    if (!weightMap) return 1000;
    const w = weightMap.get(`${c.bookId}:${c.chapter}`) || 950;
    return Math.min(2800, Math.max(420, w));
  });

  const prefixSum = new Float64Array(total + 1);
  for (let i = 0; i < total; i++) prefixSum[i + 1] = prefixSum[i] + weights[i];
  const totalWeight = prefixSum[total];
  const avgChaptersPerDay = total / days;

  // 预标记每个位置 idx (1..total-1) 是否恰好是整卷结束边界，或是否只剩该卷最后 1 章孤立尾巴
  const isBookEndAfter = new Uint8Array(total + 1);
  const leavesSingleTailChapter = new Uint8Array(total + 1);
  for (let e = 1; e < total; e++) {
    const prev = chapters[e - 1];
    const next = chapters[e];
    const prevBook = BOOK_MAP[prev.bookId];
    if (prev.bookId !== next.bookId || (prevBook && prev.chapter === prevBook.chapters)) {
      // 若前一卷本身只有 1 章（如约二），不额外给大额边界吸附以免单日只读 1 章短书信
      isBookEndAfter[e] = prevBook && prevBook.chapters === 1 ? 1 : 2;
    } else if (
      prevBook &&
      prevBook.chapters >= 3 &&
      prev.chapter === prevBook.chapters - 1 &&
      next.bookId === prev.bookId &&
      next.chapter === prevBook.chapters
    ) {
      leavesSingleTailChapter[e] = 1;
    }
  }

  const out = [];
  let cur = 0;

  for (let d = 0; d < days; d++) {
    const remainDays = days - d;
    if (remainDays === 1) {
      out.push(compactOrderedChapters(chapters.slice(cur)));
      break;
    }

    const remainWeight = totalWeight - prefixSum[cur];
    const idealStepWeight = remainWeight / remainDays;
    const targetCum = prefixSum[cur] + idealStepWeight;

    const minEnd = cur + 1;
    const maxEnd = total - (remainDays - 1);

    // 先找纯权重最接近 targetCum 的基准切点 rawEnd
    let rawEnd = minEnd;
    let minRawDiff = Math.abs(prefixSum[minEnd] - targetCum);
    for (let e = minEnd + 1; e <= maxEnd; e++) {
      const diff = Math.abs(prefixSum[e] - targetCum);
      if (diff <= minRawDiff) {
        minRawDiff = diff;
        rawEnd = e;
      } else if (prefixSum[e] > targetCum) {
        break;
      }
    }

    let bestEnd = rawEnd;

    // 当日均章数 >= 1.6 时，在 rawEnd 附近窗口做整卷边界平滑收尾评估
    if (snapBookEnds && avgChaptersPerDay >= 1.6) {
      const slack = avgChaptersPerDay >= 4.5 ? 2 : 1;
      const winStart = Math.max(minEnd, rawEnd - slack);
      const winEnd = Math.min(maxEnd, rawEnd + slack);
      let bestScore = Infinity;

      for (let e = winStart; e <= winEnd; e++) {
        const dayChCount = e - cur;
        const normDiff = Math.abs(prefixSum[e] - targetCum) / Math.max(1, idealStepWeight);
        let score = normDiff;

        // 防止高负荷计划出现某天只读 1 章极短卷
        if (avgChaptersPerDay >= 2.6 && dayChCount === 1 && weights[cur] < 1300) {
          score += 0.75;
        }

        // 整卷收尾奖励：优先让当前书卷在今天干净读完，次日从下一卷第 1 章开启
        if (isBookEndAfter[e] === 2) {
          score -= 0.56;
        } else if (isBookEndAfter[e] === 1) {
          score -= 0.18;
        }

        // 避免把一卷书只剩最后 1 章孤零零甩到明天与下一卷混拼
        if (leavesSingleTailChapter[e] === 1) {
          score += 0.48;
        }

        // 避免当天读完一卷后，又顺手多啃了下一卷的开头第 1 章（硬切跨卷头）
        const lastInDay = chapters[e - 1];
        const firstInDay = chapters[cur];
        const lastBook = BOOK_MAP[lastInDay.bookId];
        if (
          dayChCount >= 2 &&
          lastInDay.bookId !== firstInDay.bookId &&
          lastInDay.chapter === 1 &&
          lastBook &&
          lastBook.chapters > 2
        ) {
          score += 0.42;
        }

        if (score < bestScore) {
          bestScore = score;
          bestEnd = e;
        }
      }
    }

    out.push(compactOrderedChapters(chapters.slice(cur, bestEnd)));
    cur = bestEnd;
  }

  return out;
}

/**
 * 按历史时间顺序一年读经（救赎历史编年体 1,189 章）
 * 为满足「每一卷书尽量连续读完不碎片化拆散」，按历史时期整卷编年排列（共 66 卷 1,189 章完整无遗漏）
 */
export const CHRONOLOGICAL_BOOK_ORDER = [
  // 上古与族长时期
  'GEN', 'JOB',
  // 出埃及与旷野律法
  'EXO', 'LEV', 'NUM', 'DEU',
  // 进迦南与士师时代
  'JOS', 'JDG', 'RUT',
  // 联合王国（大卫与所罗门）与诗歌智慧书
  '1SA', '2SA', '1CH', 'PSA', '1KI', '2CH', 'PRO', 'ECC', 'SNG',
  // 分裂王国与被掳前众先知
  'OBA', 'JOL', 'JON', 'AMO', 'HOS', 'ISA', 'MIC', 'NAM', 'ZEP', 'HAB', '2KI', 'JER', 'LAM',
  // 被掳时期
  'EZK', 'DAN',
  // 归回重建时期
  'EZR', 'HAG', 'ZEC', 'EST', 'NEH', 'MAL',
  // 道成肉身与四福音
  'MAT', 'MRK', 'LUK', 'JHN',
  // 初期教会历史与使徒书信（按宣教时期整卷排列）
  'ACT', 'JAS', 'GAL', '1TH', '2TH', '1CO', '2CO', 'ROM',
  'EPH', 'PHP', 'COL', 'PHM', '1TI', 'TIT', '1PE', '2TI', '2PE', 'HEB', 'JUD',
  '1JN', '2JN', '3JN', 'REV'
];

/** 构建麦琴（M'Cheyne）365 天四轨排期：旧约 1 遍 + 新约 2 遍 + 诗篇 2 遍（共 1,599 章，每条轨道内部整卷连续不断） */
function buildMcheyne365(weightMap = null) {
  const otStream1 = BOOKS.slice(0, 14).map((b) => b.id); // 创..代下 (403章)
  const otReturn = ['EZR', 'NEH', 'EST']; // 拉..斯 (33章)
  const otWisdomProphets = BOOKS.slice(17, 39).filter((b) => b.id !== 'PSA').map((b) => b.id); // 伯 + 箴..玛 (343章)
  const ntAll = BOOKS.slice(39).map((b) => b.id); // 太..启 (260章)
  const ntNarrative = ['MAT', 'MRK', 'LUK', 'JHN', 'ACT']; // 117章
  const ntEpistlesRev = BOOKS.slice(44).map((b) => b.id); // 罗..启 (143章)

  const stream1 = distributeChaptersEvenly(expandSpecsToChapters(otStream1), 365, weightMap);
  const stream2 = distributeChaptersEvenly(expandSpecsToChapters([...otReturn, ...otWisdomProphets]), 365, weightMap);
  const stream3 = distributeChaptersEvenly(expandSpecsToChapters([...ntAll, ...ntNarrative]), 365, weightMap);
  const stream4 = distributeChaptersEvenly(expandSpecsToChapters(['PSA', ...ntEpistlesRev, 'PSA']), 365, weightMap);

  const days = [];
  for (let d = 0; d < 365; d++) {
    days.push([
      ...stream1[d].map((r) => ({ ...r, trackId: 0 })),
      ...stream2[d].map((r) => ({ ...r, trackId: 1 })),
      ...stream3[d].map((r) => ({ ...r, trackId: 2 })),
      ...stream4[d].map((r) => ({ ...r, trackId: 3 }))
    ]);
  }
  return days;
}

const ALL_BOOK_IDS = BOOKS.map((b) => b.id);
const OT_BOOK_IDS = BOOKS.filter((b) => b.testament === '旧约').map((b) => b.id);
const NT_BOOK_IDS = BOOKS.filter((b) => b.testament === '新约').map((b) => b.id);

/**
 * 预设计划目录元数据列表（按 4 大节奏分层）
 */
export const PLAN_CATALOG = [
  // ==================== 1. 经典一年 ====================
  {
    id: 'shibaiji-redemption-363',
    category: '经典一年',
    categories: ['经典一年', '纲要读经'],
    badge: '救赎史纲',
    title: '史考基圣经救赎史（363 天）',
    subtitle: '以神永恒救赎历史脉络统贯全书 66 卷（363 天完整读完 1,189 章），每日附救赎史核心纲要备注',
    totalChapters: 1189,
    totalDays: 363,
    weekdays: [1, 2, 3, 4, 5, 6, 7],
    scopeText: '整本圣经 66 卷（救赎史脉络 · 共 1,189 章 · 含每日纲要备注）',
    hasRemarks: true,
    dayRemarks: SHIBAIJI_REDEMPTION_REMARKS,
    buildChapterRemarkMap() {
      return buildShibaijiChapterRemarkMap();
    },
    buildReadingDays() {
      return buildShibaijiRedemptionDays();
    }
  },
  {
    id: 'canonical-365',
    category: '经典一年',
    badge: '最受欢迎',
    title: '一年通读全本圣经（正典顺序）',
    subtitle: '从创世记到启示录，365 天稳步读完 66 卷全书，整卷边界自然收尾不碎裂',
    totalChapters: 1189,
    totalDays: 365,
    weekdays: [1, 2, 3, 4, 5, 6, 7],
    scopeText: '旧约 39 卷 + 新约 27 卷（共 1,189 章）',
    buildReadingDays(weightMap) {
      return distributeChaptersEvenly(expandSpecsToChapters(ALL_BOOK_IDS), 365, weightMap);
    }
  },
  {
    id: 'mcheyne-365',
    category: '经典一年',
    badge: '经典四轨',
    title: '麦琴读经计划（365 天）',
    subtitle: '罗伯特·麦琴牧师经典编排：每日四轨同行，一年读完旧约 1 遍、新约 2 遍、诗篇 2 遍',
    totalChapters: 1599,
    totalDays: 365,
    weekdays: [1, 2, 3, 4, 5, 6, 7],
    scopeText: '旧约 1 遍 + 新约 2 遍 + 诗篇 2 遍（共 1,599 章）',
    buildReadingDays(weightMap) {
      return buildMcheyne365(weightMap);
    }
  },
  {
    id: 'roberts-365',
    category: '经典一年',
    badge: '经典三轨',
    title: '罗伯茨读经计划（365 天）',
    subtitle: '罗伯特·罗伯茨经典三轨编排：每日兼顾旧约与新约（平均约 4 章），一年系统读完旧约 1 遍、新约 2 遍',
    totalChapters: 1449,
    totalDays: 365,
    weekdays: [1, 2, 3, 4, 5, 6, 7],
    scopeText: '旧约 1 遍 + 新约 2 遍（共 1,449 章 · 每日三轨）',
    buildReadingDays() {
      return buildRoberts365Days();
    }
  },
  {
    id: 'elim-364',
    category: '经典一年',
    badge: '诗箴双遍',
    title: '以琳读经计划（364 天）',
    subtitle: '每日以诗篇或箴言开篇（一年各读 2 遍），其余经卷按旧约与新约穿插、各类题材分散编排，建议主日开启',
    totalChapters: 1370,
    totalDays: 364,
    weekdays: [1, 2, 3, 4, 5, 6, 7],
    scopeText: '全本圣经 1 遍 + 诗篇与箴言各 2 遍（共 1,370 章 · 52 周）',
    buildReadingDays() {
      return buildElim364Days();
    }
  },
  {
    id: 'chronological-365',
    category: '经典一年',
    badge: '历史脉络',
    title: '按时间顺序一年读经（365 天）',
    subtitle: '按救赎历史年代编排 66 卷书，在列王与使徒历史脉络中贯通整本圣经，每卷连续读完不拆散',
    totalChapters: 1189,
    totalDays: 365,
    weekdays: [1, 2, 3, 4, 5, 6, 7],
    scopeText: '整本圣经 66 卷（按救赎历史时期排序，共 1,189 章）',
    buildReadingDays(weightMap) {
      return distributeChaptersEvenly(expandSpecsToChapters(CHRONOLOGICAL_BOOK_ORDER), 365, weightMap);
    }
  },
  {
    id: 'ot-365',
    category: '经典一年',
    badge: '旧约深耕',
    title: '一年读完旧约全书（365 天）',
    subtitle: '每天约 2～3 章，一年从容走过摩西五经、历史书、诗歌智慧书与大小先知书',
    totalChapters: 929,
    totalDays: 365,
    weekdays: [1, 2, 3, 4, 5, 6, 7],
    scopeText: '旧约全书 39 卷（创世记至玛拉基书，共 929 章）',
    buildReadingDays(weightMap) {
      return distributeChaptersEvenly(expandSpecsToChapters(OT_BOOK_IDS), 365, weightMap);
    }
  },

  // ==================== 2. 纲要读经（含每日纲要 · 救赎史分期专题；史考基同步归属本类） ====================
  {
    id: 'david-treasure-40',
    category: '纲要读经',
    categories: ['纲要读经'],
    badge: '生平诗篇',
    title: '大卫的宝藏专题（40 天）',
    subtitle: '循大卫受膏、逃亡、登基与恢复一生脉络，将撒母耳记、历代志上与 72 篇诗篇同步合读（40 天 · 131 章），每日附核心纲要',
    totalChapters: 131,
    totalDays: 40,
    weekdays: [1, 2, 3, 4, 5, 6, 7],
    scopeText: '撒上 16—31 章、撒下全卷、代上 11—29 章与 72 篇大卫/弥赛亚诗篇（共 131 章 · 含每日纲要备注）',
    hasRemarks: true,
    dayRemarks: DAVID_TREASURE_40_REMARKS,
    buildChapterRemarkMap() {
      return buildDavidTreasure40ChapterRemarkMap();
    },
    buildReadingDays() {
      return buildDavidTreasure40Days();
    }
  },
  {
    id: 'kings-prophets-wisdom-120',
    category: '纲要读经',
    categories: ['纲要读经'],
    badge: '旧约纵览',
    title: '列王先知智慧专题（120 天）',
    subtitle: '从所罗门登基与诗歌智慧书起，纵览王国分裂、列王兴衰与 17 卷大小先知书交织并读（120 天 · 412 章），每日附历史背景纲要',
    totalChapters: 412,
    totalDays: 120,
    weekdays: [1, 2, 3, 4, 5, 6, 7],
    scopeText: '列王纪上下、历代志下、雅歌/箴言/传道书、17 卷大小先知书及 28 篇历史诗篇（共 412 章 · 含每日纲要备注）',
    hasRemarks: true,
    dayRemarks: KINGS_PROPHETS_WISDOM_120_REMARKS,
    buildChapterRemarkMap() {
      return buildKingsProphetsWisdom120ChapterRemarkMap();
    },
    buildReadingDays() {
      return buildKingsProphetsWisdom120Days();
    }
  },
  {
    id: 'gospels-harmony-40',
    category: '纲要读经',
    categories: ['纲要读经'],
    badge: '四福音合参',
    title: '四福音合参主生平（40 天）',
    subtitle: '按主耶稣道成肉身、传道行神迹、受难与复活升天时间线，将四卷福音书 89 章完整合参并读（40 天），每日附事件脉络纲要',
    totalChapters: 89,
    totalDays: 40,
    weekdays: [1, 2, 3, 4, 5, 6, 7],
    scopeText: '马太、马可、路加、约翰四福音书全卷合参（共 89 章 · 含每日纲要备注）',
    hasRemarks: true,
    dayRemarks: GOSPELS_HARMONY_40_REMARKS,
    buildChapterRemarkMap() {
      return buildGospelsHarmony40ChapterRemarkMap();
    },
    buildReadingDays() {
      return buildGospelsHarmony40Days();
    }
  },
  {
    id: 'paul-acts-chrono-38',
    category: '纲要读经',
    categories: ['纲要读经'],
    badge: '宣教全览',
    title: '使徒保罗书信专题 · A版穿插使徒行传（38 天）',
    subtitle: '按初代教会与保罗宣教旅程年代穿插《使徒行传》与保罗 13 卷书信（38 天 · 115 章），在宣教现场读懂每封书信与每日纲要',
    totalChapters: 115,
    totalDays: 38,
    weekdays: [1, 2, 3, 4, 5, 6, 7],
    scopeText: '使徒行传 28 章 + 保罗书信 13 卷全卷（按宣教年代穿插 · 共 115 章 · 含每日纲要备注）',
    hasRemarks: true,
    dayRemarks: PAUL_ACTS_CHRONO_38_REMARKS,
    buildChapterRemarkMap() {
      return buildPaulActsChrono38ChapterRemarkMap();
    },
    buildReadingDays() {
      return buildPaulActsChrono38Days();
    }
  },
  {
    id: 'paul-13-chrono-27',
    category: '纲要读经',
    categories: ['纲要读经'],
    badge: '年代精读',
    title: '使徒保罗书信专题 · B版纯保罗13卷年代版（27 天）',
    subtitle: '按写作先后四组年代顺序精读保罗 13 卷书信全卷（27 天 · 87 章），清晰把握使徒书信神学脉络与每日核心纲要',
    totalChapters: 87,
    totalDays: 27,
    weekdays: [1, 2, 3, 4, 5, 6, 7],
    scopeText: '保罗书信 13 卷全卷（按写作年代分 4 组 · 共 87 章 · 含每日纲要备注）',
    hasRemarks: true,
    dayRemarks: PAUL_13_CHRONO_27_REMARKS,
    buildChapterRemarkMap() {
      return buildPaul13Chrono27ChapterRemarkMap();
    },
    buildReadingDays() {
      return buildPaul13Chrono27Days();
    }
  },

  // ==================== 3. 每日一章 ====================
  {
    id: 'daily-1-nt',
    category: '每日一章',
    badge: '水滴石穿',
    title: '每日一章读新约（260 天）',
    subtitle: '每天只安静细读 1 章新约经文，约 3～4 分钟即可完成，稳扎稳打走完新约 27 卷（共 260 章）',
    totalChapters: 260,
    totalDays: 260,
    weekdays: [1, 2, 3, 4, 5, 6, 7],
    scopeText: '新约全书 27 卷（共 260 章 · 每日固定 1 章）',
    buildReadingDays() {
      return expandSpecsToChapters(NT_BOOK_IDS).map((c) => [{ bookId: c.bookId, start: c.chapter, end: c.chapter }]);
    }
  },
  {
    id: 'daily-1-ot',
    category: '每日一章',
    badge: '长线默想',
    title: '每日一章读旧约（929 天）',
    subtitle: '不赶进度、不求速成，每天 1 章旧约，用两年半时光细细品味律法、历史与先知书',
    totalChapters: 929,
    totalDays: 929,
    weekdays: [1, 2, 3, 4, 5, 6, 7],
    scopeText: '旧约全书 39 卷（共 929 章 · 每日固定 1 章）',
    buildReadingDays() {
      return expandSpecsToChapters(OT_BOOK_IDS).map((c) => [{ bookId: c.bookId, start: c.chapter, end: c.chapter }]);
    }
  },
  {
    id: 'daily-1-all',
    category: '每日一章',
    badge: '三年伴读',
    title: '每日一章读全本圣经（1189 天）',
    subtitle: '每天 1 章，从创世记第 1 章直到启示录第 22 章，最轻松可持续的终身灵修节律',
    totalChapters: 1189,
    totalDays: 1189,
    weekdays: [1, 2, 3, 4, 5, 6, 7],
    scopeText: '全本圣经 66 卷（共 1,189 章 · 每日固定 1 章）',
    buildReadingDays() {
      return expandSpecsToChapters(ALL_BOOK_IDS).map((c) => [{ bookId: c.bookId, start: c.chapter, end: c.chapter }]);
    }
  },
  {
    id: 'daily-1-psalm',
    category: '每日一章',
    badge: '赞美祷告',
    title: '每日一篇诗篇（150 天）',
    subtitle: '每天以 1 篇诗篇开启或结束一天，在诗歌祷告中学习向神倾心吐意',
    totalChapters: 150,
    totalDays: 150,
    weekdays: [1, 2, 3, 4, 5, 6, 7],
    scopeText: '诗篇全卷 150 篇（每日固定 1 篇）',
    buildReadingDays() {
      return Array.from({ length: 150 }, (_, i) => [{ bookId: 'PSA', start: i + 1, end: i + 1 }]);
    }
  },
  {
    id: 'know-jesus-21',
    category: '每日一章',
    badge: '入门首选',
    title: '每日一章读约翰福音（21 天）',
    subtitle: '三周每天精读 1 章《约翰福音》，在“道成肉身”的恩典与真理中认识耶稣基督',
    totalChapters: 21,
    totalDays: 21,
    weekdays: [1, 2, 3, 4, 5, 6, 7],
    scopeText: '约翰福音 1—21 章（共 21 章 · 每日 1 章）',
    buildReadingDays() {
      return Array.from({ length: 21 }, (_, i) => [{ bookId: 'JHN', start: i + 1, end: i + 1 }]);
    }
  },

  // ==================== 3. 短期冲刺 ====================
  {
    id: 'express-90',
    category: '短期冲刺',
    badge: '90天全景',
    title: '90 天通读全本圣经',
    subtitle: '三个月集中浸泡通览全书 66 卷，快速建立整本圣经宏大救赎叙事与全局视野',
    totalChapters: 1189,
    totalDays: 90,
    weekdays: [1, 2, 3, 4, 5, 6, 7],
    scopeText: '全本圣经 66 卷（共 1,189 章 · 90 天冲刺）',
    buildReadingDays(weightMap) {
      return distributeChaptersEvenly(expandSpecsToChapters(ALL_BOOK_IDS), 90, weightMap);
    }
  },
  {
    id: 'nt-30',
    category: '短期冲刺',
    badge: '一月新约',
    title: '30 天读完新约全书',
    subtitle: '一个月一气呵成读完新约 27 卷（日均约 8～9 章），深刻把握福音与书信整体脉络',
    totalChapters: 260,
    totalDays: 30,
    weekdays: [1, 2, 3, 4, 5, 6, 7],
    scopeText: '新约全书 27 卷（马太福音至启示录，共 260 章）',
    buildReadingDays(weightMap) {
      return distributeChaptersEvenly(expandSpecsToChapters(NT_BOOK_IDS), 30, weightMap);
    }
  },
  {
    id: 'gospels-30',
    category: '短期冲刺',
    badge: '走近基督',
    title: '30 天读完四福音书',
    subtitle: '每天仅约 3 章，一个月内完整读遍马太、马可、路加、约翰四卷福音书',
    totalChapters: 89,
    totalDays: 30,
    weekdays: [1, 2, 3, 4, 5, 6, 7],
    scopeText: '马太、马可、路加、约翰四福音书（共 89 章）',
    buildReadingDays(weightMap) {
      return distributeChaptersEvenly(expandSpecsToChapters(['MAT', 'MRK', 'LUK', 'JHN']), 30, weightMap);
    }
  },
  {
    id: 'nt-90',
    category: '短期冲刺',
    badge: '一季新约',
    title: '90 天读完新约全书',
    subtitle: '三个月稳步通读新约 27 卷，每天仅需约 3 章（10 分钟），兼顾连贯性与默想深度',
    totalChapters: 260,
    totalDays: 90,
    weekdays: [1, 2, 3, 4, 5, 6, 7],
    scopeText: '新约全书 27 卷（共 260 章）',
    buildReadingDays(weightMap) {
      return distributeChaptersEvenly(expandSpecsToChapters(NT_BOOK_IDS), 90, weightMap);
    }
  },
  {
    id: 'psa-pro-31',
    category: '短期冲刺',
    badge: '智慧赞美',
    title: '31 天诗篇与箴言灵修',
    subtitle: '每日约 5 篇诗篇配 1 章箴言，一个月内在敬拜赞美与处世智慧中更新心意',
    totalChapters: 181,
    totalDays: 31,
    weekdays: [1, 2, 3, 4, 5, 6, 7],
    scopeText: '诗篇 150 篇 + 箴言 31 章（共 181 章）',
    buildReadingDays() {
      const psaSplit = distributeChaptersEvenly(expandSpecsToChapters(['PSA']), 31, null, { snapBookEnds: false });
      return psaSplit.map((pRanges, i) => [
        ...pRanges.map((r) => ({ ...r, trackId: 0 })),
        { bookId: 'PRO', start: i + 1, end: i + 1, trackId: 1 }
      ]);
    }
  }
];

export const PLAN_CATALOG_MAP = Object.fromEntries(PLAN_CATALOG.map((p) => [p.id, p]));
