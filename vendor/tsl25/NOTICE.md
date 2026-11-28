# 內建 25 詞模型（Built-in 25-word model）

來源：https://github.com/Meganlin0000/taiwan-sign-language-recognition （MIT License, © 2026 林欣頤）
取用檔案：`model/`（模型與標籤）、`preprocess.js`、`continuous-core.js`、`recognition-core.js`（原樣）、
`inference-worker.js`（改 TensorFlow.js 載入方式與模型路徑，見檔頭）。授權全文見 `LICENSE`。

作者說明的限制：只有 25 個詞、4 位手語者、跨人平均約 77%、封閉詞表（不在詞表內的手勢也會被判成其中一個詞）、
示範未經手語老師審核。Sign 的使用者介面中也標示了這些限制。
