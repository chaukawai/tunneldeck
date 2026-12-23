# TunnelDeck 快速回報同收件設定

未設定收件網址時使用離線回報。喺左下角揀 **Report a problem**，或者喺錯誤訊息旁按 **Report now**，檢查、修改或刪除自動填好嘅錯誤摘要。可以只打字、只貼圖，亦可以兩樣一齊。**Include error log** 預設關閉。按 **Save ZIP…** 自行選擇儲存位置，再用電郵或通訊軟件分享。設定收件網址並重新打包後，亦可以按 **Send report** 將回報送到支援團隊嘅私人 Google Drive。開啟表格、預覽同另存 ZIP 都唔會送出回報。

亦可以直接由 Finder 或檔案總管拖圖片到 **Report a problem** 開啟草稿。表格開啟後，將圖片拖入回報視窗，見到 **Release to attach** 就可以放手。檢查縮圖，撳右上角 × 可以移除。只拖入網址唔會下載圖片，請先複製圖片再貼上，或者拖入本機圖片檔。

## 離線檔案安全

- 接受輸入或貼上嘅純文字，以及 PNG、JPEG（包括 JPG）、WebP、GIF、BMP 同 AVIF 圖片。可以揀檔、拖放或貼圖，每份回報最多三張。HEIC 同 HEIF 相片請先轉成 PNG 或 JPEG。唔接受文字檔附件、文件、SVG、壓縮檔或可執行檔。
- 程式會核對圖片類型同檔頭，喺隔離嘅顯示程序解碼，再由主程序用像素重新編碼。離線 ZIP 入面嘅 JPEG 會存成 `.jpg`，其餘支援嘅圖片會存成 `.png`。動畫只會保留第一格，透明位置會鋪上白底。唔會複製原檔、原檔名或相機位置資料。
- 匯出圖片會按次序命名，例如 `screenshot-1.png` 同 `screenshot-2.jpg`。有描述先會產生 `report.txt`，自行勾選後先會附上 `error-log.txt`。裝置同路由摘要只屬於可選記錄。
- ZIP 冇加密。分享前檢查文字、截圖同記錄，尤其係截圖入面嘅密碼、個人資料、連結同 QR code。圖片解碼仍有風險，請保持系統同程式更新。收到外來 ZIP 時，唔好執行額外程式或跟隨可疑連結。參考 [OWASP 檔案處理指引](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html)。


## 啟用 Google Drive 收件

使用者按 **Send report** 後，App 會將文字、重新編碼嘅圖片同用戶揀選嘅錯誤記錄傳到 Google Apps Script。用戶唔使登入 Google。收件端用自己嘅授權建立 Drive 檔案。App 只包含公開提交網址，唔會收到支援團隊嘅 Drive 憑證。

### 1. 準備獨立收件夾

