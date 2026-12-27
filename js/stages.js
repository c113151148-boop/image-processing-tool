/**
 * ================================================================
 * 影像處理小程式 ─ js/stages.js
 * ----------------------------------------------------------------
 * 負責：管線的三個階段處理器：卷積濾鏡（含色彩微調）、臉部偵測、浮水印，
 *       以及 STAGE_RUNNERS 對照表與各階段的參數簽章（快取用）。
 * 依賴：OpenCV.js、state.js、algorithms.js、vision.js
 * 約定：每個 stageXxx(canvas, env, params) 直接修改 canvas，回傳 {summary, ...} 給畫面顯示。
 *       env.scale = 運算解析度 / 原圖；env.ratio = 原圖 / 預覽（只在全解析度輸出時 > 1）。
 * ================================================================
 */

// ================================================================
// 1. 共用工具
// ================================================================

/** 取得 2D context（willReadFrequently：經常讀取像素，瀏覽器改用 CPU 儲存） */
function getCtx2d(canvas) {
  return canvas.getContext('2d', { willReadFrequently: true });
}

/** 轉成奇數（OpenCV 的核尺寸必須是奇數） */
const odd = n => {
  const v = Math.max(1, Math.round(n));
  return v % 2 ? v : v + 1;
};

/**
 * 讀出 Alpha 通道（整張不透明時回傳 null）。
 * 多數濾鏡只處理 RGB，處理後再用 restoreAlpha() 寫回，透明背景才不會變黑。
 */
function readAlphaIfAny(canvas) {
  const d = getCtx2d(canvas).getImageData(0, 0, canvas.width, canvas.height).data;
  for (let i = 3; i < d.length; i += 4) {
    if (d[i] !== 255) {
      const a = new Uint8ClampedArray(d.length / 4);
      for (let k = 0; k < a.length; k++) a[k] = d[k * 4 + 3];
      return a;
    }
  }
  return null;
}

/** 把 readAlphaIfAny() 讀出的 Alpha 寫回 */
function restoreAlpha(canvas, alpha) {
  if (!alpha) return;
  const ctx = getCtx2d(canvas);
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  for (let k = 0; k < alpha.length; k++) img.data[k * 4 + 3] = alpha[k];
  ctx.putImageData(img, 0, 0);
}

/**
 * 全解析度輸出時，依比例放大卷積核（以像素為單位的參數），
 * 讓下載結果的模糊程度與預覽一致。
 */
function kernelForRatio(f, ratio) {
  const base = computeEffectiveKernel(f);
  if (ratio <= 1.05) return { size: f.kernelSize, weights: base };
  const size = Math.min(31, odd(f.kernelSize * ratio));
  if (f.type === 'gaussian' || f.type === 'box_blur') {
    const k = generatePresetKernel(f.type, size);
    const sum = k.reduce((a, b) => a + b, 0);
    return { size, weights: k.map(v => v / sum) };
  }
  const src = cv.matFromArray(f.kernelSize, f.kernelSize, cv.CV_32F, base);
  const dst = new cv.Mat();
  cv.resize(src, dst, new cv.Size(size, size), 0, 0, cv.INTER_LINEAR);
  const w = Array.from(dst.data32F);
  src.delete();
  dst.delete();
  const sumOf = arr => arr.reduce((a, b) => a + b, 0);
  const posOf = arr => arr.reduce((a, b) => a + Math.max(0, b), 0);
  const s0 = sumOf(base),
    s1 = sumOf(w);
  const factor = Math.abs(s0) > 1e-6 && Math.abs(s1) > 1e-6 ? s0 / s1 : posOf(w) > 0 ? posOf(base) / posOf(w) : 1;
  return { size, weights: w.map(v => v * factor) };
}

// ================================================================
// 2. 管線階段：卷積濾鏡
// ================================================================

/**
 * 執行目前選擇的濾鏡。
 * OpenCV.js 尚未載入時，卷積核濾鏡與點運算改用 algorithms.js 的純 JavaScript 版本。
 */
