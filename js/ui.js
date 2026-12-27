/**
 * ================================================================
 * 影像處理小程式 ─ js/ui.js
 * ----------------------------------------------------------------
 * 負責：使用者操作：控制項與 state 的雙向綁定、分頁與檢視模式切換、預覽畫布的滑鼠／觸控／鍵盤互動
 *       （拖曳浮水印、旋轉縮放把手、框選、文件角點、平移縮放）、下載、主題、側邊欄與功能區收合、
 *       區塊寬高調整。
 * 依賴：state.js、pipeline.js、renderer.js、panels.js、workflow.js
 * ================================================================
 */

// ================================================================
// 1. 控制項綁定
// ================================================================

/** 百分比滑桿 ⇄ 0～1 的參數 */
const pct = { toState: v => v / 100, fromState: v => Math.round(v * 100) };

/**
 * 所有「固定存在於 HTML」的控制項與 state 的對應。每一筆：
 *   id：元素 id　obj()：要寫入的物件　key：欄位名稱　tab：所屬功能
 *   kind：'value' | 'int' | 'float' | 'check'　fmt：數值標籤格式
 *   toState／fromState：數值轉換　clamp：範圍限制　after：寫入後要執行的動作
 *   viewOnly：只影響顯示，不需要重新運算
 * 動態產生的滑桿（例如濾鏡參數）由 panels.js 的 bindDynamicRange() 處理。
 */
const CONTROL_BINDINGS = [
  {
    id: 'faceDetector',
    obj: () => state.face,
    tab: 'face',
    key: 'detector',
    kind: 'value',
    after: () => syncFaceDetectorUI()
  },
  {
    id: 'faceDnnScore',
    obj: () => state.face,
    tab: 'face',
    key: 'dnnScore',
    kind: 'int',
    ...pct,
    fmt: v => `${Math.round(v * 100)}%`
  },
  { id: 'faceScale', obj: () => state.face, tab: 'face', key: 'scaleFactor', kind: 'float', fmt: v => v.toFixed(2) },
  { id: 'faceNeighbors', obj: () => state.face, tab: 'face', key: 'minNeighbors', kind: 'int', fmt: v => v },
  { id: 'faceMinSize', obj: () => state.face, tab: 'face', key: 'minSize', kind: 'int', fmt: v => `${v} px` },
  { id: 'faceMode', obj: () => state.face, tab: 'face', key: 'mode', kind: 'value', after: () => syncFaceDetectorUI() },
  { id: 'faceColor', obj: () => state.face, tab: 'face', key: 'color', kind: 'value' },
  { id: 'faceLineWidth', obj: () => state.face, tab: 'face', key: 'lineWidth', kind: 'int', fmt: v => `${v} px` },
  { id: 'faceShowLabel', obj: () => state.face, tab: 'face', key: 'showLabel', kind: 'check' },

  {
    id: 'visionMode',
    obj: () => state.vision,
    tab: 'vision',
    key: 'mode',
    kind: 'value',
    after: () => {
      syncVisionUI();
      if (state.vision.mode === 'docscan' && !state.vision.docCorners) autoDetectDocument(true);
    }
  },
  { id: 'visCannyLow', obj: () => state.vision, tab: 'vision', key: 'cannyLow', kind: 'int', fmt: v => v },
  { id: 'visCannyHigh', obj: () => state.vision, tab: 'vision', key: 'cannyHigh', kind: 'int', fmt: v => v },
  { id: 'visLineThresh', obj: () => state.vision, tab: 'vision', key: 'lineThresh', kind: 'int', fmt: v => `${v} 票` },
  { id: 'visMinLineLen', obj: () => state.vision, tab: 'vision', key: 'minLineLen', kind: 'int', fmt: v => `${v} px` },
  { id: 'visMaxLineGap', obj: () => state.vision, tab: 'vision', key: 'maxLineGap', kind: 'int', fmt: v => `${v} px` },
  { id: 'visCircleParam2', obj: () => state.vision, tab: 'vision', key: 'circleParam2', kind: 'int', fmt: v => v },
  {
    id: 'visCircleMinDist',
    obj: () => state.vision,
    tab: 'vision',
    key: 'circleMinDist',
    kind: 'int',
    fmt: v => `${v} px`
  },
  { id: 'visMinRadius', obj: () => state.vision, tab: 'vision', key: 'minRadius', kind: 'int', fmt: v => `${v} px` },
  { id: 'visMaxRadius', obj: () => state.vision, tab: 'vision', key: 'maxRadius', kind: 'int', fmt: v => `${v} px` },
  {
    id: 'visBinMode',
    obj: () => state.vision,
    tab: 'vision',
    key: 'binMode',
    kind: 'value',
    after: () => syncVisionUI()
  },
  { id: 'visBinThresh', obj: () => state.vision, tab: 'vision', key: 'binThresh', kind: 'int', fmt: v => v },
  { id: 'visBinInvert', obj: () => state.vision, tab: 'vision', key: 'binInvert', kind: 'check' },
  { id: 'visMinArea', obj: () => state.vision, tab: 'vision', key: 'minArea', kind: 'int', fmt: v => `${v} px²` },
  { id: 'visShowBoxes', obj: () => state.vision, tab: 'vision', key: 'showBoxes', kind: 'check' },
  { id: 'visShowLabels', obj: () => state.vision, tab: 'vision', key: 'showLabels', kind: 'check' },
  {
    id: 'visTplThresh',
    obj: () => state.vision,
    tab: 'vision',
    key: 'tplThresh',
    kind: 'int',
    ...pct,
    fmt: v => `${Math.round(v * 100)}%`
  },
  { id: 'visGcIter', obj: () => state.vision, tab: 'vision', key: 'gcIter', kind: 'int', fmt: v => `${v} 次` },
  { id: 'visGcBg', obj: () => state.vision, tab: 'vision', key: 'gcBg', kind: 'value' },
  {
    id: 'visDocEnhance',
    obj: () => state.vision,
    tab: 'vision',
    key: 'docEnhance',
    kind: 'check',
    after: () => updateDocPreview()
  },

  { id: 'adjBrightness', obj: () => state.color, tab: 'filter', key: 'brightness', kind: 'int', fmt: v => v },
  { id: 'adjContrast', obj: () => state.color, tab: 'filter', key: 'contrast', kind: 'int', fmt: v => v },
  { id: 'adjSaturation', obj: () => state.color, tab: 'filter', key: 'saturation', kind: 'int', fmt: v => v },

  {
    id: 'wmType',
    obj: () => state.watermark,
    tab: 'watermark',
    key: 'type',
    kind: 'value',
    after: syncWatermarkVisibility
  },
  { id: 'wmText', obj: () => state.watermark, tab: 'watermark', key: 'text', kind: 'value' },
  { id: 'wmFontSize', obj: () => state.watermark, tab: 'watermark', key: 'fontSize', kind: 'int', fmt: v => `${v} px` },
  {
    id: 'wmColor',
    obj: () => state.watermark,
    tab: 'watermark',
    key: 'color',
    kind: 'value',
    after: syncWatermarkVisibility
  },
  { id: 'wmFont', obj: () => state.watermark, tab: 'watermark', key: 'font', kind: 'value' },
  { id: 'wmBold', obj: () => state.watermark, tab: 'watermark', key: 'bold', kind: 'check' },
  { id: 'wmStroke', obj: () => state.watermark, tab: 'watermark', key: 'stroke', kind: 'check' },
  { id: 'wmShadow', obj: () => state.watermark, tab: 'watermark', key: 'shadow', kind: 'check' },
  {
    id: 'wmLogoScale',
    obj: () => state.watermark,
    tab: 'watermark',
    key: 'logoScale',
    kind: 'int',
    ...pct,
    fmt: v => `${Math.round(v * 100)}%`
  },
  {
    id: 'wmOpacity',
    obj: () => state.watermark,
    tab: 'watermark',
    key: 'opacity',
    kind: 'int',
    ...pct,
    fmt: v => `${Math.round(v * 100)}%`
  },
  { id: 'wmRotate', obj: () => state.watermark, tab: 'watermark', key: 'rotate', kind: 'int', fmt: v => `${v}°` },
  {
    id: 'wmLayout',
    obj: () => state.watermark,
    tab: 'watermark',
    key: 'layout',
    kind: 'value',
    after: syncWatermarkVisibility
  },
  {
    id: 'wmSnapEnable',
    obj: () => state.watermark,
    tab: 'watermark',
    key: 'snapEnable',
    kind: 'check',
    viewOnly: true
  },
  {
    id: 'wmGuidesEnable',
    obj: () => state.watermark,
    tab: 'watermark',
    key: 'guidesEnable',
    kind: 'check',
    viewOnly: true
  },
  {
    id: 'wmPosX',
    obj: () => state.watermark,
    tab: 'watermark',
    key: 'x',
    kind: 'float',
    clamp: () => [0, Engine.original.width]
  },
  {
    id: 'wmPosY',
    obj: () => state.watermark,
    tab: 'watermark',
    key: 'y',
    kind: 'float',
    clamp: () => [0, Engine.original.height]
  },
  { id: 'wmTileGap', obj: () => state.watermark, tab: 'watermark', key: 'tileGap', kind: 'int', fmt: v => `${v} px` },

  {
    id: 'dctPayloadType',
    obj: () => state.watermark,
    tab: 'watermark',
    key: 'dctPayloadType',
    kind: 'value',
    after: () => {
      syncWatermarkVisibility();
      updateDctCapacityTag();
    }
  },
  {
    id: 'dctText',
    obj: () => state.watermark,
    tab: 'watermark',
    key: 'dctText',
    kind: 'value',
    after: updateDctCapacityTag
  },
  { id: 'dctAlpha', obj: () => state.watermark, tab: 'watermark', key: 'dctAlpha', kind: 'int', fmt: v => v }
];

