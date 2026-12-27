/**
 * ================================================================
 * 影像處理小程式 ─ js/main.js
 * ----------------------------------------------------------------
 * 負責：程式進入點：載入 OpenCV.js 與臉部模型、影像來源（上傳、拖放、範例、歷史、攝影機）、
 *       有圖／無圖狀態、所有事件綁定，以及啟動流程。
 * 依賴：所有其他 js 檔（最後一個載入）
 * ================================================================
 */

// ================================================================
// 1. OpenCV.js 載入
// ================================================================

/**
 * 本地 lib/opencv.js 載入失敗時改用官方 CDN；CDN 也失敗時顯示提示。
 * 基本濾鏡（灰階、二值化、卷積核濾鏡）不需要 OpenCV.js 也能使用。
 */
const OPENCV_CDN = 'https://docs.opencv.org/4.10.0/opencv.js';

/** 本地 opencv.js 載入失敗時改用官方 CDN；CDN 也失敗時提示並保留不需要 OpenCV 的功能 */
function onOpenCvLoadFailed(fromCdn) {
  if (!fromCdn) {
    const sc = document.createElement('script');
    sc.async = true;
    sc.src = OPENCV_CDN;
    sc.onload = onOpenCvScriptLoaded;
    sc.onerror = () => onOpenCvLoadFailed(true);
    document.body.appendChild(sc);
    return;
  }
  const b = document.getElementById('cvStatus');
  b.textContent = 'OpenCV.js 載入失敗';
  b.className = 'badge warn';
  showToast(
    'OpenCV.js 載入失敗：模糊、銳化、灰階、二值化等基本濾鏡仍可使用，其餘功能需要重新整理或檢查網路',
    'error',
    10000
  );
}

// 20 秒還沒載入完成時提示檢查網路
setTimeout(() => {
  const b = document.getElementById('cvStatus');
  if (!state.cvReady && b.textContent.includes('載入中')) b.textContent = 'OpenCV.js 載入較久，請檢查網路…';
}, 20000);

/** 標示 OpenCV.js 可以使用，並載入 Haar 模型、重新運算 */
function markOpenCvReady() {
  if (state.cvReady) return;
  state.cvReady = true;
  const b = document.getElementById('cvStatus');
  b.textContent = 'OpenCV.js 就緒';
  b.className = 'badge ready';
  loadHaarCascade();
  if (state.face.detector === 'dnn') ensureDnnDetector();
  requestRender();
}

// 舊版 opencv.js 會在初始化完成時呼叫 Module.onRuntimeInitialized
window.Module = { onRuntimeInitialized: markOpenCvReady };

/**
 * <script onload> 呼叫：新版 opencv.js 的 cv 可能是 Promise，
 * 兩種情況都要能完成初始化。
 */
function onOpenCvScriptLoaded() {
  const c = window.cv;
  if (!c) return;
  if (c instanceof Promise) {
    c.then(mod => {
      window.cv = mod;
      markOpenCvReady();
    });
  } else if (c.Mat) {
    markOpenCvReady();
  } else {
    c.onRuntimeInitialized = markOpenCvReady;
  }
}

// ================================================================
// 2. 臉部偵測模型
// ================================================================

