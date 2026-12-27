/**
 * ================================================================
 * 影像處理小程式 ─ js/panels.js
 * ----------------------------------------------------------------
 * 負責：右側功能區與左側邊欄的內容：結果圖片效果清單（勾選、順序）、各功能的參數面板
 *       （濾鏡、HSV、卷積核、DCT、電腦視覺、臉部結果）、歷史紀錄、範例圖庫、確認視窗。
 * 依賴：state.js、algorithms.js、stages.js、pipeline.js、help.js、workflow.js
 * ================================================================
 */

// ================================================================
// 1. 結果圖片效果（勾選與套用順序）
// ================================================================

/** 一行文字描述某功能目前的設定（顯示在效果清單與 Python 程式碼的步驟標題） */
function stageBriefSummary(key, p) {
  if (key === 'filter') {
    const parts = [];
    if (p.filter.type !== 'none') parts.push((FILTER_META[p.filter.type] || FILTER_META.none).short);
    const c = p.color;
    if (!isColorIdentity(c)) parts.push(`亮${c.brightness} 對${c.contrast} 飽${c.saturation}`);
    return parts.join(' + ') || '無變化';
  }
  if (key === 'face')
    return `${p.detector === 'dnn' ? 'DNN' : 'Haar'}・${{ box: '方框標記', blur: '模糊遮蔽', mosaic: '馬賽克' }[p.mode]}`;
  if (key === 'vision') return VISION_MODES[p.mode] ? VISION_MODES[p.mode].short : p.mode;
  if (p.mode === 'dct') return `DCT 隱式 α=${p.dctAlpha}`;
  const label = p.type === 'image' ? 'Logo' : `「${p.text}」`;
  return p.layout === 'single' ? label : `${label}・${WM_STYLE_NAMES[p.layout] || ''}`;
}

/** 標記功能已被調整，並重新運算 */
function markTouched(key) {
  state.touched[key] = true;
  renderAppliedList();
  requestRender();
}

/** 勾選或取消某功能是否加入結果圖片 */
function setStageEnabled(key, on) {
  state.enabled[key] = on;
  if (on) state.touched[key] = true;
  renderAppliedList();
  requestRender();
}

/** 把某功能的參數恢復預設，並從結果中移除 */
function resetStage(key) {
  if (key === 'filter') {
    state.filter = DEFAULT_FILTER();
    state.color = DEFAULT_COLOR();
    state.pickMode = null;
  } else if (key === 'face') state.face = DEFAULT_FACE();
  else if (key === 'vision') state.vision = DEFAULT_VISION();
  else {
    const mode = state.watermark.mode;
    state.watermark = { ...DEFAULT_WATERMARK(), mode };
    initDefaultDctStamp();
    centerWatermarkDefault();
  }
  state.touched[key] = false;
  state.enabled[key] = false;
  if (key === 'face') renderFaceResultList(null);
  syncAllControlsFromState();
  requestRender();
}

/** 清空回原圖：關閉所有效果並恢復所有參數 */
function clearToOriginal() {
  state.order.forEach(k => {
    state.touched[k] = false;
    state.enabled[k] = false;
  });
  state.filter = DEFAULT_FILTER();
  state.color = DEFAULT_COLOR();
  state.face = DEFAULT_FACE();
  state.vision = DEFAULT_VISION();
  state.pickMode = null;
  const mode = state.watermark.mode;
  state.watermark = { ...DEFAULT_WATERMARK(), mode };
  initDefaultDctStamp();
  centerWatermarkDefault();
  renderFaceResultList(null);
  syncAllControlsFromState();
  requestRender();
  flashActionStatus('已清空，回到原始圖片');
}

/** 動作提示文字的隱藏計時器 */
let _actionFlashTimer = 0;

/** 在效果清單下方短暫顯示一行操作結果 */
function flashActionStatus(msg) {
  const el = document.getElementById('actionFlash');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(_actionFlashTimer);
  _actionFlashTimer = setTimeout(() => el.classList.remove('show'), 2200);
}

/** 重畫效果清單（依 state.order 排列，每個功能一個可勾選、可拖曳的項目） */
function renderAppliedList(outcome) {
  const el = document.getElementById('appliedList');
  const keys = state.order;
  const runMap = {};
  (outcome ? outcome.resultRun : Engine.lastResultRun || []).forEach(r => {
    runMap[r.key] = r;
  });
  document.getElementById('appliedCount').textContent = keys.filter(k => state.enabled[k]).length;

  {
    el.innerHTML = keys
      .map(k => {
        const on = state.enabled[k];
        const r = runMap[k];
        const warn = on && r && r.info && r.info.skipped ? r.info.summary : '';
        return `
          <span
            class="applied-chip ${on ? '' : 'off'} ${k === state.activeTab ? 'current' : ''}"
            data-chip-key="${k}"
            title="${escapeHtml(warn || (on ? '已加入結果圖片' : '未加入結果圖片'))}"
          >
            <span
              class="chip-grip"
              tabindex="0"
              role="button"
              aria-label="拖曳或用左右方向鍵調整${STAGE_DEFS[k].title}的套用順序"
              title="拖曳調整套用順序"
            >⋮⋮</span>
            <input
              type="checkbox"
              data-stage-enable="${k}"
              ${on ? 'checked' : ''}
              aria-label="將${STAGE_DEFS[k].title}加入結果圖片"
            />
            <button type="button" class="applied-open" data-open-stage="${k}">
              <span class="applied-name">${STAGE_DEFS[k].title}</span>
              <span class="applied-summary">${escapeHtml(stageBriefSummary(k, cloneStageParams(k)))}</span>
            </button>
            ${warn ? '<span class="applied-warn">!</span>' : ''}
          </span>`;
      })
      .join('');
  }
  state.order.forEach(k => {
    const tab = document.querySelector(`.tab-btn[data-tab="${k}"]`);
    if (tab) tab.classList.toggle('is-on', !!state.enabled[k]);
    const rb = document.getElementById(`reset-${k}`);
    if (rb) rb.disabled = !state.touched[k] && !state.enabled[k];
  });
}

// ================================================================
// 2. 模式選擇區
// ================================================================

/** 模式選擇區（卡片格）展開或縮小 */
function toggleModeBrowser(btn) {
  const wrap = btn.closest('.mode-browser');
  const expanded = wrap.classList.toggle('expanded');
  btn.textContent = expanded ? '縮小檢視' : '展開更多';
  btn.setAttribute('aria-expanded', String(expanded));
}

/** 卡片不需要捲動就放得下時，隱藏「展開更多」 */
function refreshModeBrowserOverflow() {
  document.querySelectorAll('.mode-browser').forEach(wrap => {
    const sc = wrap.querySelector('.filter-browser-scroll');
    const btn = wrap.querySelector('.filter-expand-btn');
    if (!sc || !btn || !sc.offsetParent) return;
    const fits = wrap.classList.contains('expanded') ? false : sc.scrollHeight <= sc.clientHeight + 2;
    btn.hidden = fits && !wrap.classList.contains('expanded');
  });
}

/**
 * 模式卡片（data-pick）是隱藏 select 的外觀，選中狀態跟著 select 的值；
 * 實際的參數更新仍走 ui.js 的 CONTROL_BINDINGS。
 */
function syncPickGrids() {
  document.querySelectorAll('[data-pick]').forEach(b => {
    const sel = document.getElementById(b.dataset.pick);
    const on = sel && sel.value === b.dataset.value;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });
}