/** 依類型讀取控制項的值 */
function readControl(b, el) {
  if (b.kind === 'check') return el.checked;
  if (b.kind === 'int') return parseInt(el.value, 10);
  if (b.kind === 'float') return parseFloat(el.value);
  return el.value;
}

/** 為 CONTROL_BINDINGS 的每個控制項綁定事件：寫入 state → 更新數值標籤 → 重新運算 */
function bindControls() {
  CONTROL_BINDINGS.forEach(b => {
    const el = document.getElementById(b.id);
    const evt = b.kind === 'check' || el.tagName === 'SELECT' ? 'change' : 'input';
    el.addEventListener(evt, () => {
      let v = readControl(b, el);
      if ((b.kind === 'int' || b.kind === 'float') && !Number.isFinite(v)) return;
      if (b.clamp) {
        const [lo, hi] = b.clamp();
        v = Math.min(hi, Math.max(lo, v));
      }
      if (b.toState) v = b.toState(v);
      b.obj()[b.key] = v;
      if (b.fmt) document.getElementById(b.id + 'Val').textContent = b.fmt(v);
      if (b.after) b.after();
      b.viewOnly ? requestViewUpdate() : markTouched(b.tab);
    });
  });
}

/** 把 state 寫回所有控制項（套用快照、重置、匯入設定檔後呼叫） */
function syncAllControlsFromState() {
  CONTROL_BINDINGS.forEach(b => {
    const el = document.getElementById(b.id);
    let v = b.obj()[b.key];
    if (b.kind === 'check') el.checked = !!v;
    else el.value = b.fromState ? b.fromState(v) : b.kind === 'float' && b.clamp ? Math.round(v) : v;
    if (b.fmt) document.getElementById(b.id + 'Val').textContent = b.fmt(v);
  });
  if (state.watermark.dctStampBits)
    drawStampBits(document.getElementById('dctSourceStampCanvas'), state.watermark.dctStampBits);
  syncWatermarkVisibility();
  renderFilterControlsUI();
  syncFaceDetectorUI();
  syncVisionUI();
  syncWatermarkCoordInputs();
  applyTabUI();
  renderAppliedList();
}

