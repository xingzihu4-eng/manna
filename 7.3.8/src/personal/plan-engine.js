/**
 * 读经计划排期引擎、计划库倍速与中途无损动态变速器、7大自定义读经方法调度器、年度折合遍数换算与分享码模块。
 */
import { BOOKS, BOOK_MAP, TOTAL_CHAPTERS, todayKey, addDays, diffDays, isoWeekday, formatRange } from './books-meta.js?v=738';
import { PLAN_CATALOG_MAP, distributeChaptersEvenly } from './plan-catalog.js?v=738';
import LZString from './vendor/lz-string.js?v=738';
import {
  SPEED_PRESETS,
  mergeSameBookRangesInDay,
  countReadingDaysTotalChapters,
  ensureTrackIdsOnReadingDays,
  scaleReadingDaysToTarget,
  scaleReadingDaysBySpeed,
  splitPlanHistoryAndRemaining,
  CUSTOM_METHODS_META,
  GENRE_POOL,
  DEFAULT_WEEKDAY_GENRES,
  HORNER_PRESET_TEMPLATES,
  TRACK_SCOPE_OPTIONS,
  AUTHOR_THEME_BUNDLES,
  buildGenreRotationSchedule,
  buildHornerMultiTrackDays,
  attachAnchorDevotionalsToSchedule,
  buildImmersionReadingDays,
  buildTimelineOrThemeChapters
} from './plan-methods.js?v=738';

export {
  SPEED_PRESETS,
  CUSTOM_METHODS_META,
  GENRE_POOL,
  DEFAULT_WEEKDAY_GENRES,
  HORNER_PRESET_TEMPLATES,
  TRACK_SCOPE_OPTIONS,
  AUTHOR_THEME_BUNDLES
};

export const BIBLE_TOTAL_CHAPTERS = TOTAL_CHAPTERS || 1189;

/** 允许展示每日纲要/备注的发现计划库模板白名单（含史考基及全部「纲要读经」专题计划） */
export const PRESET_PLANS_WITH_REMARKS = new Set([
  'shibaiji-redemption-363',
  'david-treasure-40',
  'kings-prophets-wisdom-120',
  'gospels-harmony-40',
  'paul-acts-chrono-38',
  'paul-13-chrono-27'
]);

/** 判断计划是否为外部导入计划 */
export function isExternalImportPlan(plan) {
  return Boolean(plan && (plan.source === 'external_import' || plan.isExternalImport === true));
}

/** 判断计划是否允许展示每日备注（外部导入计划 & 发现计划库中带有每日纲要的预设计划） */
export function canPlanShowRemarks(plan) {
  if (!plan) return false;
  if (isExternalImportPlan(plan)) return true;
  if (plan.type !== 'preset') return false;
  return PRESET_PLANS_WITH_REMARKS.has(plan.templateId) || Boolean(PLAN_CATALOG_MAP[plan.templateId]?.hasRemarks);
}

/** 根据精确逐日备注或章键备注映射，为日程数组附加 remark 字段（支持 1x 原速与任意倍速重排） */
function attachRemarksToSchedule(schedule, { exactRemarks = null, chapterRemarkMap = null } = {}) {
  if (!Array.isArray(schedule) || !schedule.length) return schedule;
  if (Array.isArray(exactRemarks) && exactRemarks.length === schedule.length) {
    return schedule.map((dayItem, idx) => {
      const rm = typeof exactRemarks[idx] === 'string' ? exactRemarks[idx].trim() : '';
      return rm ? { ...dayItem, remark: rm } : dayItem;
    });
  }
  if (chapterRemarkMap && chapterRemarkMap.size > 0) {
    return schedule.map((dayItem) => {
      const seen = new Set();
      const parts = [];
      for (const r of dayItem.ranges || []) {
        for (let ch = r.start; ch <= r.end; ch++) {
          const rm = chapterRemarkMap.get(`${r.bookId}:${ch}`);
          if (rm && !seen.has(rm)) {
            seen.add(rm);
            parts.push(rm);
          }
        }
      }
      return parts.length ? { ...dayItem, remark: parts.join('\n') } : dayItem;
    });
  }
  return schedule;
}

/** 自定义计划的 9 大常用分类批量配置定义 */
export const CUSTOM_SCOPE_GROUPS = [
  { id: 'ot', label: '旧约全书', sub: '39卷 · 929章', filter: (b) => b.testament === '旧约' },
  { id: 'nt', label: '新约全书', sub: '27卷 · 260章', filter: (b) => b.testament === '新约' },
  { id: 'pentateuch', label: '摩西五经', sub: '5卷 · 187章', filter: (b) => b.category === '摩西五经' },
  { id: 'history', label: '历史书', sub: '12卷 · 249章', filter: (b) => b.category === '历史书' },
  { id: 'wisdom', label: '诗歌智慧书', sub: '5卷 · 243章', filter: (b) => b.category === '诗歌智慧书' },
  { id: 'prophets', label: '大小先知书', sub: '17卷 · 250章', filter: (b) => b.category === '大先知书' || b.category === '小先知书' },
  { id: 'gospels', label: '四福音书', sub: '4卷 · 89章', filter: (b) => b.category === '四福音书' },
  { id: 'paul', label: '保罗书信', sub: '13卷 · 87章', filter: (b) => b.category === '保罗书信' },
  { id: 'general', label: '普通书信', sub: '8卷 · 34章', filter: (b) => b.category === '普通书信' }
];

function genId() {
  return 'pl_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
}

/** 将 index.json 转换为 Map<"BOOK:CH", charCount> 权重表 */
export function buildWeightMapFromIndex(indexJson) {
  if (!indexJson || !Array.isArray(indexJson.books)) return null;
  const map = new Map();
  for (const b of indexJson.books) {
    const arr = b.chapterCharCounts || b.chapterChars;
    if (Array.isArray(arr)) {
      arr.forEach((chars, idx) => {
        map.set(`${b.id}:${idx + 1}`, chars);
      });
    }
  }
  return map;
}

/** 格式化一年折合遍数（保留 1～2 位小数：1.00 -> "1.0"，1.22 -> "1.22"，0.80 -> "0.8"） */
export function formatAnnualTimes(val) {
  const safe = Number.isFinite(val) && val >= 0 ? val : 0;
  return (Math.round(safe * 100) / 100).toFixed(2).replace(/(\.\d)0$/, '$1');
}

/** 格式化倍速文案（如 1 -> "1x"，1.25 -> "1.25x"，2.00 -> "2x"） */
export function formatSpeedLabel(speed) {
  const n = Number(speed) || 1;
  return `${+(Math.round(n * 100) / 100)}x`;
}

/**
 * 统一计算计划核心指标与「一年折合读全本圣经遍数」
 * 公式：annualEquiv = (C / D) * (365 / 1189)
 */
export function computePlanMetrics({ totalChapters, calendarDays, readingDays }) {
  const C = Math.max(0, Number(totalChapters) || 0);
  const D = Math.max(1, Number(calendarDays) || 1);
  const R = Math.max(1, Number(readingDays) || D);

  const annualRaw = (C / D) * (365 / BIBLE_TOTAL_CHAPTERS);
  const annualText = formatAnnualTimes(annualRaw);
  const avgCalendar = C / D;
  const avgReading = C / R;
  const estMinutes = C === 0 ? 0 : Math.max(3, Math.round(avgReading * 3.2));

  return {
    totalChapters: C,
    calendarDays: D,
    readingDays: R,
    hasRestDays: D > R,
    avgPerCalendarDay: avgCalendar.toFixed(1),
    avgPerReadingDay: avgReading.toFixed(1),
    estMinutes,
    annualRaw,
    annualText,
    summaryLine: `共 ${C.toLocaleString()} 章 · 历时 ${D} 天 · 日均 ${avgCalendar.toFixed(1)} 章 · 按此节奏一年约读 ${annualText} 遍全本圣经`
  };
}

/** 统计日程表数组的总章数与起止日历指标 */
export function computeScheduleMetrics(schedule) {
  if (!Array.isArray(schedule) || !schedule.length) {
    return {
      ...computePlanMetrics({ totalChapters: 0, calendarDays: 1, readingDays: 1 }),
      startDate: todayKey(),
      endDate: todayKey()
    };
  }
  let totalChapters = 0;
  for (const day of schedule) {
    for (const r of day.ranges || []) {
      totalChapters += r.end - r.start + 1;
    }
  }
  const firstDate = schedule[0].date;
  const lastDate = schedule[schedule.length - 1].date;
  const calendarDays = Math.max(1, diffDays(firstDate, lastDate) + 1);
  return {
    ...computePlanMetrics({
      totalChapters,
      calendarDays,
      readingDays: schedule.length
    }),
    startDate: firstDate,
    endDate: lastDate
  };
}

/** 计算预设计划模板的卡片四维标签指标 */
export function getPresetTemplateMetrics(tpl, startDate = todayKey(), weekdaysOverride = null) {
  const weekdays = Array.isArray(weekdaysOverride) && weekdaysOverride.length ? weekdaysOverride : tpl.weekdays;
  const readingDays = tpl.totalDays;
  const totalChapters = tpl.totalChapters || 1189;

  const validSet = new Set(weekdays.map(Number));
  let curDate = startDate;
  let firstActiveDate = null;
  let count = 0;
  let guard = 0;
  while (count < readingDays && guard < 40000) {
    if (validSet.has(isoWeekday(curDate))) {
      if (!firstActiveDate) firstActiveDate = curDate;
      count++;
      if (count === readingDays) break;
    }
    curDate = addDays(curDate, 1);
    guard++;
  }
  const sDate = firstActiveDate || startDate;
  const eDate = curDate;
  const calendarDays = Math.max(1, diffDays(sDate, eDate) + 1);

  return {
    ...computePlanMetrics({ totalChapters, calendarDays, readingDays }),
    startDate: sDate,
    endDate: eDate
  };
}

/** 将「读经日任务数组」按照开始日期与每周读经日设定映射为带真实日历日期的完整日程表 */
export function mapReadingDaysToDates(readingDaysList, startDate, weekdays = [1, 2, 3, 4, 5, 6, 7]) {
  const validWeekdays = new Set(Array.isArray(weekdays) && weekdays.length ? weekdays.map(Number) : [1, 2, 3, 4, 5, 6, 7]);
  const schedule = [];
  let cursorDate = startDate;
  let guard = 0;

  for (let i = 0; i < readingDaysList.length; i++) {
    while (!validWeekdays.has(isoWeekday(cursorDate)) && guard < 50000) {
      cursorDate = addDays(cursorDate, 1);
      guard++;
    }
    schedule.push({
      dayNumber: i + 1,
      date: cursorDate,
      ranges: readingDaysList[i]
    });
    cursorDate = addDays(cursorDate, 1);
  }
  return schedule;
}