/** 更新模式卡片上方的標題 */
function setModeTitle(tab, text) {
  const el = document.getElementById(`modeTitle-${tab}`);
  if (el) el.textContent = text;
}

// ================================================================
// 3. 卷積濾鏡面板
// ================================================================

/** 選擇濾鏡：切換參數面板、預設卷積核與說明文字 */
function selectFilterById(type) {
  if (!FILTER_META[type]) return;
  const f = state.filter;
  f.type = type;
  if (FILTER_META[type].isKernel) {
    f.kernelMatrix = generatePresetKernel(type, f.kernelSize);
    f.normalizeKernel = shouldAutoNormalize(type);
    applySimpleStrengthToKernel(f);
  }
  renderFilterControlsUI();
  markTouched('filter');
}

/** 依目前濾鏡產生參數面板（每種濾鏡只顯示自己需要的滑桿） */
function renderFilterControlsUI() {
  const f = state.filter;
  const meta = FILTER_META[f.type] || FILTER_META.none;
  document
    .querySelectorAll('#quickFilterGrid .preset-btn')
    .forEach(b => b.classList.toggle('active', b.dataset.filter === f.type));
  setModeTitle('filter', meta.short);

  const descEl = document.getElementById('filterDesc');
  descEl.innerHTML = `<strong>${escapeHtml(meta.short)}</strong>　${escapeHtml(meta.desc)}`;
  descEl.classList.remove('pop');
  void descEl.offsetWidth;
  descEl.classList.add('pop');

  const simpleBody = document.getElementById('simpleFilterBody');
  const kernelAcc = document.getElementById('kernelEditorAccordion');
  const notice = document.getElementById('nonKernelNotice');

  if (meta.isKernel) {
    kernelAcc.style.display = 'block';
    notice.style.display = 'none';
    simpleBody.innerHTML = rangeControlHtml(
      'simpleKernelSlider',
      meta.simpleLabel || '濾波效果強度',
      10,
      100,
      5,
      f.simpleStrength,
      `${f.simpleStrength}%`
    );
    bindDynamicRange('simpleKernelSlider', v => {
      f.simpleStrength = v;
      applySimpleStrengthToKernel(f);
      renderKernelTableOnly();
      return `${v}%`;
    });
    renderKernelTableOnly();
    return;
  }
  kernelAcc.style.display = 'none';
  notice.style.display = 'none';

  if (f.type === 'median') {
    simpleBody.innerHTML = rangeControlHtml(
      'medianSize',
      '去噪強度 (視窗尺寸)',
      3,
      15,
      2,
      f.medianSize,
      `${f.medianSize}×${f.medianSize}`
    );
    bindDynamicRange('medianSize', v => {
      f.medianSize = v;
      return `${v}×${v}`;
    });
  } else if (f.type === 'bilateral') {
    simpleBody.innerHTML = rangeControlHtml(
      'bilateralSigma',
      '磨皮平滑強度',
      10,
      150,
      5,
      f.bilateralSigma,
      f.bilateralSigma
    );
    bindDynamicRange('bilateralSigma', v => {
      f.bilateralSigma = v;
      return v;
    });
  } else if (f.type === 'canny') {
    simpleBody.innerHTML =
      rangeControlHtml('cannyLow', '線條靈敏度 (低閾值)', 10, 200, 5, f.cannyLow, f.cannyLow) +
      rangeControlHtml('cannyHigh', '強邊緣門檻 (高閾值)', 50, 300, 5, f.cannyHigh, f.cannyHigh);
    bindDynamicRange('cannyLow', v => {
      f.cannyLow = v;
      return v;
    });
    bindDynamicRange('cannyHigh', v => {
      f.cannyHigh = v;
      return v;
    });
  } else if (f.type === 'morphology') {
    simpleBody.innerHTML = `
      <div class="control-group">
        <label for="morphOp">形態學操作類型</label>
        <select id="morphOp">
          <option value="erode">侵蝕 (Erode)</option>
          <option value="dilate">膨脹 (Dilate)</option>
          <option value="open">開運算 (去雜點)</option>
          <option value="close">閉運算 (補孔洞)</option>
        </select>
      </div>
      <div class="control-group">
        <label for="morphTarget">作用對象</label>
        <select id="morphTarget">
          <option value="binary">先自動二值化（Otsu）再運算（建議）</option>
          <option value="color">直接作用在彩色影像</option>
        </select>
      </div>
      ${rangeControlHtml('morphSize', '作用範圍尺寸', 3, 15, 2, f.morphSize, `${f.morphSize}×${f.morphSize}`)}`;
    const sel = document.getElementById('morphOp');
    sel.value = f.morphOp;
    sel.addEventListener('change', () => {
      f.morphOp = sel.value;
      markTouched('filter');
    });
    const tgt = document.getElementById('morphTarget');
    tgt.value = f.morphTarget;
    tgt.addEventListener('change', () => {
      f.morphTarget = tgt.value;
      markTouched('filter');
    });
    bindDynamicRange('morphSize', v => {
      f.morphSize = v;
      return `${v}×${v}`;
    });
  } else if (f.type === 'threshold') {
    simpleBody.innerHTML = rangeControlHtml('threshVal', '黑白分割門檻 (0–255)', 0, 255, 1, f.threshVal, f.threshVal);
    bindDynamicRange('threshVal', v => {
      f.threshVal = v;
      return v;
    });
  } else if (f.type === 'clahe') {
    simpleBody.innerHTML =
      rangeControlHtml('claheClip', '對比上限 (clipLimit)', 1, 8, 0.5, f.claheClip, f.claheClip.toFixed(1)) +
      rangeControlHtml('claheTile', '區塊數 (每邊切幾格)', 2, 16, 1, f.claheTile, `${f.claheTile}×${f.claheTile}`) +
      `<div class="muted-note">對比上限越高，暗部細節越明顯，但雜訊也越容易被放大；區塊越多，越能照顧局部明暗。</div>`;
    bindDynamicRange(
      'claheClip',
      v => {
        f.claheClip = v;
        return v.toFixed(1);
      },
      true
    );
    bindDynamicRange('claheTile', v => {
      f.claheTile = v;
      return `${v}×${v}`;
    });
  } else if (f.type === 'hsv_segment') {
    renderHsvControls(simpleBody);
  } else {
    simpleBody.innerHTML = f.type === 'none' ? '' : `<div class="muted-note">此效果沒有額外參數。</div>`;
  }
}