/** 把浮水印座標同步到 X、Y 數值欄位 */
function syncWatermarkCoordInputs() {
  document.getElementById('wmPosX').value = Math.round(state.watermark.x);
  document.getElementById('wmPosY').value = Math.round(state.watermark.y);
}

// ================================================================
// 2. 分頁與檢視模式
// ================================================================

/** 更新分頁按鈕與內容的顯示狀態（含 aria-selected） */
function applyTabUI() {
  document.querySelectorAll('.tab-btn').forEach(b => {
    const on = b.dataset.tab === state.activeTab;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
    b.tabIndex = on ? 0 : -1;
  });
  document
    .querySelectorAll('.tab-content')
    .forEach(p => p.classList.toggle('active', p.id === 'tab-' + state.activeTab));

  const dctOn = state.activeTab === 'watermark' && state.watermark.mode === 'dct';
  document.getElementById('viewDctDecodeBtn').style.display = dctOn ? '' : 'none';
  if (!dctOn && state.viewMode === 'dct_decode') {
    state.viewMode = 'live';
    applyViewModeUI();
  }
}

/** 切換功能分頁；即時預覽會改成顯示新分頁的效果 */
function switchTab(tab) {
  state.activeTab = tab;
  if (tab !== 'filter') state.pickMode = null;
  applyTabUI();
  renderAppliedList();
  requestRender();
  document.getElementById('tabScroll').scrollTop = 0;
  requestAnimationFrame(refreshModeBrowserOverflow);
}

/** 切換浮水印類型：'visible'（顯式）或 'dct'（隱式） */
function switchWatermarkMode(mode) {
  state.watermark.mode = mode;
  syncWatermarkVisibility();
  applyTabUI();
  state.ui.lastDecodeKey = '';
  markTouched('watermark');
}

/** 依檢視模式更新按鈕狀態與預覽區的顯示方式 */
function applyViewModeUI() {
  const map = {
    live: 'viewLiveBtn',
    result: 'viewResultBtn',
    original: 'viewOriginalBtn',
    sidebyside: 'viewSideBySideBtn',
    split: 'viewSplitBtn',
    dct_decode: 'viewDctDecodeBtn'
  };
  Object.entries(map).forEach(([m, id]) =>
    document.getElementById(id).classList.toggle('active', state.viewMode === m)
  );
}

/** 切換檢視模式：即時預覽、結果圖片、原圖、並排、拖曳對比、DCT 解碼 */
function setViewMode(mode) {
  state.viewMode = mode;
  applyViewModeUI();
  flushRender();

  renderHistogramAndChannels();
  scheduleQualityMetrics(true);
  if (state.activeTab === 'watermark' && state.watermark.mode === 'dct') autoDecodeDct(true);
}

/** 切換對比檢視的左側：原圖或最後一個效果之前 */
function setCompareBaseline(val) {
  state.compareBaseline = val;
  requestViewUpdate();
}

// ================================================================
// 3. 浮水印位置、旋轉與縮放
// ================================================================

/** 把浮水印放到預設位置（右下角） */
function centerWatermarkDefault() {
  resetDctDecodeState();
  const o = Engine.original;
  const w = o.width || 800,
    h = o.height || 540;
  const m = getWatermarkMetrics(w, 1, state.watermark);
  state.watermark.x = Math.round(w - 28 - m.rotW / 2);
  state.watermark.y = Math.round(h - 28 - m.rotH / 2);
  syncWatermarkCoordInputs();
}

/** 對齊按鈕：靠左、置中、靠右、靠上、垂直置中、靠下 */
function alignWatermark(dir) {
  const o = Engine.original;
  const m = getWatermarkMetrics(o.width, 1, state.watermark);
  const margin = 24;
  const wm = state.watermark;
  if (dir === 'left') wm.x = Math.round(margin + m.rotW / 2);
  else if (dir === 'hcenter') wm.x = Math.round(o.width / 2);
  else if (dir === 'right') wm.x = Math.round(o.width - margin - m.rotW / 2);
  else if (dir === 'top') wm.y = Math.round(margin + m.rotH / 2);
  else if (dir === 'vcenter') wm.y = Math.round(o.height / 2);
  else if (dir === 'bottom') wm.y = Math.round(o.height - margin - m.rotH / 2);
  syncWatermarkCoordInputs();
  markTouched('watermark');
}

/** 螢幕座標 → 預覽畫布座標 */
function getCanvasCoords(clientX, clientY) {
  const rect = outputCanvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  return {
    x: (clientX - rect.left) * (outputCanvas.width / rect.width),
    y: (clientY - rect.top) * (outputCanvas.height / rect.height),
    pxPerScreen: outputCanvas.width / rect.width
  };
}

/** 目前是否可以在預覽區拖曳浮水印 */
function canDragWatermark() {
  return isVisibleWatermarkEditing() && isPositionedWatermark();
}

/** 字級與 Logo 比例的可調範圍（預覽區縮放把手與滑桿共用） */
const WM_FONT_RANGE = [8, 300];
const WM_LOGO_RANGE = [0.03, 0.9];

/** 角度正規化到 −180～180 */
function normDeg(d) {
  return ((Math.round(d) + 540) % 360) - 180;
}

/** 設定旋轉角度並同步滑桿；snap 時接近 0°、±45°、±90°、180° 會自動吸附（拖曳把手時） */
function setWatermarkRotate(deg, snap) {
  let d = normDeg(deg);

  if (snap)
    for (const t of [0, 45, -45, 90, -90, 180, -180])
      if (Math.abs(d - t) <= 3) {
        d = t === -180 ? 180 : t;
        break;
      }
  state.watermark.rotate = d;
  document.getElementById('wmRotate').value = d;
  document.getElementById('wmRotateVal').textContent = `${d}°`;
  markTouched('watermark');
}

