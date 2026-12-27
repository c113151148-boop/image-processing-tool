/**
 * ================================================================
 * 影像處理小程式 ─ js/renderer.js
 * ----------------------------------------------------------------
 * 負責：把運算結果畫到畫面上：預覽畫布與各種檢視模式（並排、拖曳對比、DCT 解碼）、
 *       縮放、浮水印控制框（移動／旋轉／縮放把手）、框選與文件角點，
 *       以及直方圖、通道分割的繪製、縮放與下載。
 * 依賴：state.js、algorithms.js、stages.js、pipeline.js
 * ================================================================
 */

// ================================================================
// 1. 畫布與主題顏色
// ================================================================

/** 主畫面、直方圖與 DCT 解碼用的畫布 */
const outputCanvas = document.getElementById('outputCanvas');
const outputCtx = outputCanvas.getContext('2d');
const histCanvas = document.getElementById('histogramCanvas');
const histCtx = histCanvas.getContext('2d');
const dctDecodedHostCanvas = document.createElement('canvas');

/** 目前主題的顏色（由 refreshThemeColors 讀取） */
let themeColors = null;

/** 從 CSS 變數讀取目前主題的顏色（輔助線、座標軸、外框等），切換主題時重新讀取 */
function refreshThemeColors() {
  const cs = getComputedStyle(document.documentElement);
  const v = name => cs.getPropertyValue(name).trim();
  themeColors = {
    axis: v('--chart-axis'),
    grid: v('--chart-grid'),
    guide: v('--guide'),
    guideActive: v('--guide-active'),
    guideSnap: v('--guide-snap'),
    bbox: v('--guide-bbox'),
    split: v('--split-line'),
    handleBg: v('--split-handle-bg'),
    handleFg: v('--split-handle-fg')
  };
  return themeColors;
}

/** 把 src 畫到 dst（尺寸跟著 src） */
function copyCanvasTo(src, dst) {
  if (!src || !src.width || !src.height) return;
  copyInto(dst, src);
}

/** 分隔線在指定寬度下的 x 座標（左右至少各保留 4%） */
function getSplitX(w) {
  return Math.round(w * Math.min(0.96, Math.max(0.04, state.splitRatio || 0.5)));
}

/** 拖曳對比的合成：分隔線左側為基準圖、右側為目前結果（畫面與下載共用） */
function paintSplitImages(ctx, baseline, current, splitX) {
  const { width: w, height: h } = ctx.canvas;
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(baseline, 0, 0, splitX, h, 0, 0, splitX, h);
  ctx.drawImage(current, splitX, 0, w - splitX, h, splitX, 0, w - splitX, h);
}

/** 拖曳對比：畫出左右兩張圖，再加上分隔線與把手（只顯示在畫面上，下載不包含） */
function drawSplitComparison(baseline) {
  const w = outputCanvas.width,
    h = outputCanvas.height;
  const c = themeColors || refreshThemeColors();
  const splitX = getSplitX(w);
  paintSplitImages(outputCtx, baseline, Engine.preview, splitX);

  outputCtx.save();
  outputCtx.strokeStyle = c.split;
  outputCtx.lineWidth = Math.max(2, Math.round(w / 320));
  outputCtx.beginPath();
  outputCtx.moveTo(splitX, 0);
  outputCtx.lineTo(splitX, h);
  outputCtx.stroke();

  const r = Math.max(14, Math.round(Math.min(w, h) / 28));
  const cy = Math.round(h / 2);
  outputCtx.fillStyle = c.handleBg;
  outputCtx.lineWidth = 2.5;
  outputCtx.beginPath();
  outputCtx.arc(splitX, cy, r, 0, Math.PI * 2);
  outputCtx.fill();
  outputCtx.stroke();
  outputCtx.fillStyle = c.handleFg;
  outputCtx.font = `bold ${Math.max(10, Math.round(r * 0.72))}px sans-serif`;
  outputCtx.textAlign = 'center';
  outputCtx.textBaseline = 'middle';
  outputCtx.fillText('◀▶', splitX, cy);
  outputCtx.restore();
}

// ================================================================
// 2. 浮水印控制框
// ================================================================

/**
 * 計算浮水印控制框的位置、旋轉角度與各把手座標（預覽畫布座標）。
 *   單一位置／印章框：可移動、旋轉、縮放
 *   平鋪／網格：控制框套在最靠近中心的那一個，調整後全部同步
 *   底部橫幅：只能縮放　　對角大字：自動排版，回傳 null
 */
