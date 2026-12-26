/**
 * 读经计划高阶排期模块：
 *   一、多轨/单轨平滑倍速排期与实行中途无损动态变速引擎（支持反复多次提速/降速，严格锁定已完成历史）
 *   二、自定义读经计划 7 大灵活读经方法生成器：
 *       1. sequential      - 顺序通读法（支持分类/单卷 0~10 遍，整卷边界平滑收尾）
 *       2. dualTrack       - 新旧约双轨并行法（支持多遍配置）
 *       3. genreRotation   - 星期体裁轮读法（周一至周日按体裁轮换，整卷连续不打断）
 *       4. hornerMultiTrack- 多轨循环轮转法（含「霍纳十轨读经法」预设、精简三/四轨及自定义 2~10 轨）
 *       5. anchorDevotional- 主线 + 每日灵修伴读法（主线叠加每日诗篇循环 / 每日箴言公历对应或循环）
 *       6. immersion       - 单卷浸泡精读法（单卷/多卷连续精读 N 遍或连续浸泡 D 天后才进下一卷）
 *       7. timelineTheme   - 历史时间线 / 作者主题串联法（救赎历史穿插时间线 + 主题打包支持上下调序）
 */
import { BOOKS, BOOK_MAP, todayKey, addDays, diffDays, isoWeekday } from './books-meta.js?v=738';
import { expandSpecsToChapters, compactOrderedChapters, distributeChaptersEvenly } from './plan-catalog.js?v=738';

export const SPEED_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];

/** 合并同一天内同一卷书的相邻连续章节（如 创1 + 创2 -> 创1—2），同时保留原轨道先后顺序与 trackId */
export function mergeSameBookRangesInDay(ranges) {
  if (!Array.isArray(ranges) || !ranges.length) return [];
  // 先在保持大顺序的前提下，如果同一轨道或相邻项是同卷连续章则直接合并；
  // 若多天合并（如麦琴 2x 把 Day1 的 [创1, 拉1, 太1, 诗1] 与 Day2 的 [创2, 拉2, 太2, 诗2] 合在同一天），
  // 按首次出现的 trackId / bookId 归拢同卷连续章节，使展示变成整洁的 [创1—2, 拉1—2, 太1—2, 诗1—2]！
  const groups = [];
  for (const r of ranges) {
    if (!r || !BOOK_MAP[r.bookId]) continue;
    const tid = r.trackId ?? null;
    const hasVerseSlice = Number.isInteger(r.vStart) && Number.isInteger(r.vEnd);
    // 查找当天是否已有同 trackId（或同 bookId 且紧邻且不带分节范围）的组可以顺接合并
    let merged = false;
    if (!hasVerseSlice) {
      for (let i = groups.length - 1; i >= 0; i--) {
        const g = groups[i];
        const gHasVerse = Number.isInteger(g.vStart) && Number.isInteger(g.vEnd);
        const sameTrack = tid !== null && g.trackId !== null ? g.trackId === tid : true;
        if (!gHasVerse && sameTrack && g.bookId === r.bookId && g.end === r.start - 1) {
          g.end = r.end;
          merged = true;
          break;
        }
      }
    }
    if (!merged) {
      const item = { bookId: r.bookId, start: Number(r.start), end: Number(r.end) };
      if (tid !== null && tid !== undefined) item.trackId = tid;
      if (hasVerseSlice) {
        item.vStart = r.vStart;
        item.vEnd = r.vEnd;
      }
      groups.push(item);
    }
  }
  return groups;
}

/** 统计阅读日列表的总章数 */
export function countReadingDaysTotalChapters(readingDays) {
  let total = 0;
  for (const dayRanges of readingDays || []) {
    for (const r of dayRanges || []) {
      total += r.end - r.start + 1;
    }
  }
  return total;
}

/**
 * 为原始 readingDays 标注轨道 ID（若尚未标注）：
 * - 若每一天只有 1 段或单线顺接，标为单轨 trackId = 0；
 * - 若如麦琴每天固定 K 段并行推进，则按段序号标为 trackId = 0 .. K-1。
 */
export function ensureTrackIdsOnReadingDays(readingDays) {
  if (!Array.isArray(readingDays) || !readingDays.length) return [];
  const alreadyTagged = readingDays[0]?.some((r) => typeof r.trackId === 'number');
  if (alreadyTagged) {
    return readingDays.map((day) => day.map((r) => ({ ...r })));
  }

  // 检测是否为规律多轨（例如 >70% 的天数包含 >=2 段且段数高度一致）
  const counts = readingDays.map((d) => d.length);
  const firstLen = counts[0] || 1;
  const multiConsistent =
    firstLen >= 2 && counts.filter((c) => c === firstLen).length >= Math.floor(readingDays.length * 0.7);

  if (multiConsistent) {
    return readingDays.map((day) =>
      day.map((r, idx) => ({ ...r, trackId: Math.min(idx, firstLen - 1) }))
    );
  }

  // 检查是否包含明显的新旧约双轨同日并列
  const hasBothTestamentsSameDay =
    readingDays.filter((day) => {
      const hasOt = day.some((r) => BOOK_MAP[r.bookId]?.testament === '旧约');
      const hasNt = day.some((r) => BOOK_MAP[r.bookId]?.testament === '新约');
      return hasOt && hasNt;
    }).length >= Math.floor(readingDays.length * 0.4);

  if (hasBothTestamentsSameDay) {
    return readingDays.map((day) =>
      day.map((r) => ({
        ...r,
        trackId: BOOK_MAP[r.bookId]?.testament === '新约' ? 1 : 0
      }))
    );
  }

  return readingDays.map((day) => day.map((r) => ({ ...r, trackId: 0 })));
}

/**
 * 核心变速排期算法：将基准 `baseReadingDays` 按任意目标有效读经日数 `targetReadingDays` 平滑重排
 * 满足三大铁律：
 *   1. 绝不拆散单章（最小单位为整章，有效天数自动钳制在 [1, totalChapters]）；
 *   2. 加速时（target < base）：平滑均衡每日章数负荷，同卷连续章节自动合并为如「创世记 1—2章」；
 *   3. 减速时（target > base）：绝不产生任何空白跳过日！多轨计划自动将原单日内的多条轨道拆分布置到连续多天（如 0.5x 麦琴第1天旧约两轨、第2天新约两轨）；单轨计划按更低日均章数顺滑重排整章。
 */