/** HSV 色彩分割的參數面板（吸管、色相雙滑桿、飽和度／明度下限、輸出方式） */
function renderHsvControls(container) {
  const h = state.filter.hsv;
  container.innerHTML = `
    <div class="hsv-pick-row">
      <button type="button" id="hsvPickBtn" class="${state.pickMode === 'hsv' ? 'armed' : ''}" title="點選後，在畫面上點一下要保留的顏色">${state.pickMode === 'hsv' ? '請點選畫面上的顏色…' : '🎯 吸管取色'}</button>
      <span class="hsv-swatch" id="hsvSwatch" title="目前色相範圍"></span>
    </div>
    <div class="control-group">
      <div class="control-row"><label>色相 H 範圍（0–179）</label><span class="val-tag" id="hsvHVal">${h.hMin}–${h.hMax}</span></div>
      <div class="dual-range">
        <input type="range" id="hsvHMin" min="0" max="179" step="1" value="${h.hMin}" aria-label="色相下限" />
        <input type="range" id="hsvHMax" min="0" max="179" step="1" value="${h.hMax}" aria-label="色相上限" />
      </div>
      <div class="hue-bar"></div>
    </div>
    ${rangeControlHtml('hsvSMin', '最低飽和度 S', 0, 255, 1, h.sMin, h.sMin)}
    ${rangeControlHtml('hsvVMin', '最低明度 V', 0, 255, 1, h.vMin, h.vMin)}
    ${rangeControlHtml('hsvOpen', '開運算（去雜點）', 1, 15, 2, h.open, h.open > 1 ? `${h.open}×${h.open}` : '關')}
    ${rangeControlHtml('hsvClose', '閉運算（補孔洞）', 1, 15, 2, h.close, h.close > 1 ? `${h.close}×${h.close}` : '關')}
    <div class="control-group">
      <label for="hsvOutput">輸出方式</label>
      <select id="hsvOutput">
        <option value="keep">保留選取顏色，其餘轉灰階</option>
        <option value="mask">顯示黑白遮罩</option>
        <option value="cutout">只留選取顏色（其餘透明）</option>
      </select>
    </div>
    <div class="muted-note" id="hsvCoverage">H 下限大於上限時代表跨越紅色（例如 170–10）。</div>`;
  const updHue = () => {
    document.getElementById('hsvHVal').textContent = `${h.hMin}–${h.hMax}`;
    updateHsvSwatch();
  };
  ['hsvHMin', 'hsvHMax'].forEach(id => {
    document.getElementById(id).addEventListener('input', e => {
      h[id === 'hsvHMin' ? 'hMin' : 'hMax'] = parseInt(e.target.value, 10);
      updHue();
      markTouched('filter');
    });
  });
  bindDynamicRange('hsvSMin', v => {
    h.sMin = v;
    return v;
  });
  bindDynamicRange('hsvVMin', v => {
    h.vMin = v;
    return v;
  });
  bindDynamicRange('hsvOpen', v => {
    h.open = v;
    return v > 1 ? `${v}×${v}` : '關';
  });
  bindDynamicRange('hsvClose', v => {
    h.close = v;
    return v > 1 ? `${v}×${v}` : '關';
  });
  const out = document.getElementById('hsvOutput');
  out.value = h.output;
  out.addEventListener('change', () => {
    h.output = out.value;
    markTouched('filter');
  });
  document.getElementById('hsvPickBtn').addEventListener('click', () => {
    state.pickMode = state.pickMode === 'hsv' ? null : 'hsv';
    renderHsvControls(container);
    requestViewUpdate();
  });
  updateHsvSwatch();
}

/** 更新色相範圍的預覽色塊 */
function updateHsvSwatch() {
  const sw = document.getElementById('hsvSwatch');
  if (!sw) return;
  const h = state.filter.hsv;
  const deg = v => v * 2;
  const stops =
    h.hMin <= h.hMax
      ? `hsl(${deg(h.hMin)},85%,50%), hsl(${deg((h.hMin + h.hMax) / 2)},85%,50%), hsl(${deg(h.hMax)},85%,50%)`
      : `hsl(${deg(h.hMin)},85%,50%), hsl(0,85%,50%), hsl(${deg(h.hMax)},85%,50%)`;
  sw.style.background = `linear-gradient(90deg, ${stops})`;
}

/**
 * 吸管取色：取點擊位置 5×5 的平均顏色，色相設為 ±10，
 * 飽和度與明度給寬鬆的下限。nx、ny 為 0～1 的比例座標。
 */
function pickHsvAt(nx, ny) {
  const c = Engine.source;
  const x = Math.min(c.width - 1, Math.max(0, Math.round(nx * c.width)));
  const y = Math.min(c.height - 1, Math.max(0, Math.round(ny * c.height)));

  const x0 = Math.max(0, x - 2),
    y0 = Math.max(0, y - 2);
  const d = getCtx2d(c).getImageData(x0, y0, Math.min(5, c.width - x0), Math.min(5, c.height - y0)).data;
  let r = 0,
    g = 0,
    b = 0,
    n = 0;
  for (let i = 0; i < d.length; i += 4) {
    r += d[i];
    g += d[i + 1];
    b += d[i + 2];
    n++;
  }
  r /= n;
  g /= n;
  b /= n;
  const max = Math.max(r, g, b),
    min = Math.min(r, g, b),
    dd = max - min;
  let hue = 0;
  if (dd) {
    if (max === r) hue = ((g - b) / dd + 6) % 6;
    else if (max === g) hue = (b - r) / dd + 2;
    else hue = (r - g) / dd + 4;
  }
  const H = Math.round(hue * 30);
  const S = max ? Math.round((dd / max) * 255) : 0;
  const V = Math.round(max);
  const hs = state.filter.hsv;
  hs.hMin = (H - 10 + 180) % 180;
  hs.hMax = (H + 10) % 180;
  hs.sMin = Math.max(30, Math.min(200, S - 70));
  hs.vMin = Math.max(30, Math.min(200, V - 80));
  state.pickMode = null;
  renderFilterControlsUI();
  markTouched('filter');
  showToast(`已選取顏色 H=${H}、S=${S}、V=${V}，範圍自動設為 H ${hs.hMin}–${hs.hMax}`, 'ok');
}

/** 產生一組「標籤 + 數值 + 滑桿」的 HTML */
function rangeControlHtml(id, label, min, max, step, value, display) {
  return `
    <div class="control-group">
      <div class="control-row">
        <label for="${id}">${label}</label>
        <span class="val-tag" id="${id}Val">${display}</span>
      </div>
      <input type="range" id="${id}" min="${min}" max="${max}" step="${step}" value="${value}" />
    </div>`;
}

/** 綁定動態產生的滑桿：拖動時寫入參數並重新運算 */
function bindDynamicRange(id, apply, isFloat) {
  document.getElementById(id).addEventListener('input', e => {
    const shown = apply(isFloat ? parseFloat(e.target.value) : parseInt(e.target.value, 10));
    document.getElementById(id + 'Val').textContent = shown;
    markTouched('filter');
  });
}

// ================================================================
// 4. 卷積核編輯器
// ================================================================

/** 依目前卷積核畫出可編輯的表格 */
function renderKernelTableOnly() {
  const f = state.filter;
  const size = f.kernelSize;
  document.getElementById('kernelSizeSelect').value = String(size);
  const grid = document.getElementById('kernelMatrixGrid');
  grid.style.gridTemplateColumns = `repeat(${size}, 1fr)`;
  const fmt = v => (Number.isInteger(v) ? String(v) : Number(v.toFixed(4)).toString());

  if (grid.children.length === size * size) {
    [...grid.children].forEach((inp, i) => {
      if (document.activeElement !== inp) inp.value = fmt(f.kernelMatrix[i]);
    });
  } else {
    grid.innerHTML = '';
    f.kernelMatrix.forEach((val, idx) => {
      const inp = document.createElement('input');
      inp.type = 'text';
      inp.className = 'kernel-cell';
      inp.value = fmt(val);
      inp.dataset.idx = idx;
      grid.appendChild(inp);
    });
  }
  updateKernelSumLabel();
}

