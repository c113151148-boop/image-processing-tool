/**
 * ================================================================
 * 影像處理小程式 ─ js/workflow.js
 * ----------------------------------------------------------------
 * 負責：操作流程相關的功能：提示訊息、處理中遮罩、上一步／下一步、設定檔匯出入、
 *       下載格式與品質、下載預覽、剪貼簿複製貼上、批次處理與 ZIP 打包、新手導覽、主題偏好。
 * 依賴：state.js、pipeline.js、ui.js、panels.js
 * ================================================================
 */

// ================================================================
// 1. 提示訊息與處理中遮罩
// ================================================================

/** 右下角的提示訊息。type：'info' | 'ok' | 'warn' | 'error' */
function showToast(msg, type = 'info', ms) {
  const box = document.getElementById('toastStack');
  if (!box) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.setAttribute('role', type === 'error' ? 'alert' : 'status');
  el.innerHTML = `<span class="toast-icon">${type === 'error' ? '!' : type === 'warn' ? '!' : type === 'ok' ? '✓' : 'i'}</span><span class="toast-text"></span><button type="button" class="toast-close" aria-label="關閉">×</button>`;
  el.querySelector('.toast-text').textContent = msg;
  el.querySelector('.toast-close').onclick = () => el.remove();
  box.appendChild(el);
  while (box.children.length > 4) box.firstElementChild.remove();
  setTimeout(
    () => {
      el.classList.add('hide');
      setTimeout(() => el.remove(), 300);
    },
    ms || (type === 'error' ? 7000 : 3200)
  );
}

/** 顯示全畫面「處理中」遮罩（全解析度輸出、批次處理時使用） */
function showBusy(msg) {
  const el = document.getElementById('busyOverlay');
  document.getElementById('busyText').textContent = msg || '處理中…';
  el.classList.add('show');
}

/** 隱藏處理中遮罩 */
function hideBusy() {
  document.getElementById('busyOverlay').classList.remove('show');
}

/** 等待一個畫格，讓遮罩先畫出來再開始耗時的運算 */
const nextFrame = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));

// ================================================================
// 2. 上一步／下一步
// ================================================================

/** 參數快照的堆疊：index 指向目前狀態，最多保留 100 步 */
const UndoStack = { list: [], index: -1, applying: false, timer: 0 };

/** 調整停止 350ms 後才記錄，連續拖動滑桿只算一步 */
function recordUndoSoon() {
  if (UndoStack.applying) return;
  clearTimeout(UndoStack.timer);
  UndoStack.timer = setTimeout(recordUndoNow, 350);
}

/** 立即記錄目前參數（與上一筆相同時不重複記錄） */
function recordUndoNow() {
  clearTimeout(UndoStack.timer);
  if (UndoStack.applying) return;
  const snap = JSON.stringify(captureParamsSnapshot());
  if (UndoStack.list[UndoStack.index] === snap) return;
  UndoStack.list = UndoStack.list.slice(0, UndoStack.index + 1);
  UndoStack.list.push(snap);
  if (UndoStack.list.length > 100) UndoStack.list.shift();
  UndoStack.index = UndoStack.list.length - 1;
  updateUndoButtons();
}

/** 依堆疊位置啟用或停用上一步、下一步按鈕 */
function updateUndoButtons() {
  document.getElementById('undoBtn').disabled = UndoStack.index <= 0;
  document.getElementById('redoBtn').disabled = UndoStack.index >= UndoStack.list.length - 1;
}

/** 把快照套回 state 並重畫（必要時先載入 Logo 圖片） */
async function applyParamsSnapshot(snap) {
  await Promise.all([
    preloadLogo(snap.watermark && snap.watermark.logoDataUrl),
    preloadLogo(snap.vision && snap.vision.tplDataUrl)
  ]);
  applyParamsSnapshotToState(snap);
  if (!state.watermark.dctStampBits) initDefaultDctStamp();
  state.ui.lastDecodeKey = '';
  syncAllControlsFromState();
  requestRender();
}

/** dir = −1 上一步、+1 下一步 */
async function undoStep(dir) {
  recordUndoNow();
  const target = UndoStack.index + dir;
  if (target < 0 || target >= UndoStack.list.length) return;
  UndoStack.index = target;
  UndoStack.applying = true;
  try {
    await applyParamsSnapshot(JSON.parse(UndoStack.list[target]));
    flushRender();
  } finally {
    UndoStack.applying = false;
  }
  updateUndoButtons();
  showToast(dir < 0 ? '已回到上一步' : '已重做下一步', 'info', 1500);
}

