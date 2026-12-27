/**
 * ================================================================
 * 影像處理小程式 ─ js/state.js
 * ----------------------------------------------------------------
 * 負責：全域狀態 state、各功能的預設參數、濾鏡清單 FILTER_META，
 *       以及參數快照（上一步／下一步、設定檔、歷史紀錄共用同一格式）。
 * 依賴：無（第一個載入的檔案）
 * 提供：state、DEFAULT_*()、FILTER_META、captureParamsSnapshot()、applyParamsSnapshotToState() 等
 * ================================================================
 */

// ================================================================
// 1. 功能定義與預覽解析度
// ================================================================

/** 四個功能（管線階段）的顯示名稱；ALL_STAGES 為預設套用順序 */
const STAGE_DEFS = {
  filter: { title: '卷積濾鏡' },
  vision: { title: '電腦視覺' },
  face: { title: '臉部偵測' },
  watermark: { title: '浮水印' }
};

/** 四大功能的鍵，順序即預設的套用順序 */
const ALL_STAGES = ['filter', 'vision', 'face', 'watermark'];

/** 長邊超過 TRIGGER 時，預覽改用長邊 TARGET 的縮圖運算（下載時仍以原圖重算） */
const PREVIEW_TRIGGER_SIDE = 2000;
const PREVIEW_TARGET_SIDE = 1600;

/** 是否為手機或平板這類以手指操作的裝置（決定提示文字與把手的觸控範圍） */
const isTouchDevice = () => window.matchMedia('(hover: none)').matches;

// ================================================================
// 2. 各功能的預設參數（以函式回傳新物件，避免共用參照）
// ================================================================

/** 臉部偵測：偵測器（haar / dnn）、標記方式與偵測參數 */
const DEFAULT_FACE = () => ({
  detector: 'haar',
  scaleFactor: 1.1,
  minNeighbors: 4,
  minSize: 20,
  dnnScore: 0.8,
  mode: 'box',
  color: '#3b82f6',
  lineWidth: 3,
  showLabel: true
});

/** 卷積濾鏡：目前濾鏡、各濾鏡參數、自訂卷積核、CLAHE 與 HSV 分割設定 */
const DEFAULT_FILTER = () => ({
  type: 'none',
  simpleStrength: 50,
  kernelSize: 3,
  kernelMatrix: [0, 0, 0, 0, 1, 0, 0, 0, 0],
  normalizeKernel: false,
  medianSize: 5,
  bilateralSigma: 60,
  cannyLow: 60,
  cannyHigh: 150,
  morphOp: 'erode',
  morphSize: 5,
  morphTarget: 'color',
  threshVal: 128,
  claheClip: 3.0,
  claheTile: 8,
  hsv: { hMin: 0, hMax: 15, sMin: 80, sMax: 255, vMin: 60, vMax: 255, open: 3, close: 5, output: 'keep' }
});

/** 電腦視覺：分析模式與各模式參數；框選範圍與文件四角以「原圖比例 0～1」儲存 */
const DEFAULT_VISION = () => ({
  mode: 'contours',
  cannyLow: 50,
  cannyHigh: 150,
  lineThresh: 60,
  minLineLen: 60,
  maxLineGap: 10,
  circleMinDist: 40,
  circleParam2: 30,
  minRadius: 15,
  maxRadius: 100,
  binMode: 'otsu',
  binThresh: 128,
  binInvert: true,
  minArea: 300,
  showBoxes: true,
  showLabels: true,
  tplRect: null,
  tplDataUrl: null,
  tplThresh: 0.8,
  gcRect: null,
  gcIter: 3,
  gcBg: 'transparent',
  docCorners: null,
  docEnhance: false
});

/** 色彩微調：亮度、對比、飽和度（-100～100） */
const DEFAULT_COLOR = () => ({ brightness: 0, contrast: 0, saturation: 0 });

/** 浮水印：顯式（文字／Logo、排版、樣式）與隱式 DCT 的參數；位置 x、y 為原圖像素 */
const DEFAULT_WATERMARK = () => ({
  mode: 'visible',
  type: 'text',
  text: '影像處理小程式',
  fontSize: 32,
  color: '#ffffff',
  shadow: true,
  opacity: 0.8,
  rotate: 0,
  layout: 'single',
  x: 620,
  y: 490,
  snapEnable: true,
  guidesEnable: true,
  tileGap: 180,
  logoScale: 0.18,
  logoDataUrl: null,
  dctPayloadType: 'text',
  dctText: '影像處理小程式',
  dctAlpha: 28,
  dctStampBits: null,
  font: 'sans',
  bold: true,
  stroke: false
});

// ================================================================
// 3. 全域狀態
// ================================================================