/** 修改一格：解析輸入、切換成「自訂卷積核」並重新運算 */
function onKernelCellChange(inp) {
  const f = state.filter;
  const idx = Number(inp.dataset.idx);
  const parsed = parseKernelCellInput(inp.value);
  if (!Number.isFinite(parsed)) {
    inp.classList.add('invalid');
    inp.value = String(f.kernelMatrix[idx]);
    setTimeout(() => inp.classList.remove('invalid'), 800);
    return;
  }
  const clamped = Math.min(100, Math.max(-100, parsed));
  f.kernelMatrix[idx] = clamped;
  inp.value = Number.isInteger(clamped) ? String(clamped) : Number(clamped.toFixed(4)).toString();
  updateKernelSumLabel();
  markTouched('filter');
}

/** 顯示權重總和 Σ（模糊類為 1、邊緣類為 0） */
function updateKernelSumLabel() {
  const rawSum = state.filter.kernelMatrix.reduce((a, b) => a + b, 0);
  const note = state.filter.normalizeKernel && Math.abs(rawSum) > 1e-6 ? ' (已自動正規化)' : '';
  document.getElementById('kernelSumInfo').textContent = `權重總和 Σ = ${rawSum.toFixed(2)}${note}`;
}

/** 切換卷積核尺寸（3／5／7），並依目前濾鏡重新產生預設核 */
function onKernelSizeChange(sizeStr) {
  const size = parseInt(sizeStr, 10);
  if (![3, 5, 7].includes(size)) return;
  state.filter.kernelSize = size;
  state.filter.kernelMatrix = generatePresetKernel(state.filter.type, size);
  renderKernelTableOnly();
  markTouched('filter');
}

/** 讓權重總和為 1（總和為 0 時不處理） */
function normalizeKernelValues() {
  const sum = state.filter.kernelMatrix.reduce((a, b) => a + b, 0);
  if (Math.abs(sum) < 1e-6) {
    alert('目前卷積核權重總和為 0，無法正規化。');
    return;
  }
  state.filter.kernelMatrix = state.filter.kernelMatrix.map(v => v / sum);
  state.filter.normalizeKernel = false;
  renderKernelTableOnly();
  markTouched('filter');
}

/** 卷積核恢復成目前濾鏡的預設值 */
function resetKernelToPreset() {
  state.filter.kernelMatrix = generatePresetKernel(state.filter.type, state.filter.kernelSize);
  state.filter.normalizeKernel = shouldAutoNormalize(state.filter.type);
  renderKernelTableOnly();
  markTouched('filter');
}

// ================================================================
// 5. DCT 隱式浮水印
// ================================================================

/** 產生預設的 32×32 圖章（外框 + 文字「DCT」） */
function initDefaultDctStamp() {
  const c = document.getElementById('dctSourceStampCanvas');
  const ctx = getCtx2d(c);
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, 32, 32);
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 2;
  ctx.strokeRect(2, 2, 28, 28);
  ctx.fillStyle = '#fff';
  ctx.font = 'bold 12px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('DCT', 16, 12);
  ctx.fillRect(7, 21, 18, 3);
  setDctStampFromCanvas(c);
}

/** 把上傳的圖片縮成 32×32 黑白圖章 */
function setDctStampFromCanvas(canvas32) {
  const d = canvas32.getContext('2d').getImageData(0, 0, 32, 32).data;
  const bits = new Uint8Array(1024);
  for (let i = 0; i < 1024; i++)
    bits[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2] >= 128 ? 1 : 0;
  setDctStampBits(bits);
}

/** 設定 DCT 圖章的 32×32 位元並更新預覽 */
function setDctStampBits(bits) {
  state.watermark.dctStampBits = bits;
  drawStampBits(document.getElementById('dctSourceStampCanvas'), bits);
}

/** 顯示目前圖片可嵌入的容量（8×8 區塊數）與需要的位元數 */
function updateDctCapacityTag() {
  const o = Engine.original;
  const blocks = Math.floor(o.width / 8) * Math.floor(o.height / 8);
  const need = buildDctPayloadBits(state.watermark).length;
  const tag = document.getElementById('dctCapacityTag');
  tag.textContent = `${need} / ${blocks} blocks`;
  tag.classList.toggle('danger-text', need > blocks);
}

/** 清除上一次的 DCT 解碼結果 */
function resetDctDecodeState() {
  state.ui.hasDecodedResult = false;
  state.ui.lastDecodeKey = '';
  document.getElementById('dctPsnrTag').textContent = 'PSNR --';
}

/**
 * 畫面更新後自動解碼 DCT 浮水印（只在內容有變時解碼），
 * 並顯示解出的文字或圖章與 PSNR。
 */
function autoDecodeDct(force) {
  const fromOriginal = state.dctDecodeSource === 'original';
  const target = fromOriginal ? Engine.original : getDisplayCanvas();
  const key = fromOriginal
    ? `orig#${Engine.sourceVersion}`
    : `${state.viewMode === 'result' ? 'R' : 'P'}#${state.viewMode === 'result' ? Engine.lastResultSig : Engine.lastFinalSig}`;
  if (!force && key === state.ui.lastDecodeKey) return;
  state.ui.lastDecodeKey = key;

  const w = target.width,
    h = target.height;
  if (!w || !h) return;
  const src = getCtx2d(target).getImageData(0, 0, w, h);
  const restored = new ImageData(w, h);
  const res = dctDecode(src.data, restored.data, w, h);
  dctDecodedHostCanvas.width = w;
  dctDecodedHostCanvas.height = h;
  getCtx2d(dctDecodedHostCanvas).putImageData(restored, 0, 0);
  state.ui.hasDecodedResult = true;

  const exCanvas = document.getElementById('dctExtractRightCanvas');
  const ex = exCanvas.getContext('2d');
  const out = document.getElementById('dctExtractResult');
  const srcLabel = fromOriginal ? '原始圖片' : '目前畫面';
  if (res.type === 'none') {
    ex.fillStyle = '#09090b';
    ex.fillRect(0, 0, 32, 32);
    out.innerHTML = `<span class="warn-text">${srcLabel}未偵測到 DCT 浮水印</span>`;
  } else if (res.type === 'image') {
    drawStampBits(exCanvas, res.stampBits);
    out.innerHTML = `<span class="ok-text">已從${srcLabel}提取 32×32 圖章</span>（冗餘 ${res.repeats} 次）`;
  } else {
    ex.fillStyle = '#09090b';
    ex.fillRect(0, 0, 32, 32);
    ex.fillStyle = '#34d399';
    ex.font = 'bold 9px sans-serif';
    ex.textAlign = 'center';
    ex.fillText('TEXT', 16, 19);
    out.innerHTML = `<span class="ok-text">已從${srcLabel}提取文字：</span><code class="decoded-text">${escapeHtml(res.text)}</code>（重複 ${res.repeats} 次）`;
  }
  if (state.viewMode === 'dct_decode') renderStage();
}

/** 切換 DCT 解碼的來源（目前畫面或原始圖片）並重新解碼 */
function setDctDecodeSource(val) {
  state.dctDecodeSource = val;
  autoDecodeDct(true);
}

// ================================================================
// 6. 臉部偵測結果清單
// ================================================================

/** 臉部清單的內容鍵與更新時間，用來節流，避免清單一直跳動 */
let _faceListKey = '';
let _faceListTime = 0;

