/**
 * 统一系统状态栏与沉浸式阅读安全高度控制器（v6.8.4）
 * 供属灵书籍阅读器（books-view.js）与圣经阅读器（reader-view.js）共用：
 * - 阅读期间全程保持 edge-to-edge 视口尺寸恒定（不切换 setDecorFitsSystemWindows），
 *   轻点屏幕弹出/收起控制栏与系统状态栏时仅通过浮层滑入滑出（伸缩），正文零跳动、零重排
 * - 顶部挖孔/刘海区始终以当前阅读主题背景色无缝填充，绝不出现黑条
 * - 退出阅读页立即恢复系统状态栏与常规窗口布局
 */

const THEME_BAR_STYLES = {
  paper: { bg: '#f6f5f0', darkIcons: true },
  warmpaper: { bg: '#fbf7ec', darkIcons: true },
  sepia: { bg: '#f4ecd8', darkIcons: true },
  green: { bg: '#e3eddf', darkIcons: true },
  night: { bg: '#181c1a', darkIcons: false }
};

let statusBarMetricsInitialized = false;

export function getThemeStatusBarStyle(themeName) {
  const key = themeName || document.documentElement?.getAttribute('data-theme') || 'warmpaper';
  return THEME_BAR_STYLES[key] || THEME_BAR_STYLES.warmpaper;
}

/** 初始化真实系统状态栏高度（CSS px），写入 --app-status-bar-height */
export function initStatusBarMetrics() {
  if (statusBarMetricsInitialized) return;
  statusBarMetricsInitialized = true;
  try {
    let px = 0;
    if (window.AndroidHost && typeof window.AndroidHost.getStatusBarHeightPx === 'function') {
      const v = Number(window.AndroidHost.getStatusBarHeightPx());
      if (Number.isFinite(v) && v > 0 && v < 120) px = Math.round(v);
    }
    if (px > 0) {
      document.documentElement.style.setProperty('--app-status-bar-height', `${px}px`);
    }
  } catch {}
}

function callNativeReaderFullscreen(inReader, hidden, bgHex, darkIcons) {
  // 1. 优先调用 v6.8.4 零跳动原生全屏接口（阅读全程保持视口恒定，仅显隐状态栏）
  try {
    if (window.AndroidHost && typeof window.AndroidHost.setReaderFullscreen === 'function') {
      window.AndroidHost.setReaderFullscreen(Boolean(inReader), Boolean(hidden), bgHex, Boolean(darkIcons));
      return;
    }
  } catch {}

  // 2. 兼容 v6.6.9–v6.8.4 原生接口
  try {
    if (window.AndroidHost && typeof window.AndroidHost.setImmersiveStatusBar === 'function') {
      window.AndroidHost.setImmersiveStatusBar(Boolean(inReader && hidden), bgHex, Boolean(darkIcons));
      return;
    }
  } catch {}

  // 3. 兼容更旧版 AndroidHost（仅支持着色）
  try {
    if (window.AndroidHost && typeof window.AndroidHost.setStatusBar === 'function') {
      window.AndroidHost.setStatusBar(bgHex, Boolean(darkIcons));
    }
  } catch {}

  // 4. 兼容 Capacitor StatusBar 插件
  try {
    const capSb = window.Capacitor?.Plugins?.StatusBar;
    if (capSb) {
      if (inReader && hidden && typeof capSb.hide === 'function') {
        capSb.hide().catch(() => {});
      } else if ((!inReader || !hidden) && typeof capSb.show === 'function') {
        capSb.show().catch(() => {});
      }
      if (typeof capSb.setStyle === 'function') {
        capSb.setStyle({ style: darkIcons ? 'LIGHT' : 'DARK' }).catch(() => {});
      }
      if (typeof capSb.setBackgroundColor === 'function') {
        capSb.setBackgroundColor({ color: bgHex }).catch(() => {});
      }
    }
  } catch {}
}

/**
 * 同步阅读器的系统状态栏显隐与顶部防遮挡安全高度：
 * - active=true, controlsOpen=false -> 沉浸阅读，隐藏系统状态栏，正文位置恒定
 * - active=true, controlsOpen=true  -> 浮层伸缩展开 + 系统状态栏滑出覆盖顶部，正文保持 0px 位移
 * - active=false                    -> 退出阅读，恢复常规窗口与系统状态栏
 */
export function setReaderImmersiveState({ active = false, controlsOpen = false, theme = '' } = {}) {
  initStatusBarMetrics();
  const { bg, darkIcons } = getThemeStatusBarStyle(theme);
  const root = document.documentElement;
  const body = document.body;

  if (!active) {
    if (body) {
      body.classList.remove('reader-immersive-active', 'reader-sysbar-hidden', 'reader-sysbar-shown');
    }
    if (root) {
      root.style.setProperty('--active-status-bar-height', '0px');
      root.style.setProperty('--reader-top-inset', '0px');
    }
    callNativeReaderFullscreen(false, false, bg, darkIcons);
    return;
  }

  const shouldHideSysBar = !controlsOpen;
  if (body) {
    body.classList.add('reader-immersive-active');
    body.classList.toggle('reader-sysbar-hidden', shouldHideSysBar);
    body.classList.toggle('reader-sysbar-shown', !shouldHideSysBar);
  }
  if (root) {
    const insetExpr = 'max(var(--app-status-bar-height, 0px), env(safe-area-inset-top, 0px))';
    // 阅读期间顶部安全区恒定不变，确保点击屏幕呼出/收起菜单时文字绝对零跳动
    root.style.setProperty('--reader-top-inset', insetExpr);
    root.style.setProperty('--active-status-bar-height', shouldHideSysBar ? '0px' : insetExpr);
  }
  callNativeReaderFullscreen(true, shouldHideSysBar, bg, darkIcons);
}