/** 設定文字大小與 Logo 比例並同步滑桿 */
function setWatermarkScale(fontSize, logoScale) {
  const wm = state.watermark;
  wm.fontSize = Math.round(Math.min(WM_FONT_RANGE[1], Math.max(WM_FONT_RANGE[0], fontSize)));
  wm.logoScale = Math.min(WM_LOGO_RANGE[1], Math.max(WM_LOGO_RANGE[0], logoScale));
  document.getElementById('wmFontSize').value = wm.fontSize;
  document.getElementById('wmFontSizeVal').textContent = `${wm.fontSize} px`;
  document.getElementById('wmLogoScale').value = Math.round(wm.logoScale * 100);
  document.getElementById('wmLogoScaleVal').textContent = `${Math.round(wm.logoScale * 100)}%`;
  markTouched('watermark');
}

// ================================================================
// 4. 預覽畫布互動（滑鼠、觸控、鍵盤）
// ================================================================

/** 目前是否顯示單張預覽（並排、拖曳對比時不處理畫布上的互動） */
const isStageView = () => state.viewMode === 'live' || state.viewMode === 'result';

/** 電腦視覺分頁中目前的分析模式（不在該分頁時為 null） */
const visionTool = () => (isStageView() && state.activeTab === 'vision' ? state.vision.mode : null);

/** 目前模式是否需要在畫面上框選（範本比對、GrabCut） */
const isRectTool = () => ['template', 'grabcut'].includes(visionTool());

/** 游標是否在文件掃描的某個角點上，回傳角點編號或 −1 */
function hitDocCorner(pt) {
  if (visionTool() !== 'docscan') return -1;
  const W = outputCanvas.width,
    H = outputCanvas.height;
  const corners = state.vision.docCorners || defaultDocCorners();
  const r = (isTouchDevice() ? 26 : 16) * pt.pxPerScreen;
  return corners.findIndex(q => Math.hypot(q.x * W - pt.x, q.y * H - pt.y) <= r);
}

/**
 * 手指按下的位置是否要由畫布處理（把手、角點、框選、平移、對比線）。
 * 其餘位置保留給頁面上下捲動，手機在圖片上滑動時才不會卡住。
 */
function canvasNeedsTouch(clientX, clientY) {
  const pt = getCanvasCoords(clientX, clientY);
  if (!pt) return false;
  if (state.viewMode === 'split') return Math.abs(pt.x - state.splitRatio * outputCanvas.width) <= 28 * pt.pxPerScreen;
  if (isRectTool() || hitDocCorner(pt) >= 0) return true;
  if (isStageView() && hitWmHandle(pt)) return true;
  return isZoomedBeyondFit();
}

/** 平移狀態：空白鍵或放大超過適合視窗時，可拖曳平移畫面 */
const pan = { active: false, x: 0, y: 0, sl: 0, st: 0 };
let spaceHeld = false;

/** 預覽是否放大到超出可視範圍（可以平移） */
function isZoomedBeyondFit() {
  const sc = document.getElementById('stageScroller');
  return sc.scrollWidth > sc.clientWidth + 1 || sc.scrollHeight > sc.clientHeight + 1;
}

/** 框選的拖曳狀態 */
const rectDrag = { active: false, x0: 0, y0: 0 };

/**
 * 按下：依優先順序判斷這次拖曳要做什麼
 *   對比分隔線 → 浮水印把手 → 文件角點 → 框選（範本、GrabCut）→ 吸管取色 → 平移
 */
function handlePointerDown(clientX, clientY) {
  const pt = getCanvasCoords(clientX, clientY);
  if (!pt) return;
  const W = outputCanvas.width,
    H = outputCanvas.height;
  const startPan = () => {
    const sc = document.getElementById('stageScroller');
    Object.assign(pan, { active: true, x: clientX, y: clientY, sl: sc.scrollLeft, st: sc.scrollTop });
    outputCanvas.style.cursor = 'grabbing';
  };
  if (spaceHeld && isZoomedBeyondFit()) {
    startPan();
    return;
  }
  if (state.viewMode === 'split') {
    state.isDraggingSplit = true;
    state.splitRatio = Math.min(0.96, Math.max(0.04, pt.x / W));
    requestViewUpdate();
    return;
  }
  const wmHit = isStageView() ? hitWmHandle(pt) : null;
  if (wmHit) {
    const f = state.ui.wmFrame,
      wm = state.watermark;
    if (wmHit === 'move') {
      const s = Engine.scale;
      state.ui.isDraggingWm = true;
      state.ui.dragOffsetX = pt.x / s - wm.x;
      state.ui.dragOffsetY = pt.y / s - wm.y;
    } else {
      state.ui.wmXform = {
        mode: wmHit,
        cx: f.cx,
        cy: f.cy,
        a0: Math.atan2(pt.y - f.cy, pt.x - f.cx),
        rot0: wm.rotate,
        d0: Math.max(1, Math.hypot(pt.x - f.cx, pt.y - f.cy)),
        fs0: wm.fontSize,
        ls0: wm.logoScale
      };
    }
    requestViewUpdate();
    return;
  }
  const ci = hitDocCorner(pt);
  if (ci >= 0) {
    if (!state.vision.docCorners) state.vision.docCorners = defaultDocCorners();
    state.ui.dragCorner = ci;
    return;
  }
  if (isRectTool()) {
    Object.assign(rectDrag, { active: true, x0: pt.x / W, y0: pt.y / H });
    state.ui.rectDraft = { x: rectDrag.x0, y: rectDrag.y0, w: 0, h: 0 };
    requestViewUpdate();
    return;
  }
  if (state.pickMode === 'hsv' && state.activeTab === 'filter' && isStageView()) {
    pickHsvAt(pt.x / W, pt.y / H);
    return;
  }
  if (isZoomedBeyondFit()) startPan();
}