function stageFilterOnly(canvas, env, f) {
  const meta = FILTER_META[f.type] || FILTER_META.none;
  if (f.type === 'none') return { summary: '原圖' };
  const ratio = env.ratio || 1;

  const ctx = getCtx2d(canvas);
  const w = canvas.width,
    h = canvas.height;
  const alpha = readAlphaIfAny(canvas);

  // OpenCV.js 未就緒：使用純 JavaScript 備援
  if (!state.cvReady) {
    if (meta.needsCv) return { summary: `「${meta.short}」需要 OpenCV.js（尚未載入）`, skipped: true };
    const img = ctx.getImageData(0, 0, w, h);
    if (meta.isKernel) convolveRGBA(img.data, w, h, f.kernelSize, computeEffectiveKernel(f));
    else if (f.type === 'grayscale') pointGrayscale(img.data);
    else if (f.type === 'threshold') pointThreshold(img.data, f.threshVal);
    else if (f.type === 'invert') pointInvert(img.data);
    else if (f.type === 'sepia') pointSepia(img.data);
    ctx.putImageData(img, 0, 0);
    return { summary: meta.short };
  }

  // 建立的 Mat 都登記在 mats，finally 中統一 delete()（WebAssembly 記憶體不會自動回收）
  const mats = [];
  const track = m => {
    mats.push(m);
    return m;
  };
  let extra = {};
  try {
    const src = track(cv.imread(canvas));
    const rgb = track(new cv.Mat());
    cv.cvtColor(src, rgb, cv.COLOR_RGBA2RGB);
    const dst = track(new cv.Mat());

    // 卷積核濾鏡：filter2D
    if (meta.isKernel) {
      const kr = kernelForRatio(f, ratio);
      const k = track(cv.matFromArray(kr.size, kr.size, cv.CV_32F, kr.weights));
      cv.filter2D(rgb, dst, cv.CV_8U, k);
    } else if (f.type === 'median') {
      cv.medianBlur(rgb, dst, Math.min(255, odd(f.medianSize * ratio)));
    } else if (f.type === 'bilateral') {
      cv.bilateralFilter(rgb, dst, odd(7 * ratio), f.bilateralSigma, f.bilateralSigma * ratio);
    } else if (f.type === 'canny') {
      const gray = track(new cv.Mat());
      cv.cvtColor(rgb, gray, cv.COLOR_RGB2GRAY);
      const kb = odd(3 * ratio);
      cv.GaussianBlur(gray, gray, new cv.Size(kb, kb), 0);
      cv.Canny(gray, gray, f.cannyLow, f.cannyHigh, 3, false);
      if (ratio > 1.05) {
        const kd = track(cv.Mat.ones(odd(ratio), odd(ratio), cv.CV_8U));
        cv.dilate(gray, gray, kd);
      }
      cv.cvtColor(gray, dst, cv.COLOR_GRAY2RGB);
    } else if (f.type === 'morphology') {
      const ms = odd(f.morphSize * ratio);
      const M = track(cv.Mat.ones(ms, ms, cv.CV_8U));
      const op = { erode: cv.MORPH_ERODE, dilate: cv.MORPH_DILATE, open: cv.MORPH_OPEN, close: cv.MORPH_CLOSE }[
        f.morphOp
      ];
      if (f.morphTarget === 'binary') {
        const gray = track(new cv.Mat());
        cv.cvtColor(rgb, gray, cv.COLOR_RGB2GRAY);
        cv.threshold(gray, gray, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
        cv.morphologyEx(gray, gray, op, M);
        cv.cvtColor(gray, dst, cv.COLOR_GRAY2RGB);
      } else {
        cv.morphologyEx(rgb, dst, op, M);
      }
    } else if (f.type === 'grayscale') {
      const gray = track(new cv.Mat());
      cv.cvtColor(rgb, gray, cv.COLOR_RGB2GRAY);
      cv.cvtColor(gray, dst, cv.COLOR_GRAY2RGB);
    } else if (f.type === 'threshold') {
      const gray = track(new cv.Mat());
      cv.cvtColor(rgb, gray, cv.COLOR_RGB2GRAY);
      cv.threshold(gray, gray, f.threshVal, 255, cv.THRESH_BINARY);
      cv.cvtColor(gray, dst, cv.COLOR_GRAY2RGB);
    } else if (f.type === 'invert') {
      cv.bitwise_not(rgb, dst);
    } else if (f.type === 'sepia') {
      const k = track(
        cv.matFromArray(3, 3, cv.CV_32F, [0.393, 0.769, 0.189, 0.349, 0.686, 0.168, 0.272, 0.534, 0.131])
      );
      cv.transform(rgb, dst, k);
    } else if (f.type === 'hist_eq' || f.type === 'clahe') {
      // 直方圖等化／CLAHE：只處理 YCrCb 的亮度 Y，顏色不變
      const ycc = track(new cv.Mat());
      cv.cvtColor(rgb, ycc, cv.COLOR_RGB2YCrCb);
      const ch = track(new cv.MatVector());
      cv.split(ycc, ch);
      const y = ch.get(0);
      if (f.type === 'hist_eq') {
        cv.equalizeHist(y, y);
      } else {
        const clahe = new cv.CLAHE(f.claheClip, new cv.Size(f.claheTile, f.claheTile));
        clahe.apply(y, y);
        clahe.delete();
      }
      ch.set(0, y);
      y.delete();
      cv.merge(ch, ycc);
      cv.cvtColor(ycc, dst, cv.COLOR_YCrCb2RGB);
    } else if (f.type === 'hsv_segment') {
      extra = hsvSegment(rgb, dst, f.hsv, ratio, track);
    }
    const out = track(new cv.Mat());
    cv.cvtColor(dst, out, cv.COLOR_RGB2RGBA);
    cv.imshow(canvas, out);
  } finally {
    mats.forEach(m => m.delete());
  }
  restoreAlpha(canvas, alpha);

  // HSV 分割的「去背」輸出：把遮罩寫入 Alpha
  if (extra.alphaMask) {
    const am = extra.alphaMask;
    delete extra.alphaMask;
    const img = ctx.getImageData(0, 0, w, h);
    for (let k = 0; k < am.length; k++) img.data[k * 4 + 3] = Math.min(img.data[k * 4 + 3], am[k]);
    ctx.putImageData(img, 0, 0);
  }
  return { summary: meta.short, ...extra };
}

/**
 * HSV 色彩分割：inRange 取遮罩（色相下限 > 上限時代表跨過紅色，分兩段取聯集），
 * 開運算去雜點、閉運算補孔洞，再依輸出模式合成（保留該色／遮罩／去背）。
 */
function hsvSegment(rgb, dst, p, ratio, track) {
  const hsv = track(new cv.Mat());
  cv.cvtColor(rgb, hsv, cv.COLOR_RGB2HSV);
  const mask = track(new cv.Mat());
  const inRange = (h0, h1) => {
    const lo = track(new cv.Mat(hsv.rows, hsv.cols, hsv.type(), new cv.Scalar(h0, p.sMin, p.vMin, 0)));
    const hi = track(new cv.Mat(hsv.rows, hsv.cols, hsv.type(), new cv.Scalar(h1, p.sMax, p.vMax, 255)));
    const m = track(new cv.Mat());
    cv.inRange(hsv, lo, hi, m);
    return m;
  };
  if (p.hMin <= p.hMax) {
    inRange(p.hMin, p.hMax).copyTo(mask);
  } else {
    cv.bitwise_or(inRange(p.hMin, 179), inRange(0, p.hMax), mask);
  }
  if (p.open > 1) {
    const k = track(cv.Mat.ones(odd(p.open * ratio), odd(p.open * ratio), cv.CV_8U));
    cv.morphologyEx(mask, mask, cv.MORPH_OPEN, k);
  }
  if (p.close > 1) {
    const k = track(cv.Mat.ones(odd(p.close * ratio), odd(p.close * ratio), cv.CV_8U));
    cv.morphologyEx(mask, mask, cv.MORPH_CLOSE, k);
  }
  const coverage = cv.countNonZero(mask) / (mask.rows * mask.cols);

  if (p.output === 'mask') {
    cv.cvtColor(mask, dst, cv.COLOR_GRAY2RGB);
  } else if (p.output === 'cutout') {
    dst.create(rgb.rows, rgb.cols, rgb.type());
    dst.setTo(new cv.Scalar(0, 0, 0, 0));
    rgb.copyTo(dst, mask);
    return { coverage, alphaMask: new Uint8Array(mask.data) };
  } else {
    const gray = track(new cv.Mat());
    cv.cvtColor(rgb, gray, cv.COLOR_RGB2GRAY);
    cv.cvtColor(gray, dst, cv.COLOR_GRAY2RGB);
    rgb.copyTo(dst, mask);
  }
  return { coverage };
}

/** 色彩微調（亮度、對比、飽和度） */
function stageColor(canvas, c) {
  if (isColorIdentity(c)) return { summary: '' };
  const ctx = getCtx2d(canvas);
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  applyColorAdjust(img.data, c);
  ctx.putImageData(img, 0, 0);
  return { summary: `亮${c.brightness}/對${c.contrast}/飽${c.saturation}` };
}

/** 卷積濾鏡階段 = 濾鏡 + 色彩微調 */
function stageFilter(canvas, env, p) {
  const a = stageFilterOnly(canvas, env, p.filter);
  const b = stageColor(canvas, p.color);
  const parts = [p.filter.type !== 'none' ? a.summary : '', b.summary].filter(Boolean);
  return { summary: parts.join(' + ') || '無變化', skipped: a.skipped, identity: !parts.length, coverage: a.coverage };
}

// ================================================================
// 3. 管線階段：臉部偵測
// ================================================================

/** Haar Cascade：detectMultiScale，回傳的座標換算回原圖像素 */
function detectFacesHaar(src, p, s) {
  const boxes = [];
  const gray = new cv.Mat();
  const faces = new cv.RectVector();
  try {
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY, 0);
    cv.equalizeHist(gray, gray);
    const ms = Math.max(8, Math.round(p.minSize * s));
    state.classifier.detectMultiScale(gray, faces, p.scaleFactor, p.minNeighbors, 0, new cv.Size(ms, ms));
    for (let i = 0; i < faces.size(); i++) {
      const r = faces.get(i);
      boxes.push({ x: r.x, y: r.y, width: r.width, height: r.height });
    }
  } finally {
    gray.delete();
    faces.delete();
  }
  return boxes;
}

