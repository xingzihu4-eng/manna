/**
 * 全局引用计数滚动锁管理器（v6.8.4）
 * 用于彻底杜绝弹窗、抽屉、二级子页面滑动时底层母页面跟着上下滚动（滚动穿透）
 * 支持多层弹层叠加打开与依次关闭，关闭归零后精准还原母页面原滚动位置
 */

let lockCount = 0;
let savedScrollY = 0;
let savedBodyTop = '';
let savedBodyPos = '';
let savedBodyWidth = '';
let savedBodyLeft = '';
let savedBodyRight = '';

function isScrollableEl(el) {
  if (!el || el === document.body || el === document.documentElement) return false;
  const st = window.getComputedStyle(el);
  const oy = st.overflowY;
  return (oy === 'auto' || oy === 'scroll' || oy === 'overlay') && el.scrollHeight > el.clientHeight + 1;
}

function findScrollableAncestor(target, boundaryEl, selectors) {
  if (!target) return null;
  // v6.8.4：优先自内向外查找真正可纵向滚动的最近祖先（如弹窗内的 .picker-swipe-pane），防止外层不溢出的 .modal-body 截断导致内层无法滑动
  let cur = target.nodeType === 1 ? target : target.parentElement;
  while (cur && cur !== boundaryEl && cur !== document.body) {
    if (isScrollableEl(cur)) return cur;
    cur = cur.parentElement;
  }
  if (selectors && target.closest) {
    const matched = target.closest(selectors);
    if (matched && boundaryEl.contains(matched)) return matched;
  }
  return null;
}

export const ScrollLockManager = {
  get count() {
    return lockCount;
  },

  lock() {
    lockCount += 1;
    if (lockCount !== 1) return lockCount;
    if (typeof document === 'undefined' || !document.body) return lockCount;

    const docEl = document.documentElement;
    const body = document.body;
    // 若页面当前已在圣经/属灵书籍全屏沉浸阅读容器内，不改 body position:fixed 以免阅读器 viewport 抖动，只加溢出锁
    const isImmersiveReader = body.classList.contains('reader-immersive-active');
    savedScrollY = window.scrollY || docEl.scrollTop || body.scrollTop || 0;

    docEl.classList.add('global-scroll-locked');
    body.classList.add('global-scroll-locked');

    if (!isImmersiveReader) {
      savedBodyPos = body.style.position;
      savedBodyTop = body.style.top;
      savedBodyWidth = body.style.width;
      savedBodyLeft = body.style.left;
      savedBodyRight = body.style.right;
      body.style.position = 'fixed';
      body.style.top = `-${savedScrollY}px`;
      body.style.left = '0';
      body.style.right = '0';
      body.style.width = '100%';
    }
    return lockCount;
  },

  unlock() {
    if (lockCount <= 0) {
      lockCount = 0;
      return 0;
    }
    lockCount -= 1;
    if (lockCount !== 0) return lockCount;
    if (typeof document === 'undefined' || !document.body) return 0;

    const docEl = document.documentElement;
    const body = document.body;
    const wasFixed = body.style.position === 'fixed';

    docEl.classList.remove('global-scroll-locked');
    body.classList.remove('global-scroll-locked');

    if (wasFixed) {
      body.style.position = savedBodyPos;
      body.style.top = savedBodyTop;
      body.style.width = savedBodyWidth;
      body.style.left = savedBodyLeft;
      body.style.right = savedBodyRight;
      window.scrollTo(0, savedScrollY);
    }
    return 0;
  },

  /**
   * 为任意全屏子页/弹窗/抽屉容器绑定防穿透 touchmove 边界拦截
   * @param {HTMLElement} overlayEl 遮罩层或子页根容器
   * @param {string} [scrollSelectors] 内部允许纵向滚动的选择器（逗号分隔）
   */
  bindTouchGuard(overlayEl, scrollSelectors = '.picker-swipe-pane, .modal-body, .book-toc-list, .inbook-search-body, .books-search-page-body') {
    if (!overlayEl || overlayEl.dataset.scrollGuardBound === '1') return;
    overlayEl.dataset.scrollGuardBound = '1';
    let startY = 0;
    let startX = 0;

    overlayEl.addEventListener(
      'touchstart',
      (ev) => {
        if (ev.touches && ev.touches.length === 1) {
          startY = ev.touches[0].clientY;
          startX = ev.touches[0].clientX;
        }
      },
      { passive: true }
    );

    overlayEl.addEventListener(
      'touchmove',
      (ev) => {
        if (!ev.touches || ev.touches.length !== 1) return;
        const curY = ev.touches[0].clientY;
        const curX = ev.touches[0].clientX;
        const dy = curY - startY;
        const dx = curX - startX;

        // 允许水平滚动区域（如横向标签栏）正常左右滑
        if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 6) return;

        // 允许表单滑块 range 拖动
        if (ev.target && ev.target.tagName === 'INPUT' && ev.target.type === 'range') return;

        const scroller = findScrollableAncestor(ev.target, overlayEl, scrollSelectors);
        if (!scroller) {
          ev.preventDefault();
          return;
        }
        const canScroll = scroller.scrollHeight > scroller.clientHeight + 1;
        if (!canScroll) {
          ev.preventDefault();
          return;
        }
        const atTop = scroller.scrollTop <= 0;
        const atBottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1;
        if ((atTop && dy > 0) || (atBottom && dy < 0)) {
          ev.preventDefault();
        }
      },
      { passive: false }
    );
  }
};

if (typeof window !== 'undefined') {
  window.ScrollLockManager = ScrollLockManager;
}
