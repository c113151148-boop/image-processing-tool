/**
 * ================================================================
 * 影像處理小程式 ─ js/vision.js
 * ----------------------------------------------------------------
 * 負責：「電腦視覺」功能：輪廓偵測、連通元件、霍夫直線／圓、範本比對、GrabCut 去背、
 *       文件掃描（四角偵測與透視校正）。
 * 依賴：OpenCV.js、state.js、stages.js（getCtx2d）
 * 提供：stageVision()（管線階段）、detectDocumentCorners()、warpDocument()
 * ================================================================
 */

// ================================================================
// 1. 模式說明與繪圖工具
// ================================================================

/** 各分析模式的名稱與功能區下方顯示的說明 */
const VISION_MODES = {
  hough_lines: {
    short: '霍夫直線',
    desc: '先用 Canny 找出邊緣，再讓每個邊緣點對所有可能經過它的直線「投票」，票數夠多的就是一條直線。'
  },
  hough_circles: {
    short: '霍夫圓',
    desc: '沿著每個邊緣點的梯度方向替可能的圓心投票，票數集中的位置就是圓心，再推算半徑。適合找硬幣、瞳孔、圓形標誌。'
  },
  contours: {
    short: '輪廓偵測',
    desc: '先二值化分出前景與背景，再沿著前景區塊的外緣描出邊界，計算每個物體的面積、周長與外框。'
  },
  components: {
    short: '連通元件',
    desc: '把二值化後彼此相連的白色像素歸成同一群，每一群就是一個獨立物體，上不同顏色並編號計數。'
  },
  template: {
    short: '範本比對',
    desc: '拿框選的小圖在整張圖上逐格滑動，計算相似度（正規化相關係數），超過門檻的位置就是找到的相同圖案。'
  },
  grabcut: {
    short: 'GrabCut 去背',
    desc: '框住主體後，演算法用顏色分佈模型區分前景與背景，並反覆以圖割最佳化邊界，自動把主體摳出來。'
  },
  docscan: {
    short: '文件掃描',
    desc: '找出文件的四個角，用透視變換把斜拍的文件拉成正面的長方形，可再加上自適應二值化做出掃描效果。'
  }
};

/** 標註線寬與字級依「運算解析度 / 原圖」比例縮放，預覽與下載看起來一致 */
function visionLineWidth(s) {
  return Math.max(1.5, 3 * s);
}

/** 標註文字的字級，依運算解析度縮放，最小 11px */
function visionFont(s) {
  return Math.max(11, Math.round(14 * Math.max(s, 0.7)));
}

/**
 * 二值化（輪廓、連通元件共用）：灰階 → 5×5 高斯模糊 → Otsu 或固定門檻，可選反轉。
 * track 用來登記建立的 Mat，由呼叫端統一釋放。
 */
function makeBinary(src, p, track) {
  const gray = track(new cv.Mat());
  cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
  cv.GaussianBlur(gray, gray, new cv.Size(5, 5), 0);
  const bin = track(new cv.Mat());
  const type = (p.binInvert ? cv.THRESH_BINARY_INV : cv.THRESH_BINARY) + (p.binMode === 'otsu' ? cv.THRESH_OTSU : 0);
  const t = cv.threshold(gray, bin, p.binThresh, 255, type);
  return { bin, usedThresh: Math.round(t) };
}

/** 標註用的顏色循環 */
const LABEL_COLORS = [
  '#ef4444',
  '#f59e0b',
  '#10b981',
  '#3b82f6',
  '#a855f7',
  '#ec4899',
  '#14b8a6',
  '#eab308',
  '#6366f1',
  '#f97316'
];