/** 计算从 startDate 起连续 calendarSpanDays 个自然日内包含多少个有效读经日 */
export function countActiveWeekdaysInSpan(startDate, calendarSpanDays, weekdays = [1, 2, 3, 4, 5, 6, 7]) {
  const span = Math.max(1, Math.round(calendarSpanDays));
  const valid = new Set(Array.isArray(weekdays) && weekdays.length ? weekdays.map(Number) : [1, 2, 3, 4, 5, 6, 7]);
  if (valid.size >= 7) return span;

  const fullWeeks = Math.floor(span / 7);
  const rem = span % 7;
  let active = fullWeeks * valid.size;
  const baseDate = addDays(startDate, fullWeeks * 7);
  for (let i = 0; i < rem; i++) {
    if (valid.has(isoWeekday(addDays(baseDate, i)))) active++;
  }
  return Math.max(1, active);
}

/**
 * 预览/构建预设计划在任意「倍速 / 期望总天数 / 期望完成日期」下的双向联动排期结果
 * @param {object} tpl 预设计划模板
 * @param {object} opts {
 *   startDate: string,
 *   weekdays: number[],
 *   driveBy: 'speed' | 'calendarDays' | 'endDate',
 *   speed?: number,
 *   calendarDays?: number,
 *   endDate?: string,
 *   baseReadingDaysCache?: Array // 可缓存 tpl.buildReadingDays(weightMap) 避免重复计算
 * }
 */
export function buildScaledPresetPreview(tpl, opts = {}, weightMap = null) {
  const startDate = opts.startDate || todayKey();
  const weekdays =
    Array.isArray(opts.weekdays) && opts.weekdays.length
      ? [...new Set(opts.weekdays.map(Number))].sort()
      : [...tpl.weekdays];
  const baseDays = opts.baseReadingDaysCache || ensureTrackIdsOnReadingDays(tpl.buildReadingDays(weightMap));
  const baseReadingCount = baseDays.length;
  const totalChapters = countReadingDaysTotalChapters(baseDays);

  let targetReadingDays = baseReadingCount;
  const driveBy = opts.driveBy || 'speed';

  let effectiveSpeed;
  let scaledReadingDays;
  if (driveBy === 'calendarDays' && opts.calendarDays) {
    const activeInSpan = countActiveWeekdaysInSpan(startDate, Number(opts.calendarDays), weekdays);
    targetReadingDays = Math.max(1, Math.min(totalChapters, activeInSpan));
    effectiveSpeed = +(baseReadingCount / targetReadingDays).toFixed(2);
    scaledReadingDays = scaleReadingDaysToTarget(baseDays, targetReadingDays, weightMap);
  } else if (driveBy === 'endDate' && opts.endDate) {
    const span = Math.max(1, diffDays(startDate, opts.endDate) + 1);
    const activeInSpan = countActiveWeekdaysInSpan(startDate, span, weekdays);
    targetReadingDays = Math.max(1, Math.min(totalChapters, activeInSpan));
    effectiveSpeed = +(baseReadingCount / targetReadingDays).toFixed(2);
    scaledReadingDays = scaleReadingDaysToTarget(baseDays, targetReadingDays, weightMap);
  } else {
    // v7.2.1：调整倍率时严格锁定总天数不变，按倍率增减每日阅读章节数与总覆盖章数（>1x 无缝循环）
    const rawSpeed = Math.max(0.1, Math.min(20, Number(opts.speed) || 1));
    targetReadingDays = baseReadingCount;
    effectiveSpeed = +rawSpeed.toFixed(2);
    scaledReadingDays = scaleReadingDaysBySpeed(baseDays, effectiveSpeed, targetReadingDays, weightMap, baseDays);
  }
  let schedule = mapReadingDaysToDates(scaledReadingDays, startDate, weekdays);
  if (tpl.hasRemarks && PRESET_PLANS_WITH_REMARKS.has(tpl.id)) {
    const isExactOrig =
      Math.abs(effectiveSpeed - 1) < 1e-6 &&
      targetReadingDays === baseReadingCount &&
      Array.isArray(tpl.dayRemarks);
    const exactRemarks = isExactOrig ? tpl.dayRemarks : null;
    const chapterRemarkMap = !exactRemarks && typeof tpl.buildChapterRemarkMap === 'function' ? tpl.buildChapterRemarkMap() : null;
    schedule = attachRemarksToSchedule(schedule, { exactRemarks, chapterRemarkMap });
  }
  const metrics = computeScheduleMetrics(schedule);

  return {
    schedule,
    effectiveSpeed,
    speedLabel: formatSpeedLabel(effectiveSpeed),
    baseReadingCount,
    targetReadingDays: schedule.length,
    calendarDays: metrics.calendarDays,
    startDate: metrics.startDate,
    endDate: metrics.endDate,
    metrics
  };
}

/** 从预设计划模板创建新的计划实例（支持倍速 / 弹性天数与周读天数） */
export function createPresetPlanInstance(
  templateId,
  startDate = todayKey(),
  weightMap = null,
  customTitle = '',
  weekdaysOverride = null,
  speedOpts = null
) {
  const tpl = PLAN_CATALOG_MAP[templateId];
  if (!tpl) throw new Error('未找到该读经计划模板。');
  const weekdays =
    Array.isArray(weekdaysOverride) && weekdaysOverride.length
      ? [...weekdaysOverride].map(Number).sort()
      : [...tpl.weekdays];

  const built = buildScaledPresetPreview(
    tpl,
    {
      startDate,
      weekdays,
      ...(speedOpts || { driveBy: 'speed', speed: 1 })
    },
    weightMap
  );

  const baseSingleDayChapters = (tpl.totalChapters || built.metrics.totalChapters) / Math.max(1, tpl.totalDays);

  return {
    id: genId(),
    type: 'preset',
    templateId: tpl.id,
    title: customTitle.trim() || (built.effectiveSpeed !== 1 ? `${tpl.title} (${built.speedLabel})` : tpl.title),
    startDate,
    weekdays,
    speed: built.effectiveSpeed,
    baseReadingDays: tpl.totalDays,
    baseSingleDayChapters,
    status: 'active',
    createdAt: new Date().toISOString(),
    config: {
      templateId: tpl.id,
      weekdays,
      speed: built.effectiveSpeed
    },
    schedule: built.schedule,
    completedTasks: {}
  };
}

/** 若计划先前被降速截断，计算在完整 1x 母本中紧接当前剩余队列末尾的后续章节，避免调回 1x/提速时重复前半程 */
function buildContinuationDaysAfterTruncated(remainingDaysQueue, cycleSourceDays) {
  if (!Array.isArray(remainingDaysQueue) || !remainingDaysQueue.length || !Array.isArray(cycleSourceDays) || !cycleSourceDays.length) {
    return [];
  }
  const lastDay = remainingDaysQueue[remainingDaysQueue.length - 1];
  const lastRange = Array.isArray(lastDay) && lastDay.length ? lastDay[lastDay.length - 1] : null;
  if (!lastRange) return [];

  const flatCycle = [];
  for (const day of cycleSourceDays) {
    for (const r of day || []) {
      for (let c = r.start; c <= r.end; c++) {
        flatCycle.push({ bookId: r.bookId, start: c, end: c, trackId: r.trackId ?? 0 });
      }
    }
  }
  let matchIdx = -1;
  for (let i = 0; i < flatCycle.length; i++) {
    if (flatCycle[i].bookId === lastRange.bookId && flatCycle[i].end === lastRange.end) {
      matchIdx = i;
      break;
    }
  }
  if (matchIdx < 0 || matchIdx >= flatCycle.length - 1) return [];
  return [flatCycle.slice(matchIdx + 1)];
}

/**
 * 实行中途随时修改倍率或剩余天数：预览并生成「调整前 vs 调整后」对比与无损新日程
 * - 严格锁定全部已打卡历史记录（lockedHistory），毫发无损、绝不重复；
 * - 调整倍率（speed）或期望每日章数（dailyChapters）时，剩余天数与结束日期保持不变，按倍率增减每日阅读章节数与总覆盖章数；
 * - 仅当主动修改剩余总天数（remainingDays）或目标结束日（endDate）时，才改变剩余天数；
 * - 支持反复无限次提速或降速，锚定计划固有 1x 基准单日章数绝不漂移。
 */