export function scaleReadingDaysToTarget(rawBaseReadingDays, requestedTargetDays, weightMap = null) {
  const baseDays = ensureTrackIdsOnReadingDays(rawBaseReadingDays);
  const totalChapters = countReadingDaysTotalChapters(baseDays);
  if (totalChapters === 0) return [];

  const targetDays = Math.max(1, Math.min(totalChapters, Math.round(requestedTargetDays)));
  if (targetDays === baseDays.length) {
    return baseDays.map((d) => mergeSameBookRangesInDay(d));
  }

  // 提取所有轨道 ID 集合
  const trackIdSet = new Set();
  for (const day of baseDays) {
    for (const r of day) trackIdSet.add(r.trackId ?? 0);
  }
  const trackIds = [...trackIdSet].sort((a, b) => a - b);

  // ---- 情况一：单轨计划（如一年通读、每日一章、90天冲刺、顺序/时间线/浸泡单线） ----
  if (trackIds.length <= 1) {
    const flatChapters = [];
    for (const day of baseDays) {
      for (const r of day) {
        for (let c = r.start; c <= r.end; c++) {
          flatChapters.push({ bookId: r.bookId, chapter: c });
        }
      }
    }
    const res = distributeChaptersEvenly(flatChapters, targetDays, weightMap);
    return res.map((day) => day.map((r) => ({ ...r, trackId: 0 })));
  }

  // ---- 情况二：多轨计划（如麦琴 4 轨、新旧约双轨、霍纳 10 轨、主线+伴读多轨） ----
  // 将原每日内的多条轨道段落按序展开为原子轨道单元流（例如麦琴 365天×4轨 = 1460 个轨道单元）：
  // 统一覆盖所有加速与减速倍率，兼具四大优势：
  //   - 2x (183天)：1460 / 183 ≈ 8 单元/天 -> 精确合并原计划 2 天的量，创1 + 创2 自动合并为「创世记 1—2章」；
  //   - 1.5x (243天)：1460 / 243 ≈ 6 单元/天 -> 每日稳定在 6 轨单元，彻底消除 4章/8章忽多忽少的抖动；
  //   - 1.25x (292天)：1460 / 292 = 5 单元/天 -> 每日稳定 5 轨单元；
  //   - 0.75x (487天) / 0.5x (730天)：每日稳定拆为 3 轨 / 2 轨（第1天旧约两轨、第2天新约两轨），100% 零空白跳过日！
  const segUnits = [];
  for (const day of baseDays) {
    for (const r of day) {
      segUnits.push({ ...r });
    }
  }

  // 按 trackId 稳定排序后再归并同一天内同轨同卷连续章，保持每日轨道展示次序一致（轨1 -> 轨2 -> ...）
  const sortByTrackAndMerge = (slice) => {
    const indexed = slice.map((item, idx) => ({ item, idx }));
    indexed.sort((a, b) => {
      const ta = a.item.trackId ?? 0;
      const tb = b.item.trackId ?? 0;
      return ta !== tb ? ta - tb : a.idx - b.idx;
    });
    return mergeSameBookRangesInDay(indexed.map((x) => x.item));
  };

  if (targetDays <= segUnits.length) {
    const out = [];
    const U = segUnits.length;
    let curIdx = 0;
    for (let d = 0; d < targetDays; d++) {
      const remainDays = targetDays - 1 - d;
      const idealNext = Math.round(((d + 1) * U) / targetDays);
      const nextIdx = d === targetDays - 1 ? U : Math.max(curIdx + 1, Math.min(U - remainDays, idealNext));
      out.push(sortByTrackAndMerge(segUnits.slice(curIdx, nextIdx)));
      curIdx = nextIdx;
    }
    return out;
  }

  // 若目标天数甚至超过了轨道段单元数（直至每读经日 1 整章上限），进一步拆解到单章原子后均衡分配，依然 100% 零空白日
  const atomicChapters = [];
  for (const u of segUnits) {
    for (let c = u.start; c <= u.end; c++) {
      const atom = { bookId: u.bookId, start: c, end: c, trackId: u.trackId ?? 0 };
      if (u.start === u.end && Number.isInteger(u.vStart) && Number.isInteger(u.vEnd)) {
        atom.vStart = u.vStart;
        atom.vEnd = u.vEnd;
      }
      atomicChapters.push(atom);
    }
  }
  const out = [];
  const A = atomicChapters.length;
  let curIdx = 0;
  for (let d = 0; d < targetDays; d++) {
    const remainDays = targetDays - 1 - d;
    const idealNext = Math.round(((d + 1) * A) / targetDays);
    const nextIdx = d === targetDays - 1 ? A : Math.max(curIdx + 1, Math.min(A - remainDays, idealNext));
    out.push(sortByTrackAndMerge(atomicChapters.slice(curIdx, nextIdx)));
    curIdx = nextIdx;
  }
  return out;
}

/**
 * 固定天数、按倍率缩放章节数的排期算法（v7.2.1）：
 * - 严格保持目标天数 targetReadingDays 不变；
 * - 倍率 = 1x 且天数未变时，原样保留基准日程；
 * - 倍率 > 1x 时：每日章节数按倍率增加，读完本轮队列后无缝从 cycleSourceDays（计划起点）循环进入下一轮；
 * - 倍率 < 1x 时：总天数保持不变，按顺序取对应比例章节均匀分配到原有天数中；若目标章数 < 天数（如「每日一章」0.5x），首尾对齐均匀分布并保留自由默想/复习日。
 */
