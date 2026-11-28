# Sign

手語／唇語 ⇄ 中文 即時溝通網頁。純前端，不需要伺服器，影像與聲音不會上傳。

## 本機執行
```
python -m http.server 8123
```
開 http://localhost:8123（Chrome 或 Edge；語音轉文字只有這兩個支援）。

## 建立「內建詞庫包」（讓所有人打開就能用）
1. 由**真正會台灣手語的人**，在「教學」分頁錄完常用詞（建議每詞 3 次以上；最好由多位不同的人、
   不同光線與角度各錄一輪，辨識才穩）。
2. 到「詞庫」分頁按「匯出備份」，得到 `sign-vocab.json`。
3. 多人錄的檔案可合併：每個檔案的 `clips` 陣列接在一起即可。
4. 把合併後的檔案改名為 `vocab/pack.json`，網站打開時會自動載入。

## 檔案
- `index.html` / `style.css` — 版面與樣式（含高對比、字級）
- `app.js` — 辨識、訓練、語音、詞庫邏輯
- `i18n.js` — 中文／English 介面文字
- `vocab/pack.json` — 內建詞庫包（目前是空的）

## 內建模型（🧠 內建模型分頁）
整合自 [Meganlin0000/taiwan-sign-language-recognition](https://github.com/Meganlin0000/taiwan-sign-language-recognition)（MIT）：
25 個台灣手語詞，瀏覽器內以 MediaPipe Holistic + LSTM（TensorFlow.js）辨識，影像不上傳。
詞：一起、他、你、你們、刷牙、去、同學、多、好、學、我、我們兩個、早安、朋友、洗臉、玩、畫畫、穿衣服、老師、聊天、讀書、起床、跑步、運動、開心。
- 檔案在 `vendor/tsl25/`（含原授權 `LICENSE` 與 `NOTICE.md`）；接線程式是 `tsl25.js`。
- 第一次使用會下載約 30 MB 的 MediaPipe Holistic（之後有快取）。
- 作者公布：4 位手語者訓練，換人時準確率約 62%～89%（平均約 77%）；不在詞表內的手勢也會被判成其中一個詞。

## 限制
只能辨識「已教過或內建詞庫裡」的詞，不是通用翻譯，也不能取代專業手語翻譯員。
