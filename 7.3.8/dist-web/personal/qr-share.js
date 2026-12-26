/**
 * 同行共读 · 纯本地离线二维码生成、高清分享海报绘制与多轮相册识别模块
 * - 100% 本地离线运行，严禁发起任何外部网络请求
 * - 依赖本地打包库：./vendor/qrcode.js、./vendor/jsqr.js
 */
import qrcode from './vendor/qrcode.js?v=738';
import jsQR from './vendor/jsqr.js?v=738';
import { shareOrDownloadImage } from './share-card.js?v=738';

/** 按最大宽度将文本折行（兼容中英文） */
function wrapTextLines(ctx, text, maxWidth, maxLines = 2) {
  const str = String(text || '').trim();
  if (!str) return ['同行读经计划'];
  const lines = [];
  let cur = '';
  for (const ch of str) {
    const test = cur + ch;
    if (ctx.measureText(test).width > maxWidth && cur) {
      lines.push(cur);
      cur = ch;
      if (lines.length >= maxLines) break;
    } else {
      cur = test;
    }
  }
  if (cur && lines.length < maxLines) {
    lines.push(cur);
  } else if (lines.length === maxLines && cur) {
    // 若超出最大行数，末尾加省略号
    let last = lines[maxLines - 1];
    while (last.length > 1 && ctx.measureText(last + '…').width > maxWidth) {
      last = last.slice(0, -1);
    }
    lines[maxLines - 1] = last + '…';
  }
  return lines;
}