export function scaleReadingDaysBySpeed(
  rawBaseReadingDays,
  requestedSpeed = 1,
  requestedTargetDays = null,
  weightMap = null,
  cycleSourceDays = null,
  opts = {}
) {
  const baseDays = ensureTrackIdsOnReadingDays(rawBaseReadingDays);
  const nonEmptyBase = baseDays.filter((d) => Array.isArray(d) && d.length > 0);
  const baseTotalChapters = countReadingDaysTotalChapters(nonEmptyBase);
  if (baseTotalChapters === 0) return [];

  const targetDays = Math.max(1, Math.round(requestedTargetDays || baseDays.length));
  const speed = Math.max(0.1, Math.min(20, Number(requestedSpeed) || 1));
  const targetChapters =
    Number(opts.targetTotalChapters) > 0
      ? Math.max(1, Math.round(Number(opts.targetTotalChapters)))
      : Math.max(1, Math.round(baseTotalChapters * speed));

  // 1x 原速且天数与章数均无变化：100% 保留原始排期
  if (Math.abs(speed - 1) < 1e-6 && targetDays === baseDays.length && targetChapters === baseTotalChapters) {
    return baseDays.map((d) => mergeSameBookRangesInDay(d));
  }

  const cycleDays = ensureTrackIdsOnReadingDays(
    Array.isArray(cycleSourceDays) && cycleSourceDays.length ? cycleSourceDays : nonEmptyBase
  ).filter((d) => Array.isArray(d) && d.length > 0);

  const continuationDays =
    Array.isArray(opts.continuationDays) && opts.continuationDays.length
      ? ensureTrackIdsOnReadingDays(opts.continuationDays).filter((d) => Array.isArray(d) && d.length > 0)
      : [];

  // 检测是否包含多轨或带分节切片
  const trackIdSet = new Set();
  let hasVerseSlice = false;
  for (const day of [...nonEmptyBase, ...cycleDays]) {
    for (const r of day) {
      trackIdSet.add(r.trackId ?? 0);
      if (Number.isInteger(r.vStart) && Number.isInteger(r.vEnd)) hasVerseSlice = true;
    }
  }
  const isMultiTrack = trackIdSet.size > 1;

  // 将阅读日数组按序展开为原子章数组（保留 trackId 与可选 vStart/vEnd）
  const flattenDaysToAtoms = (daysArr) => {
    const atoms = [];
    for (const day of daysArr) {
      for (const r of day) {
        for (let c = r.start; c <= r.end; c++) {
          const item = { bookId: r.bookId, chapter: c, trackId: r.trackId ?? 0 };
          if (r.start === r.end && Number.isInteger(r.vStart) && Number.isInteger(r.vEnd)) {
            item.vStart = r.vStart;
            item.vEnd = r.vEnd;
          }
          atoms.push(item);
        }
      }
    }
    return atoms;
  };

  const firstPassAtoms = [...flattenDaysToAtoms(nonEmptyBase), ...flattenDaysToAtoms(continuationDays)];
  const cycleAtoms = flattenDaysToAtoms(cycleDays);
  const loopPool = cycleAtoms.length ? cycleAtoms : firstPassAtoms;
  if (!loopPool.length) return [];

  // 构建严格长度为 targetChapters 的连续章节流（不足则从计划起点循环无缝续接）
  const expanded = [];
  if (targetChapters <= firstPassAtoms.length) {
    for (let i = 0; i < targetChapters; i++) expanded.push({ ...firstPassAtoms[i] });
  } else {
    for (let i = 0; i < firstPassAtoms.length; i++) expanded.push({ ...firstPassAtoms[i] });
    let cursor = 0;
    while (expanded.length < targetChapters) {
      expanded.push({ ...loopPool[cursor % loopPool.length] });
      cursor++;
    }
  }

  // 当目标章数小于锁定天数（如「每日一章」设为 0.5x / 0.75x）：首尾对齐均匀分布到 targetDays 个槽位，严格锁定总天数与结束日期
  if (expanded.length < targetDays) {
    const slots = Array.from({ length: targetDays }, () => []);
    const L = expanded.length;
    if (L === 1) {
      const a = expanded[0];
      const item = { bookId: a.bookId, start: a.chapter, end: a.chapter, trackId: a.trackId ?? 0 };
      if (Number.isInteger(a.vStart) && Number.isInteger(a.vEnd)) {
        item.vStart = a.vStart;
        item.vEnd = a.vEnd;
      }
      slots[0].push(item);
    } else {
      for (let i = 0; i < L; i++) {
        const dayIdx = Math.round((i * (targetDays - 1)) / (L - 1));
        const a = expanded[i];
        const item = { bookId: a.bookId, start: a.chapter, end: a.chapter, trackId: a.trackId ?? 0 };
        if (Number.isInteger(a.vStart) && Number.isInteger(a.vEnd)) {
          item.vStart = a.vStart;
          item.vEnd = a.vEnd;
        }
        slots[dayIdx].push(item);
      }
    }
    return slots.map((d) => mergeSameBookRangesInDay(d));
  }

  // 单轨且无分节切片：使用带字数权重均衡与整卷边界吸附的 distributeChaptersEvenly
  if (!isMultiTrack && !hasVerseSlice) {
    const res = distributeChaptersEvenly(expanded, targetDays, weightMap);
    return res.map((day) => day.map((r) => ({ ...r, trackId: 0 })));
  }

  // 多轨（如麦琴 4 轨、罗伯茨 3 轨、以琳、诗箴双轨）或含分节切片：
  // 保持每日多轨并行次序，均匀切分到 targetDays 天，并按 trackId 稳定排序后归并同卷连续章节
  const sortByTrackAndMerge = (slice) => {
    const indexed = slice.map((a, idx) => {
      const item = { bookId: a.bookId, start: a.chapter, end: a.chapter, trackId: a.trackId ?? 0 };
      if (Number.isInteger(a.vStart) && Number.isInteger(a.vEnd)) {
        item.vStart = a.vStart;
        item.vEnd = a.vEnd;
      }
      return { item, idx };
    });
    indexed.sort((a, b) => {
      const ta = a.item.trackId ?? 0;
      const tb = b.item.trackId ?? 0;
      return ta !== tb ? ta - tb : a.idx - b.idx;
    });
    return mergeSameBookRangesInDay(indexed.map((x) => x.item));
  };

  const out = [];
  const total = expanded.length;
  let curIdx = 0;
  for (let d = 0; d < targetDays; d++) {
    const remainDays = targetDays - 1 - d;
    const idealNext = Math.round(((d + 1) * total) / targetDays);
    const nextIdx = d === targetDays - 1 ? total : Math.max(curIdx + 1, Math.min(total - remainDays, idealNext));
    out.push(sortByTrackAndMerge(expanded.slice(curIdx, nextIdx)));
    curIdx = nextIdx;
  }
  return out;
}

