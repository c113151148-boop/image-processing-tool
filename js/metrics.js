/**
 * ================================================================
 * 影像處理小程式 ─ js/metrics.js
 * ----------------------------------------------------------------
 * 負責：與原圖比較的畫質指標：MSE、PSNR、SSIM，以及預覽區下方的「與原圖比較」顯示。
 * 依賴：state.js、pipeline.js（Engine）、stages.js（getCtx2d）
 * 說明：SSIM 與 scikit-image structural_similarity 的預設一致：灰階、7×7 均勻視窗、
 *       K1 = 0.01、K2 = 0.03、樣本共變異數，平均時去掉 3px 邊界。
 * ================================================================
 */

// ================================================================
// 1. 計算
// ================================================================

/** 排程狀態：計時器、上次比較的簽章與時間 */
const Quality = { timer: 0, lastKey: '', lastRun: 0 };

/** 7×7 視窗總和（先水平再垂直的滑動視窗），只輸出完整視窗的 (w−6)×(h−6) 範圍 */
function boxSum7(src, w, h) {
  const ow = w - 6,
    oh = h - 6;
  const rows = new Float64Array(ow * h);
  for (let y = 0; y < h; y++) {
    const r = y * w;
    let acc = 0;
    for (let x = 0; x < 7; x++) acc += src[r + x];
    rows[y * ow] = acc;
    for (let x = 1; x < ow; x++) {
      acc += src[r + x + 6] - src[r + x - 1];
      rows[y * ow + x] = acc;
    }
  }
  const out = new Float64Array(ow * oh);
  for (let x = 0; x < ow; x++) {
    let acc = 0;
    for (let y = 0; y < 7; y++) acc += rows[y * ow + x];
    out[x] = acc;
    for (let y = 1; y < oh; y++) {
      acc += rows[(y + 6) * ow + x] - rows[(y - 1) * ow + x];
      out[y * ow + x] = acc;
    }
  }
  return out;
}

/**
 * 計算兩張同尺寸 RGBA 影像的 MSE、PSNR（RGB 三通道）與 SSIM（灰階）。
 * MSE = 0 時 PSNR 為 Infinity。
 */
function computeQualityMetrics(a, b, w, h) {
  const n = w * h;
  let se = 0;
  const ga = new Float64Array(n),
    gb = new Float64Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const dr = a[p] - b[p],
      dg = a[p + 1] - b[p + 1],
      db = a[p + 2] - b[p + 2];
    se += dr * dr + dg * dg + db * db;

    // 與 cv2.COLOR_BGR2GRAY 相同的權重，四捨五入成整數灰階
    ga[i] = Math.round(0.299 * a[p] + 0.587 * a[p + 1] + 0.114 * a[p + 2]);
    gb[i] = Math.round(0.299 * b[p] + 0.587 * b[p + 1] + 0.114 * b[p + 2]);
  }
  const mse = se / (n * 3);
  const psnr = mse === 0 ? Infinity : 10 * Math.log10((255 * 255) / mse);

  let ssim = null;
  if (w > 7 && h > 7) {
    const aa = new Float64Array(n),
      bb = new Float64Array(n),
      ab = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      aa[i] = ga[i] * ga[i];
      bb[i] = gb[i] * gb[i];
      ab[i] = ga[i] * gb[i];
    }
    const Sa = boxSum7(ga, w, h),
      Sb = boxSum7(gb, w, h);
    const Saa = boxSum7(aa, w, h),
      Sbb = boxSum7(bb, w, h),
      Sab = boxSum7(ab, w, h);
    const N = 49,
      covNorm = N / (N - 1);
    const C1 = (0.01 * 255) ** 2,
      C2 = (0.03 * 255) ** 2;
    const ow = w - 6,
      oh = h - 6;

    // scikit-image 平均前會裁掉 3px 邊界，留下的正好是「7×7 視窗完全在圖內」的位置，
    // 也就是 boxSum7 輸出的範圍，所以直接全部平均
    let sum = 0,
      cnt = 0;
    for (let y = 0; y < oh; y++) {
      for (let x = 0; x < ow; x++) {
        const i = y * ow + x;
        const ux = Sa[i] / N,
          uy = Sb[i] / N;
        const vx = covNorm * (Saa[i] / N - ux * ux);
        const vy = covNorm * (Sbb[i] / N - uy * uy);
        const vxy = covNorm * (Sab[i] / N - ux * uy);
        sum += ((2 * ux * uy + C1) * (2 * vxy + C2)) / ((ux * ux + uy * uy + C1) * (vx + vy + C2));
        cnt++;
      }
    }
    ssim = sum / cnt;
  }
  return { mse, psnr, ssim };
}

