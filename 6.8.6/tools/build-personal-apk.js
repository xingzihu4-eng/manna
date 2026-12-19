/**
 * 独立构建「同行读经 · 个人圣经阅读与读经计划」原生 Android APK（包名 com.tongxing.personal）：
 * 与 Manna 小组打卡版（com.tongxing.dujing）完全独立、互不覆盖，可在同一台手机/平板共存安装。
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const TC_DIR = path.join(ROOT, '_toolchain');
const BUILD_DIR = path.join(ROOT, '_apk_personal_build');
const APP_DIR = path.join(ROOT, 'android-personal-app');
const DIST_WEB = path.join(ROOT, 'dist-web');
const APK_NAME = 'Manna_v6.5.7.apk';
const OUT_APK = path.join(ROOT, APK_NAME);

// 仅打包个人圣经阅读与读经计划所需资产（完整内置 66 卷《新标点和合本》JSON，剔除 Manna 群聊 OCR 大模型）
const PERSONAL_APK_ALLOW_ENTRIES = new Set([
  'personal.html',
  'personal.manifest.json',
  'personal',
  'data'
]);

function findFile(dir, targetName) {
  if (!fs.existsSync(dir)) return null;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findFile(full, targetName);
      if (found) return found;
    } else if (entry.name.toLowerCase() === targetName.toLowerCase()) {
      return full;
    }
  }
  return null;
}

function copyDirFiltered(src, dst, isRoot = false) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (isRoot && !PERSONAL_APK_ALLOW_ENTRIES.has(entry.name)) continue;
    if (entry.name.toLowerCase().endsWith('.apk') || entry.name.toLowerCase().endsWith('.idsig')) continue;
    const sp = path.join(src, entry.name);
    const dp = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDirFiltered(sp, dp, false);
    else fs.copyFileSync(sp, dp);
  }
}

function collectFiles(dir, ext) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectFiles(full, ext));
    else if (full.endsWith(ext)) out.push(full);
  }
  return out;
}

/** 使用 JDK Graphics2D 绘制与 Manna 明显区分的墨绿暖金圣经专属桌面图标 */
function generatePersonalIcons(javaExe) {
  const iconJava = path.join(BUILD_DIR, '_GenPersonalIcon.java');
  fs.writeFileSync(iconJava, `
import java.awt.*;
import java.awt.geom.*;
import java.awt.image.BufferedImage;
import java.io.File;
import javax.imageio.ImageIO;

public class _GenPersonalIcon {
  public static void main(String[] args) throws Exception {
    for (int i = 0; i < args.length; i += 2) {
      int sz = Integer.parseInt(args[i]);
      File out = new File(args[i + 1]);
      out.getParentFile().mkdirs();

      BufferedImage img = new BufferedImage(sz, sz, BufferedImage.TYPE_INT_ARGB);
      Graphics2D g = img.createGraphics();
      g.setRenderingHint(RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON);
      g.setRenderingHint(RenderingHints.KEY_RENDERING, RenderingHints.VALUE_RENDER_QUALITY);

      // 深墨绿渐变背景
      GradientPaint bgGrad = new GradientPaint(0, 0, new Color(0x2B, 0x5B, 0x4C), sz, sz, new Color(0x1B, 0x3D, 0x32));
      g.setPaint(bgGrad);
      g.fillRect(0, 0, sz, sz);

      // 中心暖金柔光
      float cx = sz * 0.5f, cy = sz * 0.46f;
      RadialGradientPaint glow = new RadialGradientPaint(
        cx, cy, sz * 0.46f,
        new float[]{0f, 1f},
        new Color[]{new Color(235, 200, 140, 75), new Color(37, 79, 66, 0)}
      );
      g.setPaint(glow);
      g.fillRect(0, 0, sz, sz);

      // 暖白展开圣经左右书页
      double s = sz / 192.0;
      g.setColor(new Color(0xFF, 0xFA, 0xF0));
      Path2D book = new Path2D.Double();
      book.moveTo(40 * s, 56 * s);
      book.quadTo(68 * s, 48 * s, 96 * s, 66 * s);
      book.quadTo(124 * s, 48 * s, 152 * s, 56 * s);
      book.lineTo(152 * s, 136 * s);
      book.quadTo(124 * s, 128 * s, 96 * s, 144 * s);
      book.quadTo(68 * s, 128 * s, 40 * s, 136 * s);
      book.closePath();
      g.fill(book);

      // 书页外描边与经文横线装饰
      g.setStroke(new BasicStroke((float)(2.4 * s), BasicStroke.CAP_ROUND, BasicStroke.JOIN_ROUND));
      g.setColor(new Color(0xD8, 0xCC, 0xB8));
      g.draw(book);

      g.setColor(new Color(0xD5, 0xC9, 0xB6));
      g.setStroke(new BasicStroke((float)(3.2 * s), BasicStroke.CAP_ROUND, BasicStroke.JOIN_ROUND));
      for (int k = 0; k < 3; k++) {
        double yOff = (78 + k * 15) * s;
        g.draw(new Line2D.Double(54 * s, yOff, 82 * s, yOff + 4 * s));
        g.draw(new Line2D.Double(110 * s, yOff + 4 * s, 138 * s, yOff));
      }

      // 暖金色书脊中线与丝带书签
      g.setColor(new Color(0xB8, 0x8C, 0x54));
      g.setStroke(new BasicStroke((float)(5.2 * s), BasicStroke.CAP_ROUND, BasicStroke.JOIN_ROUND));
      g.draw(new Line2D.Double(96 * s, 66 * s, 96 * s, 144 * s));

      Path2D ribbon = new Path2D.Double();
      ribbon.moveTo(114 * s, 126 * s);
      ribbon.lineTo(126 * s, 129 * s);
      ribbon.lineTo(126 * s, 158 * s);
      ribbon.lineTo(120 * s, 150 * s);
      ribbon.lineTo(114 * s, 158 * s);
      ribbon.closePath();
      g.fill(ribbon);

      g.dispose();
      ImageIO.write(img, "png", out);
    }
  }
}
`, 'utf8');

  execFileSync(javaExe, [
    iconJava,
    '432', path.join(APP_DIR, 'res', 'mipmap-xxxhdpi', 'ic_launcher.png'),
    '324', path.join(APP_DIR, 'res', 'mipmap-xxhdpi', 'ic_launcher.png'),
    '192', path.join(APP_DIR, 'res', 'mipmap-xhdpi', 'ic_launcher.png')
  ], { stdio: 'inherit' });
}