/** #rrggbb 轉成 [r, g, b] */
function hexToRgbArr(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** 在畫布上畫帶底色的文字標籤（編號、面積等） */
function drawLabel(ctx, text, x, y, color, fs) {
  ctx.font = `bold ${fs}px sans-serif`;
  const tw = ctx.measureText(text).width;
  ctx.fillStyle = 'rgba(5,5,7,0.72)';
  ctx.fillRect(x, y - fs - 4, tw + 8, fs + 6);
  ctx.fillStyle = color;
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(text, x + 4, y - 3);
}

// ================================================================
// 2. 文件掃描
// ================================================================

/** 把四個角點排成「左上、右上、右下、左下」（依 x+y 與 y−x 判斷） */
function orderCorners(pts) {
  const sum = pts.map(p => p.x + p.y),
    diff = pts.map(p => p.x - p.y);
  return [
    pts[sum.indexOf(Math.min(...sum))],
    pts[diff.indexOf(Math.max(...diff))],
    pts[sum.indexOf(Math.max(...sum))],
    pts[diff.indexOf(Math.min(...diff))]
  ];
}

/**
 * 自動找出紙張四角：Canny → 膨脹 → findContours → approxPolyDP 近似成四邊形，
 * 取面積最大、超過畫面 10% 且為凸多邊形者。
 * @returns 四角座標（0～1 的比例），找不到時回傳 null
 */
function detectDocumentCorners(canvas) {
  const mats = [];
  const track = m => {
    mats.push(m);
    return m;
  };
  const W = canvas.width,
    H = canvas.height;
  try {
    const src = track(cv.imread(canvas));
    const gray = track(new cv.Mat());
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(gray, gray, new cv.Size(5, 5), 0);
    const edges = track(new cv.Mat());
    cv.Canny(gray, edges, 50, 150);
    cv.dilate(edges, edges, track(cv.Mat.ones(3, 3, cv.CV_8U)));
    const contours = track(new cv.MatVector());
    const hier = track(new cv.Mat());
    cv.findContours(edges, contours, hier, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
    let best = null,
      bestArea = W * H * 0.1;
    for (let i = 0; i < contours.size(); i++) {
      const c = contours.get(i);
      const peri = cv.arcLength(c, true);
      const approx = new cv.Mat();
      cv.approxPolyDP(c, approx, 0.02 * peri, true);
      const area = Math.abs(cv.contourArea(approx));
      if (approx.rows === 4 && area > bestArea && cv.isContourConvex(approx)) {
        bestArea = area;
        best = [];
        for (let k = 0; k < 4; k++) best.push({ x: approx.data32S[k * 2], y: approx.data32S[k * 2 + 1] });
      }
      approx.delete();
      c.delete();
    }
    if (!best) return null;
    return orderCorners(best).map(p => ({ x: p.x / W, y: p.y / H }));
  } finally {
    mats.forEach(m => m.delete());
  }
}

/** 找不到紙張時的預設四角（畫面內縮 10%） */
function defaultDocCorners() {
  return [
    { x: 0.06, y: 0.06 },
    { x: 0.94, y: 0.06 },
    { x: 0.94, y: 0.94 },
    { x: 0.06, y: 0.94 }
  ];
}

/** 整張圖的四角：校正後的圖片本身就是文件，不需要再裁切 */
function fullImageCorners() {
  return [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 1, y: 1 },
    { x: 0, y: 1 }
  ];
}

/**
 * 依四角做透視校正：getPerspectiveTransform 求 3×3 矩陣，warpPerspective 重新取樣。
 * 輸出寬高取對邊長度的最大值；enhance 時再做自適應二值化（黑白掃描效果）。
 */
function warpDocument(srcCanvas, cornersNorm, enhance) {
  const W = srcCanvas.width,
    H = srcCanvas.height;
  const pts = cornersNorm.map(p => ({ x: p.x * W, y: p.y * H }));
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const outW = Math.max(16, Math.round(Math.max(dist(pts[0], pts[1]), dist(pts[3], pts[2]))));
  const outH = Math.max(16, Math.round(Math.max(dist(pts[0], pts[3]), dist(pts[1], pts[2]))));
  const mats = [];
  const track = m => {
    mats.push(m);
    return m;
  };
  const out = document.createElement('canvas');
  try {
    const src = track(cv.imread(srcCanvas));
    const from = track(
      cv.matFromArray(
        4,
        1,
        cv.CV_32FC2,
        pts.flatMap(p => [p.x, p.y])
      )
    );
    const to = track(cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, outW, 0, outW, outH, 0, outH]));
    const M = track(cv.getPerspectiveTransform(from, to));
    const dst = track(new cv.Mat());
    cv.warpPerspective(src, dst, M, new cv.Size(outW, outH), cv.INTER_LINEAR, cv.BORDER_REPLICATE);
    if (enhance) {
      const gray = track(new cv.Mat());
      cv.cvtColor(dst, gray, cv.COLOR_RGBA2GRAY);
      const block = odd(Math.max(outW, outH) / 40);
      cv.adaptiveThreshold(gray, gray, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY, block, 10);
      cv.cvtColor(gray, dst, cv.COLOR_GRAY2RGBA);
    }
    cv.imshow(out, dst);
  } finally {
    mats.forEach(m => m.delete());
  }
  return out;
}