/**
 * 分离进行中计划的「已锁定历史打卡记录（lockedHistory）」与「剩余待读基准队列（remainingUnits）」
 * - 已经勾选完成的日期与段落 100% 原样锁定，绝不改动、绝不重置；
 * - 未完成的段落严格按原顺序提取到待读队列，绝不混入任何已读章节；
 * - 支持无限次反复提速或降速，绝不漂移或错乱。
 */
export function splitPlanHistoryAndRemaining(plan) {
  const completed = plan.completedTasks || {};
  const lockedHistory = []; // [{ date, ranges, doneDates, hasRealDone, remark }]
  const remainingDaysQueue = []; // Array<Array<range>>
  let remainingRestDaysCount = 0;
  const chapterRemarkMap = new Map();

  // 先确保 schedule 带有稳定 trackId
  const taggedDays = ensureTrackIdsOnReadingDays((plan.schedule || []).map((d) => d.ranges));
  // 定位首个未读日索引，用于识别夹杂在剩余日程中的默想/复习日（ranges 为空）
  const firstPendingDayIdx = (plan.schedule || []).findIndex((dayItem, dIdx) =>
    (taggedDays[dIdx] || dayItem.ranges || []).some((_, rIdx) => !completed[`${dayItem.dayNumber}:${rIdx}`])
  );

  (plan.schedule || []).forEach((dayItem, dIdx) => {
    const taggedRanges = taggedDays[dIdx] || dayItem.ranges || [];
    const dayRemark = typeof dayItem.remark === 'string' && dayItem.remark.trim() ? dayItem.remark.trim() : '';
    if (dayRemark) {
      for (const r of taggedRanges) {
        for (let ch = r.start; ch <= r.end; ch++) {
          const chKey = `${r.bookId}:${ch}`;
          if (!chapterRemarkMap.has(chKey)) chapterRemarkMap.set(chKey, dayRemark);
        }
      }
    }
    const lockedRanges = [];
    const lockedFlags = [];
    const pendingRanges = [];

    taggedRanges.forEach((r, rIdx) => {
      const key = `${dayItem.dayNumber}:${rIdx}`;
      const val = completed[key];
      const isResolved = Boolean(val); // 包含真实已完成日期与 'skipped'（跳天归档）
      if (isResolved) {
        lockedRanges.push({ ...r });
        lockedFlags.push(typeof val === 'string' ? val : dayItem.date);
      } else {
        pendingRanges.push({ ...r });
      }
    });

    if (lockedRanges.length > 0) {
      lockedHistory.push({
        date: dayItem.date,
        ranges: lockedRanges,
        doneDates: lockedFlags,
        hasRealDone: lockedFlags.some((f) => f !== 'skipped'),
        remark: dayRemark
      });
    }
    if (pendingRanges.length > 0) {
      remainingDaysQueue.push(pendingRanges);
    } else if (taggedRanges.length === 0 && firstPendingDayIdx >= 0 && dIdx >= firstPendingDayIdx) {
      remainingRestDaysCount++;
    }
  });

  let lockedChapters = 0;
  let skippedChapters = 0;
  for (const item of lockedHistory) {
    item.ranges.forEach((r, idx) => {
      const cnt = r.end - r.start + 1;
      if (item.doneDates[idx] === 'skipped') skippedChapters += cnt;
      else lockedChapters += cnt;
    });
  }
  const remainingChapters = countReadingDaysTotalChapters(remainingDaysQueue);

  return {
    lockedHistory,
    remainingDaysQueue,
    chapterRemarkMap,
    lockedDaysCount: lockedHistory.filter((x) => x.hasRealDone).length,
    archivedHistoryDaysCount: lockedHistory.length,
    lockedChapters,
    skippedChapters,
    remainingCurrentDaysCount: remainingDaysQueue.length,
    remainingTotalDaysCount: remainingDaysQueue.length + remainingRestDaysCount,
    remainingChapters
  };
}

/* ============================================================================
 * 二、自定义读经计划 7 大灵活读经方法元数据与排期生成器
 * ============================================================================ */

export const CUSTOM_METHODS_META = [
  {
    id: 'sequential',
    badge: '方法 ①',
    title: '顺序通读法',
    desc: '按正典顺序逐卷推进，支持单卷/分类设 1～10 遍，整卷边界自然收尾'
  },
  {
    id: 'dualTrack',
    badge: '方法 ②',
    title: '新旧约双轨并行法',
    desc: '每日旧约 + 新约双线同行，支持自定义多遍（如旧约1遍+新约2遍+诗篇2遍）'
  },
  {
    id: 'genreRotation',
    badge: '方法 ③',
    title: '星期体裁轮读法',
    desc: '周一书信、周二五经、周三历史、周四诗篇、周五智慧、周六先知、周日福音'
  },
  {
    id: 'hornerMultiTrack',
    badge: '方法 ④',
    title: '多轨循环轮转法（含霍纳十轨）',
    desc: '内置经典「霍纳十轨」及精简三/四轨，也可自定义 2～10 轨各自循环推进'
  },
  {
    id: 'anchorDevotional',
    badge: '方法 ⑤',
    title: '主线 + 每日灵修伴读法',
    desc: '任选主线读经进度，一键叠加「+ 每日诗篇」与「+ 每日箴言（公历日对应/循环）」'
  },
  {
    id: 'immersion',
    badge: '方法 ⑥',
    title: '单卷浸泡精读法',
    desc: '挑选重点书卷连续反复浸泡 N 遍或 D 天（读透一卷再进下一卷，支持短卷整卷日读）'
  },
  {
    id: 'timelineTheme',
    badge: '方法 ⑦',
    title: '历史时间线 / 作者主题串联法',
    desc: '按救赎历史事件穿插全书，或按路加/约翰/保罗监牢书信等主题打包并自由调序'
  }
];