/** 上一步、下一步（Ctrl+Z／Ctrl+Y） */
const undo = () => undoStep(-1);
const redo = () => undoStep(1);

/** 輸入框、選單中按快捷鍵時不觸發上一步／下一步 */
function isTypingTarget(el) {
  return (
    el && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && ['text', 'number', 'search'].includes(el.type)))
  );
}

// ================================================================
// 3. 設定檔匯出入（JSON）
// ================================================================

/** 檔名用的時間戳記 YYYYMMDD_HHMMSS */
function timestampTag() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

/** 把目前所有參數下載成 JSON 設定檔 */
function exportPreset() {
  const data = {
    app: '影像處理小程式',
    kind: 'preset',
    version: 5,
    savedAt: new Date().toISOString(),
    params: captureParamsSnapshot()
  };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  triggerDownload(blob, `影像處理小程式_設定_${timestampTag()}.json`);
  showToast('已匯出設定檔，可在其他電腦用「匯入設定檔」一鍵套用', 'ok');
}

/** 讀取設定檔並套用（格式不符時顯示錯誤） */
function importPresetFile(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const data = JSON.parse(reader.result);
      const params = data && data.params;
      if (!params || !params.filter || !params.face || !params.watermark) throw new Error('缺少必要欄位');
      recordUndoNow();
      await applyParamsSnapshot(params);
      flushRender();
      recordUndoNow();
      showToast(`已套用設定檔「${file.name}」`, 'ok');
    } catch (err) {
      showToast(`無法讀取設定檔「${file.name}」：這不是本程式匯出的 JSON（${err.message}）`, 'error');
    }
  };
  reader.onerror = () => showToast(`讀取「${file.name}」失敗`, 'error');
  reader.readAsText(file);
}

// ================================================================
// 4. 下載格式、下載預覽與檔案大小
// ================================================================

/** 各下載格式的 MIME、副檔名與是否為有損壓縮 */
const FORMAT_INFO = {
  png: { mime: 'image/png', ext: 'png', lossy: false },
  jpeg: { mime: 'image/jpeg', ext: 'jpg', lossy: true },
  webp: { mime: 'image/webp', ext: 'webp', lossy: true }
};

/** canvas → Blob。JPEG 不支援透明，先鋪白色底再輸出 */
function canvasToBlob(canvas, format = state.exportFormat, quality = state.exportQuality) {
  const info = FORMAT_INFO[format] || FORMAT_INFO.png;
  let src = canvas;
  if (format === 'jpeg') {
    src = document.createElement('canvas');
    src.width = canvas.width;
    src.height = canvas.height;
    const c = src.getContext('2d');
    c.fillStyle = '#ffffff';
    c.fillRect(0, 0, src.width, src.height);
    c.drawImage(canvas, 0, 0);
  }
  return new Promise((resolve, reject) => {
    src.toBlob(
      b => (b ? resolve(b) : reject(new Error('瀏覽器無法輸出此格式'))),
      info.mime,
      info.lossy ? quality : undefined
    );
  });
}

/** 下載預覽視窗的內容：items 為將下載的圖片、onConfirm 為按下「下載」後的動作、url 為目前圖片的暫時網址 */
const DownloadPreview = { items: [], index: 0, onConfirm: null, url: '' };

/**
 * 開啟下載預覽視窗，按「下載」後才執行 onConfirm。
 * items：[{ name, blob, thumb }]；超過一張時（批次處理）下方列出縮圖，可逐張點選檢視。
 */
function openDownloadPreview({ items, onConfirm, note = '', confirmText = '下載' }) {
  DownloadPreview.items = items;
  DownloadPreview.onConfirm = onConfirm;
  document.getElementById('downloadNote').textContent = note;
  document.getElementById('downloadConfirmBtn').textContent = confirmText;
  document.getElementById('downloadStrip').innerHTML =
    items.length > 1
      ? items
          .map(
            (it, i) =>
              `<button type="button" data-download-index="${i}" title="${escapeHtml(it.name)}"><img src="${it.thumb}" alt="${escapeHtml(it.name)}" /></button>`
          )
          .join('')
      : '';
  document.querySelector('.download-stage').classList.toggle('multi', items.length > 1);
  showDownloadItem(0);
  document.getElementById('downloadDialog').showModal();
  document.getElementById('downloadConfirmBtn').focus();
}