export function previewMidPlanSpeedChange(plan, opts = {}, today = todayKey(), weightMap = null) {
  const split = splitPlanHistoryAndRemaining(plan);
  if (split.remainingChapters === 0) {
    throw new Error('该计划所有章节均已读完，无需再调整速度。');
  }

  const totalPlanChapters = split.lockedChapters + (split.skippedChapters || 0) + split.remainingChapters;
  const beforeRemDaysCount = Math.max(1, split.remainingTotalDaysCount || split.remainingCurrentDaysCount);

  // 获取固有 1x 原速基准：每读经日应读多少章
  let baseSingleDayChapters = Number(plan.baseSingleDayChapters) || 0;
  if (baseSingleDayChapters <= 0) {
    if (plan.type === 'preset' && PLAN_CATALOG_MAP[plan.templateId]) {
      const tpl = PLAN_CATALOG_MAP[plan.templateId];
      baseSingleDayChapters = (tpl.totalChapters || totalPlanChapters) / Math.max(1, tpl.totalDays);
    } else {
      const origSpeed = Number(plan.speed) || 1;
      const curAvg = totalPlanChapters / Math.max(1, plan.schedule.length);
      baseSingleDayChapters = curAvg / origSpeed;
    }
  }

  // 提取完整一轮 1x 循环母本（用于 >1x 无缝循环及降速后恢复提速续接）
  let cycleSourceDays = null;
  if (Array.isArray(plan.baseCycleDays) && plan.baseCycleDays.length) {
    cycleSourceDays = plan.baseCycleDays;
  } else if (plan.type === 'preset' && PLAN_CATALOG_MAP[plan.templateId]) {
    cycleSourceDays = ensureTrackIdsOnReadingDays(PLAN_CATALOG_MAP[plan.templateId].buildReadingDays(weightMap));
  } else {
    cycleSourceDays = ensureTrackIdsOnReadingDays(
      (plan.schedule || []).map((d) => d.ranges).filter((arr) => Array.isArray(arr) && arr.length > 0)
    );
  }

  // 确定重排起始日期：
  // 1) 若用户显式指定了 startDate（如今天或未来日期），优先尊重用户指定；
  // 2) 否则默认从今天起排，让「今日计划」立刻反映新分配的章节；仅当今天原排期已 100% 全部读完时默认顺接至明天。
  let resumeStartDate = opts.startDate && /^\d{4}-\d{2}-\d{2}$/.test(opts.startDate)
    ? opts.startDate
    : today;

  if (!opts.startDate) {
    const origTodayItem = (plan.schedule || []).find((d) => d.date === today);
    const todayFullyDone =
      origTodayItem &&
      origTodayItem.ranges.length > 0 &&
      origTodayItem.ranges.every((_, idx) => {
        const v = plan.completedTasks?.[`${origTodayItem.dayNumber}:${idx}`];
        return Boolean(v) && v !== 'skipped';
      });
    if (todayFullyDone) {
      resumeStartDate = addDays(today, 1);
    }
  }

  const weekdays =
    Array.isArray(opts.weekdays) && opts.weekdays.length
      ? [...new Set(opts.weekdays.map(Number))].sort()
      : Array.isArray(plan.weekdays) && plan.weekdays.length
        ? [...plan.weekdays]
        : [1, 2, 3, 4, 5, 6, 7];

  // 计算调整前（Before）的剩余指标与全计划指标
  const currentSpeed = Number(plan.speed) > 0 ? +Number(plan.speed).toFixed(2) : 1;
  const beforeFullMetrics = computeScheduleMetrics(plan.schedule);
  const firstUnreadIdx = (plan.schedule || []).findIndex((dayItem) =>
    dayItem.ranges.some((_, rIdx) => !plan.completedTasks?.[`${dayItem.dayNumber}:${rIdx}`])
  );
  const unreadScheduleOriginal = firstUnreadIdx >= 0 ? (plan.schedule || []).slice(firstUnreadIdx) : [];
  const beforeRemEndDate = unreadScheduleOriginal[unreadScheduleOriginal.length - 1]?.date || beforeFullMetrics.endDate;
  const beforeRemStartDate = unreadScheduleOriginal[0]?.date || resumeStartDate;
  const beforeRemCalDays = Math.max(1, diffDays(beforeRemStartDate, beforeRemEndDate) + 1);
  const beforeRemMetrics = computePlanMetrics({
    totalChapters: split.remainingChapters,
    calendarDays: beforeRemCalDays,
    readingDays: beforeRemDaysCount
  });

  // 根据输入驱动方式（speed | dailyChapters | remainingDays | endDate）重排剩余日程
  let targetRemReadingDays = beforeRemDaysCount;
  const driveBy = opts.driveBy || 'speed';

  let nextSpeed;
  let scaledRemReadingDays;
  let expectedNewRemChapters = split.remainingChapters;
  let resolvedBase1xRem = 0;

  if (driveBy === 'remainingDays' && opts.remainingDays) {
    // 主动改剩余天数：剩余总章数守恒，改变剩余天数
    const activeInSpan = countActiveWeekdaysInSpan(resumeStartDate, Number(opts.remainingDays), weekdays);
    targetRemReadingDays = Math.max(1, Math.min(split.remainingChapters, activeInSpan));
    nextSpeed = +Math.max(0.1, Math.min(20, (split.remainingChapters / targetRemReadingDays) / Math.max(0.1, baseSingleDayChapters))).toFixed(2);
    scaledRemReadingDays = scaleReadingDaysToTarget(split.remainingDaysQueue, targetRemReadingDays, weightMap);
    expectedNewRemChapters = split.remainingChapters;
  } else if (driveBy === 'endDate' && opts.endDate) {
    // 主动改目标结束日：剩余总章数守恒，改变剩余天数
    const span = Math.max(1, diffDays(resumeStartDate, opts.endDate) + 1);
    const activeInSpan = countActiveWeekdaysInSpan(resumeStartDate, span, weekdays);
    targetRemReadingDays = Math.max(1, Math.min(split.remainingChapters, activeInSpan));
    nextSpeed = +Math.max(0.1, Math.min(20, (split.remainingChapters / targetRemReadingDays) / Math.max(0.1, baseSingleDayChapters))).toFixed(2);
    scaledRemReadingDays = scaleReadingDaysToTarget(split.remainingDaysQueue, targetRemReadingDays, weightMap);
    expectedNewRemChapters = split.remainingChapters;
  } else {
    // v7.2.1：调整倍率（speed）或期望每日章数（dailyChapters）时，剩余天数严格不变，改变每日章节数与总覆盖章数
    targetRemReadingDays = beforeRemDaysCount;
    const anchor = plan.speedAnchor;
    let base1xRemChapters;
    if (Math.abs(currentSpeed - 1) < 1e-6) {
      base1xRemChapters = split.remainingChapters;
    } else if (
      anchor &&
      anchor.remBaseChapters > 0 &&
      anchor.remDays === targetRemReadingDays &&
      anchor.lockedChapters === split.lockedChapters
    ) {
      base1xRemChapters = anchor.remBaseChapters;
    } else {
      base1xRemChapters = Math.max(1, Math.round(targetRemReadingDays * baseSingleDayChapters));
    }
    resolvedBase1xRem = base1xRemChapters;

    if (driveBy === 'dailyChapters' && Number(opts.dailyChapters) > 0) {
      const reqDaily = Math.max(0.1, Math.min(80, Number(opts.dailyChapters)));
      expectedNewRemChapters = Math.max(1, Math.round(reqDaily * targetRemReadingDays));
      nextSpeed = +Math.max(0.1, Math.min(20, reqDaily / Math.max(0.1, baseSingleDayChapters))).toFixed(2);
    } else {
      const reqSpeed = Math.max(0.1, Math.min(20, Number(opts.speed) || 1));
      nextSpeed = +reqSpeed.toFixed(2);
      expectedNewRemChapters = Math.max(1, Math.round(base1xRemChapters * nextSpeed));
    }

    const needContinuation = currentSpeed < 1 && expectedNewRemChapters > split.remainingChapters;
    const continuationDays = needContinuation
      ? buildContinuationDaysAfterTruncated(split.remainingDaysQueue, cycleSourceDays)
      : [];

    if (
      Math.abs(nextSpeed - currentSpeed) < 1e-6 &&
      expectedNewRemChapters === split.remainingChapters &&
      targetRemReadingDays === split.remainingCurrentDaysCount
    ) {
      scaledRemReadingDays = split.remainingDaysQueue.map((d) => mergeSameBookRangesInDay(d));
    } else {
      scaledRemReadingDays = scaleReadingDaysBySpeed(
        split.remainingDaysQueue,
        nextSpeed,
        targetRemReadingDays,
        weightMap,
        cycleSourceDays,
        {
          targetTotalChapters: expectedNewRemChapters,
          continuationDays
        }
      );
    }
  }
  let mappedRemSchedule = mapReadingDaysToDates(scaledRemReadingDays, resumeStartDate, weekdays);
  const allowRemarks = canPlanShowRemarks(plan);
  if (allowRemarks) {
    let remRemarkMap = split.chapterRemarkMap;
    if ((!remRemarkMap || remRemarkMap.size === 0) && plan.type === 'preset' && PLAN_CATALOG_MAP[plan.templateId]?.buildChapterRemarkMap) {
      remRemarkMap = PLAN_CATALOG_MAP[plan.templateId].buildChapterRemarkMap();
    }
    mappedRemSchedule = attachRemarksToSchedule(mappedRemSchedule, { chapterRemarkMap: remRemarkMap });
  }

  // 组装锁定历史 + 全新剩余日程（若历史中有与新起始日同一天的部分完成记录，确保日期不冲突且新日程能直接在今日展示）
  const nextSchedule = [];
  const nextCompletedTasks = {};
  const firstNewDate = mappedRemSchedule[0]?.date || resumeStartDate;

  split.lockedHistory.forEach((hItem, idx) => {
    const dayNumber = idx + 1;
    // 若历史条目落在新起始日或之后（例如今天只读完部分段落后立即重排今日），将已锁定历史段保留在昨日之前以避免覆盖今日新日程条目
    const safeHistDate = hItem.date >= firstNewDate ? addDays(firstNewDate, -(split.lockedHistory.length - idx)) : hItem.date;
    const row = {
      dayNumber,
      date: safeHistDate,
      ranges: hItem.ranges
    };
    if (allowRemarks && hItem.remark) row.remark = hItem.remark;
    nextSchedule.push(row);
    hItem.doneDates.forEach((dt, rIdx) => {
      nextCompletedTasks[`${dayNumber}:${rIdx}`] = dt;
    });
  });

  mappedRemSchedule.forEach((mItem, idx) => {
    const dayNumber = split.lockedHistory.length + idx + 1;
    const row = {
      dayNumber,
      date: mItem.date,
      ranges: mItem.ranges
    };
    if (allowRemarks && mItem.remark) row.remark = mItem.remark;
    nextSchedule.push(row);
  });

  const afterRemEndDate = mappedRemSchedule[mappedRemSchedule.length - 1]?.date || resumeStartDate;
  const afterRemStartDate = mappedRemSchedule[0]?.date || resumeStartDate;
  const afterRemCalDays = Math.max(1, diffDays(afterRemStartDate, afterRemEndDate) + 1);
  const afterRemChapters = countReadingDaysTotalChapters(mappedRemSchedule.map((d) => d.ranges));
  const afterRemMetrics = computePlanMetrics({
    totalChapters: afterRemChapters,
    calendarDays: afterRemCalDays,
    readingDays: mappedRemSchedule.length
  });

  // 不变量严苛校验：锁定历史章数 + 新生成剩余章数精确吻合目标章数，绝不丢章错章
  const verifyTotal = nextSchedule.reduce(
    (sum, d) => sum + d.ranges.reduce((s, r) => s + (r.end - r.start + 1), 0),
    0
  );
  const expectedTotal = split.lockedChapters + (split.skippedChapters || 0) + expectedNewRemChapters;
  if (verifyTotal !== expectedTotal) {
    throw new Error(`重排章节数量校验失败: ${verifyTotal} !== ${expectedTotal}`);
  }

  const nextPlanObj = {
    ...plan,
    startDate: nextSchedule[0]?.date || afterRemStartDate,
    speed: nextSpeed,
    baseSingleDayChapters,
    weekdays,
    config: {
      ...(plan.config || {}),
      startDate: nextSchedule[0]?.date || afterRemStartDate,
      weekdays,
      speed: nextSpeed
    },
    schedule: nextSchedule,
    completedTasks: nextCompletedTasks
  };
  // 非预设计划首次调速时留存 1x 母本章节流，保证后续反复升降速仍可无缝续接原计划整轮
  if (plan.type !== 'preset' && !Array.isArray(plan.baseCycleDays) && cycleSourceDays?.length) {
    nextPlanObj.baseCycleDays = cycleSourceDays;
  }
  if (resolvedBase1xRem > 0) {
    nextPlanObj.speedAnchor = {
      remBaseChapters: resolvedBase1xRem,
      remDays: mappedRemSchedule.length,
      lockedChapters: split.lockedChapters
    };
  } else {
    delete nextPlanObj.speedAnchor;
  }

  return {
    lockedDaysCount: split.lockedDaysCount,
    archivedHistoryDaysCount: split.archivedHistoryDaysCount,
    lockedChapters: split.lockedChapters,
    beforeRemainingChapters: split.remainingChapters,
    remainingChapters: afterRemChapters,
    resumeStartDate: afterRemStartDate,
    weekdays,
    before: {
      speed: currentSpeed,
      speedLabel: formatSpeedLabel(currentSpeed),
      remainingReadingDays: beforeRemDaysCount,
      remainingCalendarDays: beforeRemCalDays,
      remainingChapters: split.remainingChapters,
      avgPerReadingDay: beforeRemMetrics.avgPerReadingDay,
      estMinutes: beforeRemMetrics.estMinutes,
      endDate: beforeRemEndDate,
      annualText: beforeRemMetrics.annualText
    },
    after: {
      speed: nextSpeed,
      speedLabel: formatSpeedLabel(nextSpeed),
      remainingReadingDays: mappedRemSchedule.length,
      remainingCalendarDays: afterRemCalDays,
      remainingChapters: afterRemChapters,
      avgPerReadingDay: afterRemMetrics.avgPerReadingDay,
      estMinutes: afterRemMetrics.estMinutes,
      endDate: afterRemEndDate,
      annualText: afterRemMetrics.annualText
    },
    newRemainingSchedule: nextSchedule.slice(split.lockedHistory.length),
    nextPlan: nextPlanObj
  };
}