/** 整個應用程式共用的狀態。參數改變後呼叫 requestRender() 重新運算畫面。 */
const state = {
  // 各功能參數；order 為結果圖片的套用順序
  filter: DEFAULT_FILTER(),
  color: DEFAULT_COLOR(),
  vision: DEFAULT_VISION(),
  face: DEFAULT_FACE(),
  watermark: DEFAULT_WATERMARK(),
  order: [...ALL_STAGES],

  // touched：使用者調整過的功能；enabled：已勾選加入結果圖片的功能
  touched: { filter: false, vision: false, face: false, watermark: false },
  enabled: { filter: false, vision: false, face: false, watermark: false },

  // 畫面與檢視
  activeTab: 'filter',

  // 檢視模式：live | result | original | sidebyside | split | dct_decode；拖曳對比的分隔位置
  viewMode: 'live',
  splitRatio: 0.5,

  // 對比檢視的左側：source（原圖）| prev（最後一個效果之前）；預覽縮放：'fit' 或倍率
  compareBaseline: 'source',
  isDraggingSplit: false,
  zoom: 'fit',

  // 直方圖：X 軸顯示範圍、對數刻度
  histRange: [0, 255],
  histLog: false,

  // 畫布點擊用途：'hsv'（吸管取色）或 null；DCT 解碼的來源圖片
  pickMode: null,
  dctDecodeSource: 'result',

  // 目前圖片
  hasImage: false,
  fileName: '',
  sourceDataUrl: null,
  activeSampleId: null,

  // 設定
  previewDownscale: true,

  // 下載格式（png | jpeg | webp）與品質（JPEG、WebP 使用）
  exportFormat: 'png',
  exportQuality: 0.92,

  // OpenCV.js 與臉部偵測模型的載入狀態
  cvReady: false,
  cascadeReady: false,

  // 臉部偵測模型：Haar 為 cv.CascadeClassifier；YuNet 為 cv.FaceDetectorYN（第一次選用時才載入）
  classifier: null,
  dnnDetector: null,
  dnnError: null,

  // 即時攝影機
  webcamActive: false,
  webcamMirror: true,
  webcamStream: null,
  webcamRafId: null,

  // 歷史紀錄（原始圖片／結果圖片）
  historyViewType: 'source',
  sourceHistory: [],
  resultHistory: [],
  activeHistoryId: null,

  // 畫布互動的暫存狀態（拖曳浮水印、框選、文件角點等），不存入快照
  ui: {
    isDraggingWm: false,
    dragOffsetX: 0,
    dragOffsetY: 0,
    activeGuides: {},
    wmFrame: null,
    wmXform: null,
    faceBoxes: [],
    hasDecodedResult: false,
    lastDecodeKey: '',
    rectDraft: null,
    dragCorner: -1
  }
};

// ================================================================
// 4. 濾鏡清單
// ================================================================

/**
 * 每個濾鏡的顯示名稱、是否為卷積核濾鏡、說明文字，以及是否需要 OpenCV.js。
 * isKernel = true 的濾鏡可在「卷積核矩陣編輯」中看到與修改實際的卷積核。
 */