/** 依游標位置更新滑鼠游標的樣式 */
function updateCanvasCursor(pt) {
  let cur = 'default';
  if (state.viewMode === 'split') cur = 'ew-resize';
  else if (spaceHeld && isZoomedBeyondFit()) cur = 'grab';
  else if (state.ui.wmXform) cur = state.ui.wmXform.mode === 'rotate' ? 'grabbing' : 'nwse-resize';
  else if (state.ui.isDraggingWm) cur = 'move';
  else if (isStageView() && hitWmHandle(pt))
    cur = { rotate: 'grab', scale: 'nwse-resize', move: 'move' }[hitWmHandle(pt)];
  else if (state.ui.dragCorner >= 0 || hitDocCorner(pt) >= 0) cur = 'grab';
  else if (isRectTool() || (state.pickMode === 'hsv' && state.activeTab === 'filter')) cur = 'crosshair';
  else if (isZoomedBeyondFit()) cur = 'grab';
  outputCanvas.style.cursor = cur;
}

/** 拖曳中：依按下時決定的動作更新位置、角度、大小或框選範圍 */
function handlePointerMove(clientX, clientY) {
  if (pan.active) {
    const sc = document.getElementById('stageScroller');
    sc.scrollLeft = pan.sl - (clientX - pan.x);
    sc.scrollTop = pan.st - (clientY - pan.y);
    return;
  }
  const pt = getCanvasCoords(clientX, clientY);
  if (!pt) return;
  updateCanvasCursor(pt);
  const W = outputCanvas.width,
    H = outputCanvas.height;
  const clamp01 = v => Math.min(1, Math.max(0, v));

  if (state.isDraggingSplit) {
    state.splitRatio = Math.min(0.96, Math.max(0.04, pt.x / W));
    requestViewUpdate();
    return;
  }
  if (state.ui.dragCorner >= 0) {
    const c = state.vision.docCorners.map(q => ({ ...q }));
    c[state.ui.dragCorner] = { x: clamp01(pt.x / W), y: clamp01(pt.y / H) };
    state.vision.docCorners = c;
    updateDocPreview();
    markTouched('vision');
    return;
  }
  if (rectDrag.active) {
    const x1 = clamp01(pt.x / W),
      y1 = clamp01(pt.y / H);
    state.ui.rectDraft = {
      x: Math.min(rectDrag.x0, x1),
      y: Math.min(rectDrag.y0, y1),
      w: Math.abs(x1 - rectDrag.x0),
      h: Math.abs(y1 - rectDrag.y0)
    };
    requestViewUpdate();
    return;
  }
  const xf = state.ui.wmXform;
  if (xf) {
    if (xf.mode === 'rotate') {
      setWatermarkRotate(xf.rot0 + ((Math.atan2(pt.y - xf.cy, pt.x - xf.cx) - xf.a0) * 180) / Math.PI, true);
    } else {
      const k = Math.hypot(pt.x - xf.cx, pt.y - xf.cy) / xf.d0;
      setWatermarkScale(xf.fs0 * k, xf.ls0 * k);
    }
    return;
  }
  if (!state.ui.isDraggingWm) return;
  moveWatermarkTo(pt.x / Engine.scale - state.ui.dragOffsetX, pt.y / Engine.scale - state.ui.dragOffsetY, true);
}

/**
 * 移動浮水印到 (nx, ny)（原圖像素）。
 * allowSnap 時靠近邊緣或中心會吸附，並記錄要高亮的輔助線。
 */
function moveWatermarkTo(nx, ny, allowSnap) {
  const wm = state.watermark;
  const W = Engine.original.width,
    H = Engine.original.height;
  const m = getWatermarkMetrics(W, 1, wm);
  const g = {
    vCenter: false,
    hCenter: false,
    leftMargin: false,
    rightMargin: false,
    topMargin: false,
    bottomMargin: false
  };
  if (allowSnap && wm.snapEnable) {
    const snap = Math.max(10, Math.round(W * 0.015));
    const L = 24 + m.rotW / 2,
      R = W - 24 - m.rotW / 2,
      T = 24 + m.rotH / 2,
      B = H - 24 - m.rotH / 2;
    if (Math.abs(nx - W / 2) < snap) {
      nx = W / 2;
      g.vCenter = true;
    } else if (Math.abs(nx - L) < snap) {
      nx = L;
      g.leftMargin = true;
    } else if (Math.abs(nx - R) < snap) {
      nx = R;
      g.rightMargin = true;
    }
    if (Math.abs(ny - H / 2) < snap) {
      ny = H / 2;
      g.hCenter = true;
    } else if (Math.abs(ny - T) < snap) {
      ny = T;
      g.topMargin = true;
    } else if (Math.abs(ny - B) < snap) {
      ny = B;
      g.bottomMargin = true;
    }
  }
  state.ui.activeGuides = g;
  wm.x = Math.min(W, Math.max(0, nx));
  wm.y = Math.min(H, Math.max(0, ny));
  syncWatermarkCoordInputs();
  markTouched('watermark');
}

/** 放開：結束拖曳，完成框選或角點調整 */
function handlePointerUp() {
  if (pan.active) {
    pan.active = false;
    outputCanvas.style.cursor = 'grab';
    return;
  }
  if (state.ui.dragCorner >= 0) {
    state.ui.dragCorner = -1;
    return;
  }
  if (rectDrag.active) {
    rectDrag.active = false;
    const r = state.ui.rectDraft;
    state.ui.rectDraft = null;
    if (r) onVisionRectDrawn(r);
    requestViewUpdate();
    return;
  }
  if (!state.isDraggingSplit && !state.ui.isDraggingWm && !state.ui.wmXform) return;
  state.ui.wmXform = null;
  state.isDraggingSplit = false;
  state.ui.isDraggingWm = false;
  state.ui.activeGuides = {};
  requestRender();
}

