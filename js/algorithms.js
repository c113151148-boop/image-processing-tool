/**
 * ================================================================
 * 影像處理小程式 ─ js/algorithms.js
 * ----------------------------------------------------------------
 * 負責：不依賴 OpenCV 的純像素運算：DCT 浮水印嵌入與解碼、卷積核產生與卷積、
 *       灰階／二值化／負片／復古等點運算、色彩微調、馬賽克、直方圖與通道分割。
 * 依賴：state.js（FILTER_META）
 * 說明：函式只操作 RGBA 的 Uint8ClampedArray，不碰 DOM；OpenCV.js 未載入時這些功能仍可使用。
 * ================================================================
 */

// ================================================================
// 1. DCT 頻域浮水印
// ================================================================

/** 8×8 DCT 轉換矩陣 T（正交），F = T · f · Tᵀ */
const DCT_T = (() => {
  const T = new Float64Array(64);
  const invSqrt2 = 1 / Math.sqrt(2);
  for (let u = 0; u < 8; u++) {
    const cu = u === 0 ? invSqrt2 : 1;
    for (let x = 0; x < 8; x++) T[u * 8 + x] = 0.5 * cu * Math.cos(((2 * x + 1) * u * Math.PI) / 16);
  }
  return T;
})();

/** DCT 矩陣乘法的暫存區（重複使用，避免每個區塊都配置新陣列） */
const _dctTmp = new Float64Array(64);

/** 對一個 8×8 區塊做二維 DCT（block → out） */
function dct2d(block, out) {
  const T = DCT_T,
    tmp = _dctTmp;
  for (let r = 0; r < 8; r++) {
    const ro = r * 8;
    for (let u = 0; u < 8; u++) {
      const to = u * 8;
      let s = 0;
      for (let x = 0; x < 8; x++) s += T[to + x] * block[ro + x];
      tmp[ro + u] = s;
    }
  }
  for (let c = 0; c < 8; c++) {
    for (let v = 0; v < 8; v++) {
      const to = v * 8;
      let s = 0;
      for (let y = 0; y < 8; y++) s += tmp[y * 8 + c] * T[to + y];
      out[v * 8 + c] = s;
    }
  }
  return out;
}

/** 二維反 DCT（coeff → out） */
function idct2d(coeff, out) {
  const T = DCT_T,
    tmp = _dctTmp;
  for (let c = 0; c < 8; c++) {
    for (let y = 0; y < 8; y++) {
      let s = 0;
      for (let v = 0; v < 8; v++) s += T[v * 8 + y] * coeff[v * 8 + c];
      tmp[y * 8 + c] = s;
    }
  }
  for (let r = 0; r < 8; r++) {
    const ro = r * 8;
    for (let x = 0; x < 8; x++) {
      let s = 0;
      for (let u = 0; u < 8; u++) s += tmp[ro + u] * T[u * 8 + x];
      out[ro + x] = s;
    }
  }
  return out;
}

/**
 * 嵌入位置：中頻係數 C(3,4) 與 C(4,3)（索引 3×8+4 與 4×8+3）。
 * 兩者的大小關係代表 0 或 1。
 */
const DCT_IDX1 = 28;
const DCT_IDX2 = 35;

/** 位元組陣列 → 位元陣列（高位元在前） */
function bytesToBits(byteArr) {
  const bits = new Uint8Array(byteArr.length * 8);
  for (let i = 0; i < byteArr.length; i++) {
    for (let b = 0; b < 8; b++) bits[i * 8 + b] = (byteArr[i] >> (7 - b)) & 1;
  }
  return bits;
}

/** 32×32 圖章的 1024 個位元 → 128 位元組 */
function packStampBits(bits) {
  const bytes = new Uint8Array(128);
  for (let i = 0; i < 128; i++) {
    let v = 0;
    for (let b = 0; b < 8; b++) if (bits && bits[i * 8 + b]) v |= 1 << (7 - b);
    bytes[i] = v;
  }
  return bytes;
}

/** 把文字編碼成 UTF-8 並截到 maxBytes，避免把多位元組字元切成一半 */
function truncateUtf8(text, maxBytes) {
  const encoded = new TextEncoder().encode(text || ' ');
  let len = Math.min(maxBytes, encoded.length);
  while (len > 0 && len < encoded.length && (encoded[len] & 0xc0) === 0x80) len--;
  return encoded.subarray(0, len);
}

