/**
 * ================================================================
 * 影像處理小程式 ─ js/codegen.js
 * ----------------------------------------------------------------
 * 負責：依目前勾選的功能與參數，產生可直接執行的 Python（OpenCV）程式碼，
 *       顯示在右側「對應 Python (OpenCV) 程式碼」。
 * 依賴：state.js、stages.js、panels.js（stageBriefSummary）
 * 說明：產生的程式以原圖解析度執行；以像素為單位的參數已換算成原圖像素。
 *       程式最後會輸出與原圖比較的 MSE、PSNR、SSIM。
 * ================================================================
 */

// ================================================================
// 1. 共用工具
// ================================================================

/** JavaScript 字串 → Python 字串常值 */
function pyStr(s) {
  return JSON.stringify(String(s));
}

/** #rrggbb → OpenCV 使用的 (B, G, R) */
function hexToBgrTuple(hex) {
  const n = parseInt(hex.replace('#', ''), 16);
  return `(${n & 255}, ${(n >> 8) & 255}, ${(n >> 16) & 255})`;
}

/** #rrggbb → Pillow 使用的 (R, G, B) */
function hexToRgbTuple(hex) {
  const n = parseInt(hex.replace('#', ''), 16);
  return `(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}

/** 預覽有降採樣時，把預覽上的像素參數換算成原圖像素 */
const codeRatio = () => (Engine.scale < 1 ? 1 / Engine.scale : 1);

/** 有預覽降採樣時，在程式碼註解中標示參數已換算的比例 */
const ratioNote = () => (Engine.scale < 1 ? `（已依原圖尺寸換算 ×${codeRatio().toFixed(2)}）` : '');

// ================================================================
// 2. 各功能的 Python 片段
// ================================================================

/** 卷積濾鏡（含自訂卷積核、CLAHE、HSV 分割、形態學） */
function pyFilterSnippet(f) {
  const meta = FILTER_META[f.type];
  const r = codeRatio();
  if (meta && meta.isKernel) {
    const kr = state.cvReady ? kernelForRatio(f, r) : { size: f.kernelSize, weights: computeEffectiveKernel(f) };
    const weights = kr.weights.map(v => Number(v.toFixed(6)));
    const rows = [];
    for (let i = 0; i < kr.size; i++)
      rows.push('    [' + weights.slice(i * kr.size, (i + 1) * kr.size).join(', ') + ']');
    return `# 步驟：2D 卷積濾波 (${meta.short})${ratioNote()}
kernel = np.array([
${rows.join(',\n')}
], dtype=np.float32)
img = cv2.filter2D(img, -1, kernel)`;
  }
  const o = v => {
    const n = Math.max(1, Math.round(v * r));
    return n % 2 ? n : n + 1;
  };
  switch (f.type) {
    case 'median':
      return `# 步驟：中值濾波${ratioNote()}\nimg = cv2.medianBlur(img, ${o(f.medianSize)})`;
    case 'bilateral':
      return `# 步驟：雙邊濾波${ratioNote()}\nimg = cv2.bilateralFilter(img, ${o(7)}, ${f.bilateralSigma}, ${Math.round(f.bilateralSigma * r)})`;
    case 'canny':
      return `# 步驟：Canny 雙閾值邊緣偵測
gray = cv2.GaussianBlur(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY), (${o(3)}, ${o(3)}), 0)
img = cv2.cvtColor(cv2.Canny(gray, ${f.cannyLow}, ${f.cannyHigh}), cv2.COLOR_GRAY2BGR)`;
    case 'morphology': {
      const op = {
        erode: 'cv2.MORPH_ERODE',
        dilate: 'cv2.MORPH_DILATE',
        open: 'cv2.MORPH_OPEN',
        close: 'cv2.MORPH_CLOSE'
      }[f.morphOp];
      const k = o(f.morphSize);
      if (f.morphTarget === 'binary') {
        return `# 步驟：Otsu 自動二值化 → 形態學運算 (${f.morphOp})${ratioNote()}
gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
_, binary = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
binary = cv2.morphologyEx(binary, ${op}, np.ones((${k}, ${k}), np.uint8))
img = cv2.cvtColor(binary, cv2.COLOR_GRAY2BGR)`;
      }
      return `# 步驟：形態學運算 (${f.morphOp})${ratioNote()}
morph_k = np.ones((${k}, ${k}), np.uint8)
img = cv2.morphologyEx(img, ${op}, morph_k)`;
    }
    case 'hist_eq':
      return `# 步驟：直方圖等化（只處理亮度 Y，顏色不變）
ycc = cv2.cvtColor(img, cv2.COLOR_BGR2YCrCb)
ycc[:, :, 0] = cv2.equalizeHist(ycc[:, :, 0])
img = cv2.cvtColor(ycc, cv2.COLOR_YCrCb2BGR)`;
    case 'clahe':
      return `# 步驟：CLAHE 自適應直方圖等化（只處理亮度 Y）
clahe = cv2.createCLAHE(clipLimit=${f.claheClip}, tileGridSize=(${f.claheTile}, ${f.claheTile}))
ycc = cv2.cvtColor(img, cv2.COLOR_BGR2YCrCb)
ycc[:, :, 0] = clahe.apply(ycc[:, :, 0])
img = cv2.cvtColor(ycc, cv2.COLOR_YCrCb2BGR)`;
    case 'hsv_segment': {
      const h = f.hsv;
      const rng =
        h.hMin <= h.hMax
          ? `mask = cv2.inRange(hsv, (${h.hMin}, ${h.sMin}, ${h.vMin}), (${h.hMax}, ${h.sMax}, ${h.vMax}))`
          : `# 色相跨越紅色（${h.hMin}–179 與 0–${h.hMax}）
mask = cv2.inRange(hsv, (${h.hMin}, ${h.sMin}, ${h.vMin}), (179, ${h.sMax}, ${h.vMax})) | \\
       cv2.inRange(hsv, (0, ${h.sMin}, ${h.vMin}), (${h.hMax}, ${h.sMax}, ${h.vMax}))`;
      const morph = [
        h.open > 1
          ? `mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, np.ones((${o(h.open)}, ${o(h.open)}), np.uint8))   # 開運算去雜點`
          : '',
        h.close > 1
          ? `mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, np.ones((${o(h.close)}, ${o(h.close)}), np.uint8))  # 閉運算補孔洞`
          : ''
      ]
        .filter(Boolean)
        .join('\n');
      const out =
        h.output === 'mask'
          ? `img = cv2.cvtColor(mask, cv2.COLOR_GRAY2BGR)`
          : h.output === 'cutout'
            ? `img = cv2.bitwise_and(img, img, mask=mask)
img = np.dstack([img, mask])  # 加上透明通道（請存成 PNG）`
            : `gray = cv2.cvtColor(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY), cv2.COLOR_GRAY2BGR)
img = np.where(mask[:, :, None] > 0, img, gray)`;
      return `# 步驟：HSV 色彩分割（inRange + 形態學）
hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
${rng}
${morph}
${out}`.replace(/\n\n+/g, '\n');
    }
    case 'grayscale':
      return `# 步驟：灰階轉換\nimg = cv2.cvtColor(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY), cv2.COLOR_GRAY2BGR)`;
    case 'threshold':
      return `# 步驟：全域二值化
_, img = cv2.threshold(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY), ${f.threshVal}, 255, cv2.THRESH_BINARY)
img = cv2.cvtColor(img, cv2.COLOR_GRAY2BGR)`;
    case 'invert':
      return `# 步驟：負片反相\nimg = cv2.bitwise_not(img)`;
    case 'sepia':
      return `# 步驟：復古懷舊（在 RGB 順序套用色彩矩陣，與網頁運算順序一致）
sepia_k = np.array([
    [0.393, 0.769, 0.189],
    [0.349, 0.686, 0.168],
    [0.272, 0.534, 0.131]
], dtype=np.float32)
img = cv2.cvtColor(cv2.transform(cv2.cvtColor(img, cv2.COLOR_BGR2RGB), sepia_k), cv2.COLOR_RGB2BGR)`;
    default:
      return `# 步驟：卷積濾鏡＝原圖（不處理）`;
  }
}

