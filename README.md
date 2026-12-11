# Usage Tracker for Gemini

一個輕量、免 API Key 的 Chrome Extension（Manifest V3），在 **Gemini 網頁版（`gemini.google.com`）** 側邊欄與輸入框即時顯示 **5 小時滑動窗口**與**每週上限**的已用百分比及重設倒數。

> **Disclaimer:** This is an independent, unofficial extension and is not affiliated with, endorsed by, or sponsored by Google LLC.

## 功能特色

- **側邊欄「用量」卡片**：固定在側邊欄「顯示更多」與「筆記本」之間，即時顯示 `5 小時` 與 `每週` 百分比、進度條、重設倒數、手動重新整理（↻）與快捷設定（⚙）；側邊欄收合時自動隱藏。
- **可選輸入框下方進度條**：預設關閉，可在設定開啟；開啟後於輸入框正下方顯示精簡進度條與重設倒數。
- **即時自動更新**：監聽 Gemini 回覆完成事件，每次回答結束後自動刷新，並支援背景定時輪詢（預設每 1 分鐘）。
- **多帳號 `/u/<N>/` 獨立追蹤**：自動跟隨目前分頁的 `/u/0/`、`/u/3/` 等路徑分開記錄各帳號配額，不互相覆蓋。
- **自動跟隨深／淺色主題**：依目前頁面背景自動切換深淺色配色。
- **零外部連線、零資料收集**：所有請求皆同源直連 `gemini.google.com`，詳見 [PRIVACY.md](PRIVACY.md)。

## 安裝方式（載入未封裝擴充功能）

1. Clone 本 repo：
   ```bash
   git clone https://github.com/andywpt/usage-tracker-for-gemini.git
   ```
2. 在 Chrome 開啟 `chrome://extensions/`
3. 開啟右上角 **「開發人員模式」**
4. 點擊左上角 **「載入未封裝項目」**，選擇 `usage-tracker-for-gemini` 資料夾
5. 開啟或重新整理 `https://gemini.google.com/` 即可看到側邊欄的「用量」區塊

## 開發與測試

```bash
node tests/quota-parser.test.js
```

## License

[MIT](LICENSE)