/**
 * 直接跳到指定第 X 天作为「今日读经」，并同步重算基准起始日与后续全部排期日期：
 * - 第 targetDayNumber 天的排期日精准锚定为 today，立刻成为今天的读经任务；
 * - 第 targetDayNumber + 1 天起按 plan.weekdays 顺延映射到明天、后天……；
 * - 第 1 .. targetDayNumber - 1 天按 plan.weekdays 倒推排在 today 之前，未读项温和标为 'skipped'（保留已有真实打卡记录，且不产生干扰性落后提醒）；
 * - 第 targetDayNumber 天及之后恢复为正常待读（清除此前可能被标过的 'skipped'，保留真实完成记录）。
 */
export function jumpPlanToDay(plan, targetDayNumber, today = todayKey()) {
  const next = JSON.parse(JSON.stringify(plan));
  const total = Array.isArray(next.schedule) ? next.schedule.length : 0;
  if (!total) return next;

  const targetDay = Math.max(1, Math.min(total, Math.round(Number(targetDayNumber) || 1)));
  const targetIdx = targetDay - 1;
  const weekdays =
    Array.isArray(next.weekdays) && next.weekdays.length
      ? [...new Set(next.weekdays.map(Number))].filter((n) => n >= 1 && n <= 7).sort()
      : [1, 2, 3, 4, 5, 6, 7];
  const validWeekdays = new Set(weekdays);

  // 1. 目标第 X 天精准锚定今天
  next.schedule[targetIdx].date = today;

  // 2. 目标日之后（X+1 .. N）按每周读经日从明天起顺延
  let fwdCursor = addDays(today, 1);
  let guard = 0;
  for (let i = targetIdx + 1; i < total; i++) {
    while (!validWeekdays.has(isoWeekday(fwdCursor)) && guard < 50000) {
      fwdCursor = addDays(fwdCursor, 1);
      guard++;
    }
    next.schedule[i].date = fwdCursor;
    fwdCursor = addDays(fwdCursor, 1);
  }

  // 3. 目标日之前（X-1 .. 1）按每周读经日从昨天往前倒推，保证整体日期严格递增
  let bwdCursor = addDays(today, -1);
  guard = 0;
  for (let i = targetIdx - 1; i >= 0; i--) {
    while (!validWeekdays.has(isoWeekday(bwdCursor)) && guard < 50000) {
      bwdCursor = addDays(bwdCursor, -1);
      guard++;
    }
    next.schedule[i].date = bwdCursor;
    bwdCursor = addDays(bwdCursor, -1);
  }

  // 4. 同步处理任务状态：目标日之前未读标为 'skipped'（保留已读），目标日起清除 'skipped' 恢复待读
  const completed = { ...(next.completedTasks || {}) };
  next.schedule.forEach((dayItem, idx) => {
    dayItem.ranges.forEach((_, rIdx) => {
      const k = `${dayItem.dayNumber}:${rIdx}`;
      if (idx < targetIdx) {
        if (!completed[k]) completed[k] = 'skipped';
      } else if (completed[k] === 'skipped') {
        delete completed[k];
      }
    });
  });

  next.completedTasks = completed;
  next.startDate = next.schedule[0].date;
  next.currentDay = targetDay;
  // v7.1.6：持久化记录跳天后的起始天编号，供「今日」页待读与计划名点击从该天起算未读章节
  next.jumpedStartDay = targetDay;
  if (next.config && typeof next.config === 'object') {
    next.config.startDate = next.startDate;
  }
  // 若目标日及以后存在未完成段，确保计划处于激活进行态
  const hasPendingFromTarget = next.schedule
    .slice(targetIdx)
    .some((d) => d.ranges.some((_, rIdx) => !completed[`${d.dayNumber}:${rIdx}`] || completed[`${d.dayNumber}:${rIdx}`] === 'skipped'));
  if (hasPendingFromTarget && next.status === 'completed') {
    next.status = 'active';
  }
  return next;
}

/** 归一化自定义计划中的 66 卷遍数映射 bookCounts: Record<bookId, 0..10> */
export function normalizeBookCounts(cfg = {}) {
  const counts = {};
  if (cfg.bookCounts && typeof cfg.bookCounts === 'object') {
    for (const b of BOOKS) {
      const raw = Number(cfg.bookCounts[b.id]);
      counts[b.id] = Number.isFinite(raw) ? Math.max(0, Math.min(10, Math.round(raw))) : 0;
    }
    return counts;
  }
  const legacySet = new Set(Array.isArray(cfg.bookIds) ? cfg.bookIds : []);
  for (const b of BOOKS) {
    counts[b.id] = legacySet.has(b.id) ? 1 : 0;
  }
  return counts;
}

/** 智能汇总各书卷多遍设定，生成简明中文分类摘要 */
export function summarizeBookCounts(rawCounts) {
  const counts = rawCounts && typeof rawCounts === 'object' ? rawCounts : {};
  const activeBooks = BOOKS.filter((b) => (counts[b.id] || 0) > 0);
  if (!activeBooks.length) return '尚未选择书卷';

  function describeTestament(testamentName, booksInT) {
    const vals = booksInT.map((b) => counts[b.id] || 0);
    if (vals.every((v) => v === 0)) return '';

    const freq = new Map();
    for (const v of vals) freq.set(v, (freq.get(v) || 0) + 1);
    if (freq.size === 1 && vals[0] > 0) return `${testamentName} ${vals[0]} 遍`;

    let modeVal = 0;
    let modeCnt = 0;
    for (const [v, cnt] of freq.entries()) {
      if (v > 0 && cnt > modeCnt) {
        modeVal = v;
        modeCnt = cnt;
      }
    }
    if (modeVal > 0 && modeCnt >= Math.ceil(booksInT.length * 0.75)) {
      const exceptions = booksInT.filter((b) => (counts[b.id] || 0) !== modeVal);
      if (exceptions.length <= 4) {
        const exText = exceptions
          .map((b) => `${b.name}${counts[b.id] > 0 ? ` ${counts[b.id]} 遍` : '未选'}`)
          .join('、');
        return `${testamentName} ${modeVal} 遍（其中${exText}）`;
      }
    }

    const byCat = new Map();
    for (const b of booksInT) {
      if (!byCat.has(b.category)) byCat.set(b.category, []);
      byCat.get(b.category).push(b);
    }
    const parts = [];
    for (const [cat, cBooks] of byCat.entries()) {
      const cVals = cBooks.map((b) => counts[b.id] || 0);
      if (cVals.every((v) => v === 0)) continue;
      if (cVals.every((v) => v === cVals[0])) {
        parts.push(`${cat} ${cVals[0]} 遍`);
      } else {
        for (const b of cBooks) {
          if (counts[b.id] > 0) parts.push(`${b.name} ${counts[b.id]} 遍`);
        }
      }
    }
    return parts.join('、');
  }

  const otPart = describeTestament('旧约', BOOKS.slice(0, 39));
  const ntPart = describeTestament('新约', BOOKS.slice(39));
  const joined = [otPart, ntPart].filter(Boolean).join('、');
  return joined ? `含${joined}` : '自定义选卷';
}

function expandBooksByCompleteRounds(orderedBooks, counts) {
  let maxRounds = 0;
  for (const b of orderedBooks) {
    if ((counts[b.id] || 0) > maxRounds) maxRounds = counts[b.id];
  }
  const chapters = [];
  for (let r = 1; r <= maxRounds; r++) {
    for (const b of orderedBooks) {
      if ((counts[b.id] || 0) >= r) {
        for (let c = 1; c <= b.chapters; c++) {
          chapters.push({ bookId: b.id, chapter: c });
        }
      }
    }
  }
  return chapters;
}

function allocateTrackToDays(trackChapters, targetDays, weightMap, trackId = 0) {
  if (!trackChapters.length) return Array.from({ length: targetDays }, () => []);
  if (trackChapters.length >= targetDays) {
    return distributeChaptersEvenly(trackChapters, targetDays, weightMap).map((day) =>
      day.map((r) => ({ ...r, trackId }))
    );
  }
  const slots = Array.from({ length: targetDays }, () => []);
  const len = trackChapters.length;
  for (let i = 0; i < len; i++) {
    const dayIdx = Math.min(targetDays - 1, Math.floor((i * targetDays) / len));
    const ch = trackChapters[i];
    slots[dayIdx].push({ bookId: ch.bookId, start: ch.chapter, end: ch.chapter, trackId });
  }
  return slots;
}

/**
 * 统一驱动自定义计划全部 7 大读经方法的排期计算器
 */