/** 鍵盤操作浮水印：方向鍵移動（Shift 每次 10px）、[ ] 旋轉、＋／− 縮放 */
function handleCanvasKey(e) {
  const f = state.ui.wmFrame;
  if (f && isVisibleWatermarkEditing()) {
    const wm = state.watermark;

    if (f.canRotate && (e.code === 'BracketLeft' || e.code === 'BracketRight')) {
      e.preventDefault();
      setWatermarkRotate(wm.rotate + (e.code === 'BracketRight' ? 1 : -1) * (e.shiftKey ? 15 : 1));
      return;
    }
    const plus = e.code === 'Equal' || e.code === 'NumpadAdd',
      minus = e.code === 'Minus' || e.code === 'NumpadSubtract';
    if (f.canScale && (plus || minus)) {
      e.preventDefault();
      const k = plus ? 1.05 : 1 / 1.05;
      setWatermarkScale(wm.fontSize * k, wm.logoScale * k);
      return;
    }
  }
  if (!canDragWatermark() || !e.key.startsWith('Arrow')) return;
  e.preventDefault();
  const step = e.shiftKey ? 10 : 1;
  const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
  const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
  moveWatermarkTo(state.watermark.x + dx, state.watermark.y + dy, false);
}

// ================================================================
// 5. 下載與資訊列
// ================================================================

/** 下載檔名的主檔名（去掉副檔名） */
function baseFileName() {
  return state.fileName.replace(/\.[^/.]+$/, '');
}

/** 依設定的格式與品質輸出指定畫布，顯示下載預覽，確認後才儲存 */
async function downloadCanvasObject(canvasObj, suffix, { forcePng = false, note = '' } = {}) {
  if (!canvasObj || !canvasObj.width) {
    showToast('目前沒有可下載的圖片', 'warn');
    return;
  }
  const fmt = forcePng ? 'png' : state.exportFormat;
  try {
    const blob = await canvasToBlob(canvasObj, fmt);
    previewDownload(blob, `${baseFileName()}_${suffix}.${FORMAT_INFO[fmt].ext}`, note);
  } catch (err) {
    showToast(`下載失敗：${err.message}`, 'error');
  }
}

/** 沒有圖片時顯示提示並回傳 false（下載、複製、存結果前的防呆） */
function requireImage(action = '這個動作') {
  if (state.hasImage) return true;
  showToast(`目前沒有圖片，無法${action}。請先從側邊欄選擇範例或上傳圖片`, 'warn');
  return false;
}

/** 以原圖全解析度產生圖片後下載；render 為 pipeline.js 的全解析度輸出函式 */
async function downloadRendered(render, suffix, options) {
  if (!requireImage('下載')) return;
  if (Engine.scale !== 1) {
    showBusy('以原圖全解析度重新運算中…');
    await nextFrame();
  }
  try {
    await downloadCanvasObject(render(), suffix, options);
  } finally {
    hideBusy();
  }
}

/** 下載結果圖片：只包含勾選的效果（「結果圖片效果」右上角，與「結果圖片」檢視的下載按鈕共用） */
function downloadResultImage() {
  const note = getExecutionPlan().length ? '' : '目前沒有勾選任何效果，圖片與原圖相同。';
  return downloadRendered(renderFullResolution, 'result', { note });
}

/** 單一畫面的下載按鈕：下載目前檢視模式看到的圖片（不含控制框、分隔線等輔助線） */
function downloadSingleCanvas() {
  switch (state.viewMode) {
    case 'original':
      return downloadRendered(() => Engine.original, 'original');
    case 'split':
      return downloadRendered(renderSplitFullResolution, 'compare');
    case 'result':
      return downloadResultImage();
    default:
      return downloadRendered(renderPreviewFullResolution, 'preview');
  }
}

/** 並排檢視的左右下載按鈕：左側為對照基準，右側為即時預覽 */
function downloadDualCanvas(side) {
  if (state.viewMode === 'dct_decode') {
    if (side === 'left') downloadCanvasObject(dctDecodedHostCanvas, 'dct_removed', { forcePng: true });
    else
      downloadCanvasObject(document.getElementById('dctExtractRightCanvas'), 'extracted_watermark', { forcePng: true });
    return;
  }
  if (side === 'right') downloadRendered(renderPreviewFullResolution, 'preview');
  else {
    const isOriginal = getCompareBaselineCanvas() === Engine.source;
    downloadRendered(renderBaselineFullResolution, isOriginal ? 'original' : 'before_last_effect');
  }
}

/** 下載指定 id 的畫布 */
function downloadCanvasById(id, suffix) {
  downloadCanvasObject(document.getElementById(id), suffix);
}

/** 下載一張通道分割圖，檔名包含色彩空間與通道 */
function downloadChannelCanvas(idx) {
  const space = document.getElementById('histColorSpace').value;
  const names = space.split('');
  downloadCanvasById(`channelCanvas${idx}`, `${space}_${names[idx]}`);
}

/** 更新預覽下方的檔名、尺寸、耗時與狀態 */
function updateMetadata() {
  const o = Engine.original,
    s = Engine.source;
  document.getElementById('metaName').textContent = state.fileName;
  document.getElementById('metaSize').textContent =
    Engine.scale === 1 ? `${o.width} × ${o.height} px` : `${o.width} × ${o.height} px（預覽 ${s.width} × ${s.height}）`;
  updateDctCapacityTag();
}

// ================================================================
// 6. 外觀與版面
// ================================================================

/** 切換主題（obsidian／graphite／light），並記住選擇 */
function setTheme(theme, silent) {
  if (!['obsidian', 'graphite', 'light'].includes(theme)) return;
  if (!silent) saveThemePref('ipt.theme', theme);
  document.documentElement.setAttribute('data-theme', theme);
  document.querySelectorAll('.theme-chip').forEach(b => b.classList.toggle('active', b.dataset.themeValue === theme));
  document.getElementById('themeNowLabel').textContent = { obsidian: '純黑', graphite: '石墨', light: '亮色' }[theme];
  refreshThemeColors();
  drawHistogramWithAxes();
  requestViewUpdate();
}