/** YuNet：FaceDetectorYN，輸入尺寸跟著影像大小，輸出邊界框與信心分數 */
function detectFacesDnn(src, p, s) {
  const boxes = [];
  const bgr = new cv.Mat();
  const out = new cv.Mat();
  try {
    cv.cvtColor(src, bgr, cv.COLOR_RGBA2BGR);
    const det = state.dnnDetector;
    det.setInputSize(new cv.Size(bgr.cols, bgr.rows));
    det.setScoreThreshold(p.dnnScore);
    det.detect(bgr, out);
    const ms = Math.max(4, Math.round(p.minSize * s));
    for (let i = 0; i < out.rows; i++) {
      const r = out.data32F.subarray(i * out.cols, i * out.cols + 15);
      const x = Math.max(0, Math.round(r[0])),
        y = Math.max(0, Math.round(r[1]));
      const w = Math.min(src.cols - x, Math.round(r[2])),
        h = Math.min(src.rows - y, Math.round(r[3]));
      if (w >= ms && h >= ms) boxes.push({ x, y, width: w, height: h, score: r[14] });
    }
  } finally {
    bgr.delete();
    out.delete();
  }
  return boxes;
}

/**
 * 偵測人臉並標記（方框／高斯模糊／馬賽克）。
 * 全解析度輸出時 env.faceBoxes 會帶入預覽偵測到的人臉框，不重新偵測，確保下載結果與畫面一致。
 */