function computeWmFrame(w, h) {
  if (!isVisibleWatermarkEditing()) return null;
  const wm = state.watermark,
    s = Engine.scale;
  const m = getWatermarkMetrics(w, s, wm);
  if (!m.useText && !m.useImg) return null;
  const L = wm.layout;
  const f = {
    hw: m.blockW / 2,
    hh: m.blockH / 2,
    ang: (m.rot * Math.PI) / 180,
    canMove: false,
    canRotate: true,
    canScale: true
  };
  if (L === 'single' || L === 'stamp') {
    Object.assign(f, { cx: wm.x * s, cy: wm.y * s, canMove: true });
  } else if (L === 'tiled' || L === 'grid') {
    let best = null,
      bd = Infinity;
    wmTileCenters(w, h, s, wm, m).forEach(([x, y]) => {
      const d = (x - w / 2) ** 2 + (y - h / 2) ** 2;
      if (d < bd) {
        bd = d;
        best = [x, y];
      }
    });
    Object.assign(f, { cx: best[0], cy: best[1] });
  } else if (L === 'banner') {
    const bandH = m.blockH + m.fontSize * 0.6 + (m.useText ? 0 : 12 * s);
    Object.assign(f, { cx: w / 2, cy: h - bandH / 2, canRotate: false });
  } else {
    return null;
  }
  const rect = outputCanvas.getBoundingClientRect();
  const ps = rect.width ? outputCanvas.width / rect.width : 1;
  const pad = 6 * ps;
  const cos = Math.cos(f.ang),
    sin = Math.sin(f.ang);
  const toCanvas = (lx, ly) => ({ x: f.cx + lx * cos - ly * sin, y: f.cy + lx * sin + ly * cos });
  const ex = f.hw + pad,
    ey = f.hh + pad;
  f.ps = ps;
  f.ex = ex;
  f.ey = ey;
  f.corners = [toCanvas(-ex, -ey), toCanvas(ex, -ey), toCanvas(ex, ey), toCanvas(-ex, ey)];
  f.topMid = toCanvas(0, -ey);
  f.rotHandle = toCanvas(0, -ey - 26 * ps);
  return f;
}

/** 游標命中哪個把手：'rotate' | 'scale' | 'move' | null */
function hitWmHandle(pt) {
  const f = state.ui.wmFrame;
  if (!f) return null;
  const near = (q, r) => Math.hypot(q.x - pt.x, q.y - pt.y) <= r * f.ps;
  if (f.canRotate && near(f.rotHandle, isTouchDevice() ? 20 : 13)) return 'rotate';
  const dx = pt.x - f.cx,
    dy = pt.y - f.cy;
  const lx = dx * Math.cos(f.ang) + dy * Math.sin(f.ang);
  const ly = -dx * Math.sin(f.ang) + dy * Math.cos(f.ang);
  // 手指較粗：控制框外側放大角點的觸控範圍；框內維持原大小，小浮水印仍能拖曳移動
  const inside = Math.abs(lx) < f.ex && Math.abs(ly) < f.ey;
  if (f.canScale && f.corners.some(c => near(c, isTouchDevice() && !inside ? 20 : 11))) return 'scale';
  if (f.canMove && Math.abs(lx) <= f.ex + 8 * f.ps && Math.abs(ly) <= f.ey + 8 * f.ps) return 'move';
  return null;
}

