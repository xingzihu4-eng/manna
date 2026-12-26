# Manna · 个人圣经阅读与读经计划（v7.3.8）

本目录完整保存 **「Manna · 个人圣经阅读与读经计划」v7.3.8** 的全部源代码、网页构建产物、66 卷《和合本》离线圣经数据（精读圣经版全本经文与小标题 + 全本诗体短行/诗节/诗题/细拉排版 + 恢复全本专名下划线 + 新约引用旧约离线索引）、属灵书库联网索引与 Android 原生容器工程。

---

## 一、v7.3.8 更新内容

1. **彻底根治新约引用旧约小圆圈（`○`）在章中、行尾与章尾偶发点不开的问题**：
   - **修复移动端合成 `click` 穿透秒关弹窗**：在 `src/personal/personal-app.js` 的 `openModal` 遮罩点击事件中增加 `380ms` 防穿透保护，杜绝 `touchend` 打开底部抽屉弹窗后紧随其后的合成 `click` 命中遮罩导致弹窗“秒开秒关”；同时将 `.modal-mask` 层级提升至 `z-index: 1350`；
   - **放宽 `○` 按钮手势抖动容错并新增 `16px` 邻近坐标热区**：在 `src/personal/reader-view.js` 中新增 `findNearestQuoteBtn`（等效 `56×56px` 有效触摸热区且不与其他行内元素冲突），起手命中 `○` 时容许 `<= 20px` 拇指微动与 `< 800ms` 轻按而不被 `5px` `directionLock` 吞掉，并用精准同按钮合成 `click` 去重替代全局 350ms 节流；
   - **修复 `src/personal.html` 全局防双击脚本**：为 `e.target` 补充 `TextNode -> parentElement` 转换并将 `[data-ot-quote]` 等行内按钮加入白名单，彻底避免 iOS WebKit 误拦截；
   - **加固 `openOtQuotePreviewSheet`**：打开弹窗时主动收起浮层顶底栏，加载异常或索引缺失时给出明确可见提示而非静默无响应；移除易跨行抢占的 `.cuv-ot-quote-btn::after { inset: -8px }` 并优化按钮至 `24×24px`。
2. **版本号统一升级至 `7.3.8`**（`versionCode: 738`、`?v=738`、`cunp-html-738`、`tongxing-personal-shell-738`、`APP_BUILD_TAG = "738"`、`Manna_v7.3.8.apk`），100% 向下兼容历史本地数据（`tongxing-personal-v2`、`tongxing-reading-v1`）。

---

## 二、目录结构

- `src/` — 前端完整源代码（`personal.html`、`personal-sw.js`、`personal.manifest.json`、`personal/*`、`data/bible/*`、`data/books/catalog.json`）
- `dist-web/` — 构建后的静态网页产物（同步输出纯净 iOS 无缩放 Web 包与 iOS IPA Builder 包）
- `android-personal-app/` — Android 原生 WebView 容器源码与正式签名配置（包名 `com.tongxing.personal`，`v7.3.8`）
- `tools/` — Web 构建、APK 打包与本地预览脚本