function stageFace(canvas, env, p) {
  const useDnn = p.detector === 'dnn';
  const s = env.scale;
  let boxes;
  if (env.faceBoxes) {
    boxes = env.faceBoxes.map(b => ({ ...b }));
  } else {
    if (!state.cvReady) return { summary: '等待 OpenCV 載入', skipped: true, boxes: [] };
    if (useDnn && !state.dnnDetector) return { summary: state.dnnError || 'DNN 模型載入中…', skipped: true, boxes: [] };
    if (!useDnn && (!state.cascadeReady || !state.classifier))
      return { summary: 'Haar 模型載入中…', skipped: true, boxes: [] };
    const src = cv.imread(canvas);
    try {
      boxes = useDnn ? detectFacesDnn(src, p, s) : detectFacesHaar(src, p, s);
    } finally {
      src.delete();
    }
  }

  if (boxes.length && (p.mode === 'blur' || p.mode === 'mosaic')) {
    const mats = [];
    const track = m => {
      mats.push(m);
      return m;
    };
    try {
      const src = track(cv.imread(canvas));
      if (p.mode === 'blur') {
        const sigma = 16 * s;
        const m = Math.ceil(sigma * 4) + 2;
        boxes.forEach(b => {
          const ex = Math.max(0, b.x - m),
            ey = Math.max(0, b.y - m);
          const ew = Math.min(src.cols, b.x + b.width + m) - ex;
          const eh = Math.min(src.rows, b.y + b.height + m) - ey;
          const roi = track(src.roi(new cv.Rect(ex, ey, ew, eh)));
          const blurred = track(new cv.Mat());
          cv.GaussianBlur(roi, blurred, new cv.Size(0, 0), sigma, sigma);
          const inner = track(blurred.roi(new cv.Rect(b.x - ex, b.y - ey, b.width, b.height)));
          const target = track(src.roi(new cv.Rect(b.x, b.y, b.width, b.height)));
          inner.copyTo(target);
        });
      } else {
        boxes.forEach(b =>
          mosaicRegion(
            src.data,
            src.cols,
            b.x,
            b.y,
            b.width,
            b.height,
            Math.max(Math.round(8 * s), Math.floor(b.width / 10))
          )
        );
      }
      cv.imshow(canvas, src);
    } finally {
      mats.forEach(m => m.delete());
    }
  }

  if (p.mode === 'box' && boxes.length) {
    const ctx = getCtx2d(canvas);
    const lw = Math.max(1, p.lineWidth * s);
    const fs = Math.max(10, Math.round(13 * Math.max(s, 0.75)));
    boxes.forEach((b, idx) => {
      ctx.strokeStyle = p.color;
      ctx.lineWidth = lw;
      ctx.strokeRect(b.x, b.y, b.width, b.height);
      if (p.showLabel) {
        const score = b.score != null ? ` ${(b.score * 100).toFixed(0)}%` : '';
        const label = `Face #${idx + 1} (${Math.round(b.width / s)}×${Math.round(b.height / s)})${score}`;
        ctx.font = `bold ${fs}px sans-serif`;
        const tw = ctx.measureText(label).width;
        const lh = fs + 7;
        const ly = Math.max(lh, b.y);
        ctx.fillStyle = p.color;
        ctx.fillRect(b.x, ly - lh, tw + 10, lh);
        ctx.fillStyle = '#050507';
        ctx.textBaseline = 'alphabetic';
        ctx.fillText(label, b.x + 5, ly - 5);
      }
    });
  }

  const srcBoxes = boxes.map(b => ({
    x: Math.round(b.x / s),
    y: Math.round(b.y / s),
    width: Math.round(b.width / s),
    height: Math.round(b.height / s),
    ...(b.score != null ? { score: b.score } : {})
  }));
  const modeName = { box: '方框', blur: '模糊', mosaic: '馬賽克' }[p.mode];
  return { summary: `${useDnn ? 'DNN' : 'Haar'}${modeName}(${boxes.length})`, boxes: srcBoxes };
}