/**
 * 組出要嵌入的封包：
 *   [0x44 'D', 0x43 'C', 類型(1=文字 / 2=圖章), 長度] + 內容
 */
function buildDctPayloadBits(wm) {
  if (wm.dctPayloadType === 'image') {
    const packet = new Uint8Array(4 + 128);
    packet.set([0x44, 0x43, 0x02, 32]);
    packet.set(packStampBits(wm.dctStampBits), 4);
    return bytesToBits(packet);
  }
  const payload = truncateUtf8(wm.dctText, 200);
  const packet = new Uint8Array(4 + payload.length);
  packet.set([0x44, 0x43, 0x01, payload.length]);
  packet.set(payload, 4);
  return bytesToBits(packet);
}

/** 8×8 區塊的像素、DCT 係數與還原結果暫存區 */
const _dctBlock = new Float64Array(64);
const _dctCoeff = new Float64Array(64);
const _dctRecon = new Float64Array(64);

/**
 * 把位元嵌入亮度的 8×8 區塊：
 *   1. 每個區塊做 DCT
 *   2. 讓 C(3,4) − C(4,3) ≥ α 代表 1、≤ −α 代表 0
 *   3. 反 DCT 寫回，封包在全圖循環重複嵌入
 * @returns {ok, needed, total, psnr}　needed／total 為需要與可用的區塊數
 */
function dctEmbed(data, w, h, payloadBits, alpha) {
  const blocksX = Math.floor(w / 8),
    blocksY = Math.floor(h / 8);
  const total = blocksX * blocksY;
  if (payloadBits.length > total) return { ok: false, needed: payloadBits.length, total };

  const block = _dctBlock,
    coeff = _dctCoeff,
    recon = _dctRecon;
  const nBits = payloadBits.length;
  let blockIdx = 0;
  let sqErr = 0;

  for (let by = 0; by < blocksY; by++) {
    for (let bx = 0; bx < blocksX; bx++) {
      const bit = payloadBits[blockIdx % nBits];
      blockIdx++;

      for (let y = 0; y < 8; y++) {
        let p = ((by * 8 + y) * w + bx * 8) * 4;
        for (let x = 0; x < 8; x++, p += 4) {
          block[y * 8 + x] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
        }
      }

      dct2d(block, coeff);
      let c1 = coeff[DCT_IDX1],
        c2 = coeff[DCT_IDX2];
      if (bit === 1 && c1 - c2 < alpha) {
        const d = (alpha - (c1 - c2)) * 0.5;
        c1 += d;
        c2 -= d;
      } else if (bit === 0 && c2 - c1 < alpha) {
        const d = (alpha - (c2 - c1)) * 0.5;
        c1 -= d;
        c2 += d;
      } else {
        continue;
      }
      coeff[DCT_IDX1] = c1;
      coeff[DCT_IDX2] = c2;
      idct2d(coeff, recon);

      for (let y = 0; y < 8; y++) {
        let p = ((by * 8 + y) * w + bx * 8) * 4;
        for (let x = 0; x < 8; x++, p += 4) {
          const dy = recon[y * 8 + x] - block[y * 8 + x];
          for (let ch = 0; ch < 3; ch++) {
            const old = data[p + ch];
            const nv = Math.min(255, Math.max(0, Math.round(old + dy)));
            data[p + ch] = nv;
            const e = nv - old;
            sqErr += e * e;
          }
        }
      }
    }
  }
  const mse = sqErr / 3 / (w * h);
  const psnr = mse === 0 ? 99.9 : 10 * Math.log10((255 * 255) / mse);
  return { ok: true, needed: nBits, total, psnr };
}

/**
 * 從影像讀回位元並解析封包，同時在 outData 產生「每個區塊位元」的視覺化圖。
 * 重複嵌入的資料以多數決還原。
 */