/** 讀取模型檔（assets/models/） */
async function fetchModelBytes(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

/** 載入 Haar 模型：寫入 OpenCV 的虛擬檔案系統後建立 CascadeClassifier */
async function loadHaarCascade() {
  const statusBox = document.getElementById('cascadeStatusBox');
  const url = 'assets/models/haarcascade_frontalface_default.xml';
  const file = 'haarcascade_frontalface_default.xml';
  try {
    const data = await fetchModelBytes(url);
    try {
      cv.FS_unlink('/' + file);
    } catch (_) {}
    cv.FS_createDataFile('/', file, data, true, false, false);
    state.classifier = new cv.CascadeClassifier();
    if (!state.classifier.load(file)) throw new Error('Cascade load failed');
    state.cascadeReady = true;
    statusBox.innerHTML = '<strong>Haar 模型</strong> 已就緒';
    requestRender();
  } catch (err) {
    statusBox.innerHTML = '<strong>Haar 模型</strong> 載入失敗';
    showToast(
      `臉部偵測模型載入失敗（${err.message}）。若是直接雙擊開啟 index.html，請改用網址或本機伺服器開啟。`,
      'error',
      9000
    );
  }
}

/** 載入中的 YuNet Promise，避免重複下載模型 */
let _dnnLoading = null;

/** YuNet 模型在第一次選用時才載入（約 230KB） */
function ensureDnnDetector() {
  if (state.dnnDetector || _dnnLoading || !state.cvReady) return _dnnLoading;
  const box = document.getElementById('dnnStatusBox');
  box.textContent = 'YuNet 模型載入中…';
  _dnnLoading = (async () => {
    try {
      const file = 'face_detection_yunet_2023mar.onnx';
      const data = await fetchModelBytes(`assets/models/${file}`);
      try {
        cv.FS_unlink('/' + file);
      } catch (_) {}
      cv.FS_createDataFile('/', file, data, true, false, false);
      state.dnnDetector = new cv.FaceDetectorYN(file, '', new cv.Size(320, 320), state.face.dnnScore, 0.3, 5000);
      state.dnnError = null;
      box.innerHTML = '<strong>YuNet 模型</strong> 已就緒（深度學習 CNN，可偵測側臉與遠處小臉）';
      requestRender();
    } catch (err) {
      state.dnnError = 'DNN 模型無法載入';
      box.textContent = 'YuNet 模型載入失敗';
      showToast(`DNN 臉部模型載入失敗：${describeCvError(err)}。可改用 Haar 偵測器。`, 'error', 9000);
      requestRender();
    } finally {
      _dnnLoading = null;
    }
  })();
  return _dnnLoading;
}

// ================================================================
// 3. 影像來源
// ================================================================

/**
 * 設定新的原圖：重建預覽來源、浮水印位置依尺寸等比例換算、清除框選與角點、
 * 重設縮放、存入歷史紀錄。超過 4000 萬像素時提醒。
 */
function commitNewSource({ drawable, width, height, name, dataUrl, addToHistory, keepWatermarkPos }) {
  const prevW = state.hasImage ? Engine.original.width : 0,
    prevH = state.hasImage ? Engine.original.height : 0;
  setImagePresent(true);
  setOriginalFrom(drawable, width, height);
  state.fileName = name;
  state.sourceDataUrl = dataUrl || null;
  if (!keepWatermarkPos) {
    if (state.touched.watermark && prevW && prevH) {
      state.watermark.x = Math.round((state.watermark.x / prevW) * width);
      state.watermark.y = Math.round((state.watermark.y / prevH) * height);
      resetDctDecodeState();
      syncWatermarkCoordInputs();
    } else {
      centerWatermarkDefault();
    }

    state.vision.gcRect = null;
    state.vision.docCorners = null;
  }
  state.zoom = 'fit';
  if (addToHistory) {
    if (!state.sourceDataUrl) state.sourceDataUrl = Engine.original.toDataURL('image/png');
    addSourceHistory(name, width, height, state.sourceDataUrl);
  }
  updateMetadata();
  syncVisionUI();
  requestRender();
  // 文件掃描：換圖後自動找四角；校正後的新圖已指定四角，不再偵測
  if (state.vision.mode === 'docscan' && state.cvReady)
    setTimeout(() => {
      if (!state.vision.docCorners) autoDetectDocument(true);
    }, 0);
  const mp = (width * height) / 1e6;
  if (mp > 40)
    showToast(`這張圖有 ${mp.toFixed(0)} 百萬像素，預覽會自動縮小運算；下載全解析度時可能需要數秒`, 'warn', 6000);
}

/** 有圖／無圖：沒有圖片時顯示提示，並停用右側功能區與下載按鈕（防呆） */
function setImagePresent(on) {
  state.hasImage = on;
  document.body.classList.toggle('no-image', !on);
  document.getElementById('emptyStage').hidden = on;
  const scroll = document.getElementById('tabScroll');
  scroll.inert = !on;
  document
    .querySelectorAll(
      '#appliedList input, .view-modes button, .zoom-controls button, #singleCanvasDlBtn, .corner-dl-btn'
    )
    .forEach(el => {
      el.disabled = !on;
    });
}

/** 目前的圖片被刪除：清空畫面、直方圖與結果，保留各功能的參數設定 */
function clearCurrentImage() {
  if (state.webcamActive) stopWebcam();
  setImagePresent(false);
  [Engine.original, Engine.source, Engine.result, Engine.preview, outputCanvas].forEach(c => {
    c.width = 0;
    c.height = 0;
  });
  Engine.cache.clear();
  Engine.lastRun = [];
  Engine.lastResultRun = [];
  Engine.lastFinalSig = '';
  Engine.lastResultSig = '';
  Engine.sourceVersion++;
  state.sourceDataUrl = null;
  state.fileName = '';
  state.activeSampleId = null;
  state.pickMode = null;
  state.vision.gcRect = null;
  state.vision.docCorners = null;
  renderSampleGallery();
  renderFaceResultList(null);
  clearHistogramAndChannels();
  ['metaName', 'metaSize'].forEach(id => {
    document.getElementById(id).textContent = '-';
  });
  document.getElementById('metaTime').textContent = '0 ms';
  document.getElementById('metaSummary').textContent = '沒有圖片';
  document.getElementById('pythonCodeBlock').textContent = '# 尚未載入圖片';
  document.getElementById('exportSizeEst').textContent = '—';
  updateQualityMetrics(true);
  document.getElementById('stageHintText').textContent = '目前沒有圖片：請從側邊欄選擇範例、上傳或貼上圖片';
  renderAppliedList();
}

/** 把畫布轉成 Blob 網址（比 dataURL 省記憶體） */
function canvasToObjectUrl(canvas) {
  return new Promise(resolve =>
    canvas.toBlob(b => resolve(b ? URL.createObjectURL(b) : canvas.toDataURL('image/png')), 'image/png')
  );
}

/** 用 <img> 載入網址，完成後回傳 */
function loadImageFromUrl(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = url;
  });
}