/**
 * 列出偵測到的人臉座標。
 * 同樣的結果不重畫，且最少間隔一段時間才更新，避免數量跳動造成版面抖動。
 */
function renderFaceResultList(info) {
  const sum = document.getElementById('faceResultSummary');
  const list = document.getElementById('faceResultList');
  let key, sumHtml, listHtml;
  if (!info) {
    key = 'none';
    sumHtml = '切換到臉部偵測或勾選後顯示結果';
    listHtml = '';
  } else if (info.skipped) {
    key = 'skip:' + info.summary;
    sumHtml = escapeHtml(info.summary);
    listHtml = '';
  } else {
    const boxes = info.boxes || [];
    state.ui.faceBoxes = boxes;
    key = JSON.stringify(boxes);
    sumHtml = boxes.length
      ? `偵測到 <strong>${boxes.length}</strong> 張人臉（原圖座標）`
      : '偵測到 <strong>0</strong> 張人臉，可調低偵測嚴格度';
    listHtml = boxes
      .map(
        (b, i) =>
          `<div class="face-row"><span>#${i + 1}</span><span>x ${b.x}</span><span>y ${b.y}</span><span>${b.width}×${b.height}</span></div>`
      )
      .join('');
  }
  if (key === _faceListKey) return;

  const now = performance.now();
  if (state.webcamActive && now - _faceListTime < 250) return;
  _faceListTime = now;
  _faceListKey = key;
  sum.innerHTML = sumHtml;
  list.innerHTML = listHtml;
}

// ================================================================
// 7. 歷史紀錄
// ================================================================

/** 產生歷史紀錄用的縮圖（長邊 maxSide） */
function makeThumbnail(canvas, maxSide = 160) {
  const s = Math.min(1, maxSide / Math.max(canvas.width, canvas.height));
  const t = document.createElement('canvas');
  t.width = Math.max(1, Math.round(canvas.width * s));
  t.height = Math.max(1, Math.round(canvas.height * s));
  const ctx = t.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(canvas, 0, 0, t.width, t.height);
  return t.toDataURL('image/jpeg', 0.82);
}

/** 切換歷史紀錄的「原始圖片／結果圖片」分頁 */
function switchHistoryListType(type) {
  state.historyViewType = type;
  document.getElementById('histTabSource').classList.toggle('active', type === 'source');
  document.getElementById('histTabResult').classList.toggle('active', type === 'result');
  renderHistoryList();
}

/** 載入圖片時存入「原始圖片」歷史 */
function addSourceHistory(name, width, height, dataUrl) {
  const id = 'src_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
  state.sourceHistory.unshift({
    id,
    kind: 'source',
    name,
    width,
    height,
    time: new Date().toTimeString().slice(0, 5),
    dataUrl,
    thumb: makeThumbnail(Engine.original)
  });
  if (state.sourceHistory.length > 20) releaseUrlIfUnused(state.sourceHistory.pop().dataUrl);
  state.activeHistoryId = id;
  renderHistoryList();
}

/** 把目前的結果圖片與參數存入「結果圖片」歷史（可一鍵還原） */
function saveCurrentResultToHistory(customLabel) {
  if (!requireImage('儲存結果')) return;
  const outcome = flushRender();
  if (!outcome || !resultCanvas.width) return;
  if (!state.sourceDataUrl) state.sourceDataUrl = Engine.original.toDataURL('image/png');
  const id = 'res_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
  const active = state.order.filter(k => state.enabled[k]);
  const planText = active.length ? active.map(k => STAGE_DEFS[k].title.slice(0, 2)).join('→') : '原圖';
  state.resultHistory.unshift({
    id,
    kind: 'result',
    name:
      (typeof customLabel === 'string' && customLabel) ||
      (active.length ? active.map(k => stageBriefSummary(k, cloneStageParams(k))).join('、') : '原圖'),
    width: Engine.original.width,
    height: Engine.original.height,
    time: new Date().toTimeString().slice(0, 5),
    thumb: makeThumbnail(resultCanvas),
    sourceDataUrl: state.sourceDataUrl,
    sourceName: state.fileName,
    planText,
    params: captureParamsSnapshot()
  });
  if (state.resultHistory.length > 25) releaseUrlIfUnused(state.resultHistory.pop().sourceDataUrl);
  renderHistoryList();
}

/** 重新產生歷史紀錄清單 */
function renderHistoryList() {
  document.getElementById('srcHistCount').textContent = state.sourceHistory.length;
  document.getElementById('resHistCount').textContent = state.resultHistory.length;
  const list = state.historyViewType === 'source' ? state.sourceHistory : state.resultHistory;
  const container = document.getElementById('historyList');
  if (!list.length) {
    const msg = state.historyViewType === 'source' ? '尚無原始圖片紀錄' : '尚無結果紀錄（儲存效果時自動記錄）';
    container.innerHTML = `<div class="empty-note">${msg}</div>`;
    return;
  }
  container.innerHTML = list
    .map(item => {
      const sub =
        item.kind === 'result'
          ? `${escapeHtml(item.planText)} · ${item.time}`
          : `${item.width}×${item.height} · ${item.time}`;
      const extra =
        item.kind === 'result'
          ? `<button type="button" class="ghost-sm" data-hist-action="promote" title="以全解析度結果作為新的原始圖片">設為原圖</button>`
          : '';
      return `
        <div
          class="history-item ${item.id === state.activeHistoryId ? 'active' : ''}"
          data-hist-kind="${item.kind}"
          data-hist-id="${item.id}"
          title="${item.kind === 'result' ? '點擊還原：原圖 + 當時儲存的步驟' : '點擊載入此原始圖片'}"
        >
          <img class="history-thumb" src="${item.thumb}" alt="${escapeHtml(item.name)}" />
          <div class="history-meta">
            <div class="history-name">${escapeHtml(item.name)}</div>
            <div class="history-sub">${sub}</div>
            <div class="history-actions">${extra}
              <button type="button" class="ghost-sm" data-hist-action="delete" title="刪除">刪除</button>
            </div>
          </div>
        </div>`;
    })
    .join('');
}

/** 釋放不再使用的 Blob 網址（目前畫面或其他紀錄仍在用時保留） */
function releaseUrlIfUnused(url) {
  if (!url || !url.startsWith('blob:') || url === state.sourceDataUrl) return;
  const used =
    state.sourceHistory.some(h => h.dataUrl === url) || state.resultHistory.some(h => h.sourceDataUrl === url);
  if (!used) URL.revokeObjectURL(url);
}

/** 這筆原始紀錄是否就是目前畫面上的圖片 */
function isCurrentSource(item) {
  return (
    state.hasImage && (item.id === state.activeHistoryId || (!!item.dataUrl && item.dataUrl === state.sourceDataUrl))
  );
}