function dctDecode(srcData, outData, w, h) {
  outData.set(srcData);
  const blocksX = Math.floor(w / 8),
    blocksY = Math.floor(h / 8);
  const total = blocksX * blocksY;
  const rawBits = new Uint8Array(total);
  const block = _dctBlock,
    coeff = _dctCoeff,
    recon = _dctRecon;
  const d = outData;
  let idx = 0;

  for (let by = 0; by < blocksY; by++) {
    for (let bx = 0; bx < blocksX; bx++) {
      for (let y = 0; y < 8; y++) {
        let p = ((by * 8 + y) * w + bx * 8) * 4;
        for (let x = 0; x < 8; x++, p += 4) block[y * 8 + x] = 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];
      }
      dct2d(block, coeff);
      rawBits[idx++] = coeff[DCT_IDX1] > coeff[DCT_IDX2] ? 1 : 0;

      const avg = (coeff[DCT_IDX1] + coeff[DCT_IDX2]) * 0.5;
      coeff[DCT_IDX1] = avg;
      coeff[DCT_IDX2] = avg;
      idct2d(coeff, recon);
      for (let y = 0; y < 8; y++) {
        let p = ((by * 8 + y) * w + bx * 8) * 4;
        for (let x = 0; x < 8; x++, p += 4) {
          const dy = recon[y * 8 + x] - block[y * 8 + x];
          d[p] = Math.min(255, Math.max(0, Math.round(d[p] + dy)));
          d[p + 1] = Math.min(255, Math.max(0, Math.round(d[p + 1] + dy)));
          d[p + 2] = Math.min(255, Math.max(0, Math.round(d[p + 2] + dy)));
        }
      }
    }
  }

  const readVotedByte = (byteIndex, packetBitLen) => {
    let val = 0;
    for (let b = 0; b < 8; b++) {
      let ones = 0,
        zeros = 0;
      for (let k = byteIndex * 8 + b; k < total; k += packetBitLen) rawBits[k] ? ones++ : zeros++;
      if (ones >= zeros) val |= 1 << (7 - b);
    }
    return val;
  };
  const headerAt = byteLen => [0, 1, 2, 3].map(i => readVotedByte(i, byteLen * 8));

  let hdr = headerAt(4 + 128);
  let found = hdr[0] === 0x44 && hdr[1] === 0x43 && hdr[2] === 0x02 && hdr[3] === 32;
  for (let len = 1; !found && len <= 200; len++) {
    hdr = headerAt(4 + len);
    found = hdr[0] === 0x44 && hdr[1] === 0x43 && hdr[2] === 0x01 && hdr[3] === len;
  }
  if (!found) return { type: 'none', total };

  if (hdr[2] === 0x02) {
    const packetBitLen = (4 + 128) * 8;
    const stampBits = new Uint8Array(1024);
    for (let i = 0; i < 128; i++) {
      const v = readVotedByte(4 + i, packetBitLen);
      for (let b = 0; b < 8; b++) stampBits[i * 8 + b] = (v >> (7 - b)) & 1;
    }
    return { type: 'image', stampBits, repeats: Math.max(1, Math.floor(total / packetBitLen)), total };
  }
  const textLen = hdr[3];
  const packetBitLen = (4 + textLen) * 8;
  const bytes = new Uint8Array(textLen);
  for (let i = 0; i < textLen; i++) bytes[i] = readVotedByte(4 + i, packetBitLen);
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  return { type: 'text', text, repeats: Math.max(1, Math.floor(total / packetBitLen)), total };
}

// ================================================================
// 2. 卷積核
// ================================================================

/** 依濾鏡類型與尺寸產生預設卷積核（高斯、均值、銳化、拉普拉斯、Sobel、浮雕…） */
function generatePresetKernel(type, size) {
  const n = size * size;
  const mid = Math.floor(size / 2);
  const mat = new Array(n).fill(0);

  if (type === 'box_blur') return new Array(n).fill(1);
  if (type === 'gaussian') {
    const row = [1];
    for (let i = 1; i < size; i++) {
      row.push(1);
      for (let j = i - 1; j > 0; j--) row[j] = row[j] + row[j - 1];
    }
    for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) mat[r * size + c] = row[r] * row[c];
    return mat;
  }
  if (type === 'sharpen') {
    if (size === 3) return [0, -1, 0, -1, 5, -1, 0, -1, 0];
    mat.fill(-1);
    mat[mid * size + mid] = n;
    return mat;
  }
  if (type === 'laplacian') {
    if (size === 3) return [0, 1, 0, 1, -4, 1, 0, 1, 0];
    mat.fill(-1);
    mat[mid * size + mid] = n - 1;
    return mat;
  }
  if (type === 'sobel_x') {
    if (size === 3) return [-1, 0, 1, -2, 0, 2, -1, 0, 1];
    for (let r = 0; r < size; r++) {
      const wy = size - Math.abs(r - mid);
      for (let c = 0; c < size; c++) mat[r * size + c] = (c - mid) * wy;
    }
    return mat;
  }
  if (type === 'sobel_y') {
    if (size === 3) return [-1, -2, -1, 0, 0, 0, 1, 2, 1];
    for (let r = 0; r < size; r++)
      for (let c = 0; c < size; c++) mat[r * size + c] = (r - mid) * (size - Math.abs(c - mid));
    return mat;
  }
  if (type === 'emboss') {
    for (let r = 0; r < size; r++)
      for (let c = 0; c < size; c++) {
        const d = r - mid + (c - mid);
        mat[r * size + c] = d === 0 ? 1 : d;
      }
    return mat;
  }
  if (type === 'edge_detect') {
    mat.fill(-1);
    mat[mid * size + mid] = n - 1;
    return mat;
  }
  mat[mid * size + mid] = 1;
  return mat;
}