/** 內建測試圖：用程式畫出漸層背景、幾何圖形與一張卡通人臉（可直接測試各功能） */
function drawSamplePattern(ctx, w, h) {
  const bg = ctx.createLinearGradient(0, 0, w, h);
  bg.addColorStop(0, '#1e3a8a');
  bg.addColorStop(0.5, '#0f766e');
  bg.addColorStop(1, '#312e81');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = 'rgba(255,255,255,0.08)';
  ctx.beginPath();
  ctx.arc(160, 140, 120, 0, Math.PI * 2);
  ctx.fill();

  [
    '#ef4444',
    '#f97316',
    '#eab308',
    '#22c55e',
    '#06b6d4',
    '#3b82f6',
    '#a855f7',
    '#ffffff',
    '#94a3b8',
    '#0f172a'
  ].forEach((col, i) => {
    ctx.fillStyle = col;
    ctx.fillRect(45 + i * 32, 45, 26, 26);
    ctx.strokeStyle = 'rgba(255,255,255,0.4)';
    ctx.strokeRect(45 + i * 32, 45, 26, 26);
  });

  const cx = 400,
    cy = 265;
  ctx.fillStyle = '#334155';
  ctx.beginPath();
  ctx.ellipse(cx, cy + 175, 130, 85, 0, Math.PI, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#eab696';
  ctx.fillRect(cx - 24, cy + 68, 48, 45);
  ctx.fillStyle = '#1e293b';
  ctx.beginPath();
  ctx.ellipse(cx, cy - 8, 86, 102, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#f5cba7';
  ctx.beginPath();
  ctx.ellipse(cx, cy, 68, 84, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#1e293b';
  ctx.beginPath();
  ctx.arc(cx, cy - 22, 70, Math.PI * 1.05, Math.PI * 1.95);
  ctx.fill();

  ctx.strokeStyle = '#1e293b';
  ctx.lineWidth = 3.5;
  ctx.beginPath();
  ctx.moveTo(cx - 38, cy - 20);
  ctx.lineTo(cx - 14, cy - 22);
  ctx.moveTo(cx + 14, cy - 22);
  ctx.lineTo(cx + 38, cy - 20);
  ctx.stroke();
  ctx.fillStyle = '#0f172a';
  ctx.beginPath();
  ctx.arc(cx - 26, cy - 6, 6, 0, Math.PI * 2);
  ctx.arc(cx + 26, cy - 6, 6, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(cx - 24, cy - 8, 2, 0, Math.PI * 2);
  ctx.arc(cx + 28, cy - 8, 2, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#c58c6d';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(cx, cy - 4);
  ctx.lineTo(cx - 4, cy + 16);
  ctx.lineTo(cx + 4, cy + 16);
  ctx.stroke();
  ctx.strokeStyle = '#b91c1c';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(cx, cy + 28, 18, 0.15 * Math.PI, 0.85 * Math.PI);
  ctx.stroke();

  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  ctx.font = '600 18px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('IMAGE PROCESSING LAB · TEST PATTERN (800×540)', cx, h - 24);
}

/** 以程式繪製內建測試圖；只在範例圖片無法讀取時使用（例如以 file:// 開啟） */
function loadBuiltinSample() {
  if (state.webcamActive) stopWebcam();
  const w = 800,
    h = 540;
  const tmp = document.createElement('canvas');
  tmp.width = w;
  tmp.height = h;
  drawSamplePattern(tmp.getContext('2d'), w, h);
  commitNewSource({
    drawable: tmp,
    width: w,
    height: h,
    name: 'sample_studio_card.png',
    dataUrl: null,
    addToHistory: false
  });
  canvasToObjectUrl(tmp).then(url => {
    state.sourceDataUrl = url;
    if (document.getElementById('optAutoHistory').checked) addSourceHistory('sample_studio_card.png', w, h, url);
  });
}

/** 可當作範例圖片的副檔名 */
const IMAGE_EXT = /\.(png|jpe?g|webp|gif|bmp|avif|svg)$/i;

/**
 * 讀取使用者的圖片檔：檢查類型與內容，
 * HEIC、非圖片、空檔案、損毀的圖片都會顯示對應的提示。
 */
async function handleImageFile(file) {
  if (!file) return;
  if (!(file.type && file.type.startsWith('image/')) && !IMAGE_EXT.test(file.name)) {
    showToast(`「${file.name}」不是圖片檔，請選擇 PNG、JPG、WebP、GIF 或 BMP`, 'error');
    return;
  }
  if (file.size === 0) {
    showToast(`「${file.name}」是空檔案`, 'error');
    return;
  }
  if (state.webcamActive) stopWebcam();
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImageFromUrl(url);
    if (!img.naturalWidth || !img.naturalHeight) throw new Error('empty');
    state.activeSampleId = null;
    renderSampleGallery();
    commitNewSource({
      drawable: img,
      width: img.naturalWidth,
      height: img.naturalHeight,
      name: file.name,
      dataUrl: url,
      addToHistory: document.getElementById('optAutoHistory').checked
    });
  } catch (_) {
    URL.revokeObjectURL(url);
    const heic = /\.(heic|heif)$/i.test(file.name);
    showToast(
      heic
        ? `「${file.name}」是 HEIC 格式，多數瀏覽器無法讀取，請先轉成 JPG 再上傳`
        : `無法讀取「${file.name}」：檔案可能已損毀或格式不受支援`,
      'error'
    );
  }
}

/** 從「原始圖片」歷史切換圖片 */
async function selectSourceHistory(item) {
  if (state.webcamActive) stopWebcam();
  let img;
  try {
    img = await loadImageFromUrl(item.dataUrl);
  } catch (_) {
    showToast('這筆歷史紀錄的圖片已無法讀取', 'error');
    return;
  }
  state.activeHistoryId = item.id;
  commitNewSource({
    drawable: img,
    width: img.naturalWidth,
    height: img.naturalHeight,
    name: item.name,
    dataUrl: item.dataUrl
  });
  renderHistoryList();
}

/** 從「結果圖片」歷史還原當時的圖片與所有參數 */
async function restoreResultHistory(item) {
  if (state.webcamActive) stopWebcam();
  let img;
  try {
    img = await loadImageFromUrl(item.sourceDataUrl);
  } catch (_) {
    showToast('這筆歷史紀錄的原圖已無法讀取', 'error');
    return;
  }
  const snap = item.params;
  await Promise.all([preloadLogo(snap.watermark.logoDataUrl), preloadLogo(snap.vision && snap.vision.tplDataUrl)]);
  applyParamsSnapshotToState(snap);
  if (!state.watermark.dctStampBits) initDefaultDctStamp();
  state.activeHistoryId = item.id;
  commitNewSource({
    drawable: img,
    width: img.naturalWidth,
    height: img.naturalHeight,
    name: item.sourceName,
    dataUrl: item.sourceDataUrl,
    keepWatermarkPos: true
  });
  resetDctDecodeState();
  syncAllControlsFromState();
  renderHistoryList();
  document.getElementById('metaSummary').textContent = `已還原：${item.name}`;
}

/** 把結果圖片（全解析度）設為新的原圖 */
async function promoteResultHistory(item) {
  await restoreResultHistory(item);
  showBusy('以全解析度產生結果…');
  await nextFrame();
  const full = renderFullResolution();
  const snap = document.createElement('canvas');
  copyInto(snap, full);
  hideBusy();
  const name = `${item.sourceName.replace(/\.[^/.]+$/, '')}_result_${item.time.replace(':', '')}.png`;
  state.order.forEach(k => {
    state.touched[k] = false;
    state.enabled[k] = false;
  });
  renderAppliedList();
  const url = await canvasToObjectUrl(snap);
  commitNewSource({ drawable: snap, width: snap.width, height: snap.height, name, dataUrl: url, addToHistory: true });
}

/** 點選範例圖庫中的圖片 */
async function selectSample(id) {
  const it = sampleItems.find(s => s.id === id);
  if (!it) return;
  if (state.webcamActive) stopWebcam();
  state.activeSampleId = id;
  if (it.builtin) {
    loadBuiltinSample();
  } else {
    try {
      const img = await loadImageFromUrl(it.url);
      commitNewSource({
        drawable: img,
        width: img.naturalWidth,
        height: img.naturalHeight,
        name: it.file,
        dataUrl: it.url,
        addToHistory: document.getElementById('optAutoHistory').checked
      });
    } catch (err) {
      showToast(`無法載入範例圖「${it.file}」，請確認檔案存在於 samples/ 資料夾`, 'error');
    }
  }
  renderSampleGallery();
}

/** 歷史紀錄清單的點擊（事件委派）：切換、還原、設為原圖、刪除 */
function onHistoryListClick(e) {
  const row = e.target.closest('.history-item');
  if (!row) return;
  const kind = row.dataset.histKind,
    id = row.dataset.histId;
  const list = kind === 'source' ? state.sourceHistory : state.resultHistory;
  const item = list.find(h => h.id === id);
  if (!item) return;
  const action = e.target.closest('[data-hist-action]');
  if (action) {
    e.stopPropagation();
    if (action.dataset.histAction === 'delete') deleteHistoryItem(kind, id);
    else if (action.dataset.histAction === 'promote') promoteResultHistory(item);
    return;
  }
  kind === 'source' ? selectSourceHistory(item) : restoreResultHistory(item);
  if (isNarrow()) toggleSidebar(false);
}

// ================================================================
// 4. 即時攝影機
// ================================================================

/** 開啟或關閉即時攝影機 */
async function toggleWebcam() {
  state.webcamActive ? stopWebcam() : await startWebcam();
}

/**
 * 開啟攝影機並在每個畫格把影像設為原圖（套用目前勾選的效果）。
 * 錯誤依類型顯示：拒絕權限、找不到裝置、被其他程式使用中等。
 */
async function startWebcam() {
  const video = document.getElementById('webcamVideo');
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 960 }, height: { ideal: 540 }, facingMode: 'user' },
      audio: false
    });
    state.webcamStream = stream;
    state.webcamActive = true;
    video.srcObject = stream;
    await video.play();

    const btn = document.getElementById('camToggleBtn');
    btn.textContent = '關閉攝影機';
    btn.classList.add('danger');
    document.getElementById('camSnapBtn').style.display = 'inline-flex';
    document.getElementById('camMirrorBtn').style.display = 'inline-flex';
    document.getElementById('camLiveBadge').style.display = 'inline-flex';
    state.fileName = 'webcam_live_stream.png';
    state.sourceDataUrl = null;

    const loop = () => {
      if (!state.webcamActive) return;
      if (video.readyState >= 2 && video.videoWidth > 0) {
        if (!state.hasImage) setImagePresent(true);
        const sizeChanged = Engine.original.width !== video.videoWidth || Engine.original.height !== video.videoHeight;
        setOriginalFrom(video, video.videoWidth, video.videoHeight, state.webcamMirror);
        if (sizeChanged) {
          centerWatermarkDefault();
          updateMetadata();
        }
        Engine.pendingCompute = true;
        flushRender();
      }
      state.webcamRafId = requestAnimationFrame(loop);
    };
    state.webcamRafId = requestAnimationFrame(loop);
  } catch (err) {
    const name = err && err.name;
    const msg = !navigator.mediaDevices
      ? '此頁面不是 HTTPS 或瀏覽器不支援攝影機（GitHub Pages 網址可正常使用）'
      : name === 'NotAllowedError'
        ? '攝影機權限被拒絕，請點網址列左側的鎖頭圖示允許攝影機'
        : name === 'NotFoundError'
          ? '找不到攝影機裝置'
          : name === 'NotReadableError'
            ? '攝影機正被其他程式使用中'
            : `無法開啟攝影機：${err.message}`;
    showToast(msg, 'error', 8000);
  }
}