/** 刪除一筆紀錄（先確認）；刪的是目前的圖片時，畫面一併清空 */
async function deleteHistoryItem(kind, id) {
  const list = kind === 'source' ? state.sourceHistory : state.resultHistory;
  const item = list.find(h => h.id === id);
  if (!item) return;
  const current = kind === 'source' && isCurrentSource(item);
  const ok = await confirmAction({
    title: kind === 'source' ? '刪除原始圖片？' : '刪除結果紀錄？',
    message: current
      ? `「${item.name}」是目前正在編輯的圖片，刪除後畫面會一併清空，需要重新選擇圖片。此動作無法復原。`
      : `確定要從歷史紀錄刪除「${item.name}」嗎？此動作無法復原。`,
    okText: '刪除'
  });
  if (!ok) return;
  if (kind === 'source') state.sourceHistory = state.sourceHistory.filter(h => h.id !== id);
  else state.resultHistory = state.resultHistory.filter(h => h.id !== id);
  if (state.activeHistoryId === id) state.activeHistoryId = null;
  if (current) clearCurrentImage();
  releaseUrlIfUnused(kind === 'source' ? item.dataUrl : item.sourceDataUrl);
  renderHistoryList();
  showToast(current ? '已刪除，目前畫面已清空' : '已刪除歷史紀錄', 'ok', 2400);
}

/** 清空目前分類的紀錄（先確認） */
async function clearActiveHistory() {
  const isSource = state.historyViewType === 'source';
  const list = isSource ? state.sourceHistory : state.resultHistory;
  if (!list.length) return;
  const current = isSource && list.some(isCurrentSource);
  const ok = await confirmAction({
    title: isSource ? '清空所有原始圖片？' : '清空所有結果紀錄？',
    message: `將刪除 ${list.length} 筆紀錄${current ? '，其中包含目前正在編輯的圖片，畫面會一併清空' : ''}。此動作無法復原。`,
    okText: '全部清空'
  });
  if (!ok) return;
  if (isSource) state.sourceHistory = [];
  else state.resultHistory = [];
  state.activeHistoryId = null;
  if (current) clearCurrentImage();
  list.forEach(h => releaseUrlIfUnused(isSource ? h.dataUrl : h.sourceDataUrl));
  renderHistoryList();
}

/** 通用確認視窗，回傳 Promise<boolean> */
function confirmAction({ title, message, okText = '確定' }) {
  const dlg = document.getElementById('confirmDialog');
  document.getElementById('confirmTitle').textContent = title;
  document.getElementById('confirmMsg').textContent = message;
  const okBtn = document.getElementById('confirmOkBtn');
  const cancelBtn = document.getElementById('confirmCancelBtn');
  okBtn.textContent = okText;
  return new Promise(resolve => {
    const done = v => {
      okBtn.onclick = cancelBtn.onclick = null;
      dlg.onclose = null;
      if (dlg.open) dlg.close();
      resolve(v);
    };
    okBtn.onclick = () => done(true);
    cancelBtn.onclick = () => done(false);
    dlg.onclose = () => done(false);
    dlg.showModal();
    cancelBtn.focus();
  });
}

// ================================================================
// 8. 範例圖庫（samples/ 資料夾）
// ================================================================

/**
 * 範例圖片的來源：
 *   1. samples/samples.json：顯示名稱與標籤（name、tag）
 *   2. 實際存在的檔案：GitHub Pages 上讀 GitHub API 的資料夾清單；本機伺服器讀資料夾列表
 * 有實際清單時以它為準（新增的圖片自動出現、刪除的自動消失），否則只用 samples.json。
 */
const SAMPLE_EXT = /\.(png|jpe?g|webp|gif|bmp)$/i;

/** 以程式繪製的測試圖，只在沒有任何範例圖片可用時顯示 */
const BUILTIN_SAMPLE = { id: 'builtin', name: '內建測試圖', tag: '內建', builtin: true };
let sampleItems = [BUILTIN_SAMPLE];

/** 讀取 samples.json（名稱與標籤） */
async function fetchSampleManifest() {
  try {
    const res = await fetch('samples/samples.json', { cache: 'no-cache' });
    if (!res.ok) return [];
    const list = await res.json();
    return list.map(e => (typeof e === 'string' ? { file: e } : e)).filter(e => e && e.file);
  } catch (_) {
    return [];
  }
}

