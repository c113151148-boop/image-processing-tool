"""
================================================================
影像處理小程式 ─ tools/fetch_samples.py
----------------------------------------------------------------
負責：取得 samples/ 中的內建範例圖，並寫入 samples/samples.json（名稱與標籤）。
      圖片都是影像處理領域常用的真實測試圖，來源與授權見 samples/README.md。
用法：在專案根目錄執行  python tools/fetch_samples.py [輸出資料夾，預設 samples]
需求：pip install scikit-image numpy（需要網路連線）
說明：除了椒鹽雜訊圖是在原圖上加入雜訊，其餘圖片都保持原樣；
      雜訊使用固定亂數種子，重新執行會得到完全相同的圖片。
================================================================
"""

import io
import json
import os
import sys
import urllib.request

import numpy as np
from skimage import data, io as skio

# ================================================================
# 1. 圖片來源
# ================================================================

OUT = sys.argv[1] if len(sys.argv) > 1 else 'samples'
RAW = 'https://raw.githubusercontent.com'
KODAK = f'{RAW}/MohamedBakrAli/Kodak-Lossless-True-Color-Image-Suite/master/PhotoCD_PCD0992'
OPENCV = f'{RAW}/opencv/opencv/4.x/samples/data'
OPENCV_EXTRA = f'{RAW}/opencv/opencv_extra/4.x/testdata/cv/cascadeandhog/images'


def download(url):
    """下載圖片並讀成 numpy 陣列"""
    with urllib.request.urlopen(url, timeout=60) as res:
        return skio.imread(io.BytesIO(res.read()))


def salt_pepper(img, amount=0.06, seed=7):
    """加入椒鹽雜訊：隨機挑選 amount 比例的像素，一半設為白色、一半設為黑色"""
    rng = np.random.default_rng(seed)
    r = rng.random(img.shape[:2])
    out = img.copy()
    out[r < amount / 2] = 0
    out[r > 1 - amount / 2] = 255
    return out


# ================================================================
# 2. 範例圖清單（順序即網頁上的顯示順序）
# ================================================================

# 每一項：檔名、顯示名稱、標籤、取得圖片的函式
SAMPLES = [
    ('portrait_red_hat.png', '紅帽女士（Kodak 04）', '單人', lambda: download(f'{KODAK}/04.png')),
    (
        'group_class57.png',
        '團體合照（MIT+CMU 人臉測試集）',
        '多人',
        lambda: download(f'{OPENCV_EXTRA}/class57.png'),
    ),
    ('group_rafting.png', '泛舟（Kodak 14）', '多人', lambda: download(f'{KODAK}/14.png')),
    ('parrots.png', '鸚鵡（Kodak 23）', '色彩', lambda: download(f'{KODAK}/23.png')),
    ('moon.png', '月球表面（低對比）', '增強', data.moon),
    (
        'lighthouse_noise.png',
        '燈塔＋椒鹽雜訊（Kodak 21）',
        '去噪',
        lambda: salt_pepper(download(f'{KODAK}/21.png')),
    ),
    ('coins.png', '古希臘硬幣', '分析', data.coins),
    ('sudoku.png', '斜拍的數獨（OpenCV）', '文件', lambda: download(f'{OPENCV}/sudoku.png')),
    ('page.png', '光照不均的書頁', '文件', data.page),
    ('cameraman.png', '攝影師（Cameraman）', '灰階', data.camera),
]

# ================================================================
# 3. 儲存圖片並寫入 samples.json
# ================================================================

os.makedirs(OUT, exist_ok=True)
entries = []
for file, name, tag, load in SAMPLES:
    img = load()
    skio.imsave(os.path.join(OUT, file), img, check_contrast=False)
    entries.append({'file': file, 'name': name, 'tag': tag})
    print(f'{file:<24}{img.shape[1]}×{img.shape[0]}  {name}')

with open(os.path.join(OUT, 'samples.json'), 'w', encoding='utf-8') as f:
    json.dump(entries, f, ensure_ascii=False, indent=2)
    f.write('\n')
print(f'完成：{len(entries)} 張範例圖與 samples.json')