/** 色彩微調 */
function pyColorSnippet(c) {
  if (isColorIdentity(c)) return `# 步驟：色彩微調（亮度 / 對比 / 飽和度皆為 0，不處理）`;
  return `# 步驟：色彩微調（亮度 ${c.brightness} → 對比 ${c.contrast} → 飽和度 ${c.saturation}）
lut = np.arange(256, dtype=np.float32)
lut = np.clip(lut * ${(1 + c.brightness / 100).toFixed(2)}, 0, 255)
lut = np.clip((lut - 127.5) * ${(1 + c.contrast / 100).toFixed(2)} + 127.5, 0, 255)
f = lut[img]
L = (0.0722 * f[..., 0] + 0.7152 * f[..., 1] + 0.2126 * f[..., 2])[..., None]
f = L + (f - L) * ${(1 + c.saturation / 100).toFixed(2)}
img = np.clip(np.round(f), 0, 255).astype(np.uint8)`;
}

/** 臉部偵測：Haar（CascadeClassifier）或 YuNet（FaceDetectorYN），再加上標記 */
function pyFaceSnippet(f) {
  const modeName = { box: '方框標記', blur: '高斯模糊遮蔽', mosaic: '像素馬賽克' }[f.mode];
  const head =
    f.detector === 'dnn'
      ? `# 步驟：YuNet 深度學習臉部偵測（${modeName}）
# 模型：assets/models/face_detection_yunet_2023mar.onnx（OpenCV Zoo）
detector = cv2.FaceDetectorYN.create("face_detection_yunet_2023mar.onnx", "", (img.shape[1], img.shape[0]), ${f.dnnScore.toFixed(2)}, 0.3, 5000)
_, det = detector.detect(img)
faces = [] if det is None else [tuple(map(int, d[:4])) for d in det if min(d[2], d[3]) >= ${f.minSize}]
print("人臉數量：", len(faces))`
      : `# 步驟：Haar Cascade 臉部偵測（${modeName}）
cascade_path = os.path.join(cv2.data.haarcascades, "haarcascade_frontalface_default.xml")
if not os.path.exists(cascade_path):  # OpenCV 5 以後不再內附，可自 OpenCV GitHub 下載放在同目錄
    cascade_path = "haarcascade_frontalface_default.xml"
face_cascade = cv2.CascadeClassifier(cascade_path)
gray = cv2.equalizeHist(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY))
faces = face_cascade.detectMultiScale(gray, scaleFactor=${f.scaleFactor.toFixed(2)}, minNeighbors=${f.minNeighbors}, minSize=(${f.minSize}, ${f.minSize}))
print("人臉數量：", len(faces))`;
  if (f.mode === 'blur') {
    return `${head}
blurred = cv2.GaussianBlur(img, (0, 0), 16)
for (x, y, w, h) in faces:
    img[y:y + h, x:x + w] = blurred[y:y + h, x:x + w]`;
  }
  if (f.mode === 'mosaic') {
    return `${head}
for (x, y, w, h) in faces:
    bs = max(8, w // 10)
    roi = img[y:y + h, x:x + w]
    img[y:y + h, x:x + w] = np.repeat(np.repeat(roi[::bs, ::bs], bs, axis=0), bs, axis=1)[:h, :w]`;
  }
  const label = f.showLabel
    ? `
    cv2.putText(img, f"Face #{i + 1} ({w}x{h})", (x + 5, max(20, y) - 5),
                cv2.FONT_HERSHEY_SIMPLEX, 0.45, (5, 5, 5), 1, cv2.LINE_AA)`
    : '';
  return `${head}
for i, (x, y, w, h) in enumerate(faces):
    cv2.rectangle(img, (x, y), (x + w, y + h), ${hexToBgrTuple(f.color)}, ${f.lineWidth})${label}`;
}