// ================================================================
// 3. 管線階段：電腦視覺
// ================================================================

/**
 * 依 p.mode 執行分析並把標註畫在 canvas 上。
 * @returns {summary, count, items...}　功能區下方顯示的結果
 */
function stageVision(canvas, env, p) {
  if (!state.cvReady) return { summary: '等待 OpenCV 載入', skipped: true };
  const s = env.scale;
  const ctx = getCtx2d(canvas);
  const W = canvas.width,
    H = canvas.height;
  const lw = visionLineWidth(s),
    fs = visionFont(s);
  const mats = [];
  const track = m => {
    mats.push(m);
    return m;
  };
  const meta = VISION_MODES[p.mode];

  try {
    // 霍夫直線：Canny 取邊緣後以機率式霍夫轉換找線段
    if (p.mode === 'hough_lines') {
      const src = track(cv.imread(canvas));
      const gray = track(new cv.Mat());
      cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
      cv.GaussianBlur(gray, gray, new cv.Size(3, 3), 0);
      const edges = track(new cv.Mat());
      cv.Canny(gray, edges, p.cannyLow, p.cannyHigh);
      const lines = track(new cv.Mat());
      cv.HoughLinesP(edges, lines, 1, Math.PI / 180, p.lineThresh, p.minLineLen * s, p.maxLineGap * s);
      const n = Math.min(lines.rows, 500);
      ctx.save();
      ctx.lineWidth = lw;
      ctx.lineCap = 'round';
      for (let i = 0; i < n; i++) {
        const [x1, y1, x2, y2] = lines.data32S.subarray(i * 4, i * 4 + 4);
        ctx.strokeStyle = LABEL_COLORS[i % LABEL_COLORS.length];
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      }
      ctx.restore();
      return { summary: `霍夫直線(${lines.rows})`, count: lines.rows, unit: '條直線' };
    }

    // 霍夫圓：HOUGH_GRADIENT，沿梯度方向投票找圓心，再估計半徑
    if (p.mode === 'hough_circles') {
      const src = track(cv.imread(canvas));
      const gray = track(new cv.Mat());
      cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
      cv.medianBlur(gray, gray, odd(5 * Math.max(1, s)));
      const circles = track(new cv.Mat());
      cv.HoughCircles(
        gray,
        circles,
        cv.HOUGH_GRADIENT,
        1.2,
        Math.max(4, p.circleMinDist * s),
        p.cannyHigh,
        p.circleParam2,
        Math.round(p.minRadius * s),
        Math.round(p.maxRadius * s)
      );
      const n = Math.min(circles.cols, 300);
      ctx.save();
      for (let i = 0; i < n; i++) {
        const [x, y, r] = circles.data32F.subarray(i * 3, i * 3 + 3);
        ctx.strokeStyle = '#3b82f6';
        ctx.lineWidth = lw;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = '#60a5fa';
        ctx.beginPath();
        ctx.arc(x, y, Math.max(2, lw), 0, Math.PI * 2);
        ctx.fill();
        if (p.showLabels) drawLabel(ctx, `#${i + 1} r=${Math.round(r / s)}`, x - r, y - r, '#93c5fd', fs);
      }
      ctx.restore();
      return { summary: `霍夫圓(${circles.cols})`, count: circles.cols, unit: '個圓' };
    }

    // 輪廓：只取最外層輪廓（RETR_EXTERNAL），依最小面積篩選
    if (p.mode === 'contours') {
      const src = track(cv.imread(canvas));
      const { bin, usedThresh } = makeBinary(src, p, track);
      const contours = track(new cv.MatVector());
      const hier = track(new cv.Mat());
      cv.findContours(bin, contours, hier, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
      const minA = p.minArea * s * s;
      const items = [];
      for (let i = 0; i < contours.size(); i++) {
        const c = contours.get(i);
        const area = cv.contourArea(c);
        if (area >= minA) {
          const r = cv.boundingRect(c);
          const pts = Array.from(c.data32S);
          items.push({ area, peri: cv.arcLength(c, true), rect: r, pts });
        }
        c.delete();
      }
      items.sort((a, b) => b.area - a.area);
      ctx.save();
      items.slice(0, 300).forEach((it, i) => {
        const col = LABEL_COLORS[i % LABEL_COLORS.length];
        ctx.strokeStyle = col;
        ctx.lineWidth = lw;
        ctx.beginPath();
        for (let k = 0; k < it.pts.length; k += 2) (k ? ctx.lineTo : ctx.moveTo).call(ctx, it.pts[k], it.pts[k + 1]);
        ctx.closePath();
        ctx.stroke();
        if (p.showBoxes) {
          ctx.setLineDash([5 * Math.max(s, 0.6), 4 * Math.max(s, 0.6)]);
          ctx.lineWidth = Math.max(1, lw / 2);
          ctx.strokeRect(it.rect.x, it.rect.y, it.rect.width, it.rect.height);
          ctx.setLineDash([]);
        }
        if (p.showLabels)
          drawLabel(ctx, `#${i + 1} ${Math.round(it.area / (s * s))}px²`, it.rect.x, it.rect.y, col, fs);
      });
      ctx.restore();
      return {
        summary: `輪廓(${items.length})`,
        count: items.length,
        unit: '個物體',
        usedThresh,
        totalArea: Math.round(items.reduce((a, b) => a + b.area, 0) / (s * s))
      };
    }

    // 連通元件：8 連通，取得每個元件的外框、面積與質心
    if (p.mode === 'components') {
      const src = track(cv.imread(canvas));
      const { bin, usedThresh } = makeBinary(src, p, track);
      const labels = track(new cv.Mat());
      const stats = track(new cv.Mat());
      const cents = track(new cv.Mat());
      const n = cv.connectedComponentsWithStats(bin, labels, stats, cents, 8, cv.CV_32S);
      const minA = p.minArea * s * s;
      const keep = new Int32Array(n).fill(-1);
      let count = 0;
      for (let i = 1; i < n; i++) if (stats.intAt(i, cv.CC_STAT_AREA) >= minA) keep[i] = count++;

      const img = ctx.getImageData(0, 0, W, H);
      const d = img.data,
        lab = labels.data32S;
      const palette = LABEL_COLORS.map(hexToRgbArr);
      for (let k = 0, px = 0; k < lab.length; k++, px += 4) {
        const id = keep[lab[k]] ?? -1;
        if (lab[k] === 0 || id < 0) {
          const g = (d[px] * 0.299 + d[px + 1] * 0.587 + d[px + 2] * 0.114) * 0.35;
          d[px] = d[px + 1] = d[px + 2] = g;
        } else {
          const c = palette[id % palette.length];
          d[px] = c[0] * 0.75 + d[px] * 0.25;
          d[px + 1] = c[1] * 0.75 + d[px + 1] * 0.25;
          d[px + 2] = c[2] * 0.75 + d[px + 2] * 0.25;
        }
      }
      ctx.putImageData(img, 0, 0);
      if (p.showLabels || p.showBoxes) {
        for (let i = 1; i < n; i++) {
          if (keep[i] < 0) continue;
          const x = stats.intAt(i, cv.CC_STAT_LEFT),
            y = stats.intAt(i, cv.CC_STAT_TOP);
          const w = stats.intAt(i, cv.CC_STAT_WIDTH),
            h = stats.intAt(i, cv.CC_STAT_HEIGHT);
          if (p.showBoxes) {
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = Math.max(1, lw / 2);
            ctx.strokeRect(x, y, w, h);
          }
          if (p.showLabels) drawLabel(ctx, `#${keep[i] + 1}`, x, y, '#ffffff', fs);
        }
      }
      return { summary: `連通元件(${count})`, count, unit: '個元件', usedThresh };
    }

    // 範本比對：TM_CCOEFF_NORMED，超過門檻後以非極大值抑制取出多個位置
    if (p.mode === 'template') {
      const tpl = getCachedImage(p.tplDataUrl);
      if (!tpl) return { summary: '請在畫面上框選範本', count: 0, unit: '個相符', needsInput: true };
      const tw = Math.max(4, Math.round(tpl.width * s)),
        th = Math.max(4, Math.round(tpl.height * s));
      if (tw >= W || th >= H) return { summary: '範本比圖片還大', skipped: true };
      const tc = document.createElement('canvas');
      tc.width = tw;
      tc.height = th;
      tc.getContext('2d').drawImage(tpl, 0, 0, tw, th);
      const src = track(cv.imread(canvas));
      const srcG = track(new cv.Mat());
      cv.cvtColor(src, srcG, cv.COLOR_RGBA2GRAY);
      const tplM = track(cv.imread(tc));
      const tplG = track(new cv.Mat());
      cv.cvtColor(tplM, tplG, cv.COLOR_RGBA2GRAY);
      const res = track(new cv.Mat());
      cv.matchTemplate(srcG, tplG, res, cv.TM_CCOEFF_NORMED);

      const found = [];
      const blank = new cv.Scalar(-1);
      for (let iter = 0; iter < 100; iter++) {
        const mm = cv.minMaxLoc(res);
        if (mm.maxVal < p.tplThresh) break;
        found.push({ x: mm.maxLoc.x, y: mm.maxLoc.y, score: mm.maxVal });
        const rx = Math.max(0, mm.maxLoc.x - Math.floor(tw / 2)),
          ry = Math.max(0, mm.maxLoc.y - Math.floor(th / 2));
        const rw = Math.min(res.cols - rx, tw),
          rh = Math.min(res.rows - ry, th);
        cv.rectangle(res, new cv.Point(rx, ry), new cv.Point(rx + rw - 1, ry + rh - 1), blank, -1);
      }
      ctx.save();
      found.forEach((f, i) => {
        ctx.strokeStyle = '#f59e0b';
        ctx.lineWidth = lw;
        ctx.strokeRect(f.x, f.y, tw, th);
        if (p.showLabels) drawLabel(ctx, `#${i + 1} ${(f.score * 100).toFixed(0)}%`, f.x, f.y, '#fcd34d', fs);
      });
      ctx.restore();
      return { summary: `範本比對(${found.length})`, count: found.length, unit: '個相符' };
    }

    // GrabCut：在最長邊 ≤ 600px 的副本上計算以加快速度，再把遮罩放大回原尺寸
    if (p.mode === 'grabcut') {
      if (!p.gcRect) return { summary: '請在畫面上框住要保留的主體', count: 0, needsInput: true };

      const k = Math.min(1, 600 / Math.max(W, H));
      const sw = Math.max(8, Math.round(W * k)),
        sh = Math.max(8, Math.round(H * k));
      const src = track(cv.imread(canvas));
      const rgb = track(new cv.Mat());
      cv.cvtColor(src, rgb, cv.COLOR_RGBA2RGB);
      const small = track(new cv.Mat());
      cv.resize(rgb, small, new cv.Size(sw, sh), 0, 0, cv.INTER_AREA);
      const r = p.gcRect;
      const rect = new cv.Rect(
        Math.max(1, Math.round(r.x * sw)),
        Math.max(1, Math.round(r.y * sh)),
        Math.max(4, Math.min(sw - 2, Math.round(r.w * sw))),
        Math.max(4, Math.min(sh - 2, Math.round(r.h * sh)))
      );
      rect.width = Math.min(rect.width, sw - rect.x - 1);
      rect.height = Math.min(rect.height, sh - rect.y - 1);
      const mask = track(new cv.Mat());
      const bgd = track(new cv.Mat()),
        fgd = track(new cv.Mat());
      cv.grabCut(small, mask, rect, bgd, fgd, p.gcIter, cv.GC_INIT_WITH_RECT);

      const fg = track(new cv.Mat(sh, sw, cv.CV_8U));
      for (let i = 0; i < mask.data.length; i++) fg.data[i] = mask.data[i] === 1 || mask.data[i] === 3 ? 255 : 0;
      const fgBig = track(new cv.Mat());
      cv.resize(fg, fgBig, new cv.Size(W, H), 0, 0, cv.INTER_LINEAR);
      cv.GaussianBlur(fgBig, fgBig, new cv.Size(odd(3 / k), odd(3 / k)), 0);
      const a = fgBig.data;

      let bg = null;
      if (p.gcBg === 'blur') {
        bg = track(new cv.Mat());
        cv.GaussianBlur(src, bg, new cv.Size(0, 0), Math.max(2, 14 * s));
      }
      const img = ctx.getImageData(0, 0, W, H);
      const d = img.data;
      let fgCount = 0;
      for (let i = 0, px = 0; i < a.length; i++, px += 4) {
        const t = a[i] / 255;
        if (t > 0.5) fgCount++;
        if (p.gcBg === 'transparent') {
          d[px + 3] = Math.round(d[px + 3] * t);
          continue;
        }
        let br, bgc, bb;
        if (p.gcBg === 'white') {
          br = bgc = bb = 255;
        } else if (p.gcBg === 'blur') {
          br = bg.data[px];
          bgc = bg.data[px + 1];
          bb = bg.data[px + 2];
        } else {
          br = bgc = bb = d[px] * 0.299 + d[px + 1] * 0.587 + d[px + 2] * 0.114;
        }
        d[px] = d[px] * t + br * (1 - t);
        d[px + 1] = d[px + 1] * t + bgc * (1 - t);
        d[px + 2] = d[px + 2] * t + bb * (1 - t);
      }
      ctx.putImageData(img, 0, 0);
      return { summary: `GrabCut 去背(${Math.round((fgCount / a.length) * 100)}%)`, coverage: fgCount / a.length };
    }

    // 文件掃描：此階段只標示四角與外框；實際校正由「校正」按鈕呼叫 warpDocument()
    if (p.mode === 'docscan') {
      const corners = (p.docCorners || defaultDocCorners()).map(q => ({ x: q.x * W, y: q.y * H }));
      ctx.save();
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.beginPath();
      ctx.rect(0, 0, W, H);
      ctx.moveTo(corners[0].x, corners[0].y);
      for (let i = 3; i >= 1; i--) ctx.lineTo(corners[i].x, corners[i].y);
      ctx.closePath();
      ctx.fill('evenodd');
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = lw;
      ctx.beginPath();
      corners.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
      ctx.closePath();
      ctx.stroke();
      ctx.restore();
      return { summary: '文件範圍', count: 4 };
    }
  } finally {
    mats.forEach(m => m.delete());
  }
  return { summary: meta ? meta.short : '未知模式', skipped: true };
}
