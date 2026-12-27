/**
 * ================================================================
 * 影像處理小程式 ─ js/pipeline.js
 * ----------------------------------------------------------------
 * 負責：影像處理流程：原圖與預覽來源、依勾選與順序執行各階段、分段快取、
 *       requestAnimationFrame 排程，以及下載用的全解析度重算。
 * 依賴：state.js、stages.js（STAGE_RUNNERS、stageParamSignature）、renderer.js（拖曳對比的合成）
 * 流程：Engine.original（原圖）→ Engine.source（預覽來源，大圖會縮小）
 *         ├─ 勾選的功能（state.order）         → Engine.result（結果圖片）
 *         └─ 勾選的功能 + 目前所在分頁的功能 → Engine.preview（即時預覽）
 * ================================================================
 */

// ================================================================
// 1. 引擎狀態
// ================================================================

/** 管線的畫布、快取與排程狀態 */
const Engine = {
  // 畫布：原圖（全解析度）、預覽來源、結果圖片、即時預覽
  original: document.createElement('canvas'),
  source: document.createElement('canvas'),
  result: document.createElement('canvas'),
  preview: document.createElement('canvas'),

  // scale：預覽來源與原圖的尺寸比例（≤ 1）；sourceVersion：來源每次改變就加 1，讓舊的快取失效
  scale: 1,
  sourceVersion: 0,

  // 分段快取：鍵為「來源 + 前面所有階段參數」組成的簽章，值為該階段輸出的畫布
  cache: new Map(),

  // 被淘汰的畫布回收再利用；快取最多保留 maxCache 筆
  pool: [],
  maxCache: 8,

  // 最近一次執行的結果：即時預覽（lastRun）與結果圖片（lastResultRun）
  lastRun: [],
  lastFinalSig: '',
  lastResultRun: [],
  lastResultSig: '',

  // 排程：同一個畫格內的多次更新合併成一次運算
  rafId: 0,
  pendingCompute: false,
  pendingView: false,
  listeners: []
};

/** 結果圖片畫布的簡寫（存入歷史紀錄時使用） */
const resultCanvas = Engine.result;

// ================================================================
// 2. 影像來源
// ================================================================

/** 預覽縮放比例：長邊超過 PREVIEW_TRIGGER_SIDE 時縮到 PREVIEW_TARGET_SIDE */
function computePreviewScale(w, h) {
  if (!state.previewDownscale) return 1;
  const longSide = Math.max(w, h);
  return longSide > PREVIEW_TRIGGER_SIDE ? PREVIEW_TARGET_SIDE / longSide : 1;
}

/** 由原圖重建預覽來源（換圖或切換「大圖自動降採樣」時） */
function rebuildPreviewSource() {
  const o = Engine.original;
  const s = computePreviewScale(o.width, o.height);
  Engine.scale = s;
  const pw = Math.max(1, Math.round(o.width * s));
  const ph = Math.max(1, Math.round(o.height * s));
  if (Engine.source.width !== pw || Engine.source.height !== ph) {
    Engine.source.width = pw;
    Engine.source.height = ph;
  }
  const ctx = getCtx2d(Engine.source);
  ctx.clearRect(0, 0, pw, ph);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(o, 0, 0, pw, ph);
  Engine.sourceVersion++;
}

/** 把影像（圖片、影片畫格、畫布）設為新的原圖，可選水平鏡像 */
function setOriginalFrom(drawable, w, h, mirror = false) {
  const o = Engine.original;
  if (o.width !== w || o.height !== h) {
    o.width = w;
    o.height = h;
  }
  const ctx = getCtx2d(o);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (mirror) ctx.setTransform(-1, 0, 0, 1, w, 0);
  ctx.drawImage(drawable, 0, 0, w, h);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  rebuildPreviewSource();
}

// ================================================================
// 3. 執行計畫
// ================================================================

/** 一個階段的執行項目：key、參數副本、簽章片段 */
function planItem(key) {
  const params = cloneStageParams(key);
  return { key, params, sigPart: `${key}:${stageParamSignature(key, params)}` };
}

/** 結果圖片：依 state.order 執行已勾選的功能 */
function getExecutionPlan() {
  return state.order.filter(k => state.enabled[k]).map(planItem);
}

/** 即時預覽：已勾選的功能 + 目前所在分頁的功能（即使未勾選也顯示效果） */
function getPreviewPlan() {
  return state.order.filter(k => state.enabled[k] || k === state.activeTab).map(planItem);
}

// ================================================================
// 4. 分段快取與執行
// ================================================================

/** 從回收池取得畫布，避免頻繁建立新的 canvas */
function acquireCanvas(w, h) {
  const c = Engine.pool.pop() || document.createElement('canvas');
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
  }
  return c;
}