/** 在下載預覽視窗顯示第 index 張圖片，並列出檔名、尺寸、格式與檔案大小 */
function showDownloadItem(index) {
  const { items } = DownloadPreview;
  const it = items[index];
  const img = document.getElementById('downloadImg');
  const order = items.length > 1 ? `第 ${index + 1}／${items.length} 張・` : '';
  const format = it.blob.type.replace('image/', '').toUpperCase();
  URL.revokeObjectURL(DownloadPreview.url);
  DownloadPreview.index = index;
  DownloadPreview.url = URL.createObjectURL(it.blob);
  img.onload = () => {
    // 很小的圖（例如 32×32 的隱式浮水印圖章）放大顯示並保留像素方格
    img.classList.toggle('tiny', Math.max(img.naturalWidth, img.naturalHeight) <= 64);
    document.getElementById('downloadMeta').textContent =
      `${order}${img.naturalWidth} × ${img.naturalHeight} px・${format}・${formatBytes(it.blob.size)}`;
  };
  img.src = DownloadPreview.url;
  document.getElementById('downloadName').textContent = it.name;
  document.querySelectorAll('#downloadStrip button').forEach((b, i) => b.classList.toggle('active', i === index));
}

/** 單張圖片的下載：先顯示預覽，確認後才儲存 */
function previewDownload(blob, filename, note = '') {
  openDownloadPreview({
    items: [{ name: filename, blob }],
    note,
    onConfirm: () => triggerDownload(blob, filename)
  });
}

/** 綁定下載預覽視窗的按鈕；關閉時釋放圖片佔用的記憶體 */
function initDownloadDialog() {
  const dlg = document.getElementById('downloadDialog');
  document.getElementById('downloadCancelBtn').addEventListener('click', () => dlg.close());
  document.getElementById('downloadConfirmBtn').addEventListener('click', () => {
    const { onConfirm } = DownloadPreview;
    dlg.close();
    if (onConfirm) onConfirm();
  });
  document.getElementById('downloadStrip').addEventListener('click', e => {
    const b = e.target.closest('[data-download-index]');
    if (b) showDownloadItem(Number(b.dataset.downloadIndex));
  });
  dlg.addEventListener('close', () => {
    URL.revokeObjectURL(DownloadPreview.url);
    document.getElementById('downloadImg').removeAttribute('src');
    Object.assign(DownloadPreview, { items: [], index: 0, onConfirm: null, url: '' });
  });
}

/** 觸發瀏覽器下載 */
function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/** 位元組數轉成 B／KB／MB */
function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

/** 檔案大小估算的延遲計時器，以及上一次估算的參數鍵 */
let _sizeTimer = 0,
  _sizeKey = '';

/** 依目前格式與品質，在背景估算結果圖片的檔案大小 */
function scheduleSizeEstimate() {
  clearTimeout(_sizeTimer);
  _sizeTimer = setTimeout(async () => {
    const key = `${Engine.lastResultSig}|${state.exportFormat}|${state.exportQuality}`;
    if (key === _sizeKey || !Engine.result.width || !state.hasImage) return;
    _sizeKey = key;
    try {
      const b = await canvasToBlob(Engine.result);
      const est = b.size / (Engine.scale * Engine.scale);
      document.getElementById('exportSizeEst').textContent =
        `${Engine.scale < 1 ? '約 ' : ''}${formatBytes(Math.round(est))}`;
    } catch (_) {
      document.getElementById('exportSizeEst').textContent = '—';
    }
  }, 700);
}

/** 切換格式或品質時：更新 state、品質列的顯示與檔案大小估算 */
function onExportFormatChange() {
  state.exportFormat = document.getElementById('exportFormat').value;
  state.exportQuality = Number(document.getElementById('exportQuality').value) / 100;
  document.getElementById('exportQualityVal').textContent = `${Math.round(state.exportQuality * 100)}`;
  document.getElementById('exportQualityRow').style.display = FORMAT_INFO[state.exportFormat].lossy ? 'flex' : 'none';
  document.getElementById('settingsNowLabel').textContent = state.exportFormat.toUpperCase().replace('JPEG', 'JPG');
  _sizeKey = '';
  scheduleSizeEstimate();
}

// ================================================================
// 5. 剪貼簿
// ================================================================