/** 權重總和不為 0 的卷積核（模糊類）預設自動正規化，使亮度不變 */
function shouldAutoNormalize(type) {
  return type === 'gaussian' || type === 'box_blur';
}

/** 把「強度」滑桿套用到預設卷積核（例如銳化中心為 1+4k、周圍為 −k） */
function applySimpleStrengthToKernel(f) {
  const meta = FILTER_META[f.type];
  if (!meta || !meta.isKernel || f.type === 'custom_kernel') return;
  const s = f.simpleStrength;
  if (f.type === 'gaussian' || f.type === 'box_blur') {
    f.kernelSize = s <= 60 ? 3 : s <= 85 ? 5 : 7;
    f.kernelMatrix = generatePresetKernel(f.type, f.kernelSize);
    f.normalizeKernel = true;
    return;
  }
  const factor = Math.max(0.2, s / 50);
  const base = generatePresetKernel(f.type, f.kernelSize);
  const mid = Math.floor(f.kernelSize / 2) * f.kernelSize + Math.floor(f.kernelSize / 2);
  if (f.type === 'sharpen' || f.type === 'emboss') {
    f.kernelMatrix = base.map((v, i) => {
      const idVal = i === mid ? 1 : 0;
      return Number((idVal + (v - idVal) * factor).toFixed(2));
    });
  } else {
    f.kernelMatrix = base.map(v => Number((v * factor).toFixed(2)));
  }
  f.normalizeKernel = false;
}

/** 取得實際用於運算的卷積核：自訂核或依強度調整後的預設核 */
function computeEffectiveKernel(f) {
  const raw = f.kernelMatrix;
  const sum = raw.reduce((a, b) => a + b, 0);
  let k = f.normalizeKernel && Math.abs(sum) > 1e-6 ? raw.map(v => v / sum) : [...raw];
  if (f.type === 'custom_kernel') {
    const gain = Math.max(0.2, f.simpleStrength / 50);
    k = k.map(v => v * gain);
  }
  return k;
}

/** 解析卷積核輸入格：支援小數與分數（例如 1/9），範圍限制在 −100～100 */
function parseKernelCellInput(rawStr) {
  const s = String(rawStr).trim();
  if (!s) return NaN;
  if (/^[+-]?\d+(\.\d+)?\/[+-]?\d+(\.\d+)?$/.test(s)) {
    const [num, den] = s.split('/').map(Number);
    return den === 0 ? NaN : num / den;
  }
  return Number(s);
}

// ================================================================
// 3. 卷積運算（純 JavaScript，OpenCV 未載入時的備援）
// ================================================================

/** 卷積輸出緩衝區，尺寸改變時才重新配置 */
let _convOut = null;

/** 邊界反射（BORDER_REFLECT_101）：…3 2 1 | 0 1 2 3 … n−1 | n−2 n−3… */
function reflect101(i, n) {
  if (n === 1) return 0;
  while (i < 0 || i >= n) i = i < 0 ? -i : 2 * n - 2 - i;
  return i;
}

