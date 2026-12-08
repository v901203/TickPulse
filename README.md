# 盤勢 Pulse

使用 KLineChart 9.8.12 的多市場看盤網站與 PWA。台股、美股和加密資產皆使用內建示範資料。

## 本機啟動

從這個目錄執行 `python -m http.server 8765 --directory dist`，再開啟 <http://localhost:8765>。部署時可直接使用 `dist/`，其中已包含圖表引擎。PWA 需要 HTTPS 或 localhost。在手機瀏覽器的選單選擇加入主畫面或安裝應用程式。

自選清單儲存在目前瀏覽器。CSV 匯出目前商品與週期的 OHLCV。切換商品或週期會清除目前畫線。