export function generateCustomSchedule(cfg, weightMap = null) {
  const startDate = cfg.startDate || todayKey();
  const weekdays =
    Array.isArray(cfg.weekdays) && cfg.weekdays.length
      ? [...new Set(cfg.weekdays.map(Number))].filter((n) => n >= 1 && n <= 7).sort()
      : [1, 2, 3, 4, 5, 6, 7];

  // 兼容旧版未传 customMethod 的调用：根据 orderMode 自动识别 sequential / dualTrack
  const method =
    cfg.customMethod ||
    (cfg.orderMode === 'alternating' || cfg.orderMode === 'parallel' ? 'dualTrack' : 'sequential');

  let schedule = [];
  let scopeSummary = '';

  // ---- 方法 ③：星期体裁轮读法 ----
  if (method === 'genreRotation') {
    const built = buildGenreRotationSchedule({ ...cfg, startDate });
    schedule = built.schedule;
    scopeSummary = built.scopeSummary;
  }
  // ---- 方法 ④：多轨循环轮转法（霍纳十轨 / 自定义 2~10 轨） ----
  else if (method === 'hornerMultiTrack') {
    const built = buildHornerMultiTrackDays(cfg);
    schedule = mapReadingDaysToDates(built.readingDays, startDate, weekdays);
    scopeSummary = built.scopeSummary;
  }
  // ---- 方法 ⑥：单卷浸泡精读法 ----
  else if (method === 'immersion') {
    const built = buildImmersionReadingDays(cfg);
    schedule = mapReadingDaysToDates(built.readingDays, startDate, weekdays);
    scopeSummary = built.scopeSummary;
  }
  // ---- 方法 ⑦：历史时间线 / 作者主题串联法 ----
  else if (method === 'timelineTheme') {
    const built = buildTimelineOrThemeChapters(cfg);
    const totalCh = built.chapters.length;
    const readingDaysCount =
      cfg.mode === 'byDaily'
        ? Math.max(1, Math.min(totalCh, Math.round(totalCh / Math.max(1, Number(cfg.dailyChapters) || 3))))
        : Math.max(
            1,
            Math.min(
              totalCh,
              countActiveWeekdaysInSpan(startDate, Math.max(1, Number(cfg.targetDays) || 365), weekdays)
            )
          );
    const readingDays = distributeChaptersEvenly(built.chapters, readingDaysCount, weightMap).map((d) =>
      d.map((r) => ({ ...r, trackId: 0 }))
    );
    schedule = mapReadingDaysToDates(readingDays, startDate, weekdays);
    scopeSummary = built.scopeSummary;
  }
  // ---- 方法 ①、②、⑤（顺序通读 / 新旧约双轨并行 / 主线 + 每日灵修伴读） ----
  else {
    const counts = normalizeBookCounts(cfg);
    // 若为主线+伴读且用户勾选了每日诗篇/箴言，支持一键在主线中排除诗篇/箴言或按用户选卷为准
    const activeBooks = BOOKS.filter((b) => counts[b.id] > 0);
    if (!activeBooks.length) {
      throw new Error('请至少为一卷圣经书卷设置阅读遍数（≥ 1 遍）。');
    }
    const mainTotalCh = activeBooks.reduce((sum, b) => sum + b.chapters * counts[b.id], 0);
    const readingDaysCount =
      cfg.mode === 'byDaily'
        ? Math.max(1, Math.min(mainTotalCh, Math.round(mainTotalCh / Math.max(1, Number(cfg.dailyChapters) || 3))))
        : Math.max(
            1,
            Math.min(
              mainTotalCh,
              countActiveWeekdaysInSpan(startDate, Math.max(1, Number(cfg.targetDays) || 365), weekdays)
            )
          );

    const isParallel = method === 'dualTrack' || (method === 'anchorDevotional' && cfg.orderMode === 'alternating');
    const otBooks = activeBooks.filter((b) => b.testament === '旧约');
    const ntBooks = activeBooks.filter((b) => b.testament === '新约');

    let readingDays = [];
    if (isParallel && otBooks.length > 0 && ntBooks.length > 0) {
      const otCh = expandBooksByCompleteRounds(otBooks, counts);
      const ntCh = expandBooksByCompleteRounds(ntBooks, counts);
      const effDays = Math.max(1, Math.min(readingDaysCount, Math.max(otCh.length, ntCh.length)));
      const otSlots = allocateTrackToDays(otCh, effDays, weightMap, 0);
      const ntSlots = allocateTrackToDays(ntCh, effDays, weightMap, 1);
      for (let d = 0; d < effDays; d++) {
        const combined = [...otSlots[d], ...ntSlots[d]];
        if (combined.length) readingDays.push(combined);
      }
    } else if (isParallel && activeBooks.length >= 2) {
      const distinctCounts = [...new Set(activeBooks.map((b) => counts[b.id]))].sort((a, b) => a - b);
      if (distinctCounts.length >= 2) {
        const pivot = distinctCounts[0];
        const chA = expandBooksByCompleteRounds(activeBooks.filter((b) => counts[b.id] === pivot), counts);
        const chB = expandBooksByCompleteRounds(activeBooks.filter((b) => counts[b.id] > pivot), counts);
        const effDays = Math.max(1, Math.min(readingDaysCount, Math.max(chA.length, chB.length)));
        const slotsA = allocateTrackToDays(chA, effDays, weightMap, 0);
        const slotsB = allocateTrackToDays(chB, effDays, weightMap, 1);
        for (let d = 0; d < effDays; d++) {
          const combined = [...slotsA[d], ...slotsB[d]];
          if (combined.length) readingDays.push(combined);
        }
      } else {
        const allCh = expandBooksByCompleteRounds(activeBooks, counts);
        readingDays = distributeChaptersEvenly(allCh, readingDaysCount, weightMap).map((d) =>
          d.map((r) => ({ ...r, trackId: 0 }))
        );
      }
    } else {
      const allCh = expandBooksByCompleteRounds(activeBooks, counts);
      readingDays = distributeChaptersEvenly(allCh, readingDaysCount, weightMap).map((d) =>
        d.map((r) => ({ ...r, trackId: 0 }))
      );
    }

    schedule = mapReadingDaysToDates(readingDays, startDate, weekdays);
    scopeSummary = summarizeBookCounts(counts);

    if (method === 'anchorDevotional') {
      const anchored = attachAnchorDevotionalsToSchedule(schedule, cfg);
      schedule = anchored.schedule;
      scopeSummary = `主线（${scopeSummary}）${anchored.addonSummary}`;
    }
  }

  const metrics = computeScheduleMetrics(schedule);

  return {
    schedule,
    method,
    totalReadingDays: schedule.length,
    totalCalendarDays: metrics.calendarDays,
    totalChapters: metrics.totalChapters,
    startDate: metrics.startDate,
    endDate: metrics.endDate,
    avgChapters: metrics.avgPerCalendarDay,
    avgPerReadingDay: metrics.avgPerReadingDay,
    estMinutes: metrics.estMinutes,
    annualText: metrics.annualText,
    summaryLine: metrics.summaryLine,
    scopeSummary
  };
}

export function createCustomPlanInstance(cfg, weightMap = null) {
  const bookCounts = normalizeBookCounts(cfg);
  const bookIds = BOOKS.filter((b) => bookCounts[b.id] > 0).map((b) => b.id);
  const method =
    cfg.customMethod ||
    (cfg.orderMode === 'alternating' || cfg.orderMode === 'parallel' ? 'dualTrack' : 'sequential');

  let effectiveWeekdays =
    Array.isArray(cfg.weekdays) && cfg.weekdays.length
      ? [...new Set(cfg.weekdays.map(Number))].sort()
      : [1, 2, 3, 4, 5, 6, 7];

  if (method === 'genreRotation') {
    const wg = { ...DEFAULT_WEEKDAY_GENRES, ...(cfg.weekdayGenres || {}) };
    const activeWds = [1, 2, 3, 4, 5, 6, 7].filter((w) => (wg[w] || 'rest') !== 'rest');
    if (activeWds.length) effectiveWeekdays = activeWds;
  }

  const cleanCfg = {
    ...JSON.parse(JSON.stringify(cfg)),
    customMethod: method,
    title: String(cfg.title || '').trim() || '我的专属读经计划',
    startDate: cfg.startDate || todayKey(),
    bookCounts,
    bookIds,
    weekdays: effectiveWeekdays
  };

  const built = generateCustomSchedule(cleanCfg, weightMap);
  const baseSingleDayChapters = built.totalChapters / Math.max(1, built.schedule.length);

  return {
    id: genId(),
    type: 'custom',
    templateId: 'custom',
    title: cleanCfg.title,
    startDate: cleanCfg.startDate,
    weekdays: effectiveWeekdays,
    speed: 1,
    baseReadingDays: built.schedule.length,
    baseSingleDayChapters,
    status: 'active',
    createdAt: new Date().toISOString(),
    config: cleanCfg,
    schedule: built.schedule,
    completedTasks: {}
  };
}

