"""
================================================================
影像處理小程式 ─ tools/update_samples.py
----------------------------------------------------------------
負責：依 samples/ 資料夾的實際內容更新 samples/samples.json。
      新圖片自動加入（名稱預設為檔名），已刪除的自動移除，既有的 name、tag 保留。
用法：在專案根目錄執行  python tools/update_samples.py
說明：網站在 GitHub Pages 上會直接讀取 samples/ 的檔案清單，新圖片不需要這個工具也會出現；
      這個工具用來替圖片加上中文名稱與標籤（加入後再手動修改 samples.json）。
================================================================
"""

import json
import os

# 路徑與可接受的副檔名
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SAMPLES = os.path.join(ROOT, 'samples')
MANIFEST = os.path.join(SAMPLES, 'samples.json')
EXTS = ('.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp')

# ================================================================
# 1. 讀取現有清單（舊格式可能只是檔名字串）
# ================================================================

old = []
if os.path.exists(MANIFEST):
    with open(MANIFEST, encoding='utf-8') as f:
        old = [e if isinstance(e, dict) else {'file': e} for e in json.load(f)]
by_file = {e['file']: e for e in old}

# ================================================================
# 2. 比對資料夾：保留仍存在的項目（順序與 name、tag 不變），新圖片加在最後
# ================================================================

files = sorted(f for f in os.listdir(SAMPLES) if f.lower().endswith(EXTS))
result = [by_file[f] for f in [e['file'] for e in old] if f in files]
known = {e['file'] for e in result}
added = [f for f in files if f not in known]
for f in added:
    result.append({'file': f, 'name': os.path.splitext(f)[0], 'tag': ''})

# ================================================================
# 3. 寫回 samples.json 並列出異動
# ================================================================

with open(MANIFEST, 'w', encoding='utf-8') as f:
    json.dump(result, f, ensure_ascii=False, indent=2)
    f.write('\n')
removed = [e['file'] for e in old if e['file'] not in files]
print(f'共 {len(result)} 張；新增 {len(added)}：{added}；移除 {len(removed)}：{removed}')