/** 依 PSNR／SSIM 給出文字評語與顏色等級 */
function qualityVerdict(psnr, ssim) {
  if (!Number.isFinite(psnr)) return ['same', '與原圖完全相同'];
  if (psnr >= 40 && (ssim == null || ssim >= 0.98)) return ['great', '幾乎看不出差異'];
  if (psnr >= 30 && (ssim == null || ssim >= 0.9)) return ['good', '輕微差異'];
  if (psnr >= 20) return ['mid', '明顯改變'];
  return ['low', '大幅改變'];
}

// ================================================================
// 2. 畫面更新
// ================================================================

/** 畫面更新後排程計算：拖動滑桿時最多每 250ms 算一次，停下後一定補算最後一次 */
function scheduleQualityMetrics(force) {
  clearTimeout(Quality.timer);
  const wait = force ? 0 : Math.max(60, 250 - (performance.now() - Quality.lastRun));
  Quality.timer = setTimeout(() => updateQualityMetrics(force), wait);
}

/** 比較「目前顯示的影像（即時預覽或結果圖片）」與原圖，並更新畫面上的數值 */
function updateQualityMetrics(force) {
  const bar = document.getElementById('qualityBar');
  if (!state.hasImage) {
    bar.dataset.state = 'empty';
    setQualityText('—', '—', '—', '沒有圖片', 'none');
    return;
  }
  const useResult = state.viewMode === 'result';
  const target = useResult ? Engine.result : Engine.preview;
  const src = Engine.source;
  document.getElementById('qualityTarget').textContent = useResult ? '結果圖片' : '即時預覽';
  const key = `${useResult ? 'R' : 'P'}|${useResult ? Engine.lastResultSig : Engine.lastFinalSig}|${Engine.sourceVersion}`;
  if (!force && key === Quality.lastKey) return;
  Quality.lastKey = key;
  Quality.lastRun = performance.now();
  if (!target.width || target.width !== src.width || target.height !== src.height) {
    setQualityText('—', '—', '—', '尺寸與原圖不同，無法比較', 'none');
    return;
  }
  const w = src.width,
    h = src.height;
  const a = getCtx2d(src).getImageData(0, 0, w, h).data;
  const b = getCtx2d(target).getImageData(0, 0, w, h).data;
  const r = computeQualityMetrics(a, b, w, h);
  Quality.last = r;
  const [level, text] = qualityVerdict(r.psnr, r.ssim);
  setQualityText(
    Number.isFinite(r.psnr) ? `${r.psnr.toFixed(2)} dB` : '∞',
    r.ssim == null ? '—' : r.ssim.toFixed(4),
    r.mse < 0.01 && r.mse > 0 ? r.mse.toExponential(1) : r.mse.toFixed(2),
    text + (Engine.scale < 1 ? '（以預覽解析度計算）' : ''),
    level
  );
}

/** 寫入四個顯示欄位 */
function setQualityText(psnr, ssim, mse, verdict, level) {
  document.getElementById('qPsnr').textContent = psnr;
  document.getElementById('qSsim').textContent = ssim;
  document.getElementById('qMse').textContent = mse;
  const v = document.getElementById('qVerdict');
  v.textContent = verdict;
  v.dataset.level = level;
}