/** 存入快取；超過 maxCache 時淘汰最久沒用、且本次未使用的項目 */
function cachePut(sig, entry, protectedSigs) {
  Engine.cache.set(sig, entry);
  while (Engine.cache.size > Engine.maxCache) {
    const victim = [...Engine.cache.keys()].find(k => !protectedSigs.has(k));
    if (!victim) break;
    Engine.pool.push(Engine.cache.get(victim).canvas);
    Engine.cache.delete(victim);
  }
}

/** 把 src 完整複製到 dst（尺寸不同時先調整） */
function copyInto(dst, src) {
  if (dst.width !== src.width || dst.height !== src.height) {
    dst.width = src.width;
    dst.height = src.height;
  }
  const ctx = getCtx2d(dst);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'copy';
  ctx.drawImage(src, 0, 0);
  ctx.globalCompositeOperation = 'source-over';
}

/**
 * 依序執行計畫中的各階段。簽章相同的階段直接使用快取，
 * 例如只調整浮水印時，前面的濾鏡與臉部偵測不會重算。
 */
function runPlan(plan, usedSigs) {
  const w = Engine.source.width,
    h = Engine.source.height;
  const env = { scale: Engine.scale, ratio: 1 };
  let sig = `src#${Engine.sourceVersion}@${w}x${h}`;
  let input = Engine.source;
  const run = [];
  for (const item of plan) {
    sig = `${sig}|${item.sigPart}`;
    usedSigs.add(sig);
    let entry = Engine.cache.get(sig);
    let ms = 0,
      cached = true;
    if (entry) {
      Engine.cache.delete(sig);
      Engine.cache.set(sig, entry);
    } else {
      cached = false;
      const t0 = performance.now();
      const canvas = acquireCanvas(w, h);
      copyInto(canvas, input);
      const info = runStageSafely(item.key, canvas, env, item.params, input);
      ms = performance.now() - t0;
      entry = { canvas, info };
      cachePut(sig, entry, usedSigs);
    }
    run.push({ key: item.key, sig, canvas: entry.canvas, info: entry.info, ms, cached });
    input = entry.canvas;
  }
  return { run, sig, output: input };
}

/** 已提示過的錯誤，同一個錯誤只提示一次 */
const _reportedErrors = new Set();

/** 把 OpenCV.js 拋出的數字錯誤碼轉成可讀訊息 */
function describeCvError(err) {
  if (typeof err === 'number' && typeof cv !== 'undefined' && cv.exceptionFromPtr) {
    try {
      return cv.exceptionFromPtr(err).msg;
    } catch (_) {}
  }
  return (err && err.message) || String(err);
}

/**
 * 執行單一階段並攔截錯誤：失敗時輸出沿用上一階段，畫面不會中斷，
 * 同一個錯誤只跳出一次提示。
 */
function runStageSafely(key, canvas, env, params, input) {
  try {
    return STAGE_RUNNERS[key](canvas, env, params) || {};
  } catch (err) {
    console.error(`[${key}]`, err);
    if (input) copyInto(canvas, input);
    const msg = describeCvError(err);
    const tag = `${key}:${msg}`;
    if (!_reportedErrors.has(tag) && typeof showToast === 'function') {
      _reportedErrors.add(tag);
      showToast(
        `「${STAGE_DEFS[key].title}」處理失敗：${msg.slice(0, 120)}。已略過此效果，可調整參數後再試。`,
        'error'
      );
    }
    return { summary: `${STAGE_DEFS[key].title}失敗`, skipped: true, error: msg };
  }
}

/** 同時計算結果圖片與即時預覽（共用快取） */
function computePipeline() {
  const usedSigs = new Set();
  const res = runPlan(getExecutionPlan(), usedSigs);
  const pre = runPlan(getPreviewPlan(), usedSigs);
  const resultChanged = res.sig !== Engine.lastResultSig;
  const previewChanged = pre.sig !== Engine.lastFinalSig;
  if (resultChanged) copyInto(Engine.result, res.output);
  if (previewChanged) copyInto(Engine.preview, pre.output);
  Engine.lastRun = pre.run;
  Engine.lastResultRun = res.run;
  Engine.lastFinalSig = pre.sig;
  Engine.lastResultSig = res.sig;
  return { plan: getPreviewPlan(), run: pre.run, resultRun: res.run, finalChanged: resultChanged || previewChanged };
}

// ================================================================
// 5. 顯示
// ================================================================

/** 目前要顯示的畫布：「結果圖片」檢視顯示 result，其餘顯示 preview */
function getDisplayCanvas() {
  return state.viewMode === 'result' ? Engine.result : Engine.preview;
}

/** 對比檢視的左側：原圖，或「最後一個效果之前」 */
function getCompareBaselineCanvas() {
  if (state.compareBaseline === 'prev' && Engine.lastRun.length >= 2)
    return Engine.lastRun[Engine.lastRun.length - 2].canvas;
  return Engine.source;
}