/** 對 RGBA 資料做 kSize×kSize 卷積（只處理 RGB，Alpha 不變） */
function convolveRGBA(data, w, h, kSize, weights) {
  const len = w * h * 4;
  if (!_convOut || _convOut.length !== len) _convOut = new Uint8ClampedArray(len);
  const out = _convOut;
  const half = Math.floor(kSize / 2);
  const wt = Float32Array.from(weights);
  const xIdx = new Int32Array(w * kSize);
  for (let x = 0; x < w; x++) for (let k = 0; k < kSize; k++) xIdx[x * kSize + k] = reflect101(x + k - half, w);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0,
        g = 0,
        b = 0;
      for (let ky = 0; ky < kSize; ky++) {
        const rowOff = reflect101(y + ky - half, h) * w;
        for (let kx = 0; kx < kSize; kx++) {
          const k = wt[ky * kSize + kx];
          if (k === 0) continue;
          const p = (rowOff + xIdx[x * kSize + kx]) * 4;
          r += data[p] * k;
          g += data[p + 1] * k;
          b += data[p + 2] * k;
        }
      }
      const o = (y * w + x) * 4;
      out[o] = r;
      out[o + 1] = g;
      out[o + 2] = b;
      out[o + 3] = data[o + 3];
    }
  }
  data.set(out);
}

// ================================================================
// 4. 點運算與色彩微調
// ================================================================

/** 灰階：Y = 0.299R + 0.587G + 0.114B */
function pointGrayscale(data) {
  for (let i = 0; i < data.length; i += 4) {
    const y = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    data[i] = data[i + 1] = data[i + 2] = y;
  }
}

/** 全域二值化：Y > t 為白，否則為黑 */
function pointThreshold(data, t) {
  for (let i = 0; i < data.length; i += 4) {
    const y = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
    data[i] = data[i + 1] = data[i + 2] = y > t ? 255 : 0;
  }
}

/** 負片：v′ = 255 − v */
function pointInvert(data) {
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 255 - data[i];
    data[i + 1] = 255 - data[i + 1];
    data[i + 2] = 255 - data[i + 2];
  }
}

/** 復古：以 3×3 色彩轉換矩陣做跨通道組合 */
function pointSepia(data) {
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i],
      g = data[i + 1],
      b = data[i + 2];
    data[i] = 0.393 * r + 0.769 * g + 0.189 * b;
    data[i + 1] = 0.349 * r + 0.686 * g + 0.168 * b;
    data[i + 2] = 0.272 * r + 0.534 * g + 0.131 * b;
  }
}

/** 亮度與對比的查表（0～255 對應到調整後的值） */
const _colorLut = new Float32Array(256);

/** 亮度、對比、飽和度都是 0 時不需要處理 */
function isColorIdentity(c) {
  return !c.brightness && !c.contrast && !c.saturation;
}

/**
 * 亮度、對比先做成 0～255 對照表（LUT）；
 * 飽和度把每個顏色相對亮度 L 的差距乘上倍率。
 */
function applyColorAdjust(data, c) {
  if (isColorIdentity(c)) return;
  const kb = 1 + c.brightness / 100;
  const kc = 1 + c.contrast / 100;
  const ks = 1 + c.saturation / 100;
  for (let v = 0; v < 256; v++) {
    let x = Math.min(255, Math.max(0, v * kb));
    x = Math.min(255, Math.max(0, (x - 127.5) * kc + 127.5));
    _colorLut[v] = x;
  }
  const lut = _colorLut;
  if (ks === 1) {
    for (let i = 0; i < data.length; i += 4) {
      data[i] = lut[data[i]];
      data[i + 1] = lut[data[i + 1]];
      data[i + 2] = lut[data[i + 2]];
    }
    return;
  }
  for (let i = 0; i < data.length; i += 4) {
    const r = lut[data[i]],
      g = lut[data[i + 1]],
      b = lut[data[i + 2]];
    const L = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    data[i] = L + (r - L) * ks;
    data[i + 1] = L + (g - L) * ks;
    data[i + 2] = L + (b - L) * ks;
  }
}

// ================================================================
// 5. 馬賽克
// ================================================================

/** 把指定矩形切成 bs×bs 的方塊，每塊填入左上角的顏色（就地修改） */
function mosaicRegion(data, W, x0, y0, w, h, bs) {
  for (let py = 0; py < h; py += bs) {
    for (let px = 0; px < w; px += bs) {
      const s = ((y0 + py) * W + (x0 + px)) * 4;
      const r = data[s],
        g = data[s + 1],
        b = data[s + 2];
      for (let dy = 0; dy < bs && py + dy < h; dy++) {
        let t = ((y0 + py + dy) * W + (x0 + px)) * 4;
        for (let dx = 0; dx < bs && px + dx < w; dx++, t += 4) {
          data[t] = r;
          data[t + 1] = g;
          data[t + 2] = b;
        }
      }
    }
  }
}