/** 计算单个读经计划的全面统计、年度折合遍数、当前倍速、今日任务与连续打卡天数 */
export function evaluatePlanProgress(plan, today = todayKey()) {
  const completed = plan.completedTasks || {};
  const isPaused = plan.status === 'paused';
  // v7.1.6：已暂停计划冻结在暂停当天，不随现实日期自动推进进度，也不产生漏读提醒
  const refDate = isPaused && plan.pausedAt && plan.pausedAt < today ? plan.pausedAt : today;
  let totalSegments = 0;
  let doneSegments = 0;
  let totalChapters = 0;
  let doneChapters = 0;
  let completedDaysCount = 0;

  const missedDays = [];
  let todayEntry = null;
  let nextPendingEntry = null;
  let todayOrFuturePendingEntry = null;

  const byDate = new Map();
  const doneDateSet = new Set();

  for (const dayItem of plan.schedule) {
    let dayDoneCount = 0;
    let dayResolvedCount = 0;

    const segs = dayItem.ranges.map((range, idx) => {
      const key = `${dayItem.dayNumber}:${idx}`;
      const val = completed[key];
      const isSkipped = val === 'skipped';
      const isDone = Boolean(val) && !isSkipped;
      const chCount = range.end - range.start + 1;

      totalSegments += 1;
      totalChapters += chCount;
      if (isDone) {
        doneSegments += 1;
        doneChapters += chCount;
        dayDoneCount += 1;
        dayResolvedCount += 1;
        if (typeof val === 'string') doneDateSet.add(val);
      } else if (isSkipped) {
        dayResolvedCount += 1;
      }

      return {
        key,
        dayNumber: dayItem.dayNumber,
        rangeIdx: idx,
        date: dayItem.date,
        range,
        label: formatRange(range),
        done: isDone,
        skipped: isSkipped
      };
    });

    const allDone = segs.length > 0 && dayDoneCount === segs.length;
    const allResolved = segs.length === 0 || dayResolvedCount === segs.length;
    const partial = dayDoneCount > 0 && !allDone;
    if (allDone) {
      completedDaysCount += 1;
      doneDateSet.add(dayItem.date);
    }

    const enriched = {
      dayNumber: dayItem.dayNumber,
      date: dayItem.date,
      segs,
      remark: typeof dayItem.remark === 'string' ? dayItem.remark : '',
      allDone,
      allResolved,
      partial,
      doneCount: dayDoneCount,
      totalCount: segs.length
    };
    byDate.set(dayItem.date, enriched);

    if (dayItem.date === refDate) {
      todayEntry = enriched;
    } else if (!isPaused && dayItem.date < refDate && !allResolved) {
      missedDays.push(enriched);
    }
    if (!nextPendingEntry && !allResolved) {
      nextPendingEntry = enriched;
    }
    if (!todayOrFuturePendingEntry && dayItem.date >= refDate && !allDone) {
      todayOrFuturePendingEntry = enriched;
    }
  }

  let streak = 0;
  const sortedSchedule = plan.schedule;
  let lastPastIdx = -1;
  for (let i = 0; i < sortedSchedule.length; i++) {
    if (sortedSchedule[i].date <= refDate) lastPastIdx = i;
  }
  if (lastPastIdx >= 0) {
    let idx = lastPastIdx;
    const curD = byDate.get(sortedSchedule[idx].date);
    if (sortedSchedule[idx].date === refDate && curD && !curD.allDone) {
      idx -= 1;
    }
    while (idx >= 0) {
      const entry = byDate.get(sortedSchedule[idx].date);
      if (entry && entry.allDone) {
        streak += 1;
        idx -= 1;
      } else {
        break;
      }
    }
  }

  const pct = totalChapters > 0 ? Math.min(100, (doneChapters / totalChapters) * 100).toFixed(1) : '0.0';
  const isFinished = totalSegments > 0 && doneSegments === totalSegments;
  const metrics = computeScheduleMetrics(plan.schedule);
  const speed = Number(plan.speed) || 1;

  return {
    totalDays: plan.schedule.length,
    calendarDays: metrics.calendarDays,
    annualText: metrics.annualText,
    summaryLine: metrics.summaryLine,
    startDate: metrics.startDate,
    endDate: metrics.endDate,
    speed,
    speedLabel: formatSpeedLabel(speed),
    completedDaysCount,
    totalSegments,
    doneSegments,
    totalChapters,
    doneChapters,
    remainingChapters: Math.max(0, totalChapters - doneChapters),
    percent: pct,
    isFinished,
    streak,
    todayEntry,
    nextPendingEntry,
    todayOrFuturePendingEntry,
    missedDays,
    byDate
  };
}

/**
 * 暂停读经计划：记录暂停日期 pausedAt，暂停期间进度冻结、不随现实日期推进、不产生漏读提醒（v7.1.6）
 */
export function pausePlanInstance(plan, today = todayKey()) {
  if (!plan) return plan;
  return {
    ...plan,
    status: 'paused',
    pausedAt: today
  };
}

/**
 * 恢复已暂停的读经计划（v7.1.6）：
 * - 完整保留暂停前已完成与已跳过的历史天数（含 dayNumber、remark 与跳天锚点 jumpedStartDay）；
 * - 将尚未完成的排期从恢复当天（today）起按 plan.weekdays 整体往后顺延，直接无缝衔接暂停前未读完的那一天；
 * - 恢复状态为 'active' 并清除 pausedAt。
 */
export function resumePausedPlan(plan, today = todayKey()) {
  if (!plan) return plan;
  const next = JSON.parse(JSON.stringify(plan));
  const schedule = Array.isArray(next.schedule) ? next.schedule : [];
  const completed = next.completedTasks || {};

  // 查找第一个尚未全部解决（既非全部真实读完、也非全部 skipped）的排期日
  const firstPendingIdx = schedule.findIndex((dayItem) =>
    (dayItem.ranges || []).some((_, idx) => !completed[`${dayItem.dayNumber}:${idx}`])
  );

  if (firstPendingIdx >= 0) {
    const firstOrigDate = schedule[firstPendingIdx].date;
    // 若未读首日早于或等于今天，则从今天起整体顺延；若原本就在未来日期则保留其未来起始日不提前挤压
    const shiftStart = !firstOrigDate || firstOrigDate <= today ? today : firstOrigDate;
    const weekdays =
      Array.isArray(next.weekdays) && next.weekdays.length
        ? [...new Set(next.weekdays.map(Number))].filter((n) => n >= 1 && n <= 7).sort()
        : [1, 2, 3, 4, 5, 6, 7];

    const pendingSlice = schedule.slice(firstPendingIdx);
    const remapped = mapReadingDaysToDates(
      pendingSlice.map((d) => d.ranges),
      shiftStart,
      weekdays
    );

    for (let i = 0; i < pendingSlice.length; i++) {
      schedule[firstPendingIdx + i].date = remapped[i].date;
    }

    // 同步确保已完成/已跳过的前置历史日期不晚于恢复后的首个未读日
    const anchorFirstDate = schedule[firstPendingIdx].date;
    for (let i = firstPendingIdx - 1; i >= 0; i--) {
      if (schedule[i].date >= anchorFirstDate) {
        schedule[i].date = addDays(anchorFirstDate, -(firstPendingIdx - i));
      }
    }
  }

  next.schedule = schedule;
  next.status = firstPendingIdx < 0 && schedule.length > 0 ? 'completed' : 'active';
  delete next.pausedAt;
  if (schedule.length > 0) {
    next.startDate = schedule[0].date;
    if (next.config && typeof next.config === 'object') {
      next.config.startDate = next.startDate;
    }
  }
  return next;
}

/** “恩典而非内疚”的漏读追赶机制（Catch-up） */
export function applyCatchUp(plan, mode = 'shift', today = todayKey(), weightMap = null) {
  const next = JSON.parse(JSON.stringify(plan));
  const completed = next.completedTasks || {};

  if (mode === 'markCaughtUp') {
    for (const dayItem of next.schedule) {
      if (dayItem.date < today) {
        dayItem.ranges.forEach((_, idx) => {
          const k = `${dayItem.dayNumber}:${idx}`;
          if (!completed[k] || completed[k] === 'skipped') completed[k] = today;
        });
      }
    }
    next.completedTasks = completed;
    return next;
  }

  if (mode === 'jumpToday') {
    const hasTodayOrFuture = next.schedule.some((d) => d.date >= today);
    if (!hasTodayOrFuture) {
      return applyCatchUp(plan, 'shift', today, weightMap);
    }
    for (const dayItem of next.schedule) {
      if (dayItem.date < today) {
        dayItem.ranges.forEach((_, idx) => {
          const k = `${dayItem.dayNumber}:${idx}`;
          if (!completed[k]) completed[k] = 'skipped';
        });
      }
    }
    next.completedTasks = completed;
    return next;
  }

  if (mode === 'shift') {
    const doneEntries = [];
    const pendingReadingDays = [];
    const pendingCompletionFlags = [];
    const pendingRemarks = [];

    for (const dayItem of next.schedule) {
      const vals = dayItem.ranges.map((_, idx) => completed[`${dayItem.dayNumber}:${idx}`]);
      const allRealDone = vals.every((v) => Boolean(v) && v !== 'skipped');
      const dayRemark = typeof dayItem.remark === 'string' && dayItem.remark.trim() ? dayItem.remark : '';
      if (allRealDone) {
        doneEntries.push({
          ranges: dayItem.ranges,
          date: dayItem.date < today ? dayItem.date : addDays(today, -1),
          doneDates: vals.map((v) => v || dayItem.date),
          remark: dayRemark
        });
      } else {
        pendingReadingDays.push(dayItem.ranges);
        pendingCompletionFlags.push(vals.map((v) => (v && v !== 'skipped' ? v : null)));
        pendingRemarks.push(dayRemark);
      }
    }

    const shiftedFuture = mapReadingDaysToDates(pendingReadingDays, today, next.weekdays);
    const newSchedule = [];
    const newCompleted = {};

    doneEntries.forEach((dItem, i) => {
      const dayNumber = i + 1;
      const row = { dayNumber, date: dItem.date, ranges: dItem.ranges };
      if (dItem.remark) row.remark = dItem.remark;
      newSchedule.push(row);
      dItem.doneDates.forEach((dt, rIdx) => {
        newCompleted[`${dayNumber}:${rIdx}`] = dt;
      });
    });

    shiftedFuture.forEach((sItem, i) => {
      const dayNumber = doneEntries.length + i + 1;
      const row = { dayNumber, date: sItem.date, ranges: sItem.ranges };
      if (pendingRemarks[i]) row.remark = pendingRemarks[i];
      newSchedule.push(row);
      const flags = pendingCompletionFlags[i];
      flags.forEach((dt, rIdx) => {
        if (dt) newCompleted[`${dayNumber}:${rIdx}`] = dt;
      });
    });

    next.schedule = newSchedule;
    next.completedTasks = newCompleted;
    return next;
  }

  if (mode === 'redistribute') {
    const split = splitPlanHistoryAndRemaining(next);
    if (!split.remainingChapters) return next;
    const lastFutureDate = next.schedule[next.schedule.length - 1]?.date || today;
    const calSpan =
      lastFutureDate >= today
        ? Math.max(1, diffDays(today, lastFutureDate) + 1)
        : Math.min(30, split.remainingChapters);
    const res = previewMidPlanSpeedChange(
      next,
      {
        driveBy: 'remainingDays',
        remainingDays: calSpan
      },
      today,
      weightMap
    );
    return res.nextPlan;
  }

  return next;
}

/** 压缩 66 卷书遍数配置为紧凑字符串（支持全本/旧约/新约简写与稀疏编码） */
function encodeCompactBookCounts(counts) {
  const vals = BOOKS.map((b) => Math.max(0, Math.min(10, Number(counts[b.id]) || 0)));
  const otSame = vals.slice(0, 39).every((v) => v === vals[0]);
  const ntSame = vals.slice(39).every((v) => v === vals[39]);
  if (otSame && ntSame) {
    if (vals[0] > 0 && vals[0] === vals[39]) return vals[0] === 1 ? 'A' : 'A' + vals[0];
    if (vals[0] > 0 && vals[39] === 0) return vals[0] === 1 ? 'O' : 'O' + vals[0];
    if (vals[0] === 0 && vals[39] > 0) return vals[39] === 1 ? 'N' : 'N' + vals[39];
  }
  const nonZero = [];
  for (let i = 0; i < vals.length; i++) {
    if (vals[i] > 0) nonZero.push(vals[i] === 1 ? i.toString(36) : i.toString(36) + '*' + vals[i]);
  }
  const sparse = 'S:' + nonZero.join(',');
  const dense = vals.map((v) => v.toString(36)).join('');
  return sparse.length < dense.length ? sparse : dense;
}

