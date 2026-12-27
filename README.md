# 影像處理小程式

在瀏覽器中直接執行的影像處理網頁：卷積濾鏡、電腦視覺、臉部偵測與浮水印，打開網址就能用，不需要安裝。每個方法都能即時調整參數並附說明與對應的 Python 程式碼，也方便用來學習與複習。

- **執行網址**：https://c113151148-boop.github.io/image-processing-tool/
- **原始碼**：https://github.com/c113151148-boop/image-processing-tool
- **介紹文件**：[C113151148_鄭舒凡_影像處理小程式.pdf](C113151148_鄭舒凡_影像處理小程式.pdf)
- **介紹文件（雲端備份）**：https://drive.google.com/file/d/1LHMsNyPGXwYVmX04Sa0F3iEs-7ukKy64/view?usp=sharing
- **介紹影片**：https://youtu.be/U4EYITy4-w4
- **介紹影片（雲端備份）**：https://drive.google.com/file/d/1EbREsThcpJSkI3-MnhD4Q1BRl1GatXiw/view?usp=sharing

![主畫面](docs/screenshots/01_overview.jpg)

## 目錄

- [功能](#功能)
- [操作方式](#操作方式)
- [檔案架構](#檔案架構)
- [本機執行](#本機執行)
- [部署到 GitHub Pages](#部署到-github-pages)
- [新增範例圖片](#新增範例圖片)
- [程式碼格式與註解規範](#程式碼格式與註解規範)
- [使用技術、參考資料與授權](#使用技術參考資料與授權)

## 功能

| 分類       | 功能                                                                                                                                                                                          |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 卷積濾鏡   | 灰階、二值化、復古、負片、直方圖等化、CLAHE、HSV 色彩分割（吸管取色）、高斯／均值／中值／雙邊濾波、銳化、拉普拉斯、Sobel、八鄰域輪廓、Canny、浮雕、形態學、自訂卷積核；亮度／對比／飽和度微調 |
| 電腦視覺   | 輪廓偵測（計數、面積、外框）、連通元件、霍夫直線、霍夫圓、範本比對、GrabCut 去背、文件掃描（四點透視校正）                                                                                    |
| 臉部偵測   | Haar Cascade、YuNet（深度學習）兩種偵測器；方框標記、高斯模糊、像素馬賽克                                                                                                                     |
| 浮水印     | 顯式：單一位置、印章框、底部橫幅、斜向平鋪、密集網格、對角大字，可選字體、顏色、粗體、描邊、陰影，並可在預覽區直接拖曳、旋轉、縮放；隱式：DCT 頻域浮水印（文字或 32×32 圖章），即時解碼       |
| 檢視與分析 | 即時預覽、結果圖片、原圖、並排、拖曳對比；預覽縮放與平移；RGB／YUV／HSV 直方圖（縮放、下載）與通道分割；與原圖比較的 PSNR、SSIM、MSE                                                          |
| 輸入       | 上傳、拖放、Ctrl+V 貼上、範例圖片、即時攝影機（可切換鏡像）                                                                                                                                   |
| 輸出       | 下載 PNG／JPEG／WebP（可調品質並預估檔案大小），儲存前先顯示預覽確認；複製到剪貼簿；批次處理（每張圖片都有處理前後縮圖）打包 ZIP                                                              |
| 操作流程   | 上一步／下一步（Ctrl+Z／Ctrl+Y）、設定檔匯出入（JSON）、歷史紀錄還原、效果勾選與套用順序                                                                                                      |
| 說明       | 每個功能、模式，以及畫質指標、直方圖、色彩通道分割旁的「?」：停留顯示重點，點擊開啟說明視窗（上半部白話說明、下半部專業說明）；自動產生對應的 Python（OpenCV）程式碼                          |
| 介面       | 三種主題、右側功能區獨立捲動與收合、手機與平板版面                                                                                                                                            |

## 操作方式

1. **選擇圖片**：點左側的範例圖片，或按「上傳圖片」、把圖片拖進畫面、按 Ctrl+V 貼上。
2. **調整參數**：在右側切換分頁，點選模式卡片並調整參數，「即時預覽」會立刻顯示效果。不清楚的地方按標題旁的「?」。
3. **加入結果**：在右上方「結果圖片效果」勾選要保留的功能，拖曳 ⋮⋮ 可調整套用順序。
4. **確認與下載**：按「結果圖片效果」右上角的「下載結果圖片」，會下載只包含勾選效果的圖片；預覽區右上角的下載按鈕，則是下載目前檢視模式看到的圖片（例如「拖曳對比」會依當下的分隔位置輸出，不含分隔線）。直方圖與色彩通道分割圖也可以個別下載。每次下載前都會先顯示將儲存的圖片，按「下載」後才儲存，並以原圖解析度重新運算。
5. **批次處理與設定檔**：右上角「更多」選單可以把目前的效果一次套用到多張圖片，清單會顯示每張圖處理前後的縮圖，下載 ZIP 前也能逐張檢視；也可以匯出、匯入設定檔，保存整組參數。

| 霍夫圓偵測                                          | 文件掃描透視校正                             |
| --------------------------------------------------- | -------------------------------------------- |
| ![霍夫圓偵測](docs/screenshots/02_circles.jpg)      | ![文件掃描](docs/screenshots/03_docscan.jpg) |
| **YuNet 臉部偵測**                                  | **HSV 色彩分割**                             |
| ![YuNet 臉部偵測](docs/screenshots/04_dnn_face.jpg) | ![HSV 色彩分割](docs/screenshots/05_hsv.jpg) |

## 檔案架構

```
影像處理小程式/
├── index.html                     網頁入口：介面結構，並依序載入 css 與 js
├── README.md                      本說明檔
├── ARCHITECTURE.md                程式架構說明（處理流程、各檔案職責、設計細節）
├── .editorconfig                  編輯器設定：UTF-8、LF、縮排 2 格（Python 4 格）
├── .nojekyll                      讓 GitHub Pages 不經 Jekyll 處理，原樣提供所有檔案
│
├── css/
│   └── style.css                  所有樣式：三種主題的顏色變數、版面、各面板、對話框、手機版面
│
├── js/                            依載入順序排列（index.html 最下方的 <script>）
│   ├── state.js                   全域狀態、預設參數、濾鏡清單、參數快照
│   ├── algorithms.js              純像素運算：DCT 浮水印、卷積、點運算、色彩微調、直方圖
│   ├── vision.js                  電腦視覺：輪廓、連通元件、霍夫、範本比對、GrabCut、文件掃描
│   ├── stages.js                  管線階段：卷積濾鏡、臉部偵測、浮水印；參數簽章
│   ├── pipeline.js                處理流程：預覽來源、執行計畫、分段快取、排程、全解析度輸出
│   ├── renderer.js                畫面繪製：檢視模式、縮放、浮水印控制框、直方圖
│   ├── metrics.js                 畫質指標：MSE、PSNR、SSIM
│   ├── codegen.js                 產生對應的 Python（OpenCV）程式碼
│   ├── workflow.js                提示訊息、上一步／下一步、設定檔、下載格式與下載預覽、剪貼簿、批次處理、新手導覽
│   ├── help.js                    功能與模式的說明內容、停留提示、說明視窗
│   ├── panels.js                  功能區與側邊欄內容：效果清單、參數面板、歷史紀錄、範例圖庫
│   ├── ui.js                      使用者操作：控制項綁定、分頁、畫布互動、下載、主題、版面
│   └── main.js                    進入點：載入 OpenCV.js 與模型、影像來源、事件綁定、啟動
│
├── lib/
│   └── opencv.js                  OpenCV.js 4.10（WebAssembly，約 10 MB）
│
├── assets/models/
│   ├── haarcascade_frontalface_default.xml    Haar Cascade 臉部偵測模型
│   └── face_detection_yunet_2023mar.onnx      YuNet 臉部偵測模型
│
├── samples/
│   ├── README.md                  範例圖片資料夾說明
│   ├── samples.json               範例圖片的顯示名稱與標籤
│   └── *.png                      範例圖片（10 張影像處理常用的真實測試圖，來源見 samples/README.md）
│
├── tools/
│   ├── fetch_samples.py           從原始來源重新取得內建範例圖並寫入 samples.json
│   └── update_samples.py          依 samples/ 的實際內容更新 samples.json
│
└── docs/screenshots/              README 使用的截圖
```

## 本機執行

瀏覽器不允許以 `file://` 讀取模型與範例圖片，請用本機伺服器開啟：

```bash
python -m http.server 8000
```

然後開啟 http://localhost:8000 。也可以使用 VS Code 的 Live Server。

## 部署到 GitHub Pages

1. 建立 Public repository，上傳整個資料夾的內容（`index.html` 必須在 repository 根目錄）。
2. 到 Settings → Pages，Source 選 **Deploy from a branch**，Branch 選 `main`、資料夾選 `/(root)`，按 Save。
3. 等待 1～10 分鐘後，用無痕視窗開啟網址測試。之後每次 push，網站都會自動重新部署。

## 新增範例圖片

把圖片放進 `samples/` 再 push 即可，網站會自動出現新圖片，刪除的圖片也會自動消失：

- **GitHub Pages**：網頁會透過 GitHub API 讀取 `samples/` 的檔案清單，不需要修改 `samples.json`。
- **本機伺服器**：直接讀取資料夾列表，重新整理頁面就會出現。

想替圖片加上中文名稱與標籤時，執行 `python tools/update_samples.py`，再修改 `samples/samples.json` 中該圖的 `name` 與 `tag`。詳見 [samples/README.md](samples/README.md)。

## 程式碼格式與註解規範

- **縮排**：HTML／CSS／JavaScript 2 格、Python 4 格（見 `.editorconfig`）。
- **格式化**：JavaScript、CSS、HTML 以 Prettier 格式化（單引號、每行最多 120 字）；Python 以 Black 格式化（每行最多 110 字）。
- **檔頭**：每個檔案開頭說明「負責」的內容與「依賴」的檔案。
- **區段**：以編號的分隔線區分大項，例如：

  ```js
  // ================================================================
  // 3. 分段快取與執行
  // ================================================================
  ```

- **函式與頂層宣告**：每個函式都以 `/** ... */` 說明用途，必要時說明參數與回傳值；相關的常數可以連續宣告、共用上方一則說明。
- **行內說明**：`//` 寫在該行上方，不寫在行尾；一組相關的程式前空一行再加說明。
- **HTML 字串**：JavaScript 中的多行 HTML 比開頭那行多縮排 2 格，屬性太多時一個屬性一行（與 index.html 相同）；樣式一律寫在 CSS，不使用行內 `style`（初始隱藏的 `display: none` 與顏色樣本除外）。
- **CSS**：檔頭有目錄；後面的區段會針對前面的元件做細部調整（依順序覆寫），修改某個元件時請搜尋它的 class 名稱。

## 使用技術、參考資料與授權

- 前端：HTML、CSS、JavaScript（無框架、無建置步驟）
- 影像處理：[OpenCV.js](https://docs.opencv.org/4.x/d5/d10/tutorial_js_root.html) 4.10，Apache License 2.0
- Haar Cascade 模型：[OpenCV](https://github.com/opencv/opencv/tree/4.x/data/haarcascades)
- YuNet 模型：[OpenCV Zoo](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet)，MIT License
- SSIM 定義：Wang et al., _Image Quality Assessment: From Error Visibility to Structural Similarity_, IEEE TIP, 2004

**範例圖片來源**（各圖的用途見 [samples/README.md](samples/README.md)）

| 圖片                       | 來源                                                                                             | 授權                                 |
| -------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------ |
| 紅帽女士、泛舟、鸚鵡、燈塔 | [Kodak Lossless True Color Image Suite](https://r0k.us/graphics/kodak/)                          | 柯達公司釋出，供不受限使用           |
| 攝影師（Cameraman）        | [scikit-image](https://scikit-image.org/docs/stable/api/skimage.data.html)                       | CC0                                  |
| 古希臘硬幣                 | scikit-image（布魯克林博物館館藏）                                                               | 無已知版權限制                       |
| 月球表面、書頁             | scikit-image                                                                                     | 隨 scikit-image 散布的測試圖         |
| 數獨                       | [OpenCV 官方範例](https://github.com/opencv/opencv/tree/4.x/samples/data)                        | 隨 OpenCV 散布的範例圖               |
| 57 人合照（class57）       | [MIT＋CMU 正面人臉測試集](https://www.cs.cmu.edu/~har/faces.html)，Rowley, Baluja & Kanade, 1998 | 著作權屬原權利人，本專案僅作教學示範 |

## 使用之 AI 輔助工具

- Claude：用於程式除錯與修改、影片製作輔助。
- Gemini：用於理論查詢與學習。