/** DCT 隱式浮水印：嵌入與解碼 */
function pyDctSnippet(wm) {
  let payload;
  if (wm.dctPayloadType === 'image') {
    const hex = Array.from(
      packStampBits(typeof wm.dctStampBits === 'string' ? stringToBits(wm.dctStampBits) : wm.dctStampBits)
    )
      .map(b => b.toString(16).padStart(2, '0'))
      .join('');
    payload = `stamp = bytes.fromhex(
    "${hex.slice(0, 128)}"
    "${hex.slice(128)}"
)  # 32×32 二值圖章，逐列 MSB 優先
packet = bytes([0x44, 0x43, 0x02, 32]) + stamp`;
  } else {
    payload = `data = ${pyStr(wm.dctText || ' ')}.encode("utf-8")[:200].decode("utf-8", "ignore").encode("utf-8")
packet = bytes([0x44, 0x43, 0x01, len(data)]) + data`;
  }
  return `# 步驟：8×8 DCT 頻域隱式浮水印（係數對 C[3,4] / C[4,3]，alpha=${wm.dctAlpha}）
${payload}
bits = np.unpackbits(np.frombuffer(packet, dtype=np.uint8))
alpha = ${wm.dctAlpha}
f = img.astype(np.float64)
H, W = img.shape[:2]
k = 0
for by in range(H // 8):
    for bx in range(W // 8):
        ys, xs = by * 8, bx * 8
        blk = f[ys:ys + 8, xs:xs + 8]
        Y = 0.114 * blk[..., 0] + 0.587 * blk[..., 1] + 0.299 * blk[..., 2]
        C = cv2.dct(Y)
        bit = bits[k % len(bits)]
        k += 1
        c1, c2 = C[3, 4], C[4, 3]
        if bit == 1 and c1 - c2 < alpha:
            d = (alpha - (c1 - c2)) / 2
        elif bit == 0 and c2 - c1 < alpha:
            d = -(alpha - (c2 - c1)) / 2
        else:
            continue
        C[3, 4] += d
        C[4, 3] -= d
        dy = cv2.idct(C) - Y
        f[ys:ys + 8, xs:xs + 8] = np.clip(np.round(blk + dy[..., None]), 0, 255)
img = f.astype(np.uint8)`;
}