/** 解码紧凑书卷遍数字符串 */
function decodeCompactBookCounts(kRaw) {
  const bookCounts = {};
  BOOKS.forEach((b) => {
    bookCounts[b.id] = 0;
  });
  const k = String(kRaw || '').trim();
  if (!k) return bookCounts;
  const shMatch = k.match(/^([AON])(\d+)?$/);
  if (shMatch) {
    const scope = shMatch[1];
    const cnt = Math.max(1, Math.min(10, Number(shMatch[2] || 1)));
    BOOKS.forEach((b, i) => {
      if (scope === 'A' || (scope === 'O' && i < 39) || (scope === 'N' && i >= 39)) {
        bookCounts[b.id] = cnt;
      }
    });
    return bookCounts;
  }
  if (k.startsWith('S:')) {
    const body = k.slice(2);
    if (!body) return bookCounts;
    for (const token of body.split(',')) {
      if (!token) continue;
      const [idxStr, cntStr] = token.split('*');
      const idx = parseInt(idxStr, 36);
      const cnt = cntStr ? Number(cntStr) : 1;
      if (Number.isFinite(idx) && idx >= 0 && idx < BOOKS.length) {
        bookCounts[BOOKS[idx].id] = Math.max(0, Math.min(10, Number.isFinite(cnt) ? cnt : 1));
      }
    }
    return bookCounts;
  }
  if (k.length === BOOKS.length) {
    BOOKS.forEach((b, i) => {
      const val = parseInt(k[i], 36);
      bookCounts[b.id] = Number.isFinite(val) ? Math.max(0, Math.min(10, val)) : 0;
    });
  }
  return bookCounts;
}

/** 构造精简版计划配方对象（仅编码还原日程所需最小参数，严禁塞入每日展开日程） */
function buildPlanRecipePayload(plan) {
  const weekdaysStr = (plan.weekdays || [1, 2, 3, 4, 5, 6, 7]).join('');
  if (plan.type === 'preset' && PLAN_CATALOG_MAP[plan.templateId]) {
    const sp = Number(plan.speed) || 1;
    const payload = {
      v: 1,
      t: 'p',
      i: plan.templateId,
      n: plan.title,
      s: plan.startDate
    };
    if (weekdaysStr && weekdaysStr !== '1234567') payload.w = weekdaysStr;
    if (Math.abs(sp - 1) > 1e-4) payload.p = Number(sp.toFixed(3));
    return payload;
  }
  const cfg = { ...(plan.config || {}) };
  const counts = normalizeBookCounts(cfg);
  const slimCfg = { ...cfg };
  delete slimCfg.bookCounts;
  delete slimCfg.bookIds;
  delete slimCfg.booksExpanded;
  delete slimCfg.booksFilter;
  delete slimCfg.title;
  delete slimCfg.startDate;
  delete slimCfg.weekdays;

  const payload = {
    v: 1,
    t: 'c',
    n: plan.title,
    s: plan.startDate,
    k: encodeCompactBookCounts(counts),
    g: slimCfg
  };
  if (weekdaysStr && weekdaysStr !== '1234567') payload.w = weekdaysStr;
  return payload;
}

const BOOK_INDEX_MAP = new Map(BOOKS.map((b, i) => [b.id, i]));

/** 将单日经文区间列表合并并压缩为紧凑文本（如 0:1-3,18:23） */
function serializeDayRangesCompact(ranges) {
  const merged = mergeSameBookRangesInDay(ranges || []);
  const parts = [];
  for (const r of merged) {
    const idx = BOOK_INDEX_MAP.get(r.bookId);
    if (idx == null) continue;
    const st = Math.max(1, Number(r.start) || 1);
    const en = Math.max(st, Number(r.end) || st);
    parts.push(st === en ? `${idx}:${st}` : `${idx}:${st}-${en}`);
  }
  return parts.join(',');
}

/** 反序列化单日紧凑经文区间文本 */
function parseDayRangesCompact(dayStr) {
  const out = [];
  for (const seg of String(dayStr || '').split(',')) {
    const m = seg.trim().match(/^(\d+):(\d+)(?:-(\d+))?$/);
    if (!m) continue;
    const idx = Number(m[1]);
    const book = BOOKS[idx];
    if (!book) continue;
    const st = Math.max(1, Math.min(book.chapters, Number(m[2])));
    const en = m[3] ? Math.max(st, Math.min(book.chapters, Number(m[3]))) : st;
    out.push({ bookId: book.id, start: st, end: en });
  }
  return mergeSameBookRangesInDay(out);
}

/** 检测分享码是否为「读经记录计划（TXDJ2:）」 */
export function isRecordShareCode(rawInput) {
  return /TXDJ2:[A-Za-z0-9+$_-]+/.test(String(rawInput || '').trim());
}

/**
 * 将「每日读经记录序列」编码为极致紧凑的 TXDJ2: 协议串
 * - 严禁包含任何私人默想/读经心得文字，仅编码标题与每日书卷章节
 * @param {{ title: string, dayEntries: Array<{ offset?: number, ranges: Array }>, preserveGaps?: boolean }} opts
 */
export function encodeRecordShareCode({ title, dayEntries = [], preserveGaps = false }) {
  const validEntries = (dayEntries || []).filter((e) => e && Array.isArray(e.ranges) && e.ranges.length > 0);
  if (!validEntries.length) {
    throw new Error('所选日期范围内没有有效的读经章节记录。');
  }
  const dayTokens = [];
  let prevOffset = 0;
  validEntries.forEach((entry, idx) => {
    const rangesStr = serializeDayRangesCompact(entry.ranges);
    if (!rangesStr) return;
    if (preserveGaps && idx > 0 && Number.isFinite(entry.offset)) {
      const delta = Math.max(1, Math.round(entry.offset - prevOffset));
      dayTokens.push(delta > 1 ? `+@${delta}:${rangesStr}` : rangesStr);
      prevOffset = entry.offset;
    } else {
      dayTokens.push(rangesStr);
      if (Number.isFinite(entry.offset)) prevOffset = entry.offset;
    }
  });
  if (!dayTokens.length) {
    throw new Error('所选日期范围内没有有效的读经章节记录。');
  }
  const payload = {
    v: 2,
    n: String(title || '读经记录分享').trim().slice(0, 40),
    d: dayTokens.join(';')
  };
  const compressed = LZString.compressToEncodedURIComponent(JSON.stringify(payload));
  return 'TXDJ2:' + compressed;
}

/**
 * 创建一等公民「读经记录分享型计划」实例（完整支持今日跟读、左滑提前读明天、跳天、中途调速/改天数、再次分享）
 */
export function createRecordSharePlanInstance({
  title,
  startDate = todayKey(),
  dayEntries = [],
  weekdays = null,
  speed = 1,
  source = ''
}) {
  const cleanWeekdays =
    Array.isArray(weekdays) && weekdays.length
      ? [...new Set(weekdays.map(Number))].filter((n) => n >= 1 && n <= 7).sort()
      : [1, 2, 3, 4, 5, 6, 7];

  const isExternal = source === 'external_import';
  const schedule = [];
  let curOffset = 0;
  (dayEntries || []).forEach((entry, idx) => {
    const mergedRanges = mergeSameBookRangesInDay(entry.ranges || []);
    if (!mergedRanges.length) return;
    let dateStr;
    if (Number.isFinite(entry.offset)) {
      dateStr = addDays(startDate, Math.max(0, Math.round(entry.offset)));
      curOffset = entry.offset;
    } else {
      dateStr = addDays(startDate, idx === 0 ? 0 : ++curOffset);
    }
    const cleanRemark = isExternal && typeof entry.remark === 'string'
      ? entry.remark.replace(/\r\n?/g, '\n').trim()
      : '';
    const dayObj = {
      dayNumber: schedule.length + 1,
      date: dateStr,
      ranges: mergedRanges
    };
    if (cleanRemark) dayObj.remark = cleanRemark;
    schedule.push(dayObj);
  });

  if (!schedule.length) {
    throw new Error('计划中不包含有效的每日读经章节。');
  }

  const totalChapters = countReadingDaysTotalChapters(schedule.map((d) => d.ranges));
  const baseSingleDayChapters = Math.max(0.5, totalChapters / Math.max(1, schedule.length));
  const sp = Number(speed) > 0 ? Number(speed) : 1;

  const planObj = {
    id: 'plan_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
    type: 'record-share',
    title: String(title || '读经记录分享').trim().slice(0, 40),
    startDate: schedule[0].date,
    weekdays: cleanWeekdays,
    speed: sp,
    baseSingleDayChapters,
    status: 'active',
    config: {
      method: 'record-share',
      startDate: schedule[0].date,
      weekdays: cleanWeekdays,
      speed: sp
    },
    schedule,
    completedTasks: {},
    createdAt: new Date().toISOString()
  };
  if (isExternal) {
    planObj.source = 'external_import';
    planObj.isExternalImport = true;
  }
  return planObj;
}

/** 生成紧凑二维码协议字符串（TXDJ1: + lz-string 压缩短键名 JSON，低密度高容错） */
export function encodePlanQrCode(plan) {
  if (plan && plan.type === 'record-share' && Array.isArray(plan.schedule) && plan.schedule.length) {
    const baseDate = plan.schedule[0].date || plan.startDate || todayKey();
    let hasGaps = false;
    const dayEntries = plan.schedule.map((d, idx) => {
      const offset = Math.max(0, diffDays(baseDate, d.date));
      if (idx > 0 && offset - Math.max(0, diffDays(baseDate, plan.schedule[idx - 1].date)) > 1) {
        hasGaps = true;
      }
      return { offset, ranges: d.ranges || [] };
    });
    return encodeRecordShareCode({ title: plan.title, dayEntries, preserveGaps: hasGaps });
  }
  const payload = buildPlanRecipePayload(plan);
  const json = JSON.stringify(payload);
  const compressed = LZString.compressToEncodedURIComponent(json);
  return 'TXDJ1:' + compressed;
}