const FILTER_META = {
  none: {
    short: '原圖',
    isKernel: false,
    noKernelReason: '此模式不進行空間卷積運算，因此不顯示「進階卷積核矩陣編輯」。',
    desc: '保持原圖，不做空間濾波；可搭配下方的色彩微調使用。'
  },
  gaussian: {
    short: '高斯模糊',
    isKernel: true,
    simpleLabel: '模糊柔和程度',
    desc: '高斯低通濾波：權重依二維常態分佈由中心向外遞減，能平滑高頻雜訊並保留自然過渡。'
  },
  box_blur: {
    short: '均值模糊',
    isKernel: true,
    simpleLabel: '平均模糊強度',
    desc: '空間平均濾波：鄰域內所有像素權重相同，運算快速，適合快速柔化背景。'
  },
  sharpen: {
    short: '銳化增強',
    isKernel: true,
    simpleLabel: '細節銳化強度',
    desc: '高頻細節增強：強化中心像素並減去周圍鄰居像素，凸顯物體輪廓與紋理清晰度。'
  },
  laplacian: {
    short: '拉普拉斯',
    isKernel: true,
    simpleLabel: '二階邊緣靈敏度',
    desc: '二階空間微分運算子：對灰階劇烈變化處產生強烈響應，適合偵測細微邊界。'
  },
  sobel_x: {
    short: 'Sobel 垂直',
    isKernel: true,
    simpleLabel: '垂直邊緣對比強度',
    desc: '水平方向一階梯度：計算左右像素亮度差，專門突顯影像中的垂直線條與邊界。'
  },
  sobel_y: {
    short: 'Sobel 水平',
    isKernel: true,
    simpleLabel: '水平邊緣對比強度',
    desc: '垂直方向一階梯度：計算上下像素亮度差，專門突顯影像中的水平線條與邊界。'
  },
  emboss: {
    short: '浮雕效果',
    isKernel: true,
    simpleLabel: '浮雕立體深度',
    desc: '方向性差分濾波：左上為負權重、右下為正權重，模擬側向光照產生的 3D 浮雕凹凸感。'
  },
  edge_detect: {
    short: '八鄰域輪廓',
    isKernel: true,
    simpleLabel: '輪廓偵測靈敏度',
    desc: '全方向高通濾波：同時考量上下左右與對角線共 8 個鄰居，提取完整的物體外輪廓。'
  },
  custom_kernel: {
    short: '自訂卷積核',
    isKernel: true,
    simpleLabel: '整體增益倍率',
    desc: '自由卷積實驗室：可展開下方「進階卷積核矩陣編輯」直接修改任意儲存格權重。'
  },
  median: {
    short: '中值濾波',
    isKernel: false,
    needsCv: true,
    noKernelReason:
      '中值濾波屬於非線性排序濾波（取視窗中位數），無法用單一固定權重的卷積核矩陣表示，因此隱藏進階卷積核編輯。',
    desc: '非線性排序濾波：取視窗內像素的中位數取代中心值，能有效消除胡椒鹽雜訊且不模糊邊緣。'
  },
  bilateral: {
    short: '雙邊磨皮',
    isKernel: false,
    needsCv: true,
    noKernelReason: '雙邊濾波會依每個像素的色彩差異動態調整權重，屬於非線性保邊演算法，因此不適用固定卷積核矩陣編輯。',
    desc: '保邊平滑濾波：同時考慮空間距離與色彩相似度，只平滑顏色相近區域、保留高對比輪廓。'
  },
  canny: {
    short: 'Canny 邊緣',
    isKernel: false,
    needsCv: true,
    noKernelReason:
      'Canny 是多階段流程（降噪 → 梯度 → 非極大值抑制 → 雙閾值追蹤），並非單次線性卷積，因此不提供卷積核矩陣編輯。',
    desc: '多階段最佳化邊緣偵測：經高斯降噪、梯度計算與雙閾值追蹤提取清晰線稿。'
  },
  morphology: {
    short: '形態學運算',
    isKernel: false,
    needsCv: true,
    noKernelReason:
      '侵蝕／膨脹／開閉運算屬於集合論極值運算（取鄰域最小或最大值），不同於加權求和的卷積核，因此不顯示卷積核編輯。',
    desc: '結構元素集合運算：侵蝕可消除小白點；膨脹可填補孔洞並加粗亮區線條。'
  },
  grayscale: {
    short: '經典灰階',
    isKernel: false,
    noKernelReason: '灰階轉換是逐像素的色彩通道加權換算，沒有空間鄰域卷積核，因此不提供進階卷積核編輯。',
    desc: '依據人眼視覺敏感度加權公式 Y = 0.299R + 0.587G + 0.114B 轉換為單通道灰階。'
  },
  threshold: {
    short: '全域二值化',
    isKernel: false,
    noKernelReason: '二值化屬於逐像素門檻判斷（大於門檻設白、否則設黑），無法以線性卷積核表示，因此不顯示卷積核編輯。',
    desc: '黑白分割：亮度大於設定閾值設為純白 (255)，其餘設為純黑 (0)。'
  },
  sepia: {
    short: '復古懷舊',
    isKernel: false,
    noKernelReason: '復古懷舊使用跨 RGB 通道的 3×3 色彩轉換矩陣，而非空間鄰域卷積核，因此不顯示空間卷積核編輯。',
    desc: '透過 3×3 RGB 線性色彩矩陣賦予影像溫暖的復古底片色調。'
  },
  invert: {
    short: '負片反相',
    isKernel: false,
    noKernelReason: '負片反相是逐像素計算 255 - pixel 的點運算，不涉及鄰域卷積核，因此不顯示進階卷積核編輯。',
    desc: '將每個像素通道計算 255 - pixel，產生底片反相效果。'
  },
  hist_eq: {
    short: '直方圖等化',
    isKernel: false,
    needsCv: true,
    noKernelReason: '直方圖等化是依整張圖的亮度分佈重新對應灰階值，屬於點運算，沒有空間卷積核。',
    desc: '把擠在一起的亮度值重新攤開到 0–255，讓整張圖的對比拉到最大；只調亮度（YCrCb 的 Y），顏色不變。'
  },
  clahe: {
    short: 'CLAHE 自適應',
    isKernel: false,
    needsCv: true,
    noKernelReason: 'CLAHE 是把影像切成小區塊各自做直方圖等化再平滑銜接，屬於區域點運算，沒有固定卷積核。',
    desc: '把影像切成小格各自等化，並限制對比放大上限，暗處細節會浮現，也不會像全域等化那樣過曝或放大雜訊。'
  },
  hsv_segment: {
    short: 'HSV 色彩分割',
    isKernel: false,
    needsCv: true,
    noKernelReason: 'HSV 色彩分割是逐像素判斷顏色是否落在範圍內，再用形態學整理遮罩，沒有卷積核。',
    desc: '轉到 HSV 色彩空間，只保留色相、飽和度、明度都落在範圍內的像素，再用開閉運算去掉雜點、補洞。可用吸管直接點選要保留的顏色。'
  }
};

