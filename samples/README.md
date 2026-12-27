# samples：範例圖片資料夾

這個資料夾中的圖片會出現在網頁左側的「範例圖片」；清單中的第一張是開啟網頁時預設載入的圖片。

## 新增或刪除圖片

把 PNG、JPG、WebP、GIF 或 BMP 圖片放進這個資料夾（或從這裡刪除），再 push 到 GitHub 即可：

- **GitHub Pages**：網頁會透過 GitHub API 讀取這個資料夾的檔案清單，新圖片會自動出現，刪除的圖片會自動消失。
  網站重新部署約需 1 分鐘；部署完成前，新圖片的縮圖會暫時隱藏。
- **本機伺服器**（`python -m http.server`、VS Code Live Server）：重新整理頁面就會出現。
- **直接雙擊開啟 index.html（`file://`）**：瀏覽器不允許讀取這個資料夾，請改用本機伺服器。

## 顯示名稱與標籤

沒有登記在 `samples.json` 的圖片，會以檔名作為名稱、不顯示標籤。要加上中文名稱與標籤：

1. 在專案根目錄執行 `python tools/update_samples.py`，新圖片會加入 `samples.json`。
2. 修改該圖片的 `name`（滑鼠停留時顯示的名稱）與 `tag`（縮圖左下角的標籤，例如「單人」「多人」）。

```json
{ "file": "my_photo.jpg", "name": "我的照片", "tag": "多人" }
```

`samples.json` 中的順序就是網頁上的顯示順序；沒有登記的圖片依檔名排在後面。

## 內建範例圖

10 張都是影像處理領域常用的真實測試圖，除了 `lighthouse_noise.png` 加上 6% 的椒鹽雜訊，其餘保持原樣。

| 檔案                   | 用途                                   | 來源與授權                                                                               |
| ---------------------- | -------------------------------------- | ---------------------------------------------------------------------------------------- |
| `portrait_red_hat.png` | 單人肖像：臉部偵測、浮水印             | Kodak 測試圖 04，供不受限使用                                                            |
| `cameraman.png`        | 灰階影像：邊緣偵測、銳化               | scikit-image，CC0（攝影：Lav Varshney）                                                  |
| `group_class57.png`    | 57 人合照：Haar 與 YuNet 比較、馬賽克  | MIT＋CMU 正面人臉測試集（Rowley, Baluja & Kanade, 1998），著作權屬原權利人，僅作教學示範 |
| `group_rafting.png`    | 小臉與側臉：調整最小偵測尺寸           | Kodak 測試圖 14，供不受限使用                                                            |
| `parrots.png`          | 色彩通道分割、HSV 色彩分割             | Kodak 測試圖 23，供不受限使用                                                            |
| `page.png`             | 光照不均的書頁：二值化、CLAHE          | scikit-image 內建測試圖                                                                  |
| `sudoku.png`           | 斜拍文件：文件掃描、透視校正、霍夫直線 | OpenCV 官方範例圖片                                                                      |
| `lighthouse_noise.png` | 椒鹽雜訊：中值濾波與高斯模糊比較       | Kodak 測試圖 21 加上雜訊                                                                 |
| `coins.png`            | 霍夫圓、輪廓、連通元件、範本比對       | scikit-image（布魯克林博物館館藏），無已知版權限制                                       |
| `moon.png`             | 低對比：直方圖等化、CLAHE              | scikit-image 內建測試圖                                                                  |

來源網址：[Kodak](https://r0k.us/graphics/kodak/)、[scikit-image](https://scikit-image.org/docs/stable/api/skimage.data.html)、[OpenCV](https://github.com/opencv/opencv/tree/4.x/samples/data)、[MIT＋CMU](https://www.cs.cmu.edu/~har/faces.html)

需要重新取得時，在專案根目錄執行（需要網路連線）：

```bash
pip install scikit-image numpy
python tools/fetch_samples.py
```

請注意：放進這個資料夾的圖片會公開在 GitHub 上。真實人物照片或他人的作品需確認有使用權，並在 README 註明來源。