/** 生成无后端「同行共读分享码 & 分享链接」（v3 支持倍速与全部 7 大读经方法，向下兼容 v1 / v2） */
export function encodePlanShareCode(plan) {
  let payload;
  if (plan.type === 'preset' && PLAN_CATALOG_MAP[plan.templateId]) {
    payload = {
      v: 3,
      t: 'p',
      id: plan.templateId,
      n: plan.title,
      s: plan.startDate,
      w: (plan.weekdays || [1, 2, 3, 4, 5, 6, 7]).join(''),
      sp: Number(plan.speed) || 1
    };
  } else {
    const cfg = { ...(plan.config || {}) };
    const counts = normalizeBookCounts(cfg);
    const countChars = BOOKS.map((b) => (counts[b.id] || 0).toString(36)).join('');
    const slimCfg = { ...cfg };
    delete slimCfg.bookCounts;
    delete slimCfg.bookIds;
    delete slimCfg.booksExpanded;
    delete slimCfg.booksFilter;

    payload = {
      v: 3,
      t: 'c',
      n: plan.title,
      s: plan.startDate,
      k: countChars,
      w: (plan.weekdays || [1, 2, 3, 4, 5, 6, 7]).join(''),
      g: slimCfg
    };
  }
  const json = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(json);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  const b64 = btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return 'TXP1_' + b64;
}

/** 解码「同行共读二维码协议（TXDJ1:）」或「同行分享码（TXP1_）」（向下兼容 v1 / v2 / v3） */
export function decodePlanShareCode(rawInput, weightMap = null, options = {}) {
  const str = String(rawInput || '').trim();
  const recMatch = str.match(/TXDJ2:[A-Za-z0-9+$_-]+/);
  if (recMatch) {
    let payload;
    try {
      const jsonStr = LZString.decompressFromEncodedURIComponent(recMatch[0].slice(6));
      if (!jsonStr) throw new Error('empty');
      payload = JSON.parse(jsonStr);
    } catch {
      throw new Error('读经记录分享码已损坏或无法解析，请确认图片清晰或口令完整。');
    }
    if (!payload || payload.v !== 2 || typeof payload.d !== 'string' || !payload.d.trim()) {
      throw new Error('该二维码或口令不是有效的读经记录计划码。');
    }
    const dayEntries = [];
    let curOffset = 0;
    const rawDays = payload.d.split(';');
    rawDays.forEach((tok, idx) => {
      const trimmed = tok.trim();
      if (!trimmed) return;
      let delta = idx === 0 ? 0 : 1;
      let rangePart = trimmed;
      const gapMatch = trimmed.match(/^\+@(\d+):(.*)$/);
      if (gapMatch) {
        delta = Math.max(1, Number(gapMatch[1]) || 1);
        rangePart = gapMatch[2];
      }
      if (idx > 0) curOffset += delta;
      const ranges = parseDayRangesCompact(rangePart);
      if (ranges.length) {
        dayEntries.push({ offset: curOffset, ranges });
      }
    });
    if (!dayEntries.length) {
      throw new Error('读经记录计划中未包含有效章节。');
    }
    return createRecordSharePlanInstance({
      title: payload.n || '读经记录分享',
      startDate: options.startDateOverride || todayKey(),
      dayEntries
    });
  }

  const qrMatch = str.match(/TXDJ1:[A-Za-z0-9+$_-]+/);
  const legacyMatch = !qrMatch ? str.match(/TXP1_[A-Za-z0-9_-]+/) : null;

  if (!qrMatch && !legacyMatch) {
    throw new Error('该二维码或口令不是有效的读经计划码。');
  }

  let payload;
  let isQrProto = false;
  if (qrMatch) {
    isQrProto = true;
    try {
      const jsonStr = LZString.decompressFromEncodedURIComponent(qrMatch[0].slice(6));
      if (!jsonStr) throw new Error('empty');
      payload = JSON.parse(jsonStr);
    } catch {
      throw new Error('读经计划二维码数据已损坏或无法解析，请确认图片清晰完整。');
    }
    if (!payload || payload.v !== 1 || (payload.t !== 'p' && payload.t !== 'c')) {
      throw new Error('该二维码不是有效的读经计划码或版本不兼容。');
    }
  } else {
    const b64 = legacyMatch[0].slice(5).replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    try {
      const bin = atob(padded);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      payload = JSON.parse(new TextDecoder('utf-8').decode(bytes));
    } catch {
      throw new Error('分享码已损坏或格式不正确，请重新复制完整的分享码。');
    }
    if (!payload || ![1, 2, 3].includes(payload.v)) {
      throw new Error('分享码版本不兼容。');
    }
  }

  const weekdays = String(payload.w || '1234567')
    .split('')
    .map(Number)
    .filter((n) => n >= 1 && n <= 7);
  const effectiveStartDate = options.startDateOverride || payload.s || todayKey();

  if (payload.t === 'p') {
    const tplId = isQrProto ? payload.i : payload.id;
    const speedVal = isQrProto ? payload.p : payload.sp;
    if (!PLAN_CATALOG_MAP[tplId]) {
      throw new Error('该二维码包含未知的预设计划模板，请更新应用后重试。');
    }
    return createPresetPlanInstance(
      tplId,
      effectiveStartDate,
      weightMap,
      payload.n || '',
      weekdays.length ? weekdays : null,
      speedVal ? { driveBy: 'speed', speed: Number(speedVal) } : null
    );
  }

  let bookCounts;
  if (isQrProto) {
    bookCounts = decodeCompactBookCounts(payload.k);
  } else if (payload.k && String(payload.k).length === BOOKS.length) {
    bookCounts = decodeCompactBookCounts(payload.k);
  } else {
    bookCounts = {};
    const bits = String(payload.b || '');
    BOOKS.forEach((b, i) => {
      bookCounts[b.id] = bits[i] === '1' ? 1 : 0;
    });
  }

  if ((isQrProto || payload.v === 3) && payload.g) {
    return createCustomPlanInstance(
      {
        ...payload.g,
        title: payload.n || payload.g.title || '同行共读计划',
        startDate: effectiveStartDate,
        bookCounts,
        weekdays: weekdays.length ? weekdays : [1, 2, 3, 4, 5, 6, 7]
      },
      weightMap
    );
  }

  return createCustomPlanInstance(
    {
      title: payload.n || '同行共读计划',
      startDate: effectiveStartDate,
      bookCounts,
      mode: payload.m === 'byDaily' ? 'byDaily' : 'byDays',
      targetDays: Number(payload.d) || 365,
      dailyChapters: Number(payload.c) || 3,
      weekdays: weekdays.length ? weekdays : [1, 2, 3, 4, 5, 6, 7],
      orderMode: payload.o === 'a' ? 'alternating' : 'canonical'
    },
    weightMap
  );
}

/** 提取计划的标准化共享摘要（用于二维码海报与导入确认弹窗） */
export function getPlanShareSummary(plan) {
  const schedule = plan.schedule || [];
  const totalDays = schedule.length;
  const totalChapters = countReadingDaysTotalChapters(schedule.map((d) => d.ranges || []));
  const startDate = plan.startDate || (schedule[0] && schedule[0].date) || todayKey();
  const endDate = (schedule.length && schedule[schedule.length - 1].date) || startDate;
  const spanDays = Math.max(1, diffDays(startDate, endDate) + 1);
  const metrics = computeScheduleMetrics(schedule);

  let modeTag = '自定义计划';
  if (plan.type === 'record-share') {
    const sp = Number(plan.speed) || 1;
    const spStr = Math.abs(sp - 1) > 1e-4 ? ` · ${Number(sp.toFixed(2))}x` : '';
    modeTag = `读经记录计划${spStr}`;
  } else if (plan.type === 'preset' && PLAN_CATALOG_MAP[plan.templateId]) {
    const tpl = PLAN_CATALOG_MAP[plan.templateId];
    const sp = Number(plan.speed) || 1;
    const spStr = Math.abs(sp - 1) > 1e-4 ? ` · ${Number(sp.toFixed(2))}x` : '';
    modeTag = `${tpl.title || tpl.name || plan.title}${spStr}`;
  } else if (plan.config && plan.config.method) {
    const mMeta = CUSTOM_METHODS_META.find((m) => m.id === plan.config.method);
    if (mMeta) modeTag = `自定义 · ${mMeta.shortName || mMeta.name}`;
  }

  return {
    title: plan.title || '同行读经计划',
    modeTag,
    startDate,
    endDate,
    totalDays,
    totalChapters,
    avgChaptersPerDay: Number(metrics.avgPerReadingDay || 0).toFixed(1),
    annualText: metrics.annualText
  };
}

/** 检测本地是否已存在配置与起始日期完全相同的计划（用于导入去重提醒） */
export function findDuplicatePlan(candidatePlan, existingPlans = []) {
  if (!candidatePlan || !Array.isArray(existingPlans)) return null;
  const candSig = encodePlanQrCode(candidatePlan);
  for (const p of existingPlans) {
    try {
      if (encodePlanQrCode(p) === candSig) return p;
    } catch {
      // ignore
    }
  }
  return null;
}

/** 生成每日读经提醒的标准 iCalendar (.ics) 内容 */
export function generateReminderIcs(timeStr = '07:30', planTitle = '每日读经灵修') {
  const [hh, mm] = String(timeStr || '07:30').split(':').map((x) => String(Number(x) || 0).padStart(2, '0'));
  const d = todayKey().replace(/-/g, '');
  const uid = `manna-personal-${Date.now()}@tongxing.local`;
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Tongxing Bible//Personal Reading Plan//ZH',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${d}T000000Z`,
    `DTSTART;TZID=Asia/Shanghai:${d}T${hh}${mm}00`,
    `DURATION:PT20M`,
    'RRULE:FREQ=DAILY',
    `SUMMARY:📖 ${planTitle}`,
    'DESCRIPTION:每一天，都与真理同行。打开「同行读经」完成今日读经计划吧！',
    'BEGIN:VALARM',
    'TRIGGER:-PT0M',
    'ACTION:DISPLAY',
    `DESCRIPTION:${planTitle}`,
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR'
  ].join('\r\n');
}

/** 生成微信群可直接粘贴的今日读经接龙打卡文案 */
export function buildWechatCheckinText(plan, evalInfo, today = todayKey()) {
  const entry = evalInfo.todayEntry || evalInfo.todayOrFuturePendingEntry || evalInfo.nextPendingEntry;
  const rangesText = entry ? entry.segs.map((s) => s.label).join('、') : '今日已完成阅读';
  const m = Number(today.slice(5, 7));
  const d = Number(today.slice(8, 10));
  return [
    `📖 今日读经打卡（${m}月${d}日）`,
    `经文：${rangesText}`,
    `计划：《${plan.title}》第 ${entry ? entry.dayNumber : evalInfo.completedDaysCount} / ${evalInfo.totalDays} 天（已完成 ${evalInfo.percent}%）`
  ].join('\n');
}