// ================================================================
// 5. 通用工具
// ================================================================

/** 轉義 HTML 特殊字元，避免使用者輸入的文字被當成 HTML */
function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** DCT 圖章的位元陣列 ⇄ 字串（存入快照與設定檔時使用） */
function bitsToString(bits) {
  if (!bits) return null;
  let s = '';
  for (let i = 0; i < bits.length; i++) s += bits[i] ? '1' : '0';
  return s;
}

/** 把 "0101…" 字串轉回位元陣列（設定檔中的 DCT 圖章） */
function stringToBits(str) {
  if (!str) return null;
  const bits = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) bits[i] = str.charCodeAt(i) === 49 ? 1 : 0;
  return bits;
}

/** 以 dataURL 為鍵快取已載入的 Image（Logo、範本比對的範本圖共用） */
const logoImageCache = new Map();

/** 取得已解碼的 Logo 或範本圖片（尚未載入完成時回傳 null） */
function getLogoImage(dataUrl) {
  return dataUrl ? logoImageCache.get(dataUrl) || null : null;
}

/** 範本比對與 Logo 共用同一個圖片快取 */
const getCachedImage = getLogoImage;

/** 預先載入 Logo 圖片，完成後才重新運算，避免第一次繪製時沒有圖 */
function preloadLogo(dataUrl) {
  if (!dataUrl || logoImageCache.has(dataUrl)) return Promise.resolve();
  return new Promise(resolve => {
    const img = new Image();
    img.onload = () => {
      logoImageCache.set(dataUrl, img);
      resolve();
    };
    img.onerror = () => resolve();
    img.src = dataUrl;
  });
}

// ================================================================
// 6. 參數快照（上一步／下一步、設定檔、歷史紀錄）
// ================================================================

/** 複製單一功能目前的參數，用於產生快取簽章與批次處理 */
function cloneStageParams(key) {
  if (key === 'filter')
    return {
      filter: { ...state.filter, kernelMatrix: [...state.filter.kernelMatrix], hsv: { ...state.filter.hsv } },
      color: { ...state.color }
    };
  if (key === 'face') return { ...state.face };
  if (key === 'vision') return JSON.parse(JSON.stringify(state.vision));
  return { ...state.watermark, dctStampBits: bitsToString(state.watermark.dctStampBits) };
}

/**
 * 擷取所有功能的參數為可序列化的物件（version 5）。
 * 與 applyParamsSnapshotToState() 成對使用。
 */
function captureParamsSnapshot() {
  return JSON.parse(
    JSON.stringify({
      version: 5,
      order: state.order,
      touched: state.touched,
      enabled: state.enabled,
      filter: state.filter,
      color: state.color,
      face: state.face,
      vision: state.vision,
      watermark: { ...state.watermark, dctStampBits: bitsToString(state.watermark.dctStampBits) }
    })
  );
}

/**
 * 把快照寫回 state。缺少的欄位以預設值補齊，因此舊版設定檔也能匯入；
 * 不會切換分頁，也不會更換目前的圖片。
 */
function applyParamsSnapshotToState(snap) {
  if (!snap) return;
  const off = { filter: false, vision: false, face: false, watermark: false };
  state.touched = { ...off, ...(snap.touched || {}) };
  state.enabled = { ...off, ...(snap.enabled || {}) };
  const order = Array.isArray(snap.order) ? snap.order.filter(k => ALL_STAGES.includes(k)) : [];
  state.order = [...order, ...ALL_STAGES.filter(k => !order.includes(k))];
  const df = DEFAULT_FILTER();
  state.filter = {
    ...df,
    ...snap.filter,
    kernelMatrix: [...snap.filter.kernelMatrix],
    hsv: { ...df.hsv, ...((snap.filter || {}).hsv || {}) }
  };
  state.vision = { ...DEFAULT_VISION(), ...(snap.vision || {}) };
  state.color = { ...DEFAULT_COLOR(), ...snap.color };
  state.face = { ...DEFAULT_FACE(), ...snap.face };
  state.watermark = {
    ...DEFAULT_WATERMARK(),
    ...snap.watermark,
    dctStampBits: stringToBits(snap.watermark.dctStampBits)
  };
}