/** 畫出對齊輔助線、旋轉後的控制框、旋轉與縮放把手，拖曳時顯示目前角度或大小（不會輸出） */
function drawWatermarkGuides(ctx, w, h) {
  const wm = state.watermark;
  const s = Engine.scale;
  const c = themeColors || refreshThemeColors();
  const f = computeWmFrame(w, h);
  state.ui.wmFrame = f;
  if (!f) return;
  const g = state.ui.activeGuides;
  const margin = 24 * s;
  const ps = f.ps;
  const xf = state.ui.wmXform;

  ctx.save();
  if (f.canMove && wm.guidesEnable) {
    ctx.setLineDash([6 * ps, 5 * ps]);
    ctx.lineWidth = 1.2 * ps;
    ctx.strokeStyle = g.vCenter ? c.guideActive : c.guide;
    ctx.beginPath();
    ctx.moveTo(w / 2, 0);
    ctx.lineTo(w / 2, h);
    ctx.stroke();
    ctx.strokeStyle = g.hCenter ? c.guideActive : c.guide;
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();
    ctx.strokeStyle = c.guideSnap;
    if (g.leftMargin) {
      ctx.beginPath();
      ctx.moveTo(margin, 0);
      ctx.lineTo(margin, h);
      ctx.stroke();
    }
    if (g.rightMargin) {
      ctx.beginPath();
      ctx.moveTo(w - margin, 0);
      ctx.lineTo(w - margin, h);
      ctx.stroke();
    }
    if (g.topMargin) {
      ctx.beginPath();
      ctx.moveTo(0, margin);
      ctx.lineTo(w, margin);
      ctx.stroke();
    }
    if (g.bottomMargin) {
      ctx.beginPath();
      ctx.moveTo(0, h - margin);
      ctx.lineTo(w, h - margin);
      ctx.stroke();
    }
  }
  const active = state.ui.isDraggingWm || !!xf;
  const accent = getComputedStyle(document.documentElement).getPropertyValue('--primary').trim() || '#3b82f6';

  ctx.setLineDash([5 * ps, 4 * ps]);
  ctx.lineWidth = 1.5 * ps;
  ctx.strokeStyle = active ? c.guideActive : c.bbox;
  ctx.beginPath();
  f.corners.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
  ctx.closePath();
  ctx.stroke();
  ctx.setLineDash([]);

  if (f.canRotate) {
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.5 * ps;
    ctx.beginPath();
    ctx.moveTo(f.topMid.x, f.topMid.y);
    ctx.lineTo(f.rotHandle.x, f.rotHandle.y);
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(f.rotHandle.x, f.rotHandle.y, 7 * ps, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = 2 * ps;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(f.rotHandle.x, f.rotHandle.y, 3.2 * ps, -Math.PI * 0.9, Math.PI * 0.4);
    ctx.stroke();
  }

  if (f.canScale) {
    const r = 5 * ps;
    f.corners.forEach(q => {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(q.x - r, q.y - r, r * 2, r * 2);
      ctx.strokeStyle = accent;
      ctx.lineWidth = 2 * ps;
      ctx.strokeRect(q.x - r, q.y - r, r * 2, r * 2);
    });
  }

  if (xf) {
    const label =
      xf.mode === 'rotate'
        ? `${wm.rotate}°`
        : wm.type === 'image'
          ? `Logo ${Math.round(wm.logoScale * 100)}%`
          : `${wm.fontSize} px`;
    const at = xf.mode === 'rotate' ? f.rotHandle : f.corners[2];
    ctx.font = `600 ${12 * ps}px -apple-system, "Segoe UI", "Noto Sans TC", sans-serif`;
    const tw = ctx.measureText(label).width + 12 * ps;
    const bx = Math.min(w - tw - 4 * ps, Math.max(4 * ps, at.x + 12 * ps)),
      by = Math.max(4 * ps, at.y - 26 * ps);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
    ctx.fillRect(bx, by, tw, 20 * ps);
    ctx.fillStyle = '#ffffff';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, bx + 6 * ps, by + 10 * ps);
  }
  ctx.restore();
}

/** 可拖曳定位的浮水印排版（其餘排版自動排列） */
function isPositionedWatermark() {
  return ['single', 'stamp'].includes(state.watermark.layout);
}

/** 目前是否在編輯顯式浮水印：浮水印分頁、顯式，且在即時預覽（或已勾選時的結果圖片） */
function isVisibleWatermarkEditing() {
  if (state.activeTab !== 'watermark' || state.watermark.mode !== 'visible') return false;
  return state.viewMode === 'live' || (state.viewMode === 'result' && state.enabled.watermark);
}

// ================================================================
// 3. 預覽畫面
// ================================================================

/** 依 state.zoom 設定畫布的顯示尺寸（'fit' 為適合視窗） */
function applyZoom() {
  const label = document.getElementById('zoomLabel');
  if (state.zoom === 'fit') {
    outputCanvas.style.width = '';
    outputCanvas.style.height = '';
    outputCanvas.classList.add('fit');
    label.textContent = '適合';
    return;
  }
  const z = state.zoom / Engine.scale;
  outputCanvas.classList.remove('fit');
  outputCanvas.style.width = `${Math.round(outputCanvas.width * z)}px`;
  outputCanvas.style.height = `${Math.round(outputCanvas.height * z)}px`;
  label.textContent = `${Math.round(state.zoom * 100)}%`;
}