/** 讀取本機伺服器的資料夾列表（python -m http.server、Live Server 等會提供） */
async function fetchSampleDirListing() {
  try {
    const res = await fetch('samples/', { cache: 'no-cache' });
    if (!res.ok) return [];
    const html = await res.text();
    const files = new Set();
    for (const m of html.matchAll(/href="([^"?#]+)"/gi)) {
      const f = decodeURIComponent(m[1].split('/').filter(Boolean).pop() || '');
      if (SAMPLE_EXT.test(f)) files.add(f);
    }
    return [...files].map(file => ({ file }));
  } catch (_) {
    return [];
  }
}

/**
 * 網址是 帳號.github.io/repository名稱/ 時，推算出 repository；
 * 帳號.github.io 這個 repository（個人網站）網址沒有專案路徑。
 */
function githubRepoFromLocation() {
  const host = location.hostname;
  if (!host.endsWith('.github.io')) return null;
  const owner = host.slice(0, -'.github.io'.length);
  const first = location.pathname.split('/').filter(Boolean)[0];
  const repo = first && !first.includes('.') ? first : host;
  return { owner, repo };
}

/**
 * 在 GitHub Pages 上用 GitHub API 讀取 samples/ 的檔案清單。
 * 因此 push 新圖片後不需要更新 samples.json。失敗（例如超過每小時 60 次的限制）時回傳 null。
 */
async function fetchGithubSampleListing() {
  const gh = githubRepoFromLocation();
  if (!gh) return null;
  try {
    const res = await fetch(`https://api.github.com/repos/${gh.owner}/${gh.repo}/contents/samples`, {
      headers: { Accept: 'application/vnd.github+json' }
    });
    if (!res.ok) return null;
    const list = await res.json();
    if (!Array.isArray(list)) return null;
    return list.filter(e => e.type === 'file' && SAMPLE_EXT.test(e.name)).map(e => ({ file: e.name }));
  } catch (_) {
    return null;
  }
}

/** 合併各來源並重畫範例圖庫 */
async function loadSampleGallery() {
  const [manifest, ghListing, dirListing] = await Promise.all([
    fetchSampleManifest(),
    fetchGithubSampleListing(),
    fetchSampleDirListing()
  ]);
  const listing = ghListing || (dirListing.length ? dirListing : null);
  const meta = new Map(manifest.map(e => [e.file, e]));
  let files;
  if (listing) {
    const exists = new Set(listing.map(e => e.file));
    const extra = listing
      .map(e => e.file)
      .filter(f => !meta.has(f))
      .sort();
    files = [...manifest.map(e => e.file).filter(f => exists.has(f)), ...extra];
  } else {
    files = manifest.map(e => e.file);
  }
  const items = [...new Set(files)]
    .filter(f => SAMPLE_EXT.test(f))
    .map(file => {
      const e = meta.get(file) || {};
      return {
        id: 'smp_' + file,
        file,
        url: 'samples/' + encodeURIComponent(file),
        name: e.name || file.replace(SAMPLE_EXT, ''),
        tag: e.tag || ''
      };
    });
  sampleItems = items.length ? items : [BUILTIN_SAMPLE];
  renderSampleGallery();
  if (!items.length) {
    document.getElementById('sampleHint').textContent =
      location.protocol === 'file:'
        ? '以 file:// 開啟無法讀取 samples/ 資料夾，請改用本機伺服器開啟'
        : '把圖片放進 samples/ 資料夾即可出現在這裡';
  }
}

/** 畫出範例縮圖；圖片載入失敗（例如剛 push、網站尚未更新）時隱藏該縮圖 */
function renderSampleGallery() {
  const grid = document.getElementById('sampleGrid');
  grid.innerHTML = sampleItems
    .map(
      it => `
        <button
          type="button"
          class="sample-thumb ${state.activeSampleId === it.id ? 'active' : ''}"
          data-sample-id="${escapeHtml(it.id)}"
          title="${escapeHtml(it.name)}${it.tag ? '（' + escapeHtml(it.tag) + '）' : ''}"
        >
          ${
            it.builtin
              ? '<span class="sample-builtin">TEST</span>'
              : `<img src="${it.url}" alt="${escapeHtml(it.name)}" loading="lazy" onerror="onSampleThumbError(this)" />`
          }
          ${it.tag ? `<span class="sample-tag">${escapeHtml(it.tag)}</span>` : ''}
        </button>`
    )
    .join('');
  updateSampleCount();
}

/** 縮圖載入失敗：隱藏該縮圖並更新數量 */
function onSampleThumbError(img) {
  img.closest('.sample-thumb').hidden = true;
  updateSampleCount();
}

/** 範例數量只計算顯示中的縮圖 */
function updateSampleCount() {
  document.getElementById('sampleCount').textContent = document.querySelectorAll(
    '#sampleGrid .sample-thumb:not([hidden])'
  ).length;
}

// ================================================================
// 9. 浮水印面板
// ================================================================

/** 各排版方式的說明 */
const WM_DESC = {
  single: '在一個位置放文字或 Logo。預覽區可直接拖曳移動、拖上方圓點旋轉、拖四角縮放，靠近邊緣與中心會自動吸附。',
  stamp: '文字外圍加上框線，像蓋上的印章；一樣可在預覽區拖曳、旋轉、縮放，稍微斜放更像真的蓋上去。',
  banner: '圖片底部加一條半透明色帶，文字置中，背景再亂也看得清楚。',
  tiled: '浮水印交錯鋪滿整張圖。預覽區的控制框套在其中一個上，旋轉或縮放它，全部同步改變。',
  grid: '整齊又密集地鋪滿，像圖庫網站的試用預覽圖；可在預覽區旋轉、縮放，建議把不透明度調低。',
  big: '一行超大文字沿對角線橫跨整張圖，字級自動配合圖片大小。',
  dct: '把文字或小圖藏進 8×8 區塊的頻率係數裡，肉眼看不見，但可以即時解碼。'
};

/** 依類型（顯式／隱式）、內容與排版方式，顯示或隱藏對應的控制項 */
function syncWatermarkVisibility() {
  const wm = state.watermark;
  const visible = wm.mode === 'visible';
  const style = visible ? wm.layout : 'dct';
  const show = (id, on, disp = '') => {
    document.getElementById(id).style.display = on ? disp : 'none';
  };
  show('wmTextSection', wm.type === 'text' || wm.type === 'both', 'flex');
  show('wmImageSection', wm.type === 'image' || wm.type === 'both', 'flex');
  const positioned = ['single', 'stamp'].includes(wm.layout);
  show('wmSinglePosControls', positioned, 'grid');
  show('wmPrecisionAccordion', positioned, 'block');
  show('wmTileSpacingRow', ['tiled', 'grid'].includes(wm.layout), 'flex');
  show('wmRotateRow', !['banner', 'big'].includes(wm.layout), 'flex');
  show('wmFontSizeRow', wm.layout !== 'big', 'flex');
  const dctImg = wm.dctPayloadType === 'image';
  show('dctTextGroup', !dctImg, 'flex');
  show('dctImageGroup', dctImg, 'flex');
  show('wmVisiblePanel', visible, 'flex');
  show('wmDctPanel', !visible, 'flex');
  show('wmLayoutRow', visible, 'flex');
  document.querySelectorAll('[data-wm-kind]').forEach(b => {
    const on = b.dataset.wmKind === wm.mode;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });
  document
    .querySelectorAll('#wmColorSwatches .color-dot')
    .forEach(d => d.classList.toggle('active', d.dataset.color.toLowerCase() === wm.color.toLowerCase()));
  setModeTitle('watermark', visible ? `顯式浮水印・${WM_STYLE_NAMES[style]}` : '隱式浮水印（DCT 頻域）');
  document.getElementById('wmDesc').innerHTML =
    `<strong>${escapeHtml(WM_STYLE_NAMES[style])}</strong>　${escapeHtml(WM_DESC[style])}`;
}

/** 第一步：選擇顯式或隱式 */
function selectWatermarkKind(kind) {
  if (kind === state.watermark.mode) return;
  switchWatermarkMode(kind === 'dct' ? 'dct' : 'visible');
}

// ================================================================
// 10. 套用順序（拖曳排序）
// ================================================================

/** 依效果清單目前的排列寫回 state.order */
function commitOrderFromDom() {
  const keys = [...document.querySelectorAll('#appliedList [data-chip-key]')].map(el => el.dataset.chipKey);
  if (keys.join() === state.order.join()) return;
  state.order = keys;
  renderAppliedList();
  requestRender();
  showToast(`套用順序：${keys.map(k => STAGE_DEFS[k].title).join(' → ')}`, 'info', 2000);
}

/** 效果清單的拖曳排序（滑鼠／觸控）與鍵盤排序（方向鍵） */
function initChipReorder() {
  const list = document.getElementById('appliedList');
  let dragging = null;
  list.addEventListener('pointerdown', e => {
    const grip = e.target.closest('.chip-grip');
    if (!grip || e.button > 0) return;
    e.preventDefault();
    dragging = grip.closest('.applied-chip');
    dragging.classList.add('dragging');
    list.setPointerCapture(e.pointerId);
  });
  list.addEventListener('pointermove', e => {
    if (!dragging) return;
    const chips = [...list.querySelectorAll('.applied-chip')].filter(c => c !== dragging);

    const next = chips.find(c => {
      const r = c.getBoundingClientRect();
      return e.clientY < r.top || (e.clientY <= r.bottom && e.clientX < r.left + r.width / 2);
    });
    if (next) {
      if (dragging.nextElementSibling !== next) list.insertBefore(dragging, next);
    } else if (list.lastElementChild !== dragging) list.appendChild(dragging);
  });
  const end = () => {
    if (!dragging) return;
    dragging.classList.remove('dragging');
    dragging = null;
    commitOrderFromDom();
  };
  list.addEventListener('pointerup', end);
  list.addEventListener('pointercancel', end);
  list.addEventListener('keydown', e => {
    const grip = e.target.closest('.chip-grip');
    if (!grip || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    e.preventDefault();
    const key = grip.closest('.applied-chip').dataset.chipKey;
    const i = state.order.indexOf(key),
      j = i + (e.key === 'ArrowLeft' ? -1 : 1);
    if (j < 0 || j >= state.order.length) return;
    const arr = [...state.order];
    [arr[i], arr[j]] = [arr[j], arr[i]];
    state.order = arr;
    renderAppliedList();
    requestRender();
    const g = list.querySelector(`[data-chip-key="${key}"] .chip-grip`);
    if (g) g.focus();
  });
}

// ================================================================
// 11. 臉部偵測與電腦視覺面板
// ================================================================

/** 依偵測器顯示對應的參數與模型狀態，並更新模式標題 */
function syncFaceDetectorUI() {
  const dnn = state.face.detector === 'dnn';
  syncPickGrids();
  setModeTitle('face', `${FACE_DETECTOR_NAMES[state.face.detector]}・${FACE_MODE_NAMES[state.face.mode]}`);
  document.querySelectorAll('[data-face-detector]').forEach(el => {
    el.style.display = el.dataset.faceDetector === (dnn ? 'dnn' : 'haar') ? '' : 'none';
  });
  if (dnn) ensureDnnDetector();
}

/** 依分析模式顯示對應的參數區塊與說明 */
function syncVisionUI() {
  const mode = state.vision.mode;
  document.querySelectorAll('[data-vmode]').forEach(el => {
    el.style.display = el.dataset.vmode.split(' ').includes(mode) ? '' : 'none';
  });
  const meta = VISION_MODES[mode];
  syncPickGrids();
  setModeTitle('vision', (HELP[`vision:${mode}`] || {}).title || meta.short);
  const desc = document.getElementById('visionDesc');
  desc.innerHTML = `<strong>${escapeHtml(meta.short)}</strong>　${escapeHtml(meta.desc)}`;
  const bin = state.vision.binMode === 'manual';
  document.getElementById('visBinThreshRow').style.display = bin ? '' : 'none';
  document.getElementById('visTplStatus').textContent = state.vision.tplDataUrl
    ? '已設定範本，可重新框選替換'
    : '在畫面上拖曳框出要尋找的圖案';
  document.getElementById('visGcStatus').textContent = state.vision.gcRect
    ? '已框選主體，可重新框選'
    : '在畫面上拖曳框住要保留的主體';
  updateTemplatePreview();
  if (mode === 'docscan') updateDocPreview();
}

/** 顯示範本比對目前使用的範本 */
function updateTemplatePreview() {
  const c = document.getElementById('visTplPreview');
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, c.width, c.height);
  const img = getCachedImage(state.vision.tplDataUrl);
  if (!img) return;
  const k = Math.min(c.width / img.width, c.height / img.height);
  ctx.drawImage(img, (c.width - img.width * k) / 2, (c.height - img.height * k) / 2, img.width * k, img.height * k);
}

/** 顯示電腦視覺的分析結果（數量與清單） */
function renderVisionResult(info) {
  const el = document.getElementById('visionResult');
  if (!el) return;
  if (!info) {
    el.textContent = '—';
    return;
  }
  if (info.skipped || info.needsInput) {
    el.textContent = info.summary;
    return;
  }
  let t = info.count != null && info.unit ? `找到 ${info.count} ${info.unit}` : info.summary;
  if (info.usedThresh != null) t += `｜二值化門檻 ${info.usedThresh}`;
  if (info.totalArea != null) t += `｜總面積 ${info.totalArea.toLocaleString()} px²`;
  if (info.coverage != null) t += `｜前景佔 ${(info.coverage * 100).toFixed(1)}%`;
  el.textContent = t;
}

/**
 * 畫面上框選完成：範本比對會從原圖裁出範本；GrabCut 記錄框選範圍。
 * r 為 0～1 的比例座標。
 */
async function onVisionRectDrawn(r) {
  if (r.w < 0.01 || r.h < 0.01) {
    showToast('框選範圍太小，請拖曳出較大的區域', 'warn');
    return;
  }
  if (state.vision.mode === 'template') {
    const o = Engine.original;
    const c = document.createElement('canvas');
    c.width = Math.max(4, Math.round(r.w * o.width));
    c.height = Math.max(4, Math.round(r.h * o.height));
    c.getContext('2d').drawImage(o, r.x * o.width, r.y * o.height, c.width, c.height, 0, 0, c.width, c.height);
    const url = c.toDataURL('image/png');
    await preloadLogo(url);
    state.vision.tplRect = r;
    state.vision.tplDataUrl = url;
  } else if (state.vision.mode === 'grabcut') {
    state.vision.gcRect = r;
  }
  syncVisionUI();
  markTouched('vision');
}

/** 清除範本或框選範圍 */
function clearVisionSelection() {
  if (state.vision.mode === 'template') {
    state.vision.tplRect = null;
    state.vision.tplDataUrl = null;
  }
  if (state.vision.mode === 'grabcut') state.vision.gcRect = null;
  syncVisionUI();
  markTouched('vision');
}

/** 自動偵測文件四角；找不到時使用預設四角 */
function autoDetectDocument(silent) {
  if (!state.cvReady) {
    showToast('OpenCV.js 尚未載入完成', 'warn');
    return;
  }
  const corners = detectDocumentCorners(Engine.source);
  if (corners) {
    state.vision.docCorners = corners;
    if (!silent) showToast('已自動找到文件四角，可拖曳角點微調', 'ok');
  } else {
    state.vision.docCorners = defaultDocCorners();
    if (!silent) showToast('找不到明顯的文件邊緣，請直接拖曳四個角點對齊文件', 'warn');
  }
  markTouched('vision');
  updateDocPreview();
}

/** 文件掃描角點預覽的延遲計時器 */
let _docPreviewTimer = 0;

/** 依目前四角產生校正預覽（延遲執行，拖動角點時不卡頓） */
function updateDocPreview() {
  clearTimeout(_docPreviewTimer);
  _docPreviewTimer = setTimeout(() => {
    const c = document.getElementById('docPreview');
    if (!c || !state.cvReady || state.vision.mode !== 'docscan') return;
    const warped = warpDocument(Engine.source, state.vision.docCorners || defaultDocCorners(), state.vision.docEnhance);
    const ctx = c.getContext('2d');
    const k = Math.min(c.width / warped.width, c.height / warped.height);
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.drawImage(
      warped,
      (c.width - warped.width * k) / 2,
      (c.height - warped.height * k) / 2,
      warped.width * k,
      warped.height * k
    );
    document.getElementById('docSizeInfo').textContent =
      `${Math.round(warped.width / Engine.scale)} × ${Math.round(warped.height / Engine.scale)} px`;
  }, 60);
}

/** 以原圖做透視校正：下載，或設為新的原圖 */
async function applyDocScan(asDownload) {
  if (!state.cvReady) return;
  showBusy('透視校正中…');
  await nextFrame();
  try {
    const warped = warpDocument(
      Engine.original,
      state.vision.docCorners || defaultDocCorners(),
      state.vision.docEnhance
    );
    const base = state.fileName.replace(/\.[^/.]+$/, '');
    if (asDownload) {
      previewDownload(await canvasToBlob(warped), `${base}_scan.${FORMAT_INFO[state.exportFormat].ext}`);
    } else {
      const url = warped.toDataURL('image/png');
      commitNewSource({
        drawable: warped,
        width: warped.width,
        height: warped.height,
        name: `${base}_scan.png`,
        dataUrl: url,
        addToHistory: true
      });
      state.vision.docCorners = fullImageCorners();
      updateDocPreview();
      requestRender();
      showToast('已校正並設為新原圖，可接著套用濾鏡或二值化', 'ok');
    }
  } catch (err) {
    showToast(`校正失敗：${describeCvError(err)}`, 'error');
  } finally {
    hideBusy();
  }
}

/** 下載目前框選的範本圖片 */
function downloadTemplate() {
  const img = getCachedImage(state.vision.tplDataUrl);
  if (!img) {
    showToast('尚未框選範本', 'warn');
    return;
  }
  const c = document.createElement('canvas');
  c.width = img.width;
  c.height = img.height;
  c.getContext('2d').drawImage(img, 0, 0);
  c.toBlob(b => previewDownload(b, 'template.png'), 'image/png');
}
