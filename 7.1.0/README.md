# Manna · 个人圣经阅读与读经计划（v7.1.0）

本目录完整保存 **「Manna · 个人圣经阅读与读经计划」v7.1.0** 的全部源代码、网页构建产物、66 卷《新标点和合本》离线圣经数据、属灵书库联网索引与 Android 原生容器工程。

---

## 一、v7.1.0 更新内容

1. **新增「纲要读经」分类栏与 5 套含每日纲要专题读经计划**：
   - 分类栏更新为：`全部` / `经典一年` / `纲要读经` / `每日一章` / `短期冲刺`。
   - **「纲要读经」共收录 6 套含每日纲要备注的计划**（均支持 1x 原速、倍速/天数调节、中途无损调速智能保留纲要、二维码分享与跟读）：
     1. 史百基圣经救赎史（363 天 · 1,189 章，**同时保留在「经典一年」中**）
     2. 大卫的宝藏专题（40 天 · 131 章）
     3. 列王先知智慧专题（120 天 · 412 章）
     4. 四福音合参主生平（40 天 · 89 章）
     5. 使徒保罗书信专题 · A版穿插使徒行传（38 天 · 115 章）
     6. 使徒保罗书信专题 · B版纯保罗13卷年代版（27 天 · 87 章）
2. **版本号统一升级至 `7.1.0`**（`versionCode: 710`、`?v=710`、SW 缓存 `tongxing-personal-shell-710`，并补充预缓存 `preset-plans-data.js`）。

---

## 二、目录结构

- `src/` — 前端完整源代码（`personal.html`、`personal-sw.js`、`personal.manifest.json`、`personal/*`、`data/bible/*`、`data/books/catalog.json`）
- `dist-web/` — 构建后的静态网页产物（同步输出至 `D:\7.1.0ios` 与 `manna-web-v7.1.0.zip`）
- `android-personal-app/` — Android 原生 WebView 容器源码与签名配置（包名 `com.tongxing.personal`，`v7.1.0`）
- `tools/` — Web 构建、APK 打包与本地预览脚本

---

## 三、常用构建与预览命令

```bash
# 1. 构建网页端 dist-web/（统一版本号 710）
node tools/build-personal-web.js --ver=710

# 2. 启动本地网页预览服务（默认端口 8788）
node tools/serve.js

# 3. 编译并签名轻量联网缓存版 Android APK（Manna_v7.1.0.apk）
node tools/build-personal-apk.js
```