/** 關閉攝影機並釋放串流 */
function stopWebcam() {
  state.webcamActive = false;
  if (state.webcamRafId) cancelAnimationFrame(state.webcamRafId);
  if (state.webcamStream) {
    state.webcamStream.getTracks().forEach(t => t.stop());
    state.webcamStream = null;
  }
  const btn = document.getElementById('camToggleBtn');
  btn.textContent = '即時攝影機';
  btn.classList.remove('danger');
  document.getElementById('camSnapBtn').style.display = 'none';
  document.getElementById('camMirrorBtn').style.display = 'none';
  document.getElementById('camLiveBadge').style.display = 'none';
  requestRender();
}

/** 切換鏡像（水平翻轉） */
function toggleWebcamMirror() {
  state.webcamMirror = !state.webcamMirror;
  const btn = document.getElementById('camMirrorBtn');
  btn.classList.toggle('on', state.webcamMirror);
  btn.textContent = state.webcamMirror ? '鏡像：開' : '鏡像：關';
  btn.setAttribute('aria-pressed', String(state.webcamMirror));
}

/** 定格擷取：把目前畫面存入原始與結果歷史 */
function captureWebcamFrame() {
  if (!Engine.original.width) return;
  const tag = new Date().toTimeString().slice(0, 8).replace(/:/g, '');
  state.fileName = `webcam_snap_${tag}.png`;
  const snap = document.createElement('canvas');
  copyInto(snap, Engine.original);
  canvasToObjectUrl(snap).then(url => {
    state.sourceDataUrl = url;
    addSourceHistory(`webcam_snap_${tag}.png`, snap.width, snap.height, url);
    saveCurrentResultToHistory(`攝影機定格 (${tag})`);
  });
  updateMetadata();
  showToast('已定格擷取，原圖與結果都存入歷史紀錄', 'ok', 2000);
}