/** 星期体裁轮读法可选体裁池 */
export const GENRE_POOL = [
  {
    id: 'epistles',
    label: '书信（保罗+普通书信 21卷）',
    bookIds: BOOKS.filter((b) => b.category === '保罗书信' || b.category === '普通书信').map((b) => b.id)
  },
  {
    id: 'pentateuch',
    label: '摩西五经（创～申 5卷）',
    bookIds: BOOKS.filter((b) => b.category === '摩西五经').map((b) => b.id)
  },
  {
    id: 'history',
    label: '旧约历史书（书～斯 12卷）',
    bookIds: BOOKS.filter((b) => b.category === '历史书').map((b) => b.id)
  },
  {
    id: 'psalms',
    label: '诗篇（150篇）',
    bookIds: ['PSA']
  },
  {
    id: 'wisdomRest',
    label: '诗歌智慧书（伯/箴/传/歌 4卷）',
    bookIds: ['JOB', 'PRO', 'ECC', 'SNG']
  },
  {
    id: 'wisdomAll',
    label: '诗歌智慧全集（伯～歌 5卷）',
    bookIds: BOOKS.filter((b) => b.category === '诗歌智慧书').map((b) => b.id)
  },
  {
    id: 'prophets',
    label: '大小先知书（赛～玛 17卷）',
    bookIds: BOOKS.filter((b) => b.category === '大先知书' || b.category === '小先知书').map((b) => b.id)
  },
  {
    id: 'gospels',
    label: '四福音书（太/可/路/约 4卷）',
    bookIds: ['MAT', 'MRK', 'LUK', 'JHN']
  },
  {
    id: 'gospelsActsRev',
    label: '福音·行传·启示（6卷全覆盖）',
    bookIds: ['MAT', 'MRK', 'LUK', 'JHN', 'ACT', 'REV']
  },
  {
    id: 'actsRev',
    label: '使徒行传 + 启示录（2卷）',
    bookIds: ['ACT', 'REV']
  }
];

export const GENRE_POOL_MAP = Object.fromEntries(GENRE_POOL.map((g) => [g.id, g]));

/** 星期体裁轮读法默认映射（周一至周日 1..7） */
export const DEFAULT_WEEKDAY_GENRES = {
  1: 'epistles',    // 周一：书信
  2: 'pentateuch',  // 周二：摩西五经
  3: 'history',     // 周三：历史书
  4: 'psalms',      // 周四：诗篇
  5: 'wisdomRest',  // 周五：诗歌智慧书
  6: 'prophets',    // 周六：先知书
  7: 'gospels'      // 周日：四福音
};

/** 霍纳教授经典十轨读经法预设（Grant Horner's 10 Lists，全书 66 卷完整覆盖） */
export const HORNER_PRESET_TEMPLATES = {
  horner10: {
    label: '霍纳十轨经典法（10轨 · 每日10章）',
    tracks: [
      { name: '轨1 · 四福音', bookIds: ['MAT', 'MRK', 'LUK', 'JHN'], chaptersPerDay: 1 },
      { name: '轨2 · 摩西五经', bookIds: ['GEN', 'EXO', 'LEV', 'NUM', 'DEU'], chaptersPerDay: 1 },
      { name: '轨3 · 保罗书信一', bookIds: ['ROM', '1CO', '2CO', 'GAL', 'EPH', 'PHP', 'COL', 'HEB'], chaptersPerDay: 1 },
      { name: '轨4 · 书信二与启示', bookIds: ['1TH', '2TH', '1TI', '2TI', 'TIT', 'PHM', 'JAS', '1PE', '2PE', '1JN', '2JN', '3JN', 'JUD', 'REV'], chaptersPerDay: 1 },
      { name: '轨5 · 智慧书', bookIds: ['JOB', 'ECC', 'SNG'], chaptersPerDay: 1 },
      { name: '轨6 · 诗篇', bookIds: ['PSA'], chaptersPerDay: 1 },
      { name: '轨7 · 箴言', bookIds: ['PRO'], chaptersPerDay: 1 },
      { name: '轨8 · 旧约历史书', bookIds: ['JOS', 'JDG', 'RUT', '1SA', '2SA', '1KI', '2KI', '1CH', '2CH', 'EZR', 'NEH', 'EST'], chaptersPerDay: 1 },
      { name: '轨9 · 大小先知书', bookIds: BOOKS.slice(22, 39).map((b) => b.id), chaptersPerDay: 1 },
      { name: '轨10 · 使徒行传', bookIds: ['ACT'], chaptersPerDay: 1 }
    ]
  },
  compact4: {
    label: '精简四轨循环法（4轨 · 每日4章）',
    tracks: [
      { name: '轨1 · 律法与历史', bookIds: BOOKS.slice(0, 17).map((b) => b.id), chaptersPerDay: 1 },
      { name: '轨2 · 诗歌与智慧', bookIds: BOOKS.slice(17, 22).map((b) => b.id), chaptersPerDay: 1 },
      { name: '轨3 · 众先知书', bookIds: BOOKS.slice(22, 39).map((b) => b.id), chaptersPerDay: 1 },
      { name: '轨4 · 新约全书', bookIds: BOOKS.slice(39).map((b) => b.id), chaptersPerDay: 1 }
    ]
  },
  compact3: {
    label: '轻量三轨循环法（3轨 · 每日3章）',
    tracks: [
      { name: '轨1 · 旧约主线', bookIds: BOOKS.slice(0, 39).filter((b) => b.id !== 'PSA' && b.id !== 'PRO').map((b) => b.id), chaptersPerDay: 1 },
      { name: '轨2 · 诗篇与箴言', bookIds: ['PSA', 'PRO'], chaptersPerDay: 1 },
      { name: '轨3 · 新约全书', bookIds: BOOKS.slice(39).map((b) => b.id), chaptersPerDay: 1 }
    ]
  }
};