1. 用通知收件人嘅帳戶喺 [Apps Script](https://script.google.com/home) 建立獨立專案。保留預設 Google Cloud 專案，唔好接駁發版用嘅 OAuth 專案。建議用專用收件帳戶。
2. 將 [Receiver.gs](Receiver.gs) 內容放入 `Code.gs`。喺 **Project Settings** 開啟顯示 `appsscript.json`，再將 [appsscript.json](appsscript.json) 貼入同名檔案。呢份設定會啟用 [Drive API v3](https://developers.google.com/apps-script/guides/services/advanced)。如果用自訂 Cloud 專案，須喺該專案另外啟用 Drive API。
3. 喺編輯器執行 `setup`，核對授權。收件端使用 [drive.file](https://developers.google.com/workspace/drive/api/guides/api-specific-auth) 建立同管理獲授權檔案，另外要讀取執行人電郵地址同[寄通知電郵](https://developers.google.com/apps-script/reference/mail/mail-app)。請勿加入正式發版帳戶嘅 token 或 OAuth JSON。
4. 執行記錄會列出新建嘅 **TunnelDeck reports** 私人資料夾連結。保留喺自己嘅雲端硬碟，唔好分享或放入公開發版目錄。收件端會拒絕寫入共用、已移去垃圾桶或唔屬於自己嘅收件夾。

### 2. 開放提交

只有準備接受匿名回報先做呢一步。任何取得網址嘅人都可以透過收件端提交資料，亦可以消耗配額。網址可以從 App 取出，唔可以當成密碼。程式唔提供列出或下載回報嘅功能。

依照 [Google Web Apps 部署說明](https://developers.google.com/apps-script/guides/web)，選擇 **Deploy → New deployment → Web app**。執行身分揀 **Me**，存取權揀 **Anyone**。如果機構政策唔容許匿名存取，請保留離線模式。複製呢個專案嘅 `/exec` 網址。

### 3. 設定並打包

喺專案根目錄執行以下指令，將範例網址換成自己嘅部署網址。

```bash
npm run reports:configure -- "https://script.google.com/macros/s/DEPLOYMENT_ID/exec"
```

指令會以 GET 檢查收件端有冇回覆就緒，唔會提交報告或寄信。通過後會喺 `.env.local` 儲存 `TUNNELDECK_REPORT_URL`，保留原有發版設定。就緒回覆唔能夠證明收件人身分，請只使用自己部署嘅網址。環境變數會優先於檔案設定。

- 用 `npm run desktop:dev` 開啟開發版，經收件人同意後先用假資料試送。確認回條嘅 12 位編號、Drive 子資料夾同電郵一致。記錄預設關閉，勾選後再試一次。可另試關閉網絡，確認失敗時保留草稿同 **Save ZIP…**。
- 用部署管理嘅 **預演** 檢查回報模式，再用 **只打包** 準備 macOS 同 Windows 版。已經打包嘅離線安裝檔唔會自動改變。如果本機已有唔同設定嘅待發版本，部署會停止。可先用 `npm version patch --no-git-tag-version` 準備新版本號，再重新預演同打包。
- 每份回報存放喺 `TunnelDeck reports / UTC日期 回報編號`，按內容建立 `report.txt`、`screenshot-1.jpg` 等圖片同自選嘅 `error-log.txt`。唔會上載 ZIP。
- 儲存完成先會通知執行 `setup` 嘅帳戶。電郵只包含編號同私人資料夾連結。通知失敗會記錄警告，回報仍會保留。用戶收到編號代表已儲存。網絡中斷後重試可能會有重複回報。

## 收件限制及停用

- 文字最多 3,000 字元。用戶應先檢查內容同截圖有冇敏感資料。程式會攔截部分常見金鑰格式，唔會辨識圖片文字。
- 詳細記錄預設關閉。按 **Preview** 可以檢查已過濾嘅純文字，包括版本、平台、架構、路由模式、狀態、最多 12 次最近操作錯誤，以及 `wireproxy.log` 最後 32 KiB 內最近 12 個警告或錯誤。程式按預定類別整理，唔會附加原始日誌、VPN 設定或檔案路徑。
- App 會將上傳圖片轉成 JPEG，長邊最多 1,920 像素，每張最多 1.5 MB。收件端會檢查大小同格式，再經 [Google 圖片轉換](https://developers.google.com/apps-script/reference/base/blob) 轉成 PNG 同重新輸出 JPEG，每張輸出上限 2.5 MB。圖片轉換失敗會拒收，唔會保存原檔。
- 每次請求最多 6.1 MB，每個 UTC 日最多 30 次通過初步格式檢查嘅提交。轉換或寫入失敗亦會佔用名額。限額無法阻止所有濫用，請定期檢查儲存空間同清理回報。
- 如要即時停止收件，喺 Apps Script 嘅 **Manage deployments** 封存部署。執行 `npm run reports:configure -- --offline` 並重新打包可令往後版本只提供 **Save ZIP…**。舊版本仍然持有原本嘅網址。