/** 依目前的檢視模式重畫預覽區，並更新提示文字 */
function renderStage() {
  const w = Engine.source.width,
    h = Engine.source.height;
  if (!w || !h || !state.hasImage) return;
  if (outputCanvas.width !== w || outputCanvas.height !== h) {
    outputCanvas.width = w;
    outputCanvas.height = h;
  }
  applyZoom();

  const singleVp = document.getElementById('singleStageViewport');
  const dualVp = document.getElementById('dualStageViewport');
  const singleTag = document.getElementById('singleCanvasTag');
  const singleDl = document.getElementById('singleCanvasDlBtn');
  const hintText = document.getElementById('stageHintText');
  const baselineRow = document.getElementById('compareBaselineWrap');
  const showBaseline = state.viewMode === 'split' || state.viewMode === 'sidebyside';
  baselineRow.style.display = showBaseline ? 'inline-flex' : 'none';

  const rc = document.getElementById('dualRightCanvas');

  // 並排：左右兩張畫布
  if (state.viewMode === 'sidebyside') {
    singleVp.style.display = 'none';
    dualVp.style.display = 'grid';
    document.getElementById('dualLeftTag').textContent = getCompareBaselineLabel();
    document.getElementById('dualRightTag').textContent = '即時預覽';
    copyCanvasTo(getCompareBaselineCanvas(), document.getElementById('dualLeftCanvas'));
    copyCanvasTo(Engine.preview, rc);
    rc.style.imageRendering = '';
    applyDualZoom();
    hintText.textContent = '左：對照基準｜右：即時預覽（勾選效果 + 目前功能）';
    return;
  }

  // DCT 解碼：顯示每個 8×8 區塊讀出的位元
  if (state.viewMode === 'dct_decode') {
    singleVp.style.display = 'none';
    dualVp.style.display = 'grid';
    document.getElementById('dualLeftTag').textContent = 'DCT 抹除浮水印近似圖';
    document.getElementById('dualRightTag').textContent = 'DCT 提取浮水印';
    copyCanvasTo(
      state.ui.hasDecodedResult ? dctDecodedHostCanvas : Engine.source,
      document.getElementById('dualLeftCanvas')
    );
    copyCanvasTo(document.getElementById('dctExtractRightCanvas'), rc);
    rc.style.width = '256px';
    rc.style.height = '';
    rc.style.imageRendering = 'pixelated';
    applyDualZoom(true);
    hintText.textContent = 'DCT 解碼檢視：左側為抹除浮水印近似圖，右側為提取浮水印';
    return;
  }

  singleVp.style.display = 'flex';
  dualVp.style.display = 'none';
  outputCtx.globalAlpha = 1;
  outputCtx.globalCompositeOperation = 'source-over';
  outputCtx.clearRect(0, 0, w, h);

  if (state.viewMode === 'original') {
    outputCtx.drawImage(Engine.source, 0, 0);
    singleTag.textContent = '原始圖片';
    singleDl.textContent = '下載原圖';
    hintText.textContent = '目前檢視原始未處理影像（下載為全解析度原檔）';
    return;
  }

  // 拖曳對比
  if (state.viewMode === 'split') {
    drawSplitComparison(getCompareBaselineCanvas());
    singleTag.textContent = `左：${getCompareBaselineLabel()}｜右：即時預覽`;
    singleDl.textContent = '下載對比圖';
    hintText.textContent = '拖曳分隔線調整比例；下載的對比圖不含分隔線';
    return;
  }

  const isResult = state.viewMode === 'result';
  outputCtx.drawImage(isResult ? Engine.result : Engine.preview, 0, 0);
  const tool = state.activeTab === 'vision' ? state.vision.mode : null;
  state.ui.wmFrame = null;

  // 單張畫面：依目前的操作畫上輔助圖層（浮水印控制框、文件角點、框選範圍）
  if (isVisibleWatermarkEditing() && state.watermark.layout !== 'big') {
    drawWatermarkGuides(outputCtx, w, h);
    const L = state.watermark.layout;
    hintText.textContent = isPositionedWatermark()
      ? `拖曳浮水印移動、拖上方圓點旋轉、拖四角縮放${isTouchDevice() ? '' : '；也可點畫面後用方向鍵移動、[ ] 旋轉、＋／− 縮放'}（控制框不會輸出）`
      : L === 'banner'
        ? '拖曳四角可調整橫幅文字大小（控制框不會輸出）'
        : '控制框套在其中一個浮水印上：拖上方圓點旋轉、拖四角縮放，全部會同步改變（控制框不會輸出）';
  } else if (isVisibleWatermarkEditing() && state.watermark.layout === 'big') {
    hintText.textContent = '對角大字會自動配合圖片大小與對角線角度';
  } else if (tool === 'docscan') {
    drawDocHandles(outputCtx, w, h);
    hintText.textContent = `拖曳四個藍色角點對齊文件邊緣；${isNarrow() ? '下方' : '右側'}預覽會即時顯示校正結果`;
  } else if (tool === 'template' || tool === 'grabcut') {
    drawSelectionOverlay(outputCtx, w, h, tool);
    hintText.textContent =
      tool === 'template' ? '在畫面上拖曳框出要尋找的圖案（範本）' : '在畫面上拖曳框住要保留的主體，框外會被視為背景';
  } else if (state.pickMode === 'hsv' && state.activeTab === 'filter') {
    hintText.textContent = '吸管取色中：在畫面上點一下要保留的顏色';
  } else if (isResult) {
    hintText.textContent = '結果圖片：只包含上方勾選的效果';
  } else {
    hintText.textContent = `即時預覽：勾選的效果 + 目前「${STAGE_DEFS[state.activeTab].title}」的操作效果${isTouchDevice() ? '' : '；Ctrl + 滾輪縮放'}`;
  }
  singleTag.textContent = isResult ? '結果圖片' : '即時預覽';
  singleDl.textContent = isResult ? '下載結果圖片' : '下載即時預覽';
}