/** 把結果圖片（PNG）複製到剪貼簿 */
async function copyResultToClipboard() {
  if (!requireImage('複製結果')) return;
  if (!navigator.clipboard || typeof ClipboardItem === 'undefined') {
    showToast('此瀏覽器不支援複製圖片（需 HTTPS 與較新的 Chrome / Edge / Safari）', 'warn');
    return;
  }
  try {
    showBusy('準備複製結果圖片…');
    await nextFrame();
    const full = renderFullResolution();
    const blobPromise = canvasToBlob(full, 'png');
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blobPromise })]);
    showToast('已複製結果圖片，可直接貼到簡報、聊天或文件中', 'ok');
  } catch (err) {
    showToast(`複製失敗：${err.message || err}（可能是瀏覽器未授權剪貼簿）`, 'error');
  } finally {
    hideBusy();
  }
}

/** Ctrl+V 貼上圖片：載入成原圖（在輸入框中貼上時不處理） */
function onPaste(e) {
  if (isTypingTarget(document.activeElement)) return;
  const items = e.clipboardData ? [...e.clipboardData.items] : [];
  const imgItem = items.find(it => it.kind === 'file' && it.type.startsWith('image/'));
  if (imgItem) {
    e.preventDefault();
    const file = imgItem.getAsFile();
    handleImageFile(new File([file], `pasted_${timestampTag()}.png`, { type: file.type }));
    showToast('已從剪貼簿貼上圖片', 'ok', 1800);
  } else if (items.length) {
    showToast('剪貼簿中沒有圖片（可先截圖或在圖片上按右鍵「複製圖片」）', 'warn');
  }
}

// ================================================================
// 6. ZIP 打包（不壓縮的 STORE 格式，不需外部函式庫）
// ================================================================

/** CRC-32 查表 */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/** 計算 ZIP 檔案需要的 CRC-32 檢查碼 */
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * 組出 ZIP 檔：每個檔案寫入 local header + 資料，最後寫入 central directory。
 * @param files [{name, data: Uint8Array}]
 */
function buildZip(files) {
  const enc = new TextEncoder();
  const chunks = [];
  const central = [];
  let offset = 0;
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2);
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  files.forEach(f => {
    const name = enc.encode(f.name);
    const crc = crc32(f.data);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true);
    lh.setUint16(4, 20, true);
    lh.setUint16(6, 0x0800, true);
    lh.setUint16(8, 0, true);
    lh.setUint16(10, dosTime, true);
    lh.setUint16(12, dosDate, true);
    lh.setUint32(14, crc, true);
    lh.setUint32(18, f.data.length, true);
    lh.setUint32(22, f.data.length, true);
    lh.setUint16(26, name.length, true);
    lh.setUint16(28, 0, true);
    chunks.push(new Uint8Array(lh.buffer), name, f.data);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true);
    ch.setUint16(4, 20, true);
    ch.setUint16(6, 20, true);
    ch.setUint16(8, 0x0800, true);
    ch.setUint16(10, 0, true);
    ch.setUint16(12, dosTime, true);
    ch.setUint16(14, dosDate, true);
    ch.setUint32(16, crc, true);
    ch.setUint32(20, f.data.length, true);
    ch.setUint32(24, f.data.length, true);
    ch.setUint16(28, name.length, true);
    ch.setUint32(42, offset, true);
    central.push(new Uint8Array(ch.buffer), name);
    offset += 30 + name.length + f.data.length;
  });
  const centralSize = central.reduce((a, b) => a + b.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...chunks, ...central, new Uint8Array(end.buffer)], { type: 'application/zip' });
}

// ================================================================
// 7. 批次處理
// ================================================================

/** 批次處理的檔案清單、輸出結果與執行狀態 */
const Batch = { files: [], running: false };

/** 已處理完成的結果（依清單順序），每筆為 { name, blob, thumb } */
const batchResults = () => Batch.files.filter(it => it.result).map(it => it.result);

/** 開啟批次處理視窗，顯示將套用的效果 */
function openBatchDialog() {
  const plan = getExecutionPlan();
  document.getElementById('batchPlan').textContent = plan.length
    ? plan.map(it => `${STAGE_DEFS[it.key].title}（${stageBriefSummary(it.key, it.params)}）`).join(' → ')
    : '目前沒有勾選任何效果，輸出會與原圖相同（可先勾選要套用的效果）';
  document.getElementById('batchDialog').showModal();
  renderBatchList();
}