/** 构造二维码矩阵（优先 Q 容错，较长时自动使用 M 容错，保证低密度高容错） */
export function buildQrMatrix(payloadText) {
  const text = String(payloadText || '');
  const tryLevels = text.length <= 150 ? ['Q', 'M', 'L'] : ['M', 'L'];
  let lastErr = null;
  for (const ecc of tryLevels) {
    try {
      const qr = qrcode(0, ecc);
      qr.addData(text, 'Byte');
      qr.make();
      return { qr, ecc, moduleCount: qr.getModuleCount() };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('二维码生成失败：计划数据过长');
}

/**
 * 绘制高清「同行共读计划共享卡片」（PNG）
 * @param {object} summary - getPlanShareSummary(plan) 返回的摘要对象
 * @param {string} qrPayload - encodePlanQrCode(plan) 生成的 TXDJ1:... 协议串
 * @returns {Promise<{dataUrl: string, blob: Blob, qrPayload: string, moduleCount: number, ecc: string}>}
 */
export async function renderPlanQrPoster(summary, qrPayload) {
  const { qr, ecc, moduleCount } = buildQrMatrix(qrPayload);

  // 超长日期范围导致二维码密度较高时自动提升画布分辨率，确保微信转发与相册导入依然清晰锐利
  const dense = moduleCount >= 65;
  const W = dense ? 1200 : 960;
  const H = dense ? 1560 : 1320;
  const cvs = document.createElement('canvas');
  cvs.width = W;
  cvs.height = H;
  const ctx = cvs.getContext('2d');

  const serifFont = '"Songti SC", "Noto Serif SC", "STSong", Georgia, serif';
  const sansFont = '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';

  // 1. 暖纸外背景
  ctx.fillStyle = '#F3ECE0';
  ctx.fillRect(0, 0, W, H);

  // 2. 主白色圆角卡片
  const pad = 44;
  const cardX = pad;
  const cardY = pad;
  const cardW = W - pad * 2;
  const cardH = H - pad * 2;

  ctx.save();
  ctx.shadowColor = 'rgba(46, 42, 39, 0.08)';
  ctx.shadowBlur = 28;
  ctx.shadowOffsetY = 10;
  ctx.fillStyle = '#FFFEFA';
  ctx.beginPath();
  ctx.roundRect(cardX, cardY, cardW, cardH, 32);
  ctx.fill();
  ctx.restore();

  ctx.strokeStyle = '#E6DDD0';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(cardX, cardY, cardW, cardH, 32);
  ctx.stroke();

  // 顶部装饰暖棕细条
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(cardX, cardY, cardW, 12, [32, 32, 0, 0]);
  ctx.fillStyle = '#6B5344';
  ctx.fill();
  ctx.restore();

  const innerX = cardX + 54;
  const innerW = cardW - 108;

  // 3. 顶部品牌标识
  ctx.fillStyle = '#8C7A6B';
  ctx.font = `600 24px ${sansFont}`;
  ctx.textAlign = 'center';
  ctx.fillText('同行读经 · 读经计划共享码', W / 2, cardY + 72);

  // 4. 计划名称（最多两行居中）
  ctx.fillStyle = '#2E2A27';
  ctx.font = `700 44px ${serifFont}`;
  const titleLines = wrapTextLines(ctx, summary.title, innerW, 2);
  let curY = cardY + 138;
  for (const ln of titleLines) {
    ctx.fillText(ln, W / 2, curY);
    curY += 56;
  }

  // 5. 模式标签胶囊（如：麦琴读经计划 · 1.5x / 自定义计划）
  const tagText = summary.modeTag || '同行读经计划';
  ctx.font = `600 24px ${sansFont}`;
  const tagW = Math.min(innerW, Math.max(180, ctx.measureText(tagText).width + 52));
  const tagH = 46;
  const tagX = (W - tagW) / 2;
  const tagY = curY - 12;

  ctx.fillStyle = '#F2EBE0';
  ctx.beginPath();
  ctx.roundRect(tagX, tagY, tagW, tagH, 23);
  ctx.fill();

  ctx.fillStyle = '#6B5344';
  ctx.textBaseline = 'middle';
  ctx.fillText(tagText, W / 2, tagY + tagH / 2 + 1);
  ctx.textBaseline = 'alphabetic';

  // 6. 核心摘要四宫格（总天数、日均章数、起始日期、一年折合遍数）
  const gridY = tagY + tagH + 34;
  const gap = 18;
  const cellW = (innerW - gap) / 2;
  const cellH = 98;
  const metricsItems = [
    { label: '计划总天数', value: `${summary.totalDays} 天` },
    { label: '日均读经量', value: `${summary.avgChaptersPerDay} 章 / 天` },
    { label: '起始日期', value: summary.startDate || '-' },
    { label: '一年折合遍数', value: `约 ${summary.annualText} 遍 / 年` }
  ];

  metricsItems.forEach((item, idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const cx = innerX + col * (cellW + gap);
    const cy = gridY + row * (cellH + gap);

    ctx.fillStyle = '#F9F5EC';
    ctx.beginPath();
    ctx.roundRect(cx, cy, cellW, cellH, 16);
    ctx.fill();

    ctx.strokeStyle = '#EDE4D6';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(cx, cy, cellW, cellH, 16);
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.fillStyle = '#8C7A6B';
    ctx.font = `500 21px ${sansFont}`;
    ctx.fillText(item.label, cx + cellW / 2, cy + 36);

    ctx.fillStyle = '#2E2A27';
    ctx.font = `700 29px ${sansFont}`;
    ctx.fillText(item.value, cx + cellW / 2, cy + 76);
  });

  // 7. 高清居中二维码（纯白底框 + 充足静区 Quiet Zone + 整数像素清晰锐利码点）
  const qrBoxSize = dense ? 700 : 516;
  const qrBoxX = Math.round((W - qrBoxSize) / 2);
  const qrBoxY = gridY + cellH * 2 + gap + 36;

  // 纯白外框 + 极轻边框
  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  ctx.roundRect(qrBoxX, qrBoxY, qrBoxSize, qrBoxSize, 24);
  ctx.fill();

  ctx.strokeStyle = '#E6DDD0';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(qrBoxX, qrBoxY, qrBoxSize, qrBoxSize, 24);
  ctx.stroke();

  // 留足至少 4 个模块宽度的白色静区
  const quietModules = 4;
  const totalModules = moduleCount + quietModules * 2;
  const cellPx = Math.max(4, Math.floor((qrBoxSize - 32) / totalModules));
  const qrDrawSize = cellPx * moduleCount;
  const qrOriginX = Math.round(qrBoxX + (qrBoxSize - qrDrawSize) / 2);
  const qrOriginY = Math.round(qrBoxY + (qrBoxSize - qrDrawSize) / 2);

  // 确保二维码绘制区域背后绝对纯白
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(
    qrOriginX - quietModules * cellPx,
    qrOriginY - quietModules * cellPx,
    qrDrawSize + quietModules * 2 * cellPx,
    qrDrawSize + quietModules * 2 * cellPx
  );

  // 高对比度深色码点
  ctx.fillStyle = '#111111';
  for (let r = 0; r < moduleCount; r++) {
    for (let c = 0; c < moduleCount; c++) {
      if (qr.isDark(r, c)) {
        ctx.fillRect(qrOriginX + c * cellPx, qrOriginY + r * cellPx, cellPx, cellPx);
      }
    }
  }

  // 8. 底部引导提示小字
  const footY = qrBoxY + qrBoxSize + 52;
  ctx.textAlign = 'center';
  ctx.fillStyle = '#5C5148';
  ctx.font = `600 24px ${sansFont}`;
  ctx.fillText('保存图片 · 在「同行共读」从相册导入即可同步计划', W / 2, footY);

  ctx.fillStyle = '#A09386';
  ctx.font = `400 20px ${sansFont}`;
  ctx.fillText('纯本地离线识别 · 与弟兄姊妹保持完全一致的每日读经日程', W / 2, footY + 38);

  const dataUrl = cvs.toDataURL('image/png');
  const blob = await new Promise((res) => cvs.toBlob(res, 'image/png'));
  return { dataUrl, blob, qrPayload, moduleCount, ecc };
}

/** 灰度 + 高对比度拉伸增强（提升微信压缩图/模糊截图的识别率） */
function enhanceGrayscaleHighContrast(imageData) {
  const d = imageData.data;
  const len = d.length;
  let minLum = 255;
  let maxLum = 0;
  const lums = new Uint8Array(len / 4);

  for (let i = 0, p = 0; i < len; i += 4, p++) {
    const lum = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
    lums[p] = lum;
    if (lum < minLum) minLum = lum;
    if (lum > maxLum) maxLum = lum;
  }

  const span = Math.max(1, maxLum - minLum);
  const mid = (minLum + maxLum) * 0.5;
  for (let i = 0, p = 0; i < len; i += 4, p++) {
    // 对比度线性拉伸 + 轻度 S 型强化黑白边界
    let v = ((lums[p] - minLum) * 255) / span;
    v = v < 128 ? v * 0.82 : 255 - (255 - v) * 0.82;
    const clamped = v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
    d[i] = clamped;
    d[i + 1] = clamped;
    d[i + 2] = clamped;
    d[i + 3] = 255;
  }
  return imageData;
}

/** 在离屏 Canvas 上按指定裁剪与目标分辨率执行一次 jsQR 解码 */
function tryDecodePass(img, opts) {
  const natW = img.naturalWidth || img.width;
  const natH = img.naturalHeight || img.height;
  if (!natW || !natH) return null;

  const crop = opts.crop || { x: 0, y: 0, w: 1, h: 1 };
  const sx = Math.max(0, Math.floor(natW * crop.x));
  const sy = Math.max(0, Math.floor(natH * crop.y));
  const sw = Math.max(1, Math.min(natW - sx, Math.ceil(natW * crop.w)));
  const sh = Math.max(1, Math.min(natH - sy, Math.ceil(natH * crop.h)));

  const maxSide = opts.maxSide || 1000;
  const longest = Math.max(sw, sh);
  const scale = longest > maxSide ? maxSide / longest : 1;
  const dw = Math.max(1, Math.round(sw * scale));
  const dh = Math.max(1, Math.round(sh * scale));

  const cvs = document.createElement('canvas');
  cvs.width = dw;
  cvs.height = dh;
  const ctx = cvs.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, dw, dh);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, dw, dh);

  let imgData = ctx.getImageData(0, 0, dw, dh);
  if (opts.highContrast) {
    imgData = enhanceGrayscaleHighContrast(imgData);
  }

  const res = jsQR(imgData.data, dw, dh, {
    inversionAttempts: opts.inversionAttempts || 'dontInvert'
  });
  return res && res.data ? res.data : null;
}