/** 文件掃描的四個角點與連線 */
function drawDocHandles(ctx, w, h) {
  const c = themeColors || refreshThemeColors();
  const pts = (state.vision.docCorners || defaultDocCorners()).map(q => ({ x: q.x * w, y: q.y * h }));
  const k = outputCanvas.width / Math.max(1, outputCanvas.getBoundingClientRect().width);
  ctx.save();
  ctx.strokeStyle = c.split;
  ctx.lineWidth = 2 * k;
  ctx.setLineDash([8 * k, 5 * k]);
  ctx.beginPath();
  pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  ctx.closePath();
  ctx.stroke();
  ctx.setLineDash([]);
  const labels = ['左上', '右上', '右下', '左下'];
  pts.forEach((p, i) => {
    ctx.fillStyle = state.ui.dragCorner === i ? c.guideActive : c.split;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 9 * k, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2 * k;
    ctx.stroke();
    ctx.font = `bold ${12 * k}px sans-serif`;
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = 'rgba(0,0,0,0.7)';
    ctx.lineWidth = 3 * k;

    // 標籤預設在角點右上方；超出圖片範圍時移到左側或往下
    const tw = ctx.measureText(labels[i]).width;
    const tx = p.x + 12 * k + tw > w ? p.x - 12 * k - tw : p.x + 12 * k;
    const ty = Math.max(14 * k, p.y - 10 * k);
    ctx.strokeText(labels[i], tx, ty);
    ctx.fillText(labels[i], tx, ty);
  });
  ctx.restore();
}

/** 範本比對／GrabCut 的框選範圍（拖曳中的虛線框或已選定的範圍） */
function drawSelectionOverlay(ctx, w, h, tool) {
  const c = themeColors || refreshThemeColors();
  const r = state.ui.rectDraft || (tool === 'template' ? state.vision.tplRect : state.vision.gcRect);
  if (!r) return;
  const k = outputCanvas.width / Math.max(1, outputCanvas.getBoundingClientRect().width);
  ctx.save();
  ctx.strokeStyle = state.ui.rectDraft ? c.guideActive : c.split;
  ctx.lineWidth = 2 * k;
  ctx.setLineDash([6 * k, 4 * k]);
  ctx.strokeRect(r.x * w, r.y * h, r.w * w, r.h * h);
  ctx.restore();
}

/** 並排檢視的兩張畫布套用相同的縮放 */
function applyDualZoom(skipRight) {
  const cards = [
    document.getElementById('dualLeftCanvas'),
    skipRight ? null : document.getElementById('dualRightCanvas')
  ].filter(Boolean);
  cards.forEach(cv2 => {
    if (state.zoom === 'fit') {
      cv2.style.width = '';
      cv2.style.height = '';
      cv2.classList.remove('zoomed');
    } else {
      const z = state.zoom / Engine.scale;
      cv2.style.width = `${Math.round(cv2.width * z)}px`;
      cv2.style.height = `${Math.round(cv2.height * z)}px`;
      cv2.classList.add('zoomed');
    }
  });
}

// ================================================================
// 4. 直方圖與通道分割
// ================================================================

/** 直方圖與通道影像的暫存（重複使用，避免每次重新配置） */
const histBuffers = {
  hists: [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)],
  images: [null, null, null],
  w: 0,
  h: 0,
  space: 'RGB'
};

/** 尺寸改變時才重新配置三張通道影像 */
function ensureChannelImages(w, h) {
  if (histBuffers.w === w && histBuffers.h === h && histBuffers.images[0]) return;
  histBuffers.images = [new ImageData(w, h), new ImageData(w, h), new ImageData(w, h)];
  histBuffers.w = w;
  histBuffers.h = h;
}

/** 依色彩空間回傳三個通道的名稱 */
function channelLabels(space) {
  return space === 'RGB'
    ? ['R 通道', 'G 通道', 'B 通道']
    : space === 'YUV'
      ? ['Y 通道 (亮度)', 'U 通道 (Cb)', 'V 通道 (Cr)']
      : ['H 通道 (色相)', 'S 通道 (飽和度)', 'V 通道 (明度)'];
}

/** 重新計算並繪製直方圖與三張通道分割圖 */
function renderHistogramAndChannels() {
  const disp = getDisplayCanvas();
  const w = disp.width,
    h = disp.height;
  if (!w || !h) return;
  const space = document.getElementById('histColorSpace').value;
  const colorize = document.getElementById('channelColorize').checked;
  ensureChannelImages(w, h);
  const src = getCtx2d(disp).getImageData(0, 0, w, h).data;
  computeHistogramAndChannels(
    src,
    space,
    colorize,
    histBuffers.hists,
    histBuffers.images.map(i => i.data)
  );
  histBuffers.space = space;

  const names = channelLabels(space);
  histBuffers.images.forEach((img, idx) => {
    const c = document.getElementById(`channelCanvas${idx}`);
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    c.getContext('2d').putImageData(img, 0, 0);
    document.getElementById(`ch${idx}Tag`).textContent = names[idx];
  });
  drawHistogramWithAxes();
}