/** 轨道快捷选卷范围池（供自定义新建/修改轨道使用） */
export const TRACK_SCOPE_OPTIONS = [
  { id: 'gospels', label: '四福音书 (89章)', bookIds: ['MAT', 'MRK', 'LUK', 'JHN'] },
  { id: 'pentateuch', label: '摩西五经 (187章)', bookIds: BOOKS.slice(0, 5).map((b) => b.id) },
  { id: 'history', label: '旧约历史书 (249章)', bookIds: BOOKS.slice(5, 17).map((b) => b.id) },
  { id: 'psalms', label: '诗篇 (150篇)', bookIds: ['PSA'] },
  { id: 'proverbs', label: '箴言 (31章)', bookIds: ['PRO'] },
  { id: 'wisdomRest', label: '约伯/传道/雅歌 (62章)', bookIds: ['JOB', 'ECC', 'SNG'] },
  { id: 'prophets', label: '大小先知书 (250章)', bookIds: BOOKS.slice(22, 39).map((b) => b.id) },
  { id: 'acts', label: '使徒行传 (28章)', bookIds: ['ACT'] },
  { id: 'paul', label: '保罗书信 (87章)', bookIds: BOOKS.filter((b) => b.category === '保罗书信').map((b) => b.id) },
  { id: 'generalRev', label: '普通书信+启示录 (56章)', bookIds: [...BOOKS.filter((b) => b.category === '普通书信').map((b) => b.id), 'REV'] },
  { id: 'ntAll', label: '新约全书 (260章)', bookIds: BOOKS.slice(39).map((b) => b.id) },
  { id: 'otAll', label: '旧约全书 (929章)', bookIds: BOOKS.slice(0, 39).map((b) => b.id) }
];

/** 救赎历史精细穿插时间线（将诗篇、智慧书、先知书与使徒书信穿插进对应历史背景中，共 1,189 章） */
export const CHRONOLOGICAL_INTERLEAVED_SPECS = [
  ['GEN', 1, 11], ['JOB', 1, 42], ['GEN', 12, 50],
  ['EXO', 1, 40], ['PSA', 90, 90], ['LEV', 1, 27], ['NUM', 1, 36], ['DEU', 1, 34],
  ['JOS', 1, 24], ['JDG', 1, 21], ['RUT', 1, 4],
  ['1SA', 1, 31], ['2SA', 1, 24], ['1CH', 1, 29], ['PSA', 1, 89], ['PSA', 91, 118],
  ['1KI', 1, 11], ['2CH', 1, 9], ['PRO', 1, 31], ['ECC', 1, 12], ['SNG', 1, 8], ['PSA', 119, 150],
  ['1KI', 12, 22], ['2KI', 1, 17], ['2CH', 10, 28],
  ['OBA', 1, 1], ['JOL', 1, 3], ['JON', 1, 4], ['AMO', 1, 9], ['HOS', 1, 14], ['ISA', 1, 66], ['MIC', 1, 7],
  ['2KI', 18, 25], ['2CH', 29, 36], ['NAM', 1, 3], ['ZEP', 1, 3], ['HAB', 1, 3], ['JER', 1, 52], ['LAM', 1, 5],
  ['EZK', 1, 48], ['DAN', 1, 12],
  ['EZR', 1, 6], ['HAG', 1, 2], ['ZEC', 1, 14], ['EST', 1, 10], ['EZR', 7, 10], ['NEH', 1, 13], ['MAL', 1, 4],
  ['LUK', 1, 2], ['MAT', 1, 28], ['MRK', 1, 16], ['LUK', 3, 24], ['JHN', 1, 21],
  ['ACT', 1, 14], ['JAS', 1, 5], ['GAL', 1, 6], ['ACT', 15, 18], ['1TH', 1, 5], ['2TH', 1, 3],
  ['ACT', 19, 20], ['1CO', 1, 16], ['2CO', 1, 13], ['ROM', 1, 16], ['ACT', 21, 28],
  ['EPH', 1, 6], ['PHP', 1, 4], ['COL', 1, 4], ['PHM', 1, 1],
  ['1TI', 1, 6], ['TIT', 1, 3], ['1PE', 1, 5], ['2TI', 1, 4], ['2PE', 1, 3], ['HEB', 1, 13], ['JUD', 1, 1],
  ['1JN', 1, 5], ['2JN', 1, 1], ['3JN', 1, 1], ['REV', 1, 22]
];

/** 作者 / 主题打包连读预设包 */
export const AUTHOR_THEME_BUNDLES = [
  { id: 'luke_duology', label: '路加著作上下集', sub: '路加福音 + 使徒行传 (52章)', bookIds: ['LUK', 'ACT'] },
  { id: 'john_corpus', label: '约翰著作合集', sub: '约 + 约一二三 + 启 (50章)', bookIds: ['JHN', '1JN', '2JN', '3JN', 'REV'] },
  { id: 'paul_prison', label: '保罗监牢书信', sub: '弗 + 腓 + 西 + 门 (15章)', bookIds: ['EPH', 'PHP', 'COL', 'PHM'] },
  { id: 'paul_pastoral', label: '保罗教牧书信', sub: '提前 + 提后 + 多 (13章)', bookIds: ['1TI', '2TI', 'TIT'] },
  { id: 'paul_early', label: '保罗早期与核心教义', sub: '加 + 帖前后 + 林前后 + 罗 (65章)', bookIds: ['GAL', '1TH', '2TH', '1CO', '2CO', 'ROM'] },
  { id: 'pentateuch', label: '摩西五经', sub: '创 + 出 + 利 + 民 + 申 (187章)', bookIds: ['GEN', 'EXO', 'LEV', 'NUM', 'DEU'] },
  { id: 'major_prophets', label: '大先知书', sub: '赛 + 耶 + 哀 + 结 + 但 (183章)', bookIds: ['ISA', 'JER', 'LAM', 'EZK', 'DAN'] },
  { id: 'minor_prophets', label: '十二小先知书', sub: '何～玛 (67章)', bookIds: BOOKS.slice(27, 39).map((b) => b.id) }
];

/**
 * 构建「星期体裁轮读法」完整日程（直接绑定日期以精准对应周一至周日各自体裁！）
 */
