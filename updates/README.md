# 用公司 Google Drive 發佈 TunnelDeck 更新

## 第一次設定

公司帳戶要容許「知道連結嘅任何人」以「檢視者」身分下載檔案。知道連結嘅公司以外人士都可以下載，所以只分享發版檔案，唔好放 VPN 設定、私鑰、內部記錄或者其他公司資料。詳情見 [Google Drive 分享設定](https://support.google.com/drive/answer/2494822?hl=zh-HK)。

```text
TunnelDeck/
├── latest.json
└── releases/
    └── 0.3.2/
        ├── TunnelDeck-0.3.2-universal.dmg
        └── TunnelDeck Setup 0.3.2.exe
```

1. 第一次用現有發版金鑰建立已簽名嘅初始清單。如果已經有 `dist/drive/TunnelDeck/latest.json`，跳過呢步。
   ```bash
   npm run desktop:release -- starter --output dist/drive/TunnelDeck
   ```
2. 將呢份 `latest.json` 原樣上載到 Drive，保留 JSON 格式。初始清單只公布目前版本，0.3.2 可以即時用佢驗證連結同顯示已經係最新版。複製呢份檔案嘅分享連結。唔好用資料夾連結。
3. 想同事免貼連結，就喺發版機設定一次預設 URL，再打包。以下 `LATEST_JSON_FILE_ID` 代表上一步取得嘅真實 ID。建議直接用整條分享連結，包括 Drive 提供嘅 `resourcekey`。
   ```bash
   ./tunnelctl set-update-url 'https://drive.google.com/file/d/LATEST_JSON_FILE_ID/view?usp=sharing'
   npm run desktop:build:all
   ```
   設定只寫入本機 `.env.local`。如用 CI，設定 `TUNNELDECK_UPDATE_MANIFEST_URL`。打包會將預設連結同公鑰放入 App。分享連結可以由安裝包讀到，請勿放任何私人登入資料。
4. 想用 **Update & restart**，要先裝一次 0.3.4 或以上版本。0.3.2 同 0.3.3 只會下載同打開安裝程式，最後一步仍要手動完成。有預設 URL 時，撳左上角 **Check for updates** 即可。冇預設 URL 時，第一次撳會要求貼上 `latest.json` 連結。按 **Save and check**，App 驗簽成功先會儲存。之後用旁邊嘅連結圖示換來源。曾覆寫預設值嘅用戶可以撳 **Use default link** 還原。App 亦會喺啟動時同每隔 24 小時檢查。

## 一鍵發佈

喺發版 Mac 嘅專案根目錄執行。需要本機簽署金鑰、Node.js、已安裝嘅專案依賴同 rclone（可用 `brew install rclone`）。首次設定時，將 `TUNNELDECK_RELEASE_FOLDER_URL` 指向同時包含 `releases` 同 `latest.json` 嘅上層資料夾，將 `TUNNELDECK_UPDATE_MANIFEST_URL` 指向同一個已簽署嘅 `latest.json`。兩條連結可放喺本機 `.env.local`。

### 用部署選單

雙擊 [`menu`](../menu)，揀 **部署管理（Google Drive）…**。亦可以執行 `./menu deploy` 或 `npm run deploy:menu` 直入。視窗會顯示本機版本、實際使用嘅 Node.js 版本同 Drive 授權狀態。首次啟動會用 Xcode Command Line Tools 編譯本機 SwiftUI 視窗，之後會沿用。編譯唔到會退回簡易選單。

選單同 `npm run deploy` 會根據 `package.json` 嘅版本要求自動揀 Node.js 同配對嘅 npm。優先用 NVM 已安裝嘅最新可用 24.x，再檢查 Homebrew、PATH 同其他已安裝版本。只影響今次操作，唔會下載 Node.js 或改全機預設。

| 操作 | 會做咩 |
| --- | --- |
| 預演 | 讀取已簽署嘅線上版本，列出目標版本同兩個檔名。有現成安裝檔就會核對。 |
| 匯入 OAuth JSON | 只儲存所選 Google 電腦版用戶端嘅 ID 同 Secret。匯入後要再登入。 |
| 轉用 drive.file | 撤銷此帳戶對舊版專用專案嘅授權，再登入同揀選發版項目。 |
| 登入 Google／檢查連線 | 首次開啟 Google Picker，之後用原有授權核對發版項目同編輯權限。 |
| 重新授權 | 再次開啟 Google Picker。取消或驗證失敗會保留本機原有嘅指定檔案設定。 |
| 只打包 | 會讀取線上版本，確認後按需要更新本機版本、執行測試同準備安裝檔。唔會登入或上載。 |
| 顯示安裝檔 | 核對本機目前版本嘅 DMG 同 EXE，然後用 Finder 打開該版本嘅資料夾。 |
| 正式發佈 | 填更新內容或留空，確認版本同檔名後一鍵完成測試、打包、上載同發佈。唔需要預先執行其他選項。 |

正式發佈最後一步預設係「取消」。確認前取消會返回選單。只有確認「正式發佈」先會上載安裝檔同更新 `latest.json`。

### Google Drive 指定檔案授權

可以沿用同一個 Google 帳戶。工具只要求 [`drive.file`](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)，可管理用戶揀選同程式建立嘅項目。每次登入同自動續期都會檢查 Google 回傳嘅權限，收到其他範圍會停止操作。

**由舊版轉換**　確認舊用戶端屬於發版專用 Google Cloud 專案，並啟用 [Google Picker API](https://console.cloud.google.com/apis/library/picker.googleapis.com)。喺部署管理按 **轉用 drive.file**，再按 **撤銷並重新登入**。此操作會[撤銷同一帳戶對原專案全部用戶端嘅授權](https://developers.google.com/identity/protocols/oauth2/native-app#tokenrevoke)，保留專用用戶端設定。取消新登入唔會恢復已撤銷嘅授權。舊版共用 rclone 用戶端需要先喺 [Google 帳戶](https://myaccount.google.com/connections) 移除舊授權，確認後移走 `~/.tunneldeck/drive/rclone.conf`，再匯入專用用戶端。

**首次設定**

1. 喺專用 Google Cloud 專案啟用 [Google Drive API](https://console.cloud.google.com/apis/library/drive.googleapis.com) 同 [Google Picker API](https://console.cloud.google.com/apis/library/picker.googleapis.com)。Google Auth Platform 存取範圍只選 `https://www.googleapis.com/auth/drive.file`。公司內部使用可揀 Internal。
2. 在 [用戶端](https://console.cloud.google.com/auth/clients) 建立 **電腦版應用程式** OAuth 用戶端。下載 JSON，喺部署管理按 **匯入 OAuth JSON…**。已轉換專用用戶端可跳過呢步。
3. 按 **登入 Google**，用有發版編輯權限嘅帳戶登入。喺 [Google Picker](https://developers.google.com/workspace/drive/picker/guides/desktop-mobile-picker) 同時揀 `releases` 資料夾同原本嘅 `latest.json`，再按 **插入 2 個項目**。登入等候最多五分鐘。工具會比對公開資料夾嘅項目 ID、檔案類型同編輯權限，核對成功先保存授權。
4. 按 **檢查連線** 可確認自動續期同編輯權限，唔會上載。換帳戶、撤銷授權或改咗發版項目 ID 後可按 **重新授權**。

已匯入嘅用戶端暫存喺 `~/.tunneldeck/drive/desktop-client.json`。成功後，專用 OAuth 用戶端同更新權杖會存喺同一目錄嘅 `drive-file.json`，只有本機擁有者可以讀寫。rclone 只會收到短期存取權杖。請保護本機檔案同下載嘅原始 JSON，唔好上載或分享。

### 用命令列

```bash
npm run deploy -- --dry-run
```

預演只會讀公開版本同檢查本機待發佈檔案，唔會登入、改版本、打包、簽署或上載。確認版本後，執行以下正式指令。更新內容可省略，最長 300 字元。

```bash
npm run deploy -- "支援 macOS 全機 VPN、拖放圖片回報同新版提示"
```

### 授權同重試

命令列可用 `npm run deploy -- --login` 登入或檢查連線，`npm run deploy -- --reconnect` 會重新開啟 Picker。由舊版專用用戶端轉換可用 `npm run deploy -- --migrate-drive`，會立即撤銷舊專案授權。呢三條指令都唔會發佈。

安裝檔會按版本改名。工具會喺已授權嘅 `releases` 建立版本資料夾及兩個新檔案，同時按固定檔案 ID 更新 `latest.json`，正常升版毋須再次揀選。手動上載嘅舊版本可能唔會出現喺授權清單。工具會同公開資料夾比對目標版本，如發現同名但無權存取嘅版本會停止。

1. 指令會驗證公開清單、核對 Drive 上原有 `latest.json` 嘅檔案 ID，再跑測試。本機版本同線上一樣時會自動升一個修訂版，更新 `package.json` 同 lockfile，唔會建立 Git commit 或 tag。線上版本較新就會停止。
2. 未打包嘅版本會建立 macOS 通用版同 Windows x64 安裝檔。已有待發佈版本就會核對安裝檔雜湊、程式碼同設定，再沿用已打包檔案。若待發佈版本已過時，可以先執行 `npm version patch --no-git-tag-version` 再發佈。
3. 只會逐個上載指定版本嘅 DMG 同 EXE。兩個檔案通過匿名下載、大小同 SHA-256 核對後，先會簽署清單，再次核對線上版本，更新原有 `latest.json`，最後讀返公開清單驗簽。工具唔會更改分享權限或同步整個資料夾。
4. 如有中斷，先預演確認公開版本。若仍然顯示原本版本，修正問題後再執行同一條發佈指令。相同嘅安裝檔可以重用，內容唔同嘅檔案會被拒絕覆寫。如果線上已經係目標版本，毋須再發佈，否則會升多一版。

## 手動發佈下一版

先升級 `package.json` 同 lockfile 嘅版本再打包。以下命令用目前專案版本。唔好用同一版本發佈唔同內容。初次建立嘅測試範例同正式內置預設連結嘅版本應分開存放。

### 設定一次，自動按版本搵安裝檔

將 `FOLDER_ID` 換成公司 Drive 上層 `releases` 或 `TunnelDeck` 嘅資料夾 ID。亦可以直接貼整條分享連結。發版工具只會將設定儲存喺本機 `.env.local`，CI 可以用 `TUNNELDECK_RELEASE_FOLDER_URL`。用戶端仍然只會讀取原本嘅 `latest.json` 檔案連結。

```bash
npm run desktop:release -- set-folder --folder-url 'https://drive.google.com/drive/folders/FOLDER_ID'
```

### 每次發版

1. 喺發版機準備乾淨嘅輸出目錄。工具只複製指定嘅兩份安裝檔，遇到重複版本會停止。
   ```bash
   npm run desktop:release -- stage --installers dist/desktop --output dist/drive/TunnelDeck
   ```
2. 將新嘅 `releases/版本號/` 上載到 Drive，保留版本同檔名。確認資料夾同兩個安裝檔都可以免登入存取。
3. 執行以下命令。工具會按 `package.json` 嘅版本搵同名資料夾，再核對兩個公開下載嘅大小同 SHA-256。驗證成功先會用 Ed25519 簽署並更新 `dist/drive/TunnelDeck/latest.json`。如果搵唔到檔案、重名或內容唔同，會保留原有清單。
   ```bash
   npm run desktop:release -- manifest --notes '本次更新內容'
   ```
   如只想今次用指定資料夾，加 `--folder-url '資料夾分享連結'`，可以直接指向版本資料夾。工具依賴 Drive 公開頁面列出嘅項目。若頁面格式改變、清單分頁或者檔案另有 resourcekey，可以改用以下手動模式。手動模式用本機檔案簽署，請先自行核對兩條連結嘅實際下載內容。
   ```bash
   npm run desktop:release -- manifest --output dist/drive/TunnelDeck \
     --mac-url 'https://drive.google.com/file/d/MAC_DMG_FILE_ID/view?usp=sharing' \
     --windows-url 'https://drive.google.com/file/d/WINDOWS_EXE_FILE_ID/view?usp=sharing' \
     --notes '本次更新內容'
   ```
4. 最後喺 Drive 揀原本嘅 `latest.json`，用「管理版本 → 上載新版本」上載工具產生嘅同名檔，令檔案 ID 維持不變。唔好刪除再建立，亦唔好手改已簽名嘅 JSON。參考 [Google Drive 檔案版本說明](https://support.google.com/drive/answer/2409045?hl=zh-HK)。[latest.example.json](latest.example.json) 只展示格式，入面係示例值，唔可以用作正式更新。
5. 喺已安裝嘅 0.3.4 或以上版本撳 **Check for updates**。只會提示比目前版本新嘅更新。撳 **Download update** 之後，App 會核對簽名、檔案大小同 SHA-256。撳 **Update & restart** 之後仍可以取消。確認先會換檔同重開。
6. 支援安裝後提示嘅 Mac 版本會先核對安裝檔，退出舊版同換檔。
   - 如果新版用臨時簽署（ad hoc），支援預先指引嘅更新程式會先顯示 **Before you open TunnelDeck**。撳 **Open TunnelDeck** 先會由 Applications 試開新版，亦可以揀 **Restore Previous Version** 還原。如果正常啟動，唔會開設定。
   - 如果 macOS 提示 Apple 無法驗證 TunnelDeck，先撳 **Done** 關閉警告。更新程式核對 Gatekeeper 拒絕結果後會顯示提示。撳 **Open Privacy & Security**，提示關閉後先會開設定。只限確認係自己信任、已核對來源嘅更新，先喺 TunnelDeck 旁邊撳 **Open Anyway**，按系統提示自行確認。詳見 [Apple 官方指引](https://support.apple.com/zh-hk/102445)。
   - TunnelDeck 嘅提示冇倒數，唔會因為等得耐就自動還原。如果想取消，喺提示揀 **Restore Previous Version** 嘗試還原舊版。其他警告或公司政策限制請還原並聯絡 IT。若更新中斷後還原到舊版，先撳 **Check for updates**，App 會重新驗證同一版本嘅下載檔。
   - 如果 App 提供 **Open installer**，可以手動安裝。開啟 DMG 後，用 ⌘Q 退出 TunnelDeck，將磁碟映像內嘅 TunnelDeck 拖入 Applications，揀 **Replace**，再由 Applications 重開。手動換檔時需要自行開啟系統設定。
7. 如果 Drive 限制直接下載，可以選擇用瀏覽器下載。瀏覽器下載嘅檔案唔會經過 App 驗證。驗簽或者檔案校驗失敗時，請聯絡發版人核對清單同安裝包。

## 平台要求同測試

- **派畀同事前** 要用另一部電腦測試由 Drive 下載、安裝同重開。發版機直接開到本機編譯嘅 App，只能證明嗰份本機版本開到。請勿用相同版本號嘅測試包取代已發佈嘅安裝檔。
- **Mac 發佈** 專案預設用臨時簽署。要畀一般 Mac 從 Drive 更新，發佈方應使用 Developer ID Application 簽署同完成 [Apple 公證](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution)。同事毋須申請開發者帳戶。用 `codesign --verify --deep --strict` 驗到程式完整，仍要用 `spctl --assess --type execute --verbose` 檢查 macOS 會唔會接受安裝包內嘅 App。發佈前檢查同更新時由 macOS 決定可否啟動係兩個獨立步驟。公司已有裝置管理服務嘅話，亦可以由 IT [部署裝置信任嘅簽署套件](https://support.apple.com/en-asia/guide/deployment/dep873c25ac4/web)。
- **Windows 發佈** 同 Apple 憑證無關。未簽署嘅安裝程式可能觸發 [SmartScreen 或公司安全政策](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation)。先喺公司實際使用嘅 Windows 環境確認安裝同重開結果。
- **macOS** 將 TunnelDeck 安裝喺 `/Applications` 或 `~/Applications`。目的地需要可寫入，亦要同 App 資料喺同一磁碟。更新時會核對 App ID、版本、公鑰同本機程式簽署。新版開到主視窗先清理舊副本。換檔或啟動失敗時會嘗試還原，系統安全檢查繼續有效。直接由 DMG 開啟嘅 App 要先手動安裝。
- **Windows** 用每位用戶獨立安裝嘅 NSIS 版本。更新前先停止 App only 或 Whole device 連線，等 WireGuard 安裝完成。舊版退出後由 Windows 開啟安裝程式，成功後自動重開。系統安全提示仍然需要用戶處理。
- **兩個平台** 都會保留用戶資料同自訂更新連結。更新前請完成重要工作。每次啟動會核對上次安裝有冇完成。唔支援自動安裝嘅環境可以用 **Open installer** 手動安裝。
- **驗收** 可喺獨立測試機安裝 0.3.4，再將真正較新嘅版本發佈到測試用 Drive 清單。先按取消確認舊版繼續運作，再確認安裝。重開後核對左上角版本、原有 VPN 設定同 **Check for updates**。測試用清單可用連結圖示設定，完成後撳 **Use default link** 還原。唔好將測試清單覆蓋公司正在使用嘅檔案。

## 簽署金鑰

呢個專案已經有發版公鑰 `updates/release-public.pem`。對應嘅私鑰只留喺發版機 `~/.tunneldeck/release-signing/private.pem`。唔好上載、commit 或者派畀用戶。換電腦要用返同一對金鑰。遺失私鑰後，需要向現有用戶重新派發內置新公鑰嘅安裝包。

另建獨立發版渠道時，先喺獨立發版環境執行 `npm run desktop:release -- init`，只將新嘅 `public.pem` 放入該渠道嘅 `updates/release-public.pem` 再打包。原有渠道唔需要再執行 init。

更新清單簽署同 Apple Developer ID、Apple 公證、Windows Authenticode 係獨立機制。現有測試包可能會觸發系統安全提示。安裝前請先完成重要工作，避免中斷正在使用嘅網絡連線。