// ================================================================
// 5. 事件綁定
// ================================================================

/** 綁定所有不屬於 CONTROL_BINDINGS 的事件 */
function bindEvents() {
  // 控制項、主題、設定
  bindControls();

  document.getElementById('themeGrid').addEventListener('click', e => {
    const b = e.target.closest('.theme-chip');
    if (b) setTheme(b.dataset.themeValue);
  });
  document.getElementById('accentSwatches').addEventListener('click', e => {
    const d = e.target.closest('.accent-dot');
    if (d) setAccent(d.dataset.color);
  });
  document.getElementById('optPreviewDownscale').addEventListener('change', e => {
    state.previewDownscale = e.target.checked;
    rebuildPreviewSource();
    updateMetadata();
    requestRender();
  });

  // 圖片來源：上傳、拖放到預覽區、歷史紀錄、範例圖
  document.getElementById('imageUpload').addEventListener('change', e => {
    handleImageFile(e.target.files[0]);
    e.target.value = '';
  });
  const vp = document.getElementById('singleStageViewport');
  vp.addEventListener('dragover', e => {
    e.preventDefault();
    vp.classList.add('dragover');
  });
  vp.addEventListener('dragleave', () => vp.classList.remove('dragover'));
  // 只取消提示框線；讀檔由視窗的 drop 事件統一處理，避免同一張圖載入兩次
  vp.addEventListener('drop', () => vp.classList.remove('dragover'));

  document.getElementById('historyList').addEventListener('click', onHistoryListClick);
  document.getElementById('sampleGrid').addEventListener('click', e => {
    const b = e.target.closest('[data-sample-id]');
    if (!b) return;
    selectSample(b.dataset.sampleId);
    if (isNarrow()) toggleSidebar(false);
  });

  // 結果圖片效果：勾選與移除
  const applied = document.getElementById('appliedList');
  applied.addEventListener('change', e => {
    const cb = e.target.closest('[data-stage-enable]');
    if (cb) setStageEnabled(cb.dataset.stageEnable, cb.checked);
  });
  applied.addEventListener('click', e => {
    const open = e.target.closest('[data-open-stage]');
    if (open) switchTab(open.dataset.openStage);
    const reset = e.target.closest('[data-stage-reset]');
    if (reset) resetStage(reset.dataset.stageReset);
  });
  state.order.forEach(k => {
    document.getElementById(`reset-${k}`).addEventListener('click', () => resetStage(k));
  });
  document.querySelectorAll('[data-collapse-target]').forEach(btn => {
    btn.addEventListener('click', () => toggleSubAccordion(btn.dataset.collapseTarget));
  });

  // 浮水印 Logo 與 DCT 圖章上傳
  document.getElementById('wmLogoUpload').addEventListener('change', e => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async ev => {
      await preloadLogo(ev.target.result);
      state.watermark.logoDataUrl = ev.target.result;
      markTouched('watermark');
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  });

  document.getElementById('dctLogoUpload').addEventListener('change', e => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async ev => {
      const img = await loadImageFromUrl(ev.target.result);
      const c = document.getElementById('dctSourceStampCanvas');
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, 32, 32);
      ctx.drawImage(img, 0, 0, 32, 32);
      setDctStampFromCanvas(c);
      updateDctCapacityTag();
      markTouched('watermark');
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  });

  // 模式卡片、浮水印類型、文字色票（事件委派）；點擊外部時關閉浮動面板
  document.addEventListener('click', e => {
    const pick = e.target.closest('[data-pick]');
    if (pick) {
      const sel = document.getElementById(pick.dataset.pick);
      if (sel.value !== pick.dataset.value) {
        sel.value = pick.dataset.value;
        sel.dispatchEvent(new Event('change'));
      }
      syncPickGrids();
      return;
    }
    const wmKind = e.target.closest('[data-wm-kind]');
    if (wmKind) {
      selectWatermarkKind(wmKind.dataset.wmKind);
      return;
    }
    const dot = e.target.closest('#wmColorSwatches .color-dot');
    if (dot) {
      state.watermark.color = dot.dataset.color;
      document.getElementById('wmColor').value = dot.dataset.color;
      syncWatermarkVisibility();
      markTouched('watermark');
      return;
    }

    if (!e.target.closest('.popover') && !e.target.closest('.side-link')) closePopovers();
  });

  // Esc 關閉浮動面板與側邊欄抽屜；視窗大小改變時重新排版
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      closePopovers();
      if (document.body.classList.contains('sidebar-open')) toggleSidebar(false);
    }
  });
  let lastWidth = window.innerWidth;
  window.addEventListener('resize', () => {
    if (!isNarrow()) document.body.classList.remove('sidebar-open');
    // 手機捲動時網址列伸縮只會改變高度，寬度不變就不關閉浮動面板
    if (window.innerWidth !== lastWidth) closePopovers();
    lastWidth = window.innerWidth;
    refreshModeBrowserOverflow();
    drawHistogramWithAxes();
  });

  // 濾鏡與卷積核
  document.getElementById('quickFilterGrid').addEventListener('click', e => {
    const b = e.target.closest('.preset-btn');
    if (b) selectFilterById(b.dataset.filter);
  });
  document.getElementById('kernelMatrixGrid').addEventListener('change', e => {
    if (e.target.classList.contains('kernel-cell')) onKernelCellChange(e.target);
  });

  // 直方圖
  document.getElementById('histColorSpace').addEventListener('change', () => {
    const space = document.getElementById('histColorSpace').value;
    const labels =
      space === 'RGB'
        ? ['R 通道 (紅)', 'G 通道 (綠)', 'B 通道 (藍)']
        : space === 'YUV'
          ? ['Y 通道 (亮度)', 'U 通道 (Cb 色度)', 'V 通道 (Cr 色度)']
          : ['H 通道 (色相)', 'S 通道 (飽和度)', 'V 通道 (明度)'];
    const sel = document.getElementById('histChannelSelect');
    const keep = sel.value;
    sel.innerHTML =
      `<option value="all">全部通道疊加</option>` + labels.map((l, i) => `<option value="${i}">${l}</option>`).join('');
    sel.value = keep;
    renderHistogramAndChannels();
  });
  document.getElementById('histChannelSelect').addEventListener('change', drawHistogramWithAxes);
  document.getElementById('channelColorize').addEventListener('change', renderHistogramAndChannels);
  histCanvas.addEventListener('pointermove', handleHistogramHover);
  histCanvas.addEventListener('pointerdown', handleHistogramHover);

  document.getElementById('histLog').addEventListener('change', e => {
    state.histLog = e.target.checked;
    drawHistogramWithAxes();
  });

  // 預覽畫布的滑鼠、觸控與鍵盤操作
  outputCanvas.addEventListener('pointerdown', e => {
    if (e.button > 0) return;
    outputCanvas.focus({ preventScroll: true });
    handlePointerDown(e.clientX, e.clientY);
  });
  // 手指按在把手、角點等可拖曳的位置時，阻止頁面跟著捲動
  outputCanvas.addEventListener(
    'touchstart',
    e => {
      if (e.touches.length === 1 && canvasNeedsTouch(e.touches[0].clientX, e.touches[0].clientY)) e.preventDefault();
    },
    { passive: false }
  );
  window.addEventListener('pointermove', e => handlePointerMove(e.clientX, e.clientY));
  window.addEventListener('pointerup', handlePointerUp);
  window.addEventListener('pointercancel', handlePointerUp);
  outputCanvas.addEventListener('keydown', handleCanvasKey);

  // 全域快捷鍵：Ctrl+Z 上一步、Ctrl+Y／Ctrl+Shift+Z 下一步、空白鍵平移
  window.addEventListener('keydown', e => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !isTypingTarget(document.activeElement)) {
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) {
        e.preventDefault();
        undo();
        return;
      }
      if ((k === 'z' && e.shiftKey) || k === 'y') {
        e.preventDefault();
        redo();
        return;
      }
    }
    if (e.code === 'Space' && !isTypingTarget(document.activeElement) && document.activeElement.tagName !== 'BUTTON') {
      if (!spaceHeld && isZoomedBeyondFit()) {
        spaceHeld = true;
        e.preventDefault();
      }
    }
  });
  window.addEventListener('keyup', e => {
    if (e.code === 'Space') spaceHeld = false;
  });

  // 剪貼簿、設定檔、下載格式、批次處理、套用順序
  document.addEventListener('paste', onPaste);

  document.getElementById('presetFile').addEventListener('change', e => {
    importPresetFile(e.target.files[0]);
    e.target.value = '';
  });
  document.getElementById('exportFormat').addEventListener('change', onExportFormatChange);
  document.getElementById('exportQuality').addEventListener('input', onExportFormatChange);
  initDownloadDialog();
  initBatchDialog();
  initChipReorder();

  // 「更多」選單
  const moreBtn = document.getElementById('moreMenuBtn');
  const moreMenu = document.getElementById('moreMenu');
  moreBtn.addEventListener('click', e => {
    e.stopPropagation();
    const open = moreMenu.classList.toggle('open');
    moreBtn.setAttribute('aria-expanded', String(open));
  });
  moreMenu.addEventListener('click', () => {
    moreMenu.classList.remove('open');
    moreBtn.setAttribute('aria-expanded', 'false');
  });
  document.addEventListener('click', e => {
    if (!moreMenu.contains(e.target) && e.target !== moreBtn) {
      moreMenu.classList.remove('open');
      moreBtn.setAttribute('aria-expanded', 'false');
    }
  });

  // 整個視窗都可以拖放圖片
  window.addEventListener('dragover', e => e.preventDefault());
  window.addEventListener('drop', e => {
    if (e.target.closest && e.target.closest('dialog')) return;
    e.preventDefault();
    if (e.dataTransfer.files.length) handleImageFile(e.dataTransfer.files[0]);
  });
}