// ================================================================
// 6. 直方圖與通道分割
// ================================================================

/** HSV 色相通道偽彩著色用的色相對照表 */
const HUE_LUT = (() => {
  const lut = new Uint8Array(256 * 3);
  for (let h255 = 0; h255 < 256; h255++) {
    const h = (h255 / 255) * 6,
      i = Math.floor(h),
      f = h - i;
    const q = 1 - f,
      t = f;
    let r = 0,
      g = 0,
      b = 0;
    switch (i % 6) {
      case 0:
        r = 1;
        g = t;
        b = 0;
        break;
      case 1:
        r = q;
        g = 1;
        b = 0;
        break;
      case 2:
        r = 0;
        g = 1;
        b = t;
        break;
      case 3:
        r = 0;
        g = q;
        b = 1;
        break;
      case 4:
        r = t;
        g = 0;
        b = 1;
        break;
      case 5:
        r = 1;
        g = 0;
        b = q;
        break;
    }
    lut[h255 * 3] = Math.round(r * 255);
    lut[h255 * 3 + 1] = Math.round(g * 255);
    lut[h255 * 3 + 2] = Math.round(b * 255);
  }
  return lut;
})();

/**
 * 一次掃描同時計算三個通道的直方圖（RGB／YUV／HSV），
 * 並輸出三張通道影像（可選偽彩著色）。
 */
function computeHistogramAndChannels(src, space, colorize, hists, outs) {
  const [h0, h1, h2] = hists;
  const [d0, d1, d2] = outs;
  h0.fill(0);
  h1.fill(0);
  h2.fill(0);
  const clamp = v => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));

  for (let i = 0; i < src.length; i += 4) {
    const r = src[i],
      g = src[i + 1],
      b = src[i + 2];
    let c0, c1, c2;
    if (space === 'RGB') {
      c0 = r;
      c1 = g;
      c2 = b;
    } else if (space === 'YUV') {
      c0 = clamp(0.299 * r + 0.587 * g + 0.114 * b);
      c1 = clamp(-0.168736 * r - 0.331264 * g + 0.5 * b + 128);
      c2 = clamp(0.5 * r - 0.418688 * g - 0.081312 * b + 128);
    } else {
      const max = r > g ? (r > b ? r : b) : g > b ? g : b;
      const min = r < g ? (r < b ? r : b) : g < b ? g : b;
      const d = max - min;
      let h = 0;
      if (d !== 0) {
        if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
        else if (max === g) h = ((b - r) / d + 2) / 6;
        else h = ((r - g) / d + 4) / 6;
      }
      c0 = Math.round(h * 255);
      c1 = max === 0 ? 0 : Math.round((d / max) * 255);
      c2 = max;
    }
    h0[c0]++;
    h1[c1]++;
    h2[c2]++;

    d0[i + 3] = d1[i + 3] = d2[i + 3] = 255;
    if (!colorize) {
      d0[i] = d0[i + 1] = d0[i + 2] = c0;
      d1[i] = d1[i + 1] = d1[i + 2] = c1;
      d2[i] = d2[i + 1] = d2[i + 2] = c2;
    } else if (space === 'RGB') {
      d0[i] = c0;
      d0[i + 1] = 0;
      d0[i + 2] = 0;
      d1[i] = 0;
      d1[i + 1] = c1;
      d1[i + 2] = 0;
      d2[i] = 0;
      d2[i + 1] = 0;
      d2[i + 2] = c2;
    } else if (space === 'YUV') {
      d0[i] = d0[i + 1] = d0[i + 2] = c0;
      d1[i] = 128;
      d1[i + 1] = 255 - c1;
      d1[i + 2] = c1;
      d2[i] = c2;
      d2[i + 1] = 255 - c2;
      d2[i + 2] = 128;
    } else {
      d0[i] = HUE_LUT[c0 * 3];
      d0[i + 1] = HUE_LUT[c0 * 3 + 1];
      d0[i + 2] = HUE_LUT[c0 * 3 + 2];
      d1[i] = d1[i + 1] = d1[i + 2] = c1;
      d2[i] = d2[i + 1] = d2[i + 2] = c2;
    }
  }
}