/**
 * 对已加载的图片执行多尺度、局部裁剪与高对比度增强的多轮离线二维码识别
 */
export function decodePlanQrFromImage(img) {
  const passes = [
    { name: 'scale-1000', maxSide: 1000, inversionAttempts: 'dontInvert' },
    { name: 'scale-600', maxSide: 600, inversionAttempts: 'dontInvert' },
    { name: 'scale-1400', maxSide: 1400, inversionAttempts: 'dontInvert' },
    {
      name: 'poster-lower-crop',
      maxSide: 900,
      crop: { x: 0.08, y: 0.34, w: 0.84, h: 0.62 },
      inversionAttempts: 'dontInvert'
    },
    {
      name: 'center-crop',
      maxSide: 900,
      crop: { x: 0.12, y: 0.14, w: 0.76, h: 0.72 },
      inversionAttempts: 'dontInvert'
    },
    {
      name: 'poster-lower-high-contrast',
      maxSide: 900,
      crop: { x: 0.08, y: 0.34, w: 0.84, h: 0.62 },
      highContrast: true,
      inversionAttempts: 'attemptBoth'
    },
    {
      name: 'full-high-contrast',
      maxSide: 1000,
      highContrast: true,
      inversionAttempts: 'attemptBoth'
    },
    {
      name: 'original-capped',
      maxSide: 2200,
      inversionAttempts: 'attemptBoth'
    }
  ];

  for (const pass of passes) {
    try {
      const data = tryDecodePass(img, pass);
      if (data) {
        return { ok: true, data, passName: pass.name };
      }
    } catch {
      // 单轮失败自动继续下一轮
    }
  }

  return {
    ok: false,
    reason: 'NO_QR_FOUND',
    message: '未在图片中检测到二维码，请确认图片清晰完整'
  };
}