export function buildGenreRotationSchedule(cfg) {
  const startDate = cfg.startDate || todayKey();
  const weekdayGenres = { ...DEFAULT_WEEKDAY_GENRES, ...(cfg.weekdayGenres || {}) };
  const chaptersPerDay = Math.max(1, Math.min(20, Number(cfg.genreChaptersPerDay) || 2));
  const totalCalendarDays = Math.max(7, Math.min(3650, Number(cfg.genreTotalDays || cfg.targetDays) || 365));

  // 为所有被使用到的体裁建立独立有序整章池与游标（每条体裁线各自保持整卷连续不打断！）
  const activeGenreIds = Object.entries(weekdayGenres)
    .filter(([, gid]) => gid && gid !== 'rest' && GENRE_POOL_MAP[gid]?.bookIds.length)
    .map(([wd, gid]) => [Number(wd), gid]);

  if (!activeGenreIds.length) {
    throw new Error('请至少为一天设置有效的读经体裁。');
  }

  const pools = {};
  const cursors = {};
  let idxCounter = 0;
  const trackIdByGenre = {};
  for (const [, gid] of activeGenreIds) {
    if (!pools[gid]) {
      pools[gid] = expandSpecsToChapters(GENRE_POOL_MAP[gid].bookIds);
      cursors[gid] = 0;
      trackIdByGenre[gid] = idxCounter++;
    }
  }

  const schedule = [];
  let dayNum = 1;
  for (let offset = 0; offset < totalCalendarDays; offset++) {
    const curDate = addDays(startDate, offset);
    const wd = isoWeekday(curDate);
    const gid = weekdayGenres[wd] || 'rest';
    if (gid === 'rest' || !pools[gid] || !pools[gid].length) continue;

    const pool = pools[gid];
    const picked = [];
    for (let k = 0; k < chaptersPerDay; k++) {
      picked.push(pool[cursors[gid] % pool.length]);
      cursors[gid] += 1;
    }
    const ranges = compactOrderedChapters(picked).map((r) => ({ ...r, trackId: trackIdByGenre[gid] }));
    schedule.push({
      dayNumber: dayNum++,
      date: curDate,
      ranges
    });
  }

  const activeDesc = [1, 2, 3, 4, 5, 6, 7]
    .map((w) => `周${'一二三四五六日'[w - 1]}:${(GENRE_POOL_MAP[weekdayGenres[w]]?.label || '留白').split('（')[0]}`)
    .join(' · ');

  return {
    schedule,
    weekdays: [1, 2, 3, 4, 5, 6, 7].filter((w) => (weekdayGenres[w] || 'rest') !== 'rest'),
    scopeSummary: `星期体裁轮读（每日 ${chaptersPerDay} 章 · ${activeDesc}）`
  };
}

/**
 * 构建「多轨循环轮转法（霍纳十轨 / 自定义多轨）」的阅读日数组
 */
export function buildHornerMultiTrackDays(cfg) {
  const rawTracks = Array.isArray(cfg.multiTracks) && cfg.multiTracks.length
    ? cfg.multiTracks
    : HORNER_PRESET_TEMPLATES.horner10.tracks;

  const validTracks = rawTracks
    .map((t, idx) => {
      const bIds = (t.bookIds || []).filter((id) => BOOK_MAP[id]);
      return {
        trackId: idx,
        name: t.name || `轨道 ${idx + 1}`,
        chapters: expandSpecsToChapters(bIds),
        perDay: Math.max(1, Math.min(15, Number(t.chaptersPerDay) || 1))
      };
    })
    .filter((t) => t.chapters.length > 0);

  if (!validTracks.length) {
    throw new Error('请至少配置一条包含有效书卷的阅读轨道。');
  }

  const stopMode = cfg.hornerStopMode === 'rounds' ? 'rounds' : 'fixedDays';
  const readingDays = [];

  if (stopMode === 'fixedDays') {
    // 固定天数循环（如 365 天，短轨读完自动从头无缝循环）
    const totalDays = Math.max(1, Math.min(3650, Number(cfg.hornerDays || cfg.targetDays) || 365));
    const cursors = validTracks.map(() => 0);
    for (let d = 0; d < totalDays; d++) {
      const dayRanges = [];
      validTracks.forEach((tr, tIdx) => {
        const picked = [];
        for (let k = 0; k < tr.perDay; k++) {
          picked.push(tr.chapters[cursors[tIdx] % tr.chapters.length]);
          cursors[tIdx] += 1;
        }
        for (const r of compactOrderedChapters(picked)) {
          dayRanges.push({ ...r, trackId: tr.trackId });
        }
      });
      readingDays.push(dayRanges);
    }
    return {
      readingDays,
      scopeSummary: `${validTracks.length} 轨循环轮转 · 固定 ${totalDays} 个读经日（短轨自动无缝循环）`
    };
  }

  // 全部轨道各读满指定遍数后结束
  const targetRounds = Math.max(1, Math.min(10, Number(cfg.hornerRounds) || 1));
  const quotas = validTracks.map((tr) => tr.chapters.length * targetRounds);
  const cursors = validTracks.map(() => 0);
  let guard = 0;
  while (cursors.some((c, idx) => c < quotas[idx]) && guard < 10000) {
    guard++;
    const dayRanges = [];
    validTracks.forEach((tr, tIdx) => {
      const rem = quotas[tIdx] - cursors[tIdx];
      if (rem <= 0) return;
      const take = Math.min(tr.perDay, rem);
      const picked = [];
      for (let k = 0; k < take; k++) {
        picked.push(tr.chapters[cursors[tIdx] % tr.chapters.length]);
        cursors[tIdx] += 1;
      }
      for (const r of compactOrderedChapters(picked)) {
        dayRanges.push({ ...r, trackId: tr.trackId });
      }
    });
    if (dayRanges.length) readingDays.push(dayRanges);
  }

  return {
    readingDays,
    scopeSummary: `${validTracks.length} 轨并行 · 每条轨道各读满 ${targetRounds} 遍后收官`
  };
}

/**
 * 为「主线 + 每日灵修伴读法」在已映射到具体公历日期的 schedule 上精准叠加每日诗篇与每日箴言
 */
