# moy-treasury
Moy's Private Investment &amp; Research Office

[V0.6 研究引擎、資料涵蓋與驗證說明](RESEARCH.md)

## V0.3 官方收盤價

持股頁的「更新持股收盤價與損益」會下載本站的 `data/tw-quotes.json`，
並更新目前帳本的持股估值與未實現損益。個股研究、交易與期初持股表單可用代號查名稱。
帳本與交易資料使用原有瀏覽器儲存格式，行情請求只下載公開 JSON。

- 上市採用 [TWSE 上市個股日成交資訊](https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL)。
- 上櫃採用 [TPEx 上櫃股票收盤行情](https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes)。
- 代號以字串保存。涵蓋兩個來源收錄的台股與 ETF，排除一般六位數權證代號。
  無收盤價時仍可查名稱，持股維持原報價。同一畫面可能有不同交易日，來源與日期逐筆顯示。
- 兩交易所發布時間不同。休市日沿用各市場最近成功取得的交易日，畫面顯示的價格為官方收盤價。
  排程或來源延遲會延後更新，且無法交易的標的可能暫無收盤價。

## 更新與部署

使用 Python 3.12 執行 `python scripts/update_quotes.py` 可更新公開資料。
兩市場都通過格式、交易日、代號唯一性與完整性驗證後才原子替換檔案。
遇到歷史日期回退、超過十四天的來源日期、截斷資料或連線失敗時，保留最後有效檔案並回報失敗。

合併後，請在儲存庫 Settings → Pages → Build and deployment 將 Source 選為 **GitHub Actions**。
工作流程在同一次執行內更新資料、提交公開 JSON、打包並直接部署 Pages，
最後從正式站下載 JSON 比對 SHA-256。這樣部署不依賴機器人提交觸發下一個工作流程。
需要允許工作流程提交公開 JSON 到 `main`，以及允許 `main` 部署至 `github-pages` 環境。
週一至週五台灣時間 19:23 與週一至週六 08:23 排程，也可以手動執行。
Pull Request 僅執行檢查。

`python -m unittest discover -s tests` 驗證市場日期、代號與價格格式，以及失敗後保留快照。