/** 直方圖繪圖區的留白（左側放 Y 軸刻度與標題） */
const HIST_PAD = { l: 66, r: 16, t: 14, b: 38 };

/** 依「顯示尺寸 × 裝置像素比」設定直方圖畫布解析度，文字與線條在高解析度螢幕上才清楚 */
function sizeHistCanvas() {
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  const r = histCanvas.getBoundingClientRect();
  const w = Math.max(240, Math.round(r.width || 820));
  const h = Math.max(100, Math.round(r.height || 168));
  const pw = Math.round(w * dpr),
    ph = Math.round(h * dpr);
  if (histCanvas.width !== pw || histCanvas.height !== ph) {
    histCanvas.width = pw;
    histCanvas.height = ph;
  }
  return { w, h, dpr };
}

/** 各色彩空間三個通道的線條與填色 */
function histPalette(space, c) {
  return space === 'RGB'
    ? [
        ['#f87171', 'rgba(248,113,113,0.22)'],
        ['#4ade80', 'rgba(74,222,128,0.22)'],
        ['#60a5fa', 'rgba(96,165,250,0.22)']
      ]
    : space === 'YUV'
      ? [
          [c.axis, 'rgba(148,163,184,0.22)'],
          ['#38bdf8', 'rgba(56,189,248,0.22)'],
          ['#fb7185', 'rgba(251,113,133,0.22)']
        ]
      : [
          ['#f472b6', 'rgba(244,114,182,0.22)'],
          ['#fbbf24', 'rgba(251,191,36,0.22)'],
          ['#34d399', 'rgba(52,211,153,0.22)']
        ];
}

/** X 軸刻度：依顯示範圍選擇間距 */
function niceTicks(lo, hi) {
  const span = hi - lo;
  const step = span <= 20 ? 2 : span <= 40 ? 5 : span <= 80 ? 10 : span <= 160 ? 32 : 64;
  const ticks = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) ticks.push(v);
  if (ticks[ticks.length - 1] !== hi && hi === 255 && hi - ticks[ticks.length - 1] > step / 3) ticks.push(255);
  return ticks;
}

/**
 * 繪製直方圖本體（座標軸、格線、曲線或長條、刻度與標題）。
 * ctx 已縮放成 CSS 像素；fs 為字級倍率（下載高解析度圖時放大）。
 * 顯示範圍在 64 階以內時改用長條，每個灰階值一格。
 */