/** 字體選項在 Python 中建議使用的字型檔 */
const PY_FONT_HINT = {
  sans: 'NotoSansTC-Bold.otf（黑體）',
  serif: 'NotoSerifTC-Bold.otf（明體）',
  kai: 'kaiu.ttf（標楷體）',
  round: 'jf-openhuninn.ttf（圓體）',
  mono: 'cour.ttf（等寬）',
  impact: 'impact.ttf（粗標題）'
};

/** 顯式浮水印：用 Pillow 繪製（支援中文字），涵蓋六種排版 */
function pyVisibleSnippet(wm) {
  const useText = (wm.type === 'text' || wm.type === 'both') && wm.text.trim().length > 0;
  const useImg = (wm.type === 'image' || wm.type === 'both') && !!getLogoImage(wm.logoDataUrl);
  if (!useText && !useImg) return '# 步驟：顯式浮水印（內容為空，不處理）';
  const layout = wm.layout;
  const light = wmContrastIsDark(wm.color);
  const rot = ['banner', 'big'].includes(layout) ? 0 : wm.rotate;

  const lines = [
    `# 步驟：顯式浮水印「${WM_STYLE_NAMES[layout]}」（使用 Pillow 繪製以支援中文字）
from PIL import Image, ImageDraw, ImageFilter, ImageFont
import math
base = Image.fromarray(cv2.cvtColor(img, cv2.COLOR_BGR2RGB)).convert("RGBA")
W, H = base.size
parts, content = [], []  # content：不含留白的實際內容尺寸（用於平鋪間距，與網頁一致）`
  ];
  if (useImg) {
    lines.push(`logo = Image.open("logo.png").convert("RGBA")  # ← 改成你的 Logo 檔
logo_w = round(W * ${wm.logoScale.toFixed(2)})
logo = logo.resize((logo_w, round(logo_w * logo.height / logo.width)), Image.LANCZOS)
parts.append(logo)
content.append(logo.size)`);
  }
  if (useText) {
    const stroke = wm.stroke ? Math.max(2, Math.round(wm.fontSize * 0.06)) : 0;
    lines.push(`FONT_PATH = "${(PY_FONT_HINT[wm.font] || PY_FONT_HINT.sans).split('（')[0]}"  # ← 改成本機字型路徑（${PY_FONT_HINT[wm.font] || PY_FONT_HINT.sans}${wm.bold === false ? '' : '，粗體請選 Bold 字重'}）
font = ImageFont.truetype(FONT_PATH, ${wm.fontSize})
text = ${pyStr(wm.text)}
l, t, r, b = font.getbbox(text)
pad = 12 + ${stroke}
txt = Image.new("RGBA", (r - l + pad * 2, ${wm.fontSize} + pad * 2), (0, 0, 0, 0))${
      wm.shadow
        ? `
shadow = Image.new("RGBA", txt.size, (0, 0, 0, 0))
ImageDraw.Draw(shadow).text((pad - l + 2, pad + 2), text, font=font, fill=(0, 0, 0, 204))
txt = Image.alpha_composite(txt, shadow.filter(ImageFilter.GaussianBlur(3)))`
        : ''
    }
ImageDraw.Draw(txt).text((pad - l, pad), text, font=font, fill=${hexToRgbTuple(wm.color)} + (255,)${
      stroke
        ? `,
                         stroke_width=${stroke}, stroke_fill=${light ? '(0, 0, 0, 230)' : '(255, 255, 255, 240)'}`
        : ''
    })
parts.append(txt)
content.append((r - l, ${wm.fontSize}))`);
  }
  lines.push(`gap = ${useText && useImg ? 10 : 0}
stamp = Image.new("RGBA", (max(p.width for p in parts), sum(p.height for p in parts) + gap * (len(parts) - 1)), (0, 0, 0, 0))
cy = 0
for p in parts:
    stamp.alpha_composite(p, ((stamp.width - p.width) // 2, cy))
    cy += p.height + gap
block_w = max(c[0] for c in content)
block_h = sum(c[1] for c in content) + gap * (len(content) - 1)`);
  if (layout === 'stamp') {
    lines.push(`# 印章框：內容外圍加內距與圓角框線
sp = max(6, round(${wm.fontSize} * 0.35))
lw = max(2, round(${wm.fontSize} * 0.08))
framed = Image.new("RGBA", (stamp.width + sp * 2, stamp.height + sp * 2), (0, 0, 0, 0))
framed.alpha_composite(stamp, (sp, sp))
ImageDraw.Draw(framed).rounded_rectangle([lw // 2, lw // 2, framed.width - 1 - lw // 2, framed.height - 1 - lw // 2],
                                         radius=min(framed.height // 4, 10), outline=${hexToRgbTuple(wm.color)} + (255,), width=lw)
stamp = framed
block_w, block_h = block_w + sp * 2, block_h + sp * 2`);
  }
  if (layout === 'big') {
    lines.push(`# 對角大字：沿對角線、長度約為對角線的 80%
k = 0.8 * math.hypot(W, H) / block_w
stamp = stamp.resize((round(stamp.width * k), round(stamp.height * k)), Image.LANCZOS)
stamp = stamp.rotate(math.degrees(math.atan2(H, W)), expand=True, resample=Image.BICUBIC)`);
  } else if (rot) {
    lines.push(`stamp = stamp.rotate(${-rot}, expand=True, resample=Image.BICUBIC)`);
  }
  lines.push(`stamp.putalpha(stamp.getchannel("A").point(lambda a: round(a * ${wm.opacity.toFixed(2)})))`);

  if (layout === 'tiled') {
    lines.push(`step_x = max(block_w + 40, ${wm.tileGap})
step_y = max(block_h + 40, ${Math.round(wm.tileGap * 0.75)})
centers = []
row, y = 0, step_y / 2
while y < H + step_y:
    x = -step_x / 2 + (row % 2) * step_x / 2
    while x < W + step_x:
        centers.append((x, y))
        x += step_x
    y += step_y
    row += 1`);
  } else if (layout === 'grid') {
    lines.push(`# 密集網格：規則排列、不錯位
rad = math.radians(${rot})
rot_w = block_w * abs(math.cos(rad)) + block_h * abs(math.sin(rad))  # 旋轉後內容寬高（不含留白，與網頁一致）
rot_h = block_w * abs(math.sin(rad)) + block_h * abs(math.cos(rad))
step_x = max(rot_w + 16, ${(wm.tileGap * 0.55).toFixed(1)})
step_y = max(rot_h + 12, ${(wm.tileGap * 0.4).toFixed(1)})
centers = [(x, y) for y in np.arange(step_y / 2, H + step_y, step_y) for x in np.arange(step_x / 2, W + step_x, step_x)]`);
  } else if (layout === 'big') {
    lines.push(`centers = [(W / 2, H / 2)]`);
  } else if (layout === 'banner') {
    lines.push(`# 底部橫幅：半透明色帶 + 置中文字
band_h = round(block_h + ${wm.fontSize} * 0.6${useText ? '' : ' + 12'})
band = Image.new("RGBA", (W, band_h), (${light ? '0, 0, 0' : '255, 255, 255'}, round(255 * ${wm.opacity.toFixed(2)} * ${light ? '0.45' : '0.55'})))
base.alpha_composite(band, (0, H - band_h))
centers = [(W / 2, H - band_h / 2)]`);
  } else {
    lines.push(`centers = [(${Math.round(wm.x)}, ${Math.round(wm.y)})]  # 中心座標（原圖像素）`);
  }
  lines.push(`for cx, cy in centers:
    base.paste(stamp, (int(cx - stamp.width / 2), int(cy - stamp.height / 2)), stamp)
img = cv2.cvtColor(np.array(base.convert("RGB")), cv2.COLOR_RGB2BGR)`);
  return lines.join('\n');
}