/** 設定強調色，並依亮度決定按鈕上的文字用深色或淺色 */
function setAccent(hex, silent) {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return;
  if (!silent) saveThemePref('ipt.accent', hex);
  const root = document.documentElement.style;

  const n = parseInt(hex.slice(1), 16);
  const lum = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  root.setProperty('--on-primary', lum > 0.6 ? '#111827' : '#ffffff');
  root.setProperty('--primary', hex);
  root.setProperty('--primary-hover', hex + 'cc');
  root.setProperty('--primary-soft', hex + '24');
  root.setProperty('--primary-border', hex + '73');
  document.querySelectorAll('.accent-dot').forEach(d => d.classList.toggle('active', d.dataset.color === hex));
  refreshThemeColors();
}

/** 寬度 1080px 以下視為窄螢幕（側邊欄改為抽屜式） */
const isNarrow = () => window.matchMedia('(max-width: 1080px)').matches;

/** 側邊欄：桌機為收合／展開，窄螢幕為滑出的抽屜 */
function toggleSidebar(force) {
  if (isNarrow()) {
    const open = typeof force === 'boolean' ? force : !document.body.classList.contains('sidebar-open');
    document.body.classList.toggle('sidebar-open', open);
  } else {
    const collapsed = typeof force === 'boolean' ? !force : !document.body.classList.contains('sidebar-collapsed');
    document.body.classList.toggle('sidebar-collapsed', collapsed);
  }
  closePopovers();
}

/** 右側功能區向右收合或展開 */
function togglePanel(open) {
  document.body.classList.toggle('panel-collapsed', !open);
  hideTip();
  requestViewUpdate();
  setTimeout(refreshModeBrowserOverflow, 50);
}

/** 側邊欄底部的「外觀主題」「設定」浮動面板（窄螢幕改為畫面下方的面板） */
function openSidePopover(id, anchor) {
  const pop = document.getElementById(id);
  const willOpen = !pop.classList.contains('open');
  closePopovers();
  if (!willOpen) return;
  pop.classList.add('open');
  anchor.setAttribute('aria-expanded', 'true');
  if (!isNarrow() || document.body.classList.contains('sidebar-open')) {
    const r = anchor.getBoundingClientRect();
    pop.style.left = `${Math.min(window.innerWidth - pop.offsetWidth - 8, r.left)}px`;
    pop.style.top = `${Math.max(8, r.top - pop.offsetHeight - 8)}px`;
  }
  if (id === 'settingsPopover') scheduleSizeEstimate();
}

/** 關閉所有側邊欄的彈出視窗 */
function closePopovers() {
  document.querySelectorAll('.popover.open').forEach(p => p.classList.remove('open'));
  document.querySelectorAll('.side-link').forEach(b => b.setAttribute('aria-expanded', 'false'));
}

/** 展開或收合摺疊區塊 */
function setSubAccordion(id, open) {
  const box = document.getElementById(id);
  box.classList.toggle('open', open);
  const arrow = box.querySelector('.acc-arrow');
  if (arrow) arrow.textContent = open ? '收合' : '展開';
}

/** 展開或收合子區塊 */
function toggleSubAccordion(id) {
  setSubAccordion(id, !document.getElementById(id).classList.contains('open'));
}

/** 展開或收合右下角的 Python 程式碼 */
function togglePythonCode() {
  const card = document.getElementById('pythonCodeCard');
  card.classList.toggle('open');
  document.getElementById('codeToggleArrow').textContent = card.classList.contains('open') ? '收合' : '展開';
}

/** 複製 Python 程式碼 */
function copyPythonCode(event) {
  event.stopPropagation();
  navigator.clipboard.writeText(document.getElementById('pythonCodeBlock').textContent).then(() => {
    const btn = document.getElementById('copyCodeBtn');
    btn.textContent = '已複製';
    setTimeout(() => {
      btn.textContent = '複製';
    }, 1500);
  });
}

/** 參數旁的「?」：停留一下才顯示說明，移開後延遲收起 */
function initDelayedHints() {
  document.querySelectorAll('[data-hint-group]').forEach(group => {
    if (group.dataset.hintBound) return;
    group.dataset.hintBound = '1';
    const trigger = group.querySelector('.hint-trigger');
    const hint = group.querySelector('.collapsible-hint');
    if (!trigger || !hint) return;
    let showT = null,
      hideT = null;
    const show = () => {
      clearTimeout(hideT);
      showT = setTimeout(() => {
        hint.classList.add('visible');
        trigger.classList.add('active');
      }, 420);
    };
    const hide = () => {
      clearTimeout(showT);
      hideT = setTimeout(() => {
        hint.classList.remove('visible');
        trigger.classList.remove('active');
      }, 260);
    };
    trigger.addEventListener('mouseenter', show);
    trigger.addEventListener('mouseleave', hide);
    hint.addEventListener('mouseenter', () => clearTimeout(hideT));
    hint.addEventListener('mouseleave', hide);
    trigger.addEventListener('focus', show);
    trigger.addEventListener('blur', hide);
  });
}

/** 中間的分隔條：左右拖曳調整功能區寬度（重新整理後恢復預設） */
function initPanelResizer() {
  const resizer = document.getElementById('panelResizer');
  const col = document.getElementById('controlColumn');
  const area = document.getElementById('mainSplitArea');
  let dragging = false;

  resizer.addEventListener('pointerdown', e => {
    e.preventDefault();
    dragging = true;
    resizer.setPointerCapture(e.pointerId);
    resizer.classList.add('dragging');
    document.body.style.cursor = 'col-resize';
  });
  resizer.addEventListener('pointermove', e => {
    if (!dragging) return;
    const rect = area.getBoundingClientRect();
    const maxW = Math.max(360, rect.width - 360);
    col.style.width = `${Math.round(Math.min(maxW, Math.max(310, rect.right - e.clientX - 7)))}px`;
  });
  const end = () => {
    if (!dragging) return;
    dragging = false;
    resizer.classList.remove('dragging');
    document.body.style.cursor = '';
  };
  resizer.addEventListener('pointerup', end);
  resizer.addEventListener('pointercancel', end);
}

// ================================================================
// 7. 預覽縮放與區塊高度
// ================================================================

