/**
 * 精美经文分享卡片与每日读经打卡卡片渲染模块（Canvas 高清离屏绘制）。
 * 支持多款温暖灵修配色，适配手机保存相册或直接系统分享。
 */

function wrapParagraph(ctx, text, maxWidth) {
  const lines = [];
  for (const rawLine of String(text || '').split('\n')) {
    let cur = '';
    for (const ch of rawLine) {
      const test = cur + ch;
      if (ctx.measureText(test).width > maxWidth && cur) {
        lines.push(cur);
        cur = ch;
      } else {
        cur = test;
      }
    }
    if (cur) lines.push(cur);
  }
  return lines;
}

/**
 * 渲染经文金句分享卡片并返回 DataURL 与 Blob
 * @param {object} opts { reference, verses: [{verse, text}], note, style: 'warm'|'forest'|'sepia', dateText }
 */
export async function renderVerseShareCard(opts) {
  const {
    reference = '',
    verses = [],
    note = '',
    style = 'warm',
    dateText = ''
  } = opts;

  const palettes = {
    warm: {
      outerBg: '#efeadd',
      cardBg: '#fffdf8',
      border: '#e2dac8',
      accent: '#254f42',
      quoteMark: '#dfc99b',
      text: '#26352d',
      verseNum: '#8d7343',
      sub: '#7b8375',
      noteBg: '#f6f3e8'
    },
    forest: {
      outerBg: '#1c3f34',
      cardBg: '#254f42',
      border: '#3b6c5c',
      accent: '#f3e5c3',
      quoteMark: '#487968',
      text: '#fff9eb',
      verseNum: '#dfca98',
      sub: '#bfd0c3',
      noteBg: '#1e4337'
    },
    sepia: {
      outerBg: '#e8dec8',
      cardBg: '#f7f0e0',
      border: '#d6c8ab',
      accent: '#6a4b26',
      quoteMark: '#d4be94',
      text: '#362a1c',
      verseNum: '#8c6635',
      sub: '#7c6b55',
      noteBg: '#efe5cf'
    }
  };

  const pal = palettes[style] || palettes.warm;
  const W = 750;
  const padOut = 42;
  const padIn = 52;
  const contentW = W - (padOut + padIn) * 2;

  const measureCvs = document.createElement('canvas');
  const mctx = measureCvs.getContext('2d');
  const serifFont = '"Noto Serif CJK SC", "Songti SC", "STSong", Georgia, serif';
  const sansFont = '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';

  mctx.font = `400 30px ${serifFont}`;
  const verseBlocks = verses.map((v) => {
    const clean = String(v.text || '').replace(/【[^】]*】/g, '');
    const prefix = verses.length > 1 ? `${v.verse} ` : '';
    return wrapParagraph(mctx, prefix + clean, contentW);
  });

  let noteLines = [];
  if (note && note.trim()) {
    mctx.font = `400 24px ${sansFont}`;
    noteLines = wrapParagraph(mctx, note.trim(), contentW - 48);
  }

  const lineH = 52;
  const blockGap = 18;
  const versesHeight = verseBlocks.reduce((s, bl) => s + bl.length * lineH + blockGap, 0);
  const noteHeight = noteLines.length ? 44 + noteLines.length * 38 + 36 : 0;
  const cardH = 150 + versesHeight + 70 + noteHeight + 110;
  const H = cardH + padOut * 2;

  const cvs = document.createElement('canvas');
  cvs.width = W;
  cvs.height = H;
  const ctx = cvs.getContext('2d');

  // 外部底色
  ctx.fillStyle = pal.outerBg;
  ctx.fillRect(0, 0, W, H);

  // 卡片圆角矩形
  const r = 26;
  const cx = padOut, cy = padOut, cw = W - padOut * 2, ch = cardH;
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(cx, cy, cw, ch, r);
  ctx.fillStyle = pal.cardBg;
  ctx.shadowColor = 'rgba(20, 35, 28, 0.12)';
  ctx.shadowBlur = 28;
  ctx.shadowOffsetY = 10;
  ctx.fill();
  ctx.restore();

  ctx.strokeStyle = pal.border;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(cx, cy, cw, ch, r);
  ctx.stroke();

  // 顶部装饰引号与细线
  const leftX = padOut + padIn;
  ctx.fillStyle = pal.quoteMark;
  ctx.font = `700 84px Georgia, serif`;
  ctx.fillText('“', leftX - 8, cy + 98);

  ctx.fillStyle = pal.sub;
  ctx.font = `500 20px ${sansFont}`;
  ctx.textAlign = 'right';
  ctx.fillText(dateText || '', W - padOut - padIn, cy + 72);
  ctx.textAlign = 'left';

  // 绘制经文正文
  let curY = cy + 148;
  ctx.fillStyle = pal.text;
  ctx.font = `400 30px ${serifFont}`;
  for (const lines of verseBlocks) {
    for (const ln of lines) {
      ctx.fillText(ln, leftX, curY);
      curY += lineH;
    }
    curY += blockGap;
  }

  // 经文出处
  curY += 16;
  ctx.fillStyle = pal.accent;
  ctx.font = `600 25px ${serifFont}`;
  ctx.textAlign = 'right';
  ctx.fillText(`—— ${reference}（和合本）`, W - padOut - padIn, curY);
  ctx.textAlign = 'left';

  // 灵修笔记框（若有）
  if (noteLines.length) {
    curY += 38;
    const boxH = noteLines.length * 38 + 44;
    ctx.fillStyle = pal.noteBg;
    ctx.beginPath();
    ctx.roundRect(leftX, curY, contentW, boxH, 14);
    ctx.fill();

    ctx.fillStyle = pal.sub;
    ctx.font = `400 24px ${sansFont}`;
    let ny = curY + 38;
    for (const nl of noteLines) {
      ctx.fillText(nl, leftX + 24, ny);
      ny += 38;
    }
    curY += boxH;
  }

  // 底部品牌落款
  const footY = cy + ch - 46;
  ctx.strokeStyle = pal.border;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(leftX, footY - 34);
  ctx.lineTo(W - padOut - padIn, footY - 34);
  ctx.stroke();

  ctx.fillStyle = pal.sub;
  ctx.font = `500 20px ${sansFont}`;
  ctx.fillText('同行读经 · 每日与真理同行', leftX, footY);

  const dataUrl = cvs.toDataURL('image/png');
  const blob = await new Promise((res) => cvs.toBlob(res, 'image/png'));
  return { dataUrl, blob };
}

/** 触发图片保存或移动端系统原生分享（兼容 Android 原生容器与 Web Share API） */
export async function shareOrDownloadImage(blob, dataUrl, fileName) {
  if (window.AndroidHost && typeof window.AndroidHost.exportBase64 === 'function' && dataUrl) {
    const commaIdx = dataUrl.indexOf(',');
    const b64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
    window.AndroidHost.exportBase64(fileName, b64, 'image/png');
    return 'shared';
  }
  if (navigator.canShare && blob) {
    try {
      const file = new File([blob], fileName, { type: 'image/png' });
      if (navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: fileName });
        return 'shared';
      }
    } catch (e) {
      if (e && e.name === 'AbortError') return 'cancelled';
    }
  }
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  return 'downloaded';
}