(function main() {
  const javaExe = findFile(path.join(TC_DIR, 'jdk'), 'java.exe');
  const javacExe = findFile(path.join(TC_DIR, 'jdk'), 'javac.exe');
  const keytoolExe = findFile(path.join(TC_DIR, 'jdk'), 'keytool.exe');
  const aapt2Exe = findFile(path.join(TC_DIR, 'build-tools'), 'aapt2.exe');
  const zipalignExe = findFile(path.join(TC_DIR, 'build-tools'), 'zipalign.exe');
  const d8Jar = findFile(path.join(TC_DIR, 'build-tools'), 'd8.jar');
  const apksignerJar = findFile(path.join(TC_DIR, 'build-tools'), 'apksigner.jar');
  const androidJar = findFile(path.join(TC_DIR, 'platform'), 'android.jar');

  for (const [k, v] of Object.entries({ javaExe, javacExe, keytoolExe, aapt2Exe, zipalignExe, d8Jar, apksignerJar, androidJar })) {
    if (!v) throw new Error(`未找到构建工具: ${k}`);
  }

  fs.rmSync(BUILD_DIR, { recursive: true, force: true });
  const genDir = path.join(BUILD_DIR, 'gen');
  const classesDir = path.join(BUILD_DIR, 'classes');
  const dexDir = path.join(BUILD_DIR, 'dex');
  const assetsDir = path.join(BUILD_DIR, 'assets');
  for (const d of [genDir, classesDir, dexDir, assetsDir]) fs.mkdirSync(d, { recursive: true });

  console.log('0/5 使用自定义 Manna 应用图标（跳过旧版自动覆盖）...');
  const iconTargets = [
    path.join(APP_DIR, 'res/mipmap-xhdpi/ic_launcher.png'),
    path.join(APP_DIR, 'res/mipmap-xxhdpi/ic_launcher.png'),
    path.join(APP_DIR, 'res/mipmap-xxxhdpi/ic_launcher.png')
  ];
  if (iconTargets.some((p) => !fs.existsSync(p))) {
    generatePersonalIcons(javaExe);
  }

  copyDirFiltered(DIST_WEB, assetsDir, true);

  console.log('1/5 编译 Android 图标与清单资源...');
  const resZip = path.join(BUILD_DIR, 'resources.zip');
  execFileSync(aapt2Exe, ['compile', '--dir', path.join(APP_DIR, 'res'), '-o', resZip], { stdio: 'inherit' });

  const unalignedApk = path.join(BUILD_DIR, 'unaligned.apk');
  execFileSync(aapt2Exe, [
    'link',
    '-I', androidJar,
    '--manifest', path.join(APP_DIR, 'AndroidManifest.xml'),
    '-A', assetsDir,
    '--java', genDir,
    '-o', unalignedApk,
    resZip
  ], { stdio: 'inherit' });

  console.log('2/5 编译原生 Android 容器代码...');
  const javaSources = [
    ...collectFiles(genDir, '.java'),
    ...collectFiles(path.join(APP_DIR, 'src'), '.java')
  ];
  execFileSync(javacExe, [
    '--release', '8',
    '-encoding', 'UTF-8',
    '-cp', androidJar,
    '-d', classesDir,
    ...javaSources
  ], { stdio: 'inherit' });

  console.log('3/5 转换 DEX 字节码并写入 APK...');
  const classFiles = collectFiles(classesDir, '.class');
  execFileSync(javaExe, [
    '-cp', d8Jar,
    'com.android.tools.r8.D8',
    '--lib', androidJar,
    '--min-api', '24',
    '--output', dexDir,
    ...classFiles
  ], { stdio: 'inherit' });

  const classesDex = path.join(dexDir, 'classes.dex');
  execFileSync('python', [
    '-c',
    `import zipfile, sys; z=zipfile.ZipFile(sys.argv[1],'a',compression=zipfile.ZIP_DEFLATED); z.write(sys.argv[2],'classes.dex'); z.close()`,
    unalignedApk,
    classesDex
  ], { stdio: 'inherit' });

  console.log('4/5 执行 4 字节对齐 (zipalign)...');
  const alignedApk = path.join(BUILD_DIR, 'aligned.apk');
  execFileSync(zipalignExe, ['-f', '-p', '4', unalignedApk, alignedApk], { stdio: 'inherit' });

  console.log('5/5 签名 APK (v2 + v3) 并校验...');
  const keystore = path.join(APP_DIR, 'tongxing-personal-release.jks');
  const ksPass = process.env.MANNA_KS_PASS || 'CHANGE_ME';
  if (!fs.existsSync(keystore)) {
    execFileSync(keytoolExe, [
      '-genkeypair',
      '-v',
      '-keystore', keystore,
      '-storepass', ksPass,
      '-keypass', ksPass,
      '-alias', 'tongxing_personal',
      '-keyalg', 'RSA',
      '-keysize', '2048',
      '-validity', '10000',
      '-dname', 'CN=Tongxing Personal, OU=Bible, O=Tongxing, L=CN, S=CN, C=CN'
    ], { stdio: 'inherit' });
  }

  const signedTmpApk = path.join(BUILD_DIR, 'signed.apk');
  execFileSync(javaExe, [
    '-jar', apksignerJar,
    'sign',
    '--ks', keystore,
    '--ks-key-alias', 'tongxing_personal',
    '--ks-pass', 'pass:' + ksPass,
    '--key-pass', 'pass:' + ksPass,
    '--v1-signing-enabled', 'true',
    '--v2-signing-enabled', 'true',
    '--v3-signing-enabled', 'true',
    '--out', signedTmpApk,
    alignedApk
  ], { stdio: 'inherit' });

  const verifyOut = execFileSync(javaExe, [
    '-jar', apksignerJar,
    'verify',
    '--verbose',
    signedTmpApk
  ], { encoding: 'utf8' });
  console.log(verifyOut.trim());

  fs.copyFileSync(signedTmpApk, OUT_APK);
  const idsigTmp = signedTmpApk + '.idsig';
  if (fs.existsSync(idsigTmp)) {
    fs.copyFileSync(idsigTmp, OUT_APK + '.idsig');
  }

  fs.rmSync(BUILD_DIR, { recursive: true, force: true });

  // 同步复制到 dist-web/ 供手机浏览器直接下载
  fs.copyFileSync(OUT_APK, path.join(DIST_WEB, APK_NAME));
  fs.copyFileSync(OUT_APK, path.join(DIST_WEB, 'tongxing-personal.apk'));

  const sizeMb = (fs.statSync(OUT_APK).size / 1048576).toFixed(2);
  console.log(`\n个人圣经版 APK 构建成功: ${OUT_APK} (${sizeMb} MB)`);
})();