/** 将 File / Blob 加载为 HTMLImageElement（兼容移动端 WebView 与桌面浏览器） */
function loadImageFromFile(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    let objectUrl = null;
    const cleanup = () => {
      if (objectUrl) {
        try {
          URL.revokeObjectURL(objectUrl);
        } catch {
          // ignore
        }
      }
    };
    img.onload = () => {
      cleanup();
      resolve(img);
    };
    img.onerror = () => {
      cleanup();
      // 兜底用 FileReader DataURL 再试一次
      const reader = new FileReader();
      reader.onload = () => {
        const img2 = new Image();
        img2.onload = () => resolve(img2);
        img2.onerror = () => reject(new Error('无法读取该图片文件，请选择有效的图片（JPG/PNG/WebP）'));
        img2.src = String(reader.result || '');
      };
      reader.onerror = () => reject(new Error('无法读取该图片文件，请重试'));
      reader.readAsDataURL(file);
    };

    try {
      objectUrl = URL.createObjectURL(file);
      img.src = objectUrl;
    } catch {
      img.onerror();
    }
  });
}

/** 从相册选中的图片文件离线识别二维码 */
export async function decodePlanQrFromFile(file) {
  if (!file) {
    return { ok: false, reason: 'NO_FILE', message: '未选择图片文件' };
  }
  const img = await loadImageFromFile(file);
  return decodePlanQrFromImage(img);
}

/** 保存二维码海报图片至相册（Android APK 优先直接写入系统相册，Web 端触发 PNG 下载） */
export async function saveQrPosterToAlbum(blob, dataUrl, fileName) {
  if (window.AndroidHost && typeof window.AndroidHost.saveImageToGallery === 'function' && dataUrl) {
    const commaIdx = dataUrl.indexOf(',');
    const b64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
    window.AndroidHost.saveImageToGallery(fileName, b64, 'image/png');
    return 'gallery';
  }
  if (window.AndroidHost && typeof window.AndroidHost.exportBase64 === 'function' && dataUrl) {
    const commaIdx = dataUrl.indexOf(',');
    const b64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
    window.AndroidHost.exportBase64(fileName, b64, 'image/png');
    return 'shared';
  }
  // Web 端优先直接触发 PNG 下载，体验更符合「保存到相册 / 本地」
  if (dataUrl) {
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    return 'downloaded';
  }
  return shareOrDownloadImage(blob, dataUrl, fileName);
}

/** 调用系统分享（Android 原生分享 / Web Share API） */
export async function shareQrPosterImage(blob, dataUrl, fileName) {
  return shareOrDownloadImage(blob, dataUrl, fileName);
}

/**
 * 从实时摄像头 <video> 帧中离线识别二维码（优先裁剪中心取景框，失败回退整帧）
 * @param {HTMLVideoElement} videoEl
 * @param {HTMLCanvasElement} workCanvas
 * @returns {string|null} 识别到的二维码文本，未识别返回 null
 */
export function scanQrFromVideoFrame(videoEl, workCanvas) {
  if (!videoEl || !workCanvas) return null;
  const vw = videoEl.videoWidth || 0;
  const vh = videoEl.videoHeight || 0;
  if (vw < 64 || vh < 64) return null;

  const ctx = workCanvas.getContext('2d', { willReadFrequently: true });
  // 1. 优先识别画面中心正方形区域（对准扫描框时速度最快、抗干扰最强）
  const side = Math.min(vw, vh);
  const cropSize = Math.round(side * 0.78);
  const sx = Math.round((vw - cropSize) / 2);
  const sy = Math.round((vh - cropSize) / 2);
  const target = Math.min(640, cropSize);

  workCanvas.width = target;
  workCanvas.height = target;
  ctx.drawImage(videoEl, sx, sy, cropSize, cropSize, 0, 0, target, target);
  const imgData = ctx.getImageData(0, 0, target, target);
  const hit1 = jsQR(imgData.data, target, target, { inversionAttempts: 'dontInvert' });
  if (hit1 && hit1.data) return hit1.data;

  // 2. 兜底扫描整帧缩放图（二维码偏离中心时也能扫到）
  const maxSide = 720;
  const scale = Math.max(vw, vh) > maxSide ? maxSide / Math.max(vw, vh) : 1;
  const fw = Math.max(1, Math.round(vw * scale));
  const fh = Math.max(1, Math.round(vh * scale));
  workCanvas.width = fw;
  workCanvas.height = fh;
  ctx.drawImage(videoEl, 0, 0, vw, vh, 0, 0, fw, fh);
  const fullData = ctx.getImageData(0, 0, fw, fh);
  const hit2 = jsQR(fullData.data, fw, fh, { inversionAttempts: 'attemptBoth' });
  return hit2 && hit2.data ? hit2.data : null;
}