// ================================================================
// 4. 管線階段：浮水印
// ================================================================

/** 量測文字寬度用的離屏 context */
const _measureCtx = document.createElement('canvas').getContext('2d');

/** 字體選項對應的系統字型清單（各平台會選到最接近的中文字型） */
const WM_FONTS = {
  sans: '"Noto Sans TC", "PingFang TC", "Microsoft JhengHei", "Heiti TC", sans-serif',
  serif: '"Noto Serif TC", "Songti TC", "PMingLiU", "MingLiU", serif',
  kai: '"Kaiti TC", "BiauKai", "DFKai-SB", "KaiTi", "STKaiti", cursive, serif',
  round: '"Yuanti TC", "Arial Rounded MT Bold", "Hiragino Maru Gothic ProN", "Noto Sans TC", sans-serif',
  mono: '"Courier New", ui-monospace, "Noto Sans Mono CJK TC", monospace',
  impact: 'Impact, "Arial Black", "Noto Sans TC", sans-serif'
};

/** 依字體、粗細、大小組出 canvas 的 font 字串 */
function wmFontString(wm, size) {
  return `${wm.bold === false ? 'normal' : 'bold'} ${size}px ${WM_FONTS[wm.font] || WM_FONTS.sans}`;
}

/** 文字顏色是否偏亮（決定描邊與橫幅底色用深色或淺色） */
function wmContrastIsDark(hex) {
  const n = parseInt((hex || '#ffffff').slice(1), 16);
  return (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255 > 0.6;
}

/**
 * 計算浮水印區塊尺寸（文字、Logo、印章框內距、旋轉後的外框）。
 * 單位為目前畫布的像素；canvasW 用來換算 Logo 寬度。
 */
function getWatermarkMetrics(canvasW, scale, wm) {
  const logoImg = getLogoImage(wm.logoDataUrl);
  const useText = (wm.type === 'text' || wm.type === 'both') && wm.text.trim().length > 0;
  const useImg = (wm.type === 'image' || wm.type === 'both') && !!logoImg;
  const fontSize = wm.fontSize * scale;

  _measureCtx.font = wmFontString(wm, fontSize);
  const textW = useText ? _measureCtx.measureText(wm.text).width : 0;
  const textH = useText ? fontSize : 0;
  const logoW = useImg ? Math.round(canvasW * wm.logoScale) : 0;
  const logoH = useImg ? Math.round(logoW * (logoImg.height / logoImg.width)) : 0;
  const gap = useText && useImg ? 10 * scale : 0;

  const pad = wm.layout === 'stamp' ? Math.max(6 * scale, fontSize * 0.35) : 0;

  const blockW = Math.max(16 * scale, Math.max(textW, logoW)) + pad * 2;
  const blockH = Math.max(16 * scale, logoH + gap + textH) + pad * 2;
  const rot = ['banner', 'big'].includes(wm.layout) ? 0 : wm.rotate;
  const rad = (rot * Math.PI) / 180,
    cs = Math.abs(Math.cos(rad)),
    sn = Math.abs(Math.sin(rad));
  return {
    useText,
    useImg,
    fontSize,
    textW,
    textH,
    logoW,
    logoH,
    gap,
    pad,
    blockW,
    blockH,
    rot,
    rotW: blockW * cs + blockH * sn,
    rotH: blockW * sn + blockH * cs
  };
}

/** 平鋪與密集網格的每個浮水印中心座標（繪製與預覽區控制框共用） */
function wmTileCenters(w, h, scale, wm, m) {
  const dense = wm.layout === 'grid';
  const stepX = dense
    ? Math.max(m.rotW + 16 * scale, wm.tileGap * 0.55 * scale)
    : Math.max(m.blockW + 40 * scale, wm.tileGap * scale);
  const stepY = dense
    ? Math.max(m.rotH + 12 * scale, wm.tileGap * 0.4 * scale)
    : Math.max(m.blockH + 40 * scale, Math.round(wm.tileGap * 0.75) * scale);
  const out = [];
  let row = 0;
  for (let y = stepY / 2; y < h + stepY; y += stepY, row++) {
    const shift = dense ? 0 : (row % 2) * (stepX / 2);
    for (let x = (dense ? stepX / 2 : -stepX / 2) + shift; x < w + stepX; x += stepX) out.push([x, y]);
  }
  return out;
}

/** 圓角矩形路徑（印章框） */
function roundRectPath(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/**
 * 依排版方式繪製顯式浮水印：
 *   single／stamp：單一位置　tiled／grid：滿版平鋪　big：對角大字　banner：底部橫幅
 */
function drawVisibleWatermark(ctx, w, h, scale, wm) {
  const m = getWatermarkMetrics(w, scale, wm);
  const logoImg = getLogoImage(wm.logoDataUrl);
  if (!m.useText && !m.useImg) return { summary: '浮水印內容為空', skipped: true };
  const darkOutline = wmContrastIsDark(wm.color);

  ctx.save();
  ctx.globalAlpha = wm.opacity;

  // 以 (cx, cy) 為中心畫一個浮水印；k 為額外縮放、angle 為角度（度）
  const drawStamp = (cx, cy, k = 1, angle = m.rot) => {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate((angle * Math.PI) / 180);
    ctx.scale(k, k);
    if (m.pad) {
      const lw = Math.max(2 * scale, m.fontSize * 0.08);
      ctx.strokeStyle = wm.color;
      ctx.lineWidth = lw;
      roundRectPath(
        ctx,
        -m.blockW / 2 + lw / 2,
        -m.blockH / 2 + lw / 2,
        m.blockW - lw,
        m.blockH - lw,
        Math.min(m.blockH / 4, 10 * scale)
      );
      ctx.stroke();
    }
    let curY = -m.blockH / 2 + m.pad;
    if (m.useImg) {
      ctx.drawImage(logoImg, -m.logoW / 2, curY, m.logoW, m.logoH);
      curY += m.logoH + m.gap;
    }
    if (m.useText) {
      ctx.font = wmFontString(wm, m.fontSize);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      if (wm.shadow) {
        ctx.shadowColor = 'rgba(0, 0, 0, 0.8)';
        ctx.shadowBlur = 6 * scale;
        ctx.shadowOffsetX = 2 * scale;
        ctx.shadowOffsetY = 2 * scale;
      }
      if (wm.stroke) {
        ctx.lineJoin = 'round';
        ctx.lineWidth = Math.max(1.5 * scale, m.fontSize * 0.12);
        ctx.strokeStyle = darkOutline ? 'rgba(0,0,0,0.9)' : 'rgba(255,255,255,0.95)';
        ctx.strokeText(wm.text, 0, curY);
        ctx.shadowColor = 'transparent';
      }
      ctx.fillStyle = wm.color;
      ctx.fillText(wm.text, 0, curY);
    }
    ctx.restore();
  };

  const name = WM_STYLE_NAMES[wm.layout] || '顯式浮水印';
  if (wm.layout === 'tiled' || wm.layout === 'grid') {
    wmTileCenters(w, h, scale, wm, m).forEach(([x, y]) => drawStamp(x, y));
  } else if (wm.layout === 'big') {
    const angle = (-Math.atan2(h, w) * 180) / Math.PI;
    const k = (0.8 * Math.hypot(w, h)) / m.blockW;
    drawStamp(w / 2, h / 2, k, angle);
  } else if (wm.layout === 'banner') {
    const bandH = m.blockH + m.fontSize * 0.6 + (m.useText ? 0 : 12 * scale);
    ctx.save();
    ctx.globalAlpha = wm.opacity * (darkOutline ? 0.45 : 0.55);
    ctx.fillStyle = darkOutline ? '#000000' : '#ffffff';
    ctx.fillRect(0, h - bandH, w, bandH);
    ctx.restore();
    drawStamp(w / 2, h - bandH / 2, 1, 0);
  } else {
    drawStamp(wm.x * scale, wm.y * scale);
  }
  ctx.restore();
  return { summary: `顯式浮水印(${name})` };
}

/** 浮水印階段：顯式直接繪製；隱式在亮度的 DCT 係數中嵌入資料 */
function stageWatermark(canvas, env, wm) {
  const ctx = getCtx2d(canvas);
  if (wm.mode === 'dct') {
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const bits = typeof wm.dctStampBits === 'string' ? stringToBits(wm.dctStampBits) : wm.dctStampBits;
    const payload = buildDctPayloadBits({ ...wm, dctStampBits: bits });
    const res = dctEmbed(img.data, canvas.width, canvas.height, payload, wm.dctAlpha);
    if (!res.ok) return { summary: `圖片太小，DCT 需 ${res.needed} 區塊（僅 ${res.total}）`, skipped: true };
    ctx.putImageData(img, 0, 0);
    return { summary: `DCT浮水印(PSNR ${res.psnr.toFixed(1)})`, psnr: res.psnr };
  }
  return drawVisibleWatermark(ctx, canvas.width, canvas.height, env.scale, wm);
}

// ================================================================
// 5. 階段對照表與參數簽章
// ================================================================

/** 管線依 key 呼叫對應的處理函式 */
const STAGE_RUNNERS = {
  filter: stageFilter,
  vision: stageVision,
  face: stageFace,
  watermark: stageWatermark
};

/**
 * 把影響輸出的參數組成字串，作為快取的鍵。
 * 只有會改變結果的參數才放進去（例如浮水印平鋪時不含 x、y）。
 */
function stageParamSignature(key, p) {
  if (key === 'filter') return JSON.stringify([p, state.cvReady]);
  if (key === 'face') return JSON.stringify([p, state.cascadeReady, !!state.dnnDetector]);
  if (key === 'vision') return JSON.stringify([p, state.cvReady]);
  if (p.mode === 'dct') {
    return JSON.stringify([
      'dct',
      p.dctPayloadType,
      p.dctPayloadType === 'text' ? p.dctText : p.dctStampBits,
      p.dctAlpha
    ]);
  }
  return JSON.stringify([
    'vis',
    p.type,
    p.text,
    p.fontSize,
    p.color,
    p.shadow,
    p.opacity,
    p.rotate,
    p.font,
    p.bold,
    p.stroke,
    p.layout,
    ['single', 'stamp'].includes(p.layout) ? [Math.round(p.x), Math.round(p.y)] : p.tileGap,
    p.logoScale,
    p.logoDataUrl ? p.logoDataUrl.length + ':' + p.logoDataUrl.slice(-32) : ''
  ]);
}