/** 加入檔案（只接受圖片） */
function addBatchFiles(fileList) {
  const accepted = [];
  [...fileList].forEach(f => {
    if (f.type && f.type.startsWith('image/')) accepted.push(f);
    else showToast(`「${f.name}」不是圖片，已略過`, 'warn');
  });
  Batch.files.push(...accepted.map(f => ({ file: f, status: '等待中' })));
  renderBatchList();
  loadBatchThumbs();
}

/** 把圖片縮成清單用的縮圖（長邊 max 像素），回傳 data URL */
function makeThumb(source, max = 200) {
  const k = Math.min(1, max / Math.max(source.width, source.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(source.width * k));
  c.height = Math.max(1, Math.round(source.height * k));
  c.getContext('2d').drawImage(source, 0, 0, c.width, c.height);
  return c.toDataURL('image/png');
}

/** 依序讀取清單中的圖片並產生處理前的縮圖（一次只解碼一張，避免佔用過多記憶體） */
async function loadBatchThumbs() {
  if (Batch.loadingThumbs) return;
  Batch.loadingThumbs = true;
  let it;
  while ((it = Batch.files.find(f => f.thumb === undefined))) {
    try {
      it.thumb = makeThumb(await decodeImageFile(it.file));
    } catch (_) {
      it.thumb = '';
    }
    renderBatchList();
  }
  Batch.loadingThumbs = false;
}

/** 清單中一張圖片的縮圖：處理前，完成後再加上處理後 */
function batchThumbsHtml(it) {
  const cell = (src, label) =>
    `<span class="batch-thumb" title="${label}">${src ? `<img src="${src}" alt="${label}" />` : ''}</span>`;
  return `<span class="batch-thumbs">${cell(it.thumb, '處理前')}${it.result ? `<span aria-hidden="true">→</span>${cell(it.result.thumb, '處理後')}` : ''}</span>`;
}

/** 更新批次處理的檔案清單與狀態 */
function renderBatchList() {
  const list = document.getElementById('batchList');
  document.getElementById('batchCount').textContent = Batch.files.length;
  list.innerHTML = Batch.files.length
    ? Batch.files
        .map(
          (it, i) =>
            `<li>${batchThumbsHtml(it)}<span class="batch-name">${escapeHtml(it.file.name)}</span><span class="batch-status ${it.cls || ''}">${escapeHtml(it.status)}</span>${Batch.running ? '' : `<button type="button" class="ghost-sm" data-batch-remove="${i}" aria-label="移除">×</button>`}</li>`
        )
        .join('')
    : '<li class="batch-empty">尚未加入圖片，請點上方區域選擇</li>';
  document.getElementById('batchStartBtn').disabled = Batch.running || !Batch.files.length;
  document.getElementById('batchZipBtn').disabled = Batch.running || !batchResults().length;
}

/** 讀取圖片檔並解碼成 ImageBitmap 或 Image */
async function decodeImageFile(file) {
  if (window.createImageBitmap) {
    try {
      return await createImageBitmap(file);
    } catch (_) {}
  }
  const url = URL.createObjectURL(file);
  try {
    return await loadImageFromUrl(url);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * 以目前勾選的效果逐張處理；浮水印位置依每張圖的尺寸等比例換算。
 * 每張處理完更新進度，全部完成後可下載 ZIP。
 */
async function runBatch() {
  if (Batch.running || !Batch.files.length) return;
  if (!state.cvReady) {
    showToast('OpenCV.js 尚未載入完成，請稍候再開始批次處理', 'warn');
    return;
  }
  Batch.running = true;
  Batch.files.forEach(it => Object.assign(it, { result: null, status: '等待中', cls: '' }));
  const bar = document.getElementById('batchProgress');
  const fmt = FORMAT_INFO[state.exportFormat];
  const refW = Engine.original.width || 1,
    refH = Engine.original.height || 1;
  renderBatchList();
  for (let i = 0; i < Batch.files.length; i++) {
    const it = Batch.files[i];
    it.status = '處理中…';
    it.cls = '';
    renderBatchList();
    bar.value = i / Batch.files.length;
    await nextFrame();
    try {
      const bmp = await decodeImageFile(it.file);
      const c = document.createElement('canvas');
      c.width = bmp.width;
      c.height = bmp.height;
      getCtx2d(c).drawImage(bmp, 0, 0);

      const wm = cloneStageParams('watermark');
      wm.x = (wm.x / refW) * c.width;
      wm.y = (wm.y / refH) * c.height;
      renderPlanOnCanvas(c, { watermark: wm });
      const blob = await canvasToBlob(c);
      const base = it.file.name.replace(/\.[^/.]+$/, '');
      it.result = { name: `${base}_processed.${fmt.ext}`, blob, thumb: makeThumb(c) };
      it.status = `完成 ${formatBytes(blob.size)}`;
      it.cls = 'ok';
    } catch (err) {
      it.status = `失敗：${describeCvError(err)}`;
      it.cls = 'err';
    }
  }
  bar.value = 1;
  Batch.running = false;
  renderBatchList();
  const ok = batchResults().length,
    fail = Batch.files.length - ok;
  showToast(`批次處理完成：成功 ${ok} 張${fail ? `、失敗 ${fail} 張` : ''}`, fail ? 'warn' : 'ok');
}

/** 下載批次處理結果的 ZIP：先逐張預覽，確認後才打包 */
function downloadBatchZip() {
  const results = batchResults();
  if (!results.length) return;
  openDownloadPreview({
    items: results,
    note: `確認後會把 ${results.length} 張圖片打包成一個 ZIP 檔。`,
    confirmText: '下載 ZIP',
    onConfirm: async () => {
      const files = await Promise.all(
        results.map(async r => ({ name: r.name, data: new Uint8Array(await r.blob.arrayBuffer()) }))
      );
      triggerDownload(buildZip(files), `影像處理小程式_批次結果_${timestampTag()}.zip`);
    }
  });
}

/** 綁定批次處理視窗的拖放、選檔與按鈕 */
function initBatchDialog() {
  const dlg = document.getElementById('batchDialog');
  const drop = document.getElementById('batchDrop');
  document.getElementById('batchFiles').addEventListener('change', e => {
    addBatchFiles(e.target.files);
    e.target.value = '';
  });
  drop.addEventListener('dragover', e => {
    e.preventDefault();
    drop.classList.add('dragover');
  });
  drop.addEventListener('dragleave', () => drop.classList.remove('dragover'));
  drop.addEventListener('drop', e => {
    e.preventDefault();
    drop.classList.remove('dragover');
    addBatchFiles(e.dataTransfer.files);
  });
  document.getElementById('batchList').addEventListener('click', e => {
    const b = e.target.closest('[data-batch-remove]');
    if (!b) return;
    Batch.files.splice(Number(b.dataset.batchRemove), 1);
    renderBatchList();
  });
  document.getElementById('batchClearBtn').addEventListener('click', () => {
    if (Batch.running) return;
    Batch.files = [];
    renderBatchList();
  });
  dlg.addEventListener('cancel', e => {
    if (Batch.running) e.preventDefault();
  });
}

// ================================================================
// 8. 新手導覽與主題偏好
// ================================================================

/** 第一次開啟時顯示導覽；勾選「不再顯示」後記錄在 localStorage */
const ONBOARD_KEY = 'ipt.onboarded.v1';

/** 開啟新手導覽 */
function openOnboarding() {
  document.getElementById('onboardDialog').showModal();
}

/** 關閉新手導覽，並記錄是否不再顯示 */
function closeOnboarding() {
  const never = document.getElementById('onboardNever').checked;
  try {
    if (never) localStorage.setItem(ONBOARD_KEY, '1');
    else localStorage.removeItem(ONBOARD_KEY);
  } catch (_) {}
  document.getElementById('onboardDialog').close();
}

/** 第一次開啟時顯示新手導覽 */
function maybeShowOnboarding() {
  let seen = false;
  try {
    seen = localStorage.getItem(ONBOARD_KEY) === '1';
  } catch (_) {}
  if (!seen) setTimeout(openOnboarding, 400);
}

/** 主題與強調色記錄在 localStorage（版面寬高不記錄，重新整理後恢復預設） */
function saveThemePref(key, val) {
  try {
    localStorage.setItem(key, val);
  } catch (_) {}
}

/** 讀取上次選擇的主題與強調色 */
function loadThemePrefs() {
  try {
    const t = localStorage.getItem('ipt.theme');
    const a = localStorage.getItem('ipt.accent');
    if (t) setTheme(t, true);
    if (a) setAccent(a, true);
  } catch (_) {}
}