/** 縮放的段數（1 為原圖 100%） */
const ZOOM_STEPS = [0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8];

/** 目前預覽的實際縮放倍率（「符合畫面」時依畫布顯示寬度換算） */
function currentZoomValue() {
  if (state.zoom !== 'fit') return state.zoom;
  const cw = outputCanvas.getBoundingClientRect().width;
  return cw && outputCanvas.width ? (cw / outputCanvas.width) * Engine.scale : 1;
}

/** 設定縮放：'fit' 或倍率；anchorClient 為縮放中心（滑鼠位置），保持該點不動 */
function setZoom(z, anchorClient) {
  const sc = document.getElementById('stageScroller');
  const before = outputCanvas.getBoundingClientRect();
  const relX = anchorClient ? (anchorClient.x - before.left) / before.width : 0.5;
  const relY = anchorClient ? (anchorClient.y - before.top) / before.height : 0.5;
  state.zoom = z === 'fit' ? 'fit' : Math.min(8, Math.max(0.1, z));
  applyZoom();
  if (state.zoom !== 'fit') {
    const after = outputCanvas.getBoundingClientRect();
    const scRect = sc.getBoundingClientRect();
    const ax = anchorClient ? anchorClient.x - scRect.left : sc.clientWidth / 2;
    const ay = anchorClient ? anchorClient.y - scRect.top : sc.clientHeight / 2;
    sc.scrollLeft += after.left + relX * after.width - (scRect.left + ax);
    sc.scrollTop += after.top + relY * after.height - (scRect.top + ay);
  }
}

/** 放大或縮小到下一個縮放級距，以游標位置為中心 */
function zoomStep(dir, anchorClient) {
  const cur = currentZoomValue();
  const next = dir > 0 ? ZOOM_STEPS.find(z => z > cur + 1e-3) : [...ZOOM_STEPS].reverse().find(z => z < cur - 1e-3);
  setZoom(next || cur, anchorClient);
}

/** Ctrl + 滾輪縮放預覽 */
function initZoom() {
  const sc = document.getElementById('stageScroller');
  sc.addEventListener(
    'wheel',
    e => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      zoomStep(e.deltaY < 0 ? 1 : -1, { x: e.clientX, y: e.clientY });
    },
    { passive: false }
  );
}

/** 設定區塊高度並通知相關元件重新調整 */
function applyBlockHeight(target, h) {
  target.style.height = `${h}px`;
  target.dispatchEvent(new CustomEvent('blockresize'));
}

/** 區塊下緣的高度把手：拖曳調整高度、雙擊恢復預設 */
function initVerticalResizers() {
  document.querySelectorAll('.v-resizer[data-resize-target]').forEach(handle => {
    const ids = handle.dataset.resizeTarget.split(',');
    const targets = ids.map(id => document.getElementById(id)).filter(Boolean);
    const min = Number(handle.dataset.min || 80);
    const max = Number(handle.dataset.max || 2000);

    let startY = 0,
      startH = 0,
      dragging = false;
    handle.addEventListener('pointerdown', e => {
      const visible = targets.find(t => t.offsetParent !== null) || targets[0];
      dragging = true;
      startY = e.clientY;
      startH = visible.getBoundingClientRect().height;
      handle.setPointerCapture(e.pointerId);
      handle.classList.add('dragging');
      e.preventDefault();
    });
    handle.addEventListener('pointermove', e => {
      if (!dragging) return;
      const h = Math.round(Math.min(max, Math.max(min, startH + e.clientY - startY)));
      targets.forEach(t => applyBlockHeight(t, h));
    });
    const end = () => {
      if (!dragging) return;
      dragging = false;
      handle.classList.remove('dragging');
    };
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
    handle.addEventListener('dblclick', () => {
      targets.forEach(t => {
        t.style.height = '';
        t.dispatchEvent(new CustomEvent('blockresize'));
      });
    });
  });
}

// ================================================================
// 8. 畫面更新後的共同處理
// ================================================================

/** 攝影機模式下直方圖每 4 個畫格才更新一次，降低負擔 */
let histFrameCounter = 0;
onPipelineRendered(outcome => {
  renderStage();
  if (outcome.computed) {
    const run = outcome.run;
    const meta = document.getElementById('metaSummary');
    meta.textContent = run.length
      ? run
          .map(r => r.info.summary)
          .filter(Boolean)
          .join(' → ')
      : '原圖（未套用效果）';
    const cachedCount = run.filter(r => r.cached).length;
    document.getElementById('metaTime').textContent =
      `${outcome.computeMs.toFixed(1)} ms${cachedCount ? `（快取 ${cachedCount}/${run.length}）` : ''}`;
    renderAppliedList(outcome);

    const faceRun = run.find(r => r.key === 'face');
    renderFaceResultList(faceRun ? faceRun.info : null);
    const visRun = run.find(r => r.key === 'vision');
    renderVisionResult(visRun ? visRun.info : null);
    const filtRun = run.find(r => r.key === 'filter');
    const cov = document.getElementById('hsvCoverage');
    if (cov && filtRun && filtRun.info.coverage != null)
      cov.textContent = `選取範圍佔畫面 ${(filtRun.info.coverage * 100).toFixed(1)}%（H 下限大於上限代表跨越紅色）`;
    scheduleSizeEstimate();
    if (!state.webcamActive) recordUndoSoon();
    const wmRun = run.find(r => r.key === 'watermark');
    if (wmRun && wmRun.info.psnr != null) {
      document.getElementById('dctPsnrTag').textContent = `PSNR ${wmRun.info.psnr.toFixed(1)} dB`;
    }
    if (outcome.finalChanged && (!state.webcamActive || ++histFrameCounter % 4 === 0)) renderHistogramAndChannels();
  }
  scheduleQualityMetrics();

  if (
    state.activeTab === 'watermark' &&
    state.watermark.mode === 'dct' &&
    (!state.webcamActive || histFrameCounter % 8 === 0)
  ) {
    autoDecodeDct(false);
  }
  updatePythonCode();
});