// ================================================================
// 6. 啟動
// ================================================================

/** 標題列高度寫入 CSS 變數 --header-h，側邊欄與功能區的固定位置以它為準 */
(function trackHeaderHeight() {
  const header = document.querySelector('header');
  const apply = () =>
    document.documentElement.style.setProperty('--header-h', `${Math.round(header.getBoundingClientRect().height)}px`);
  apply();
  if (window.ResizeObserver) new ResizeObserver(apply).observe(header);

  /**
   * 手機直放：往下捲過第二列按鈕後，標題列只留第一列，把高度讓給固定在上方的預覽圖。
   * 少掉的高度以 margin-bottom 補回，頁面內容的位置不變，捲動時不會跳動。
   */
  const compactQuery = window.matchMedia('(max-width: 720px) and (min-height: 481px)');
  let hiddenRows = 0;
  const setCompact = on => {
    const before = header.offsetHeight;
    header.classList.toggle('compact', on);
    if (on) hiddenRows = before - header.offsetHeight;
    header.style.marginBottom = on ? `${hiddenRows}px` : '';
    apply();
  };
  const updateCompactHeader = () => {
    const compact = header.classList.contains('compact');
    if (compact && (!compactQuery.matches || window.scrollY < hiddenRows)) setCompact(false);
    else if (!compact && compactQuery.matches && window.scrollY > 30) {
      setCompact(true);
      if (window.scrollY < hiddenRows) setCompact(false);
    }
  };
  window.addEventListener('scroll', updateCompactHeader, { passive: true });
  compactQuery.addEventListener('change', updateCompactHeader);
  updateCompactHeader();
})();

/**
 * 讀取範例圖庫並載入第一張圖片；範例圖片無法讀取時改用程式繪製的內建測試圖。
 * 讀取期間使用者已經自行載入圖片時，保留使用者的圖片。
 */
async function loadInitialImage() {
  await loadSampleGallery();
  if (!state.hasImage && !state.webcamActive) {
    await selectSample(sampleItems[0].id);
    if (!state.hasImage) loadBuiltinSample();
  }
  recordUndoNow();
}

// 初始化介面與事件，載入範例圖庫與第一張圖片，記錄第一筆上一步
loadThemePrefs();
refreshThemeColors();
initPanelResizer();
initVerticalResizers();
initZoom();
initDelayedHints();
initHelpSystem();
initHistogramInteractions();
bindEvents();
initDefaultDctStamp();
syncAllControlsFromState();
loadInitialImage();
onExportFormatChange();
maybeShowOnboarding();
requestAnimationFrame(refreshModeBrowserOverflow);