/** 電腦視覺的七種模式 */
function pyVisionSnippet(p) {
  const r = codeRatio();
  const px = v => Math.round(v * r);
  const bin = `gray = cv2.GaussianBlur(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY), (5, 5), 0)
_, binary = cv2.threshold(gray, ${p.binThresh}, 255, cv2.THRESH_BINARY${p.binInvert ? '_INV' : ''}${p.binMode === 'otsu' ? ' + cv2.THRESH_OTSU' : ''})`;
  switch (p.mode) {
    case 'hough_lines':
      return `# 步驟：霍夫直線（Canny 邊緣 → 機率式霍夫轉換）${ratioNote()}
gray = cv2.GaussianBlur(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY), (3, 3), 0)
edges = cv2.Canny(gray, ${p.cannyLow}, ${p.cannyHigh})
lines = cv2.HoughLinesP(edges, 1, np.pi / 180, ${p.lineThresh}, minLineLength=${px(p.minLineLen)}, maxLineGap=${px(p.maxLineGap)})
for x1, y1, x2, y2 in ([] if lines is None else lines.reshape(-1, 4)):
    cv2.line(img, (x1, y1), (x2, y2), (68, 68, 239), 3, cv2.LINE_AA)
print("直線數量：", 0 if lines is None else len(lines))`;
    case 'hough_circles':
      return `# 步驟：霍夫圓偵測${ratioNote()}
gray = cv2.medianBlur(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY), 5)
circles = cv2.HoughCircles(gray, cv2.HOUGH_GRADIENT, dp=1.2, minDist=${px(p.circleMinDist)}, param1=${p.cannyHigh}, param2=${p.circleParam2},
                           minRadius=${px(p.minRadius)}, maxRadius=${px(p.maxRadius)})
for x, y, rad in ([] if circles is None else np.round(circles.reshape(-1, 3)).astype(int)):
    cv2.circle(img, (x, y), rad, (246, 130, 59), 3)
    cv2.circle(img, (x, y), 3, (250, 165, 96), -1)
print("圓形數量：", 0 if circles is None else len(circles.reshape(-1, 3)))`;
    case 'contours':
      return `# 步驟：二值化 → 輪廓偵測，計算面積與外框
${bin}
contours, _ = cv2.findContours(binary, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
objects = sorted([c for c in contours if cv2.contourArea(c) >= ${p.minArea}], key=cv2.contourArea, reverse=True)
for i, c in enumerate(objects, 1):
    x, y, w, h = cv2.boundingRect(c)
    cv2.drawContours(img, [c], -1, (68, 68, 239), 3)
    cv2.rectangle(img, (x, y), (x + w, y + h), (11, 158, 245), 1)
    cv2.putText(img, f"#{i} {int(cv2.contourArea(c))}px2", (x, y - 6), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (255, 255, 255), 1)
print("物體數量：", len(objects))`;
    case 'components':
      return `# 步驟：二值化 → 連通元件標記
${bin}
n, labels, stats, _ = cv2.connectedComponentsWithStats(binary, connectivity=8)
keep = [i for i in range(1, n) if stats[i, cv2.CC_STAT_AREA] >= ${p.minArea}]
dim = (cv2.cvtColor(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY), cv2.COLOR_GRAY2BGR) * 0.35).astype(np.uint8)
rng = np.random.default_rng(0)
out = dim.copy()
for i in keep:
    color = rng.integers(60, 255, 3)
    out[labels == i] = (0.75 * color + 0.25 * img[labels == i]).astype(np.uint8)
img = out
print("元件數量：", len(keep))`;
    case 'template':
      return `# 步驟：範本比對（正規化相關係數 TM_CCOEFF_NORMED）
# template.png：在網頁上框選的範本，可在網頁右側範本預覽上按右鍵另存
template = cv2.imread("template.png", cv2.IMREAD_GRAYSCALE)
th, tw = template.shape
res = cv2.matchTemplate(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY), template, cv2.TM_CCOEFF_NORMED)
found = []
while len(found) < 100:
    _, score, _, (x, y) = cv2.minMaxLoc(res)
    if score < ${p.tplThresh.toFixed(2)}:
        break
    found.append((x, y, score))
    res[max(0, y - th // 2):y + th // 2 + 1, max(0, x - tw // 2):x + tw // 2 + 1] = -1  # 非極大值抑制
for x, y, score in found:
    cv2.rectangle(img, (x, y), (x + tw, y + th), (11, 158, 245), 3)
print("相符數量：", len(found))`;
    case 'grabcut': {
      const g = p.gcRect || { x: 0.1, y: 0.1, w: 0.8, h: 0.8 };
      const bg = {
        transparent: `img = np.dstack([img, mask])  # 透明背景（請存成 PNG）`,
        white: `img = (img * (mask[:, :, None] / 255) + 255 * (1 - mask[:, :, None] / 255)).astype(np.uint8)`,
        blur: `bg = cv2.GaussianBlur(img, (0, 0), 14)
img = (img * (mask[:, :, None] / 255) + bg * (1 - mask[:, :, None] / 255)).astype(np.uint8)`,
        gray: `bg = cv2.cvtColor(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY), cv2.COLOR_GRAY2BGR)
img = (img * (mask[:, :, None] / 255) + bg * (1 - mask[:, :, None] / 255)).astype(np.uint8)`
      }[p.gcBg];
      return `# 步驟：GrabCut 去背（在最長邊 600px 的縮圖上計算，再放大遮罩）
H, W = img.shape[:2]
k = min(1.0, 600 / max(W, H))
small = cv2.resize(img, (round(W * k), round(H * k)), interpolation=cv2.INTER_AREA)
sh, sw = small.shape[:2]
rect = (round(${g.x.toFixed(4)} * sw), round(${g.y.toFixed(4)} * sh), round(${g.w.toFixed(4)} * sw), round(${g.h.toFixed(4)} * sh))
gc_mask = np.zeros((sh, sw), np.uint8)
cv2.grabCut(small, gc_mask, rect, np.zeros((1, 65), np.float64), np.zeros((1, 65), np.float64), ${p.gcIter}, cv2.GC_INIT_WITH_RECT)
mask = np.where((gc_mask == 1) | (gc_mask == 3), 255, 0).astype(np.uint8)
mask = cv2.resize(mask, (W, H), interpolation=cv2.INTER_LINEAR)
${bg}`;
    }
    case 'docscan': {
      const c = (p.docCorners || defaultDocCorners())
        .map(q => `(${q.x.toFixed(4)} * W, ${q.y.toFixed(4)} * H)`)
        .join(', ');
      return `# 步驟：文件掃描（四點透視變換）${p.docEnhance ? '＋ 自適應二值化' : ''}
H, W = img.shape[:2]
src = np.float32([${c}])  # 左上、右上、右下、左下
out_w = int(max(np.linalg.norm(src[0] - src[1]), np.linalg.norm(src[3] - src[2])))
out_h = int(max(np.linalg.norm(src[0] - src[3]), np.linalg.norm(src[1] - src[2])))
dst = np.float32([(0, 0), (out_w, 0), (out_w, out_h), (0, out_h)])
M = cv2.getPerspectiveTransform(src, dst)
img = cv2.warpPerspective(img, M, (out_w, out_h), borderMode=cv2.BORDER_REPLICATE)${
        p.docEnhance
          ? `
block = max(3, (max(out_w, out_h) // 40) | 1)
img = cv2.cvtColor(cv2.adaptiveThreshold(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY), 255,
                   cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY, block, 10), cv2.COLOR_GRAY2BGR)`
          : ''
      }`;
    }
    default:
      return '# 電腦視覺：未知模式';
  }
}

/** 依功能 key 取得對應的 Python 片段 */
function generateStagePythonSnippet(key, p) {
  if (key === 'vision') return pyVisionSnippet(p);
  if (key === 'filter') {
    const parts = [];
    if (p.filter.type !== 'none') parts.push(pyFilterSnippet(p.filter));
    if (!isColorIdentity(p.color)) parts.push(pyColorSnippet(p.color));
    return parts.join('\n\n') || '# 卷積濾鏡：無變化';
  }
  if (key === 'face') return pyFaceSnippet(p);
  return p.mode === 'dct' ? pyDctSnippet(p) : pyVisibleSnippet(p);
}

// ================================================================
// 3. 組合完整程式
// ================================================================

/** 上一次產生的程式碼，內容相同時不重新寫入畫面 */
let _lastPythonCode = '';

/** 組合「讀圖 → 依序套用勾選的功能 → 存檔 → 畫質指標」的完整程式，內容有變才更新畫面 */
function updatePythonCode() {
  const keys = state.order.filter(k => state.enabled[k]);
  const body = keys.length
    ? keys
        .map(
          (k, i) =>
            `# ── ${i + 1}/${keys.length}：${STAGE_DEFS[k].title}（${stageBriefSummary(k, cloneStageParams(k))}）──\n${generateStagePythonSnippet(k, cloneStageParams(k))}`
        )
        .join('\n\n')
    : '# 尚未套用任何效果（輸出＝原圖）';
  const code = `import os
import cv2
import numpy as np

img = cv2.imread(${pyStr(state.fileName)})
original = img.copy()  # 保留原圖，最後用來計算畫質指標

${body}

cv2.imwrite("output.png", img)

# ── 與原圖比較：MSE、PSNR、SSIM ──
out = img[..., :3] if img.ndim == 3 else cv2.cvtColor(img, cv2.COLOR_GRAY2BGR)
if out.shape == original.shape:
    mse = np.mean((original.astype(np.float64) - out.astype(np.float64)) ** 2)
    print(f"MSE : {mse:.2f}")
    print(f"PSNR: {cv2.PSNR(original, out):.2f} dB")
    try:
        from skimage.metrics import structural_similarity  # pip install scikit-image
        ssim = structural_similarity(cv2.cvtColor(original, cv2.COLOR_BGR2GRAY),
                                     cv2.cvtColor(out, cv2.COLOR_BGR2GRAY), data_range=255)
        print(f"SSIM: {ssim:.4f}")
    except ImportError:
        print("SSIM：需要先安裝 scikit-image（pip install scikit-image）")
else:
    print("輸出尺寸與原圖不同，無法計算 PSNR / SSIM")`;
  if (code !== _lastPythonCode) {
    document.getElementById('pythonCodeBlock').textContent = code;
    _lastPythonCode = code;
  }
}