function paintHistogram(ctx, cw, ch, fs = 1) {
  const [h0, h1, h2] = histBuffers.hists;
  const space = histBuffers.space;
  const chMode = document.getElementById('histChannelSelect').value;
  const c = themeColors || refreshThemeColors();
  const P = { l: HIST_PAD.l * fs, r: HIST_PAD.r * fs, t: HIST_PAD.t * fs, b: HIST_PAD.b * fs };
  const plotW = cw - P.l - P.r;
  const plotH = ch - P.t - P.b;
  const [lo, hi] = state.histRange;
  const span = Math.max(1, hi - lo);
  const xOf = bin => P.l + ((bin - lo) / span) * plotW;
  const palette = histPalette(space, c);
  const active = chMode === 'all' ? [0, 1, 2] : [parseInt(chMode, 10)];
  const arrs = [h0, h1, h2];
  const empty = !state.hasImage;

  // Y 軸上限只看顯示範圍內的值；0 與 255 的大量堆積不會把其他數值壓扁
  let inner = 10,
    edge = 10;
  active.forEach(i => {
    for (let b = lo; b <= hi; b++) {
      const v = arrs[i][b];
      if ((b === 0 || b === 255) && span > 64) {
        if (v > edge) edge = v;
      } else if (v > inner) inner = v;
    }
  });
  let maxCount = inner <= edge * 0.01 ? edge : Math.max(inner, Math.min(edge, inner * 6));
  const useLog = state.histLog;
  if (useLog)
    active.forEach(i => {
      for (let b = lo; b <= hi; b++) if (arrs[i][b] > maxCount) maxCount = arrs[i][b];
    });
  const yNorm = v => (useLog ? Math.log1p(v) / Math.log1p(maxCount) : Math.min(1, v / maxCount));

  ctx.lineWidth = 1;
  ctx.strokeStyle = c.grid;
  [0, 0.25, 0.5, 0.75, 1].forEach(r => {
    const y = Math.round(P.t + plotH * (1 - r)) + 0.5;
    ctx.beginPath();
    ctx.moveTo(P.l, y);
    ctx.lineTo(P.l + plotW, y);
    ctx.stroke();
  });

  ctx.save();
  ctx.beginPath();
  ctx.rect(P.l, P.t - 1, plotW, plotH + 2);
  ctx.clip();
  if (!empty) {
    const bars = span <= 64;
    active.forEach(i => {
      const hist = arrs[i];
      ctx.beginPath();
      ctx.moveTo(bars ? P.l : xOf(Math.max(0, lo - 1)), P.t + plotH);
      if (bars) {
        const bw = plotW / (span + 1);
        for (let b = lo; b <= hi; b++) {
          const x0 = P.l + (b - lo) * bw;
          const y = P.t + plotH * (1 - yNorm(hist[b]));
          ctx.lineTo(x0, y);
          ctx.lineTo(x0 + bw, y);
        }
        ctx.lineTo(P.l + plotW, P.t + plotH);
      } else {
        for (let b = Math.max(0, lo - 1); b <= Math.min(255, hi + 1); b++)
          ctx.lineTo(xOf(b), P.t + plotH * (1 - yNorm(hist[b])));
        ctx.lineTo(xOf(Math.min(255, hi + 1)), P.t + plotH);
      }
      ctx.closePath();
      ctx.fillStyle = palette[i][1];
      ctx.fill();
      ctx.strokeStyle = palette[i][0];
      ctx.lineWidth = 1.5 * fs;
      ctx.lineJoin = 'round';
      ctx.stroke();
    });
  }
  ctx.restore();

  ctx.strokeStyle = c.axis;
  ctx.lineWidth = 1.2 * fs;
  ctx.beginPath();
  ctx.moveTo(P.l, P.t);
  ctx.lineTo(P.l, P.t + plotH);
  ctx.lineTo(P.l + plotW, P.t + plotH);
  ctx.stroke();

  const fontFam = '-apple-system, "Segoe UI", "Noto Sans TC", "Microsoft JhengHei", sans-serif';
  ctx.fillStyle = c.axis;
  ctx.font = `${12 * fs}px ${fontFam}`;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  const fmtK = v => (v >= 1000 ? (v / 1000).toFixed(1) + 'k' : String(Math.round(v)));
  if (!empty) {
    ctx.fillText(fmtK(maxCount), P.l - 7 * fs, P.t + 4 * fs);
    ctx.fillText(
      useLog ? fmtK(Math.round(Math.expm1(Math.log1p(maxCount) / 2))) : fmtK(maxCount / 2),
      P.l - 7 * fs,
      P.t + plotH / 2
    );
  }
  ctx.fillText('0', P.l - 7 * fs, P.t + plotH);

  ctx.save();
  ctx.translate(12 * fs, P.t + plotH / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.textAlign = 'center';
  ctx.fillText(useLog ? '像素數量 (log)' : '像素數量', 0, 0);
  ctx.restore();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  const tickW = span <= 64 ? plotW / (span + 1) : 0;
  niceTicks(lo, hi).forEach(bin => {
    const x = span <= 64 ? P.l + ((bin - lo) / (span + 1)) * plotW + tickW / 2 : xOf(bin);
    ctx.beginPath();
    ctx.moveTo(x, P.t + plotH);
    ctx.lineTo(x, P.t + plotH + 4 * fs);
    ctx.stroke();
    ctx.fillText(String(bin), x, P.t + plotH + 6 * fs);
  });
  const xTitle =
    space === 'RGB'
      ? 'X 軸：RGB 通道像素強度'
      : space === 'YUV'
        ? 'X 軸：YUV 亮度與色度階數'
        : 'X 軸：HSV 歸一化通道階數';
  ctx.font = `${11.5 * fs}px ${fontFam}`;
  ctx.fillText(`${xTitle}（${lo} – ${hi}）`, P.l + plotW / 2, P.t + plotH + 21 * fs);
  if (empty) {
    ctx.textBaseline = 'middle';
    ctx.font = `${13 * fs}px ${fontFam}`;
    ctx.fillText('尚未載入圖片', P.l + plotW / 2, P.t + plotH / 2);
  }
}

/** 重畫直方圖並更新範圍標籤 */
function drawHistogramWithAxes() {
  const { w, h, dpr } = sizeHistCanvas();
  histCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  histCtx.clearRect(0, 0, w, h);
  paintHistogram(histCtx, w, h);
  const lab = document.getElementById('histZoomLabel');
  if (lab) lab.textContent = `${state.histRange[0]}–${state.histRange[1]}`;
}

/** 沒有圖片時清空直方圖與通道分割 */
function clearHistogramAndChannels() {
  histBuffers.hists.forEach(a => a.fill(0));
  [0, 1, 2].forEach(i => {
    const c = document.getElementById(`channelCanvas${i}`);
    c.width = 1;
    c.height = 1;
  });
  drawHistogramWithAxes();
}

// ================================================================
// 5. 直方圖縮放、平移與下載
// ================================================================

/** 設定 X 軸顯示範圍（最少 16 階，不超出 0～255） */
function setHistRange(lo, hi) {
  const span = Math.max(15, Math.min(255, hi - lo));
  lo = Math.round(Math.max(0, Math.min(255 - span, lo)));
  state.histRange = [lo, lo + Math.round(span)];
  drawHistogramWithAxes();
}

/** 以 centerBin（未指定時為中央）為中心放大或縮小 */
function histZoomStep(dir, centerBin) {
  const [lo, hi] = state.histRange;
  const c = centerBin == null ? (lo + hi) / 2 : centerBin;
  const span = (hi - lo) * (dir > 0 ? 0.6 : 1 / 0.6);
  const t = centerBin == null ? 0.5 : (c - lo) / Math.max(1, hi - lo);
  setHistRange(c - span * t, c - span * t + span);
}

/** 直方圖恢復顯示完整的 0～255 */
function histZoomReset() {
  setHistRange(0, 255);
}

/** 滑鼠位置對應的灰階值 */
function histBinAt(clientX) {
  const rect = histCanvas.getBoundingClientRect();
  const plotW = rect.width - HIST_PAD.l - HIST_PAD.r;
  const [lo, hi] = state.histRange;
  const t = Math.min(1, Math.max(0, (clientX - rect.left - HIST_PAD.l) / plotW));
  const span = hi - lo;
  return span <= 64 ? Math.min(hi, lo + Math.floor(t * (span + 1))) : Math.round(lo + t * span);
}

/** 顯示游標所在灰階值的三通道數量 */
function handleHistogramHover(e) {
  if (!state.hasImage) return;
  const bin = histBinAt(e.clientX);
  const [h0, h1, h2] = histBuffers.hists;
  const L = histBuffers.space.split('');
  document.getElementById('histHoverTooltip').textContent =
    `強度 X=${bin} | ${L[0]}:${h0[bin]} · ${L[1]}:${h1[bin]} · ${L[2]}:${h2[bin]}`;
}

/** Ctrl + 滾輪縮放（一般滾輪保留給頁面捲動）、放大後拖曳平移、雙擊重設 */
function initHistogramInteractions() {
  if (isTouchDevice()) document.getElementById('histHoverTooltip').textContent = '點一下圖表查看數值';
  histCanvas.addEventListener(
    'wheel',
    e => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      histZoomStep(e.deltaY < 0 ? 1 : -1, histBinAt(e.clientX));
    },
    { passive: false }
  );
  const drag = { on: false, x: 0, lo: 0, hi: 255 };
  histCanvas.addEventListener('pointerdown', e => {
    if (state.histRange[1] - state.histRange[0] >= 255) return;
    Object.assign(drag, { on: true, x: e.clientX, lo: state.histRange[0], hi: state.histRange[1] });
    histCanvas.setPointerCapture(e.pointerId);
    histCanvas.style.cursor = 'grabbing';
  });
  histCanvas.addEventListener('pointermove', e => {
    if (!drag.on) return;
    const rect = histCanvas.getBoundingClientRect();
    const plotW = rect.width - HIST_PAD.l - HIST_PAD.r;
    const shift = (-(e.clientX - drag.x) / plotW) * (drag.hi - drag.lo);
    setHistRange(drag.lo + shift, drag.hi + shift);
  });
  const end = () => {
    drag.on = false;
    histCanvas.style.cursor = '';
  };
  histCanvas.addEventListener('pointerup', end);
  histCanvas.addEventListener('pointercancel', end);
  histCanvas.addEventListener('dblclick', histZoomReset);
  if (window.ResizeObserver) new ResizeObserver(() => drawHistogramWithAxes()).observe(histCanvas);
}

/** 以 1600px 寬、實心背景重新繪製直方圖，預覽確認後下載 PNG */
async function downloadHistogram() {
  if (!requireImage('下載直方圖')) return;
  const rect = histCanvas.getBoundingClientRect();
  const W = 1600,
    H = Math.max(360, Math.round((W * rect.height) / Math.max(1, rect.width)));
  const fs = W / Math.max(1, rect.width);
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d');
  ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--panel-alt').trim() || '#ffffff';
  ctx.fillRect(0, 0, W, H);
  paintHistogram(ctx, W, H, fs);
  const blob = await new Promise(r => c.toBlob(r, 'image/png'));
  const base = (state.fileName || 'image').replace(/\.[^/.]+$/, '');
  previewDownload(blob, `${base}_histogram_${histBuffers.space}.png`);
}

// ================================================================
// 6. DCT 圖章
// ================================================================

/** 把 32×32 的圖章位元畫成黑白小圖 */
function drawStampBits(canvas, bits) {
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(32, 32);
  for (let i = 0; i < 1024; i++) {
    const v = bits && bits[i] ? 255 : 0;
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
}