/** 對比檢視左側的標籤文字 */
function getCompareBaselineLabel() {
  if (state.compareBaseline === 'prev' && Engine.lastRun.length >= 2) {
    return `套用「${STAGE_DEFS[Engine.lastRun[Engine.lastRun.length - 1].key].title}」之前`;
  }
  return '原始圖片';
}

// ================================================================
// 6. 排程
// ================================================================

/** 參數改變：下一個畫格重新運算並重畫 */
function requestRender() {
  Engine.pendingCompute = true;
  scheduleFrame();
}

/** 只有檢視改變（縮放、對比線位置…）：下一個畫格只重畫，不重新運算 */
function requestViewUpdate() {
  Engine.pendingView = true;
  scheduleFrame();
}

/** 預約在下一個畫格執行 flushRender()（已預約時不重複預約） */
function scheduleFrame() {
  if (Engine.rafId) return;
  Engine.rafId = requestAnimationFrame(() => {
    Engine.rafId = 0;
    flushRender();
  });
}

/**
 * 立即執行等待中的運算（或只重畫），再通知所有 onPipelineRendered 的監聽函式。
 * @returns outcome：本次的執行結果與是否有變化
 */
function flushRender() {
  if (Engine.rafId) {
    cancelAnimationFrame(Engine.rafId);
    Engine.rafId = 0;
  }
  if (!Engine.source.width) return null;
  const doCompute = Engine.pendingCompute || !Engine.lastFinalSig;
  Engine.pendingCompute = false;
  Engine.pendingView = false;
  const t0 = performance.now();
  const outcome = doCompute
    ? computePipeline()
    : { plan: getPreviewPlan(), run: Engine.lastRun, resultRun: Engine.lastResultRun, finalChanged: false };
  outcome.computeMs = performance.now() - t0;
  outcome.computed = doCompute;
  Engine.listeners.forEach(fn => fn(outcome));
  return outcome;
}

/** 註冊「畫面更新後」要執行的函式（更新清單、直方圖、指標等） */
function onPipelineRendered(fn) {
  Engine.listeners.push(fn);
}

// ================================================================
// 7. 全解析度輸出
// ================================================================

/**
 * 以原圖解析度重新執行指定的計畫（下載用）。
 * env.ratio 讓以像素為單位的參數依比例放大；臉部沿用 run（預覽時的執行紀錄）偵測到的位置。
 */
function renderPlanFullResolution(plan, run) {
  const faceRun = (run || []).find(r => r.key === 'face');
  const env = {
    scale: 1,
    ratio: 1 / Engine.scale,
    final: true,
    faceBoxes: faceRun && faceRun.info.boxes ? faceRun.info.boxes : null
  };
  const out = document.createElement('canvas');
  copyInto(out, Engine.original);
  const tmp = document.createElement('canvas');
  for (const it of plan) {
    copyInto(tmp, out);
    runStageSafely(it.key, out, env, it.params, tmp);
  }
  return out;
}

/** 「結果圖片」的全解析度版本：只包含勾選的效果 */
function renderFullResolution() {
  flushRender();
  if (Engine.scale === 1) return Engine.result;
  return renderPlanFullResolution(getExecutionPlan(), Engine.lastResultRun);
}

/** 「即時預覽」的全解析度版本：勾選的效果 + 目前分頁的效果，不含控制框等輔助線 */
function renderPreviewFullResolution() {
  flushRender();
  if (Engine.scale === 1) return Engine.preview;
  return renderPlanFullResolution(getPreviewPlan(), Engine.lastRun);
}

/** 對比檢視左側的全解析度版本：原圖，或「最後一個效果之前」 */
function renderBaselineFullResolution() {
  flushRender();
  const baseline = getCompareBaselineCanvas();
  if (baseline === Engine.source) return Engine.original;
  if (Engine.scale === 1) return baseline;
  return renderPlanFullResolution(getPreviewPlan().slice(0, -1), Engine.lastRun);
}

/** 「拖曳對比」的全解析度版本：依目前的分隔位置合成左右兩張，不含分隔線與把手 */
function renderSplitFullResolution() {
  const left = renderBaselineFullResolution();
  const right = renderPreviewFullResolution();
  const out = document.createElement('canvas');
  out.width = right.width;
  out.height = right.height;
  paintSplitImages(getCtx2d(out), left, right, getSplitX(out.width));
  return out;
}

/** 用指定的參數在任意畫布上執行結果圖片的流程（批次處理用） */
function renderPlanOnCanvas(canvas, paramsOverride) {
  const env = { scale: 1, ratio: 1, final: true };
  const tmp = document.createElement('canvas');
  for (const it of getExecutionPlan()) {
    const params = paramsOverride && paramsOverride[it.key] ? paramsOverride[it.key] : it.params;
    copyInto(tmp, canvas);
    runStageSafely(it.key, canvas, env, params, tmp);
  }
  return canvas;
}
