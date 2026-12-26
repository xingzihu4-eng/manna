#!/usr/bin/env node
/**
 * Manna v7.3.0 全平台四件套一键构建与打包脚本
 * 1. node tools/build-personal-web.js --ver=730
 * 2. node tools/build-personal-apk.js -> 打包 Manna_v7.3.0_release_apk.zip
 * 3. 基于 dist-web/（排除 data/books/index.html）打包 manna-web-v7.3.0-ios-nozoom.zip
 * 4. 同步 dist-web/ 至 iOS IPA Builder（排除 data/books/index.html，版本 7.3.0 / Build 730）打包 manna-ios-ipa-builder-v7.3.0.zip
 * 5. 打包完整工程源码快照 geren-7.3.0.zip（排除 _apk_personal_build/、_toolchain/ 及旧版本包）
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const VER = '7.3.8';
const BUILD = '738';

function ps(cmd) {
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], {
    cwd: ROOT,
    stdio: 'inherit'
  });
}

function zipDir(srcDir, outZip) {
  if (fs.existsSync(outZip)) fs.unlinkSync(outZip);
  ps(`Compress-Archive -Path "${srcDir}\\*" -DestinationPath "${outZip}" -Force`);
}

function copyFiltered(src, dst, filterFn) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const sp = path.join(src, entry.name);
    const dp = path.join(dst, entry.name);
    const rel = path.relative(src, sp).replace(/\\/g, '/');
    if (filterFn && !filterFn(rel, entry)) continue;
    if (entry.isDirectory()) copyFiltered(sp, dp, filterFn);
    else fs.copyFileSync(sp, dp);
  }
}

function main() {
  // 1. 同步 dist-web
  execFileSync(process.execPath, [path.join(ROOT, 'tools', 'build-personal-web.js'), `--ver=${BUILD}`], {
    cwd: ROOT,
    stdio: 'inherit'
  });

  // 2. 构建并签名 APK，打包 Manna_v7.3.0_release_apk.zip
  execFileSync(process.execPath, [path.join(ROOT, 'tools', 'build-personal-apk.js')], {
    cwd: ROOT,
    stdio: 'inherit'
  });
  const apkFile = path.join(ROOT, `Manna_v${VER}.apk`);
  const apkZip = path.join(ROOT, `Manna_v${VER}_release_apk.zip`);
  if (fs.existsSync(apkZip)) fs.unlinkSync(apkZip);
  ps(`Compress-Archive -Path "${apkFile}" -DestinationPath "${apkZip}" -Force`);

  // 3. 打包 manna-web-v7.3.0-ios-nozoom.zip（排除 data/books/index.html）
  const stageWeb = path.join(ROOT, '_stage_web_730');
  fs.rmSync(stageWeb, { recursive: true, force: true });
  copyFiltered(path.join(ROOT, 'dist-web'), stageWeb, (rel) => rel !== 'data/books/index.html');
  zipDir(stageWeb, path.join(ROOT, `manna-web-v${VER}-ios-nozoom.zip`));
  fs.rmSync(stageWeb, { recursive: true, force: true });

  // 4. 打包 manna-ios-ipa-builder-v7.3.0.zip（复用最近版本 IPA Builder 工程骨架并同步 dist-web 与版本号）
  const prevIosZip = ['manna-ios-ipa-builder-v7.2.3.zip', 'manna-ios-ipa-builder-v7.2.2.zip', 'manna-ios-ipa-builder-v7.2.1.zip']
    .map((n) => path.join(ROOT, n))
    .find((p) => fs.existsSync(p));
  if (prevIosZip) {
    const stageIos = path.join(ROOT, '_stage_ios_730');
    fs.rmSync(stageIos, { recursive: true, force: true });
    ps(`Expand-Archive -Path "${prevIosZip}" -DestinationPath "${stageIos}" -Force`);
    // 定位其中的 web 静态资源目录（含 personal.html）并替换为最新 dist-web（排除 data/books/index.html）
    const findWebDir = (dir) => {
      if (fs.existsSync(path.join(dir, 'personal.html'))) return dir;
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory()) {
          const hit = findWebDir(path.join(dir, e.name));
          if (hit) return hit;
        }
      }
      return null;
    };
    const webDir = findWebDir(stageIos);
    if (webDir) {
      fs.rmSync(webDir, { recursive: true, force: true });
      copyFiltered(path.join(ROOT, 'dist-web'), webDir, (rel) => rel !== 'data/books/index.html');
    }
    // 同步 plist / yml / pbxproj / json 中的版本号至 7.3.0 / 730
    const bumpIosVer = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) {
          if (p === webDir) continue;
          bumpIosVer(p);
        } else if (/\.(plist|pbxproj|yml|yaml|json|md|swift|txt|sh)$/i.test(e.name)) {
          const s = fs.readFileSync(p, 'utf8');
          const next = s.replace(/7\.2\.[1-9]/g, VER).replace(/\b72[1-9]\b/g, BUILD);
          if (next !== s) fs.writeFileSync(p, next, 'utf8');
        }
      }
    };
    bumpIosVer(stageIos);
    zipDir(stageIos, path.join(ROOT, `manna-ios-ipa-builder-v${VER}.zip`));
    fs.rmSync(stageIos, { recursive: true, force: true });
  }

  // 5. 打包完整工程源码快照 geren-7.3.0.zip
  const stageSrc = path.join(ROOT, '_stage_geren_730');
  fs.rmSync(stageSrc, { recursive: true, force: true });
  const skipTop = new Set(['_apk_personal_build', '_toolchain', '_stage_web_730', '_stage_ios_730', '_stage_geren_730']);
  for (const e of fs.readdirSync(ROOT, { withFileTypes: true })) {
    if (skipTop.has(e.name)) continue;
    if (/\.(zip|apk|idsig)$/i.test(e.name)) continue;
    const sp = path.join(ROOT, e.name);
    const dp = path.join(stageSrc, e.name);
    if (e.isDirectory()) copyFiltered(sp, dp);
    else fs.copyFileSync(sp, dp);
  }
  zipDir(stageSrc, path.join(ROOT, `geren-${VER}.zip`));
  fs.rmSync(stageSrc, { recursive: true, force: true });

  // 输出 4 个发行包路径与大小
  for (const name of [
    `Manna_v${VER}_release_apk.zip`,
    `manna-web-v${VER}-ios-nozoom.zip`,
    `manna-ios-ipa-builder-v${VER}.zip`,
    `geren-${VER}.zip`
  ]) {
    const p = path.join(ROOT, name);
    if (fs.existsSync(p)) {
      const mb = (fs.statSync(p).size / (1024 * 1024)).toFixed(2);
      console.log(`OK: ${p} (${mb} MB, ${fs.statSync(p).size} bytes)`);
    }
  }
}

main();