export function attachAnchorDevotionalsToSchedule(mainSchedule, cfg) {
  const withPsalms = cfg.addDailyPsalm !== false;
  const psalmPerDay = Math.max(1, Math.min(10, Number(cfg.dailyPsalmCount) || 1));
  const withProverbs = Boolean(cfg.addDailyProverbs);
  const proverbsMode = cfg.proverbsMode === 'sequential' ? 'sequential' : 'byDate'; // 'byDate' (1~31号对应1~31章) | 'sequential'

  let psalmCursor = 0;
  let provCursor = 0;

  const nextSchedule = mainSchedule.map((dayItem) => {
    const extra = [];
    if (withPsalms) {
      const picked = [];
      for (let k = 0; k < psalmPerDay; k++) {
        picked.push({ bookId: 'PSA', chapter: (psalmCursor % 150) + 1 });
        psalmCursor++;
      }
      for (const r of compactOrderedChapters(picked)) {
        extra.push({ ...r, trackId: 10 });
      }
    }
    if (withProverbs) {
      let provCh = 1;
      if (proverbsMode === 'byDate') {
        const dom = Number(String(dayItem.date).slice(8, 10)) || 1;
        provCh = Math.max(1, Math.min(31, dom));
      } else {
        provCh = (provCursor % 31) + 1;
        provCursor++;
      }
      extra.push({ bookId: 'PRO', start: provCh, end: provCh, trackId: 11 });
    }
    return {
      ...dayItem,
      ranges: mergeSameBookRangesInDay([...dayItem.ranges, ...extra])
    };
  });

  const tags = [];
  if (withPsalms) tags.push(`每日诗篇 ${psalmPerDay} 篇(循环)`);
  if (withProverbs) tags.push(`每日箴言(${proverbsMode === 'byDate' ? '按公历1–31号对应' : '顺序循环'})`);

  return {
    schedule: nextSchedule,
    addonSummary: tags.length ? ` + ${tags.join(' + ')}` : ''
  };
}

/**
 * 构建「单卷浸泡精读法」的阅读日数组：
 * 严格把第 1 卷连续读满设定遍数（或连续浸泡满设定天数）后，才进入下一卷！
 */
export function buildImmersionReadingDays(cfg) {
  const items = Array.isArray(cfg.immersionList) && cfg.immersionList.length
    ? cfg.immersionList
    : [
        { bookId: 'JHN', rounds: 3, days: 21 },
        { bookId: 'ROM', rounds: 4, days: 24 },
        { bookId: 'EPH', rounds: 5, days: 15 }
      ];

  const validItems = items.filter((it) => BOOK_MAP[it.bookId]);
  if (!validItems.length) {
    throw new Error('请至少添加一卷要浸泡精读的圣经书卷。');
  }

  const unitMode = cfg.immersionMode === 'byDays' ? 'byDays' : 'byRounds'; // 'byRounds' | 'byDays'
  const chaptersPerDay = Math.max(1, Math.min(30, Number(cfg.immersionDailyChapters) || 3));
  const wholeShortBookDaily = cfg.wholeShortBookDaily !== false; // <= 6 章短书信支持每日整卷通读 1 遍

  const readingDays = [];
  const descParts = [];

  for (const it of validItems) {
    const book = BOOK_MAP[it.bookId];
    const singleBookChapters = [];
    for (let c = 1; c <= book.chapters; c++) {
      singleBookChapters.push({ bookId: book.id, chapter: c });
    }

    if (unitMode === 'byRounds') {
      const rounds = Math.max(1, Math.min(30, Number(it.rounds) || 5));
      descParts.push(`${book.name}×${rounds}遍`);

      if (wholeShortBookDaily && book.chapters <= 6) {
        // 短书信整卷日读浸泡：连续 rounds 天每天通读整卷 1 遍！
        for (let r = 0; r < rounds; r++) {
          readingDays.push([{ bookId: book.id, start: 1, end: book.chapters, trackId: 0 }]);
        }
      } else {
        const stream = [];
        for (let r = 0; r < rounds; r++) stream.push(...singleBookChapters);
        const daysForBook = Math.max(1, Math.round(stream.length / chaptersPerDay));
        const split = distributeChaptersEvenly(stream, daysForBook, null, { snapBookEnds: true });
        for (const dayR of split) {
          readingDays.push(dayR.map((r) => ({ ...r, trackId: 0 })));
        }
      }
    } else {
      // 按连续浸泡天数：连续浸泡 days 天只读该卷书（读完末章自动从该卷第 1 章循环）
      const soakDays = Math.max(1, Math.min(365, Number(it.days) || 30));
      descParts.push(`${book.name}(连续${soakDays}天)`);

      if (wholeShortBookDaily && book.chapters <= 6) {
        for (let d = 0; d < soakDays; d++) {
          readingDays.push([{ bookId: book.id, start: 1, end: book.chapters, trackId: 0 }]);
        }
      } else {
        let cur = 0;
        for (let d = 0; d < soakDays; d++) {
          const picked = [];
          for (let k = 0; k < chaptersPerDay; k++) {
            picked.push(singleBookChapters[cur % singleBookChapters.length]);
            cur++;
          }
          readingDays.push(compactOrderedChapters(picked).map((r) => ({ ...r, trackId: 0 })));
        }
      }
    }
  }

  return {
    readingDays,
    scopeSummary: `单卷浸泡精读：${descParts.join(' → ')}`
  };
}

/**
 * 构建「历史时间线 / 作者主题串联法」的章节序列与摘要
 */
export function buildTimelineOrThemeChapters(cfg) {
  const subMode = cfg.timelineSubMode === 'theme' ? 'theme' : 'timeline';
  if (subMode === 'timeline') {
    return {
      chapters: expandSpecsToChapters(CHRONOLOGICAL_INTERLEAVED_SPECS),
      scopeSummary: '圣经救赎历史事件穿插时间线（全本 66 卷 · 1,189 章）'
    };
  }

  const orderedIds = Array.isArray(cfg.themeBookQueue) && cfg.themeBookQueue.length
    ? cfg.themeBookQueue.filter((id) => BOOK_MAP[id])
    : ['LUK', 'ACT', 'JHN', '1JN', '2JN', '3JN', 'REV'];

  if (!orderedIds.length) {
    throw new Error('请至少选择一个作者/主题预设包或添加一卷书卷。');
  }

  const names = orderedIds.slice(0, 6).map((id) => BOOK_MAP[id].abbr).join(' → ') + (orderedIds.length > 6 ? ` 等 ${orderedIds.length} 卷` : '');
  return {
    chapters: expandSpecsToChapters(orderedIds),
    scopeSummary: `作者/主题串联（共 ${orderedIds.length} 卷：${names}）`
  };
}
