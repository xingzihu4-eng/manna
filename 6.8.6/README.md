# 同行读经 · 个人圣经阅读与读经计划（v6.0.1）

本目录完整保存 **「同行读经 · 个人圣经阅读与读经计划」v6.0.1** 的全部源代码、网页构建产物、66 卷和合本离线圣经数据、Android 原生容器工程以及相关网址清单。

---

## 一、相关网址汇总

| 类别 | 网址 | 说明 |
| :--- | :--- | :--- |
| **公网生产网址（个人版）** | https://tongxing-dujing-bible.netlify.app/personal.html | Netlify 线上个人圣经阅读版入口（最近一次线上发布时间：`2026-12-07`，尚未同步 `2026-12-08` 的 v6.0.1 最新改动；如需同步，将本目录 `dist-web/` 重新发布到 Netlify 即可） |
| **公网部署快照链接** | https://6b161a342b9730fbaec5e053--tongxing-dujing-bible.netlify.app/personal.html | Netlify 当前生产部署（`6b161a342b9730fbaec5e053`）固定访问地址 |
| **同站点主页（Manna OCR 版）** | https://tongxing-dujing-bible.netlify.app/ | 同 Netlify 站点根路径 |
| **Netlify 项目管理后台** | https://app.netlify.com/projects/tongxing-dujing-bible | Site ID：`2b6ebb9c-557f-4665-a69d-2b27d9e85acf` |
| **本地预览网址** | http://localhost:8788/personal.html | 在本目录运行 `node tools/serve.js` 后访问（包含最新 `2026-12-08` v6.0.1 全部功能） |
| **局域网手机/平板预览** | `http://<本机局域网IP>:8788/personal.html` | 运行 `node tools/serve.js` 时控制台会自动打印可用局域网 IP |
| **Android APK 内置虚拟网址** | `https://appassets.local/personal.html` | 原生安卓容器中 `WebView` 映射离线 `assets/` 的虚拟 HTTPS 地址 |
| **项目早期起源网址（参考）** | https://tongxing-dujing-jielong.orangehinny25.chatgpt.site | 早期最初版本线上站点 |

---

## 二、目录与源代码结构

### 1. 前端核心源码（`src/`）
- `src/personal.html` — 个人版主页面壳、侧边/底部导航、四套主题预热与资源迁移脚本（版本标记 `20261208a`）
- `src/personal-sw.js` — PWA Service Worker（壳资源 `tongxing-personal-shell-v12` + 圣经数据 `tongxing-personal-bible-v6`）
- `src/personal.manifest.json` — PWA 应用清单配置
- `src/personal/`（共 10 个核心模块）：
  - `personal-app.js` — 主控制器（今日灵修、多计划垂直并列、完整日程分页、调速/跳天、极简复制与 5 列网格手动登记）
  - `personal.css` — 四套护眼主题（纸白 / 暖纸 / 米黄 / 夜间）及手机/平板全屏响应式样式
  - `reader-view.js` — 沉浸式阅读器、章末非悬浮打卡（自由阅读与计划阅读统一生效）、独立行距/字间距设置与 5 列卷章选择器
  - `plan-engine.js` — 读经计划排程算法引擎（倍速调整、剩余天数/每日章数重算、跳天对齐）
  - `plan-methods.js` — 多样化读经方法模板与自定义计划生成
  - `plan-catalog.js` — 经典内置读经计划目录
  - `storage.js` — 本地存储层（`localStorage` 读写、备份导出/导入、设置持久化）
  - `books-meta.js` — 66 卷书卷元数据与极简打卡格式输出
  - `bible-db.js` — 分卷 JSON 懒加载、IndexedDB 离线缓存与全文检索引擎
  - `share-card.js` — 经文金句分享卡片生成
- `src/data/bible/`（共 67 个文件）：
  - `01_gen.json` ～ `66_rev.json`：完整 66 卷《新标点和合本》圣经数据
  - `index.json`：全书章节字数与节数索引

### 2. 网页构建产物（`dist-web/`）
- 包含可直接部署到静态托管平台（Netlify / Vercel / Cloudflare Pages / Nginx）或本地预览的个人版全量网页文件：`personal.html`、`personal-sw.js`、`personal.manifest.json`、`personal/*` 与 `data/bible/*`。

### 3. Android 原生容器源码（`android-personal-app/`，版本 `6.0.1` / `versionCode: 601`）
- `android-personal-app/AndroidManifest.xml` — 包名 `com.tongxing.personal`，版本号 `6.0.1`
- `android-personal-app/src/com/tongxing/personal/MainActivity.java` — 原生 WebView 离线容器、状态栏联动、`AndroidHost` 剪贴板/导出桥接与文件选择器
- `android-personal-app/src/com/tongxing/personal/ExportProvider.java` — 备份文件导出与系统分享 `FileProvider`
- `android-personal-app/res/` — 个人版专属墨绿暖金桌面图标（`xhdpi` / `xxhdpi` / `xxxhdpi`）

### 4. 工具与自动化验收脚本（`tools/`）
- `tools/serve.js` — 启动本地与局域网 Gzip 静态服务器（默认监听 `8788` 端口）
- `tools/build-personal-apk.js` — 个人版 Android APK 打包脚本（输出 `同行读经_个人版_v6.0.1.apk`）
- `tools/verify-v610-all9.js` — 手机端与平板端（768px / 1024px）9 项优化自动化验收脚本
- 其他配套脚本：`build.js`、`verify-personal.js`、`verify-plans-upgrade.js`、`verify-speed-and-methods.js` 等

---

## 三、常用命令

```bash
# 启动本地网页预览服务（默认端口 8788）
node tools/serve.js
# 打开：http://localhost:8788/personal.html
```