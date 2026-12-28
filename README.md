# TunnelDeck

TunnelDeck 係一個 macOS／Windows private routing desktop app。App only 會建立一條 WireGuard-compatible local proxy tunnel，將由 TunnelDeck 啟動、而且支援 proxy settings 嘅 applications 放入該路線；其他程式維持原有網絡。macOS 同 Windows 都可以揀 Whole device，透過 WireGuard 將全機 internet traffic 放入 VPN。

## Current version

| Item | Current snapshot |
|---|---|
| App version | `0.3.6` |
| Snapshot date | `2026-12-23` |
| Shared UI | Electron，macOS／Windows 共用 codebase |
| macOS package | Universal Apple Silicon + Intel，macOS 13+ |
| Windows package | x64 per-user installer，Windows 10/11 |
| Verified apps | Codex Desktop、Codex CLI、Claude Desktop |
| VPN protocol | Standard WireGuard `.conf`; bundled `wireproxy` for App only, macOS `wg-quick` or WireGuard for Windows for Whole device |

今次 cross-platform revamp 包括：

- 一套 `desktop/` UI、profile、tunnel 同 app-launch logic 同時供 macOS／Windows 使用
- 安裝包已內置 Electron runtime 同經 checksum 驗證嘅 `wireproxy`；用 App only 毋須安裝 Swift、Node.js、Go、Homebrew 或 PowerShell libraries
- Registered apps 同保存於本機嘅 Custom apps
- Codex CLI auto detection；開啟時只需選 project folder，毋須手動選 executable
- 多個 apps 共用單一 live VPN profile
- macOS 同 Windows 都可用 App only／Whole device 按鈕切換 routing scope，Whole device 支援 TCP、UDP 同 app updates
- Live profile switch confirmation、loading、health state 同 error recovery
- Import 錯誤格式會拒絕；live tunnel 期間 import 只會新增 profile，唔會自動轉線
- Delete menu 可刪除任何 inactive profile；使用中 profile 會顯示保護提示
- App 已開啟時，TunnelDeck 會先提示重啟，因為 proxy flags 只會喺 process 啟動時套用
- Localhost bypass：`localhost`、`127.0.0.1`、`::1`

`ui/macos/`、`core/`、`apps/` 同原有 Bash CLI 暫時保留作 legacy macOS fallback；新功能應優先放入 shared desktop services。

## Repository structure

```text
tunneldeck/
├── desktop/
│   ├── main/                 # Secure Electron main process
│   │   └── services/         # Config, tunnel, app and OS adapters
│   ├── preload.js            # Narrow IPC bridge
│   └── renderer/             # Shared macOS/Windows route-first UI
├── scripts/
│   └── fetch-wireproxy.mjs   # Download + SHA-256 verify build runtimes
├── package.json              # Cross-platform build definition
├── tunnelctl                 # Developer CLI + legacy macOS commands
├── menu                      # macOS developer GUI launcher
├── core/                     # Legacy macOS tunnel scripts
├── apps/                     # Legacy macOS app adapters
└── ui/macos/                 # Legacy native SwiftUI app
```

Generated dependencies、downloaded binaries、private configs、logs 同 packages 全部唔會 commit：

```text
node_modules/
.vendor/
dist/
runtime/
```

## General user installation

一般使用者唔需要 clone repo 或 build source，應直接下載 release installer。

### Windows

1. 下載 `TunnelDeck Setup 0.3.6.exe`。
2. Double-click installer；預設係 current-user install，通常唔需要 administrator password。
3. 從 Desktop shortcut 或 Start Menu 打開 TunnelDeck。
4. Import 自己 VPN provider 匯出嘅 WireGuard `.conf`。
5. 預設係 App only：Start tunnel，然後喺 Registered 或 Custom 選擇並 launch application；Codex CLI 會自動偵測。
6. 要全機 VPN：如果未安裝 WireGuard，按 `Install WireGuard`；TunnelDeck 會自動下載、驗證同安裝官方 WireGuard，只需要批准 Windows 管理員提示。裝完後選 Whole device 同 Start whole-device VPN。

Installer 已包含 Windows x64 Electron runtime 同 `wireproxy.exe`。其他非標準位置安裝嘅 application 可用 `Select application…` 選擇實際 `.exe`；佢會標示 `Compatibility not verified`。

**ChatGPT／Codex 桌面版用 App only**：喺 TunnelDeck 揀 `Codex`，按 `Launch Codex`。如果桌面版已經開咗（包括留喺系統匣），先儲存工作，再按 `Restart Codex` 套用代理設定。按 `Cancel` 會保留現有程式。睇 `Launch Codex` 下面嘅提示就知道 TunnelDeck 偵測到邊種啟動方式。

- `Alias detected` 表示 Windows 已經幫桌面程式登記咗啟動別名，例如 `chatgpt-desktop.exe`。TunnelDeck 會透過呢個別名將 proxy 設定傳畀程式。
- `No alias detected` 表示 TunnelDeck 會直接試開套件內嘅 `app\ChatGPT.exe` 或舊版 `app\Codex.exe`。如果 Windows 拒絕啟動，更新桌面版，喺 Windows 設定搜尋 `App execution aliases`，確認 `chatgpt-desktop.exe` 已開啟，再返 TunnelDeck 按 `Refresh route`。

### macOS

1. 下載並打開 `TunnelDeck-0.3.6-universal.dmg`。
2. 將 TunnelDeck 拖入 Applications。
3. 打開 TunnelDeck，import WireGuard `.conf`。預設 App only，按 `Start tunnel` 再啟動指定 app。
4. 要全機 VPN，先用 [Homebrew](https://formulae.brew.sh/formula/wireguard-tools) 執行 `brew install wireguard-tools`。返 TunnelDeck 按 `Refresh route`，揀 `Whole device` → `Start whole-device VPN`，批准 macOS 管理員提示。

Release build 預設使用 macOS ad hoc 簽署，未設定 Apple notarization 或 Windows Authenticode signing，所以測試 package 可能出現 Gatekeeper／SmartScreen warning；正式公開派發前應用獨立 release config 加入兩個平台嘅 code signing。

### 快速回報

將本機圖片直接拖到左下角 **Report a problem** 就會開啟回報草稿。亦可以按呢個掣開空白表格，或者喺錯誤旁按 **Report now**，自動填入可編輯嘅錯誤摘要。

可以只打字、只貼圖或者兩樣一齊。將圖片拖入回報視窗、貼上截圖或按 **Add images** 揀檔，每份最多三張 PNG、JPEG、WebP、GIF、BMP 或 AVIF 圖片，每張上限 12 MB。離線匯出時 JPEG 會重新編碼成 JPG，其他圖片會存成 PNG。動畫只會保留第一格。

按 **Preview** 睇已過濾嘅純文字錯誤記錄，預設唔會附加。要一併匯出記錄同裝置摘要，請勾選 **Include error log**。按 **Save ZIP…** 將文字、圖片同所選記錄儲存成一個檔案，方便自行分享。設定收件端並重新打包後，可以按 **Send report** 將回報直接存入支援團隊嘅私人 Google Drive，成功後顯示回報編號，並以電郵通知收件人。未設定時只提供離線 ZIP。見[啟用收件同私隱設定](reports/README.md)。

### Google Drive 更新

App 開啟時同每隔 24 小時會自動檢查更新。發現已驗簽嘅較新版本時，主畫面會顯示版本同更新內容。由 0.3.6 開始，撳左上角琥珀色版本提示就會跳到更新詳情，等你按 **Download update** 先下載。關閉 App 後唔會喺背景檢查。

左上角 **Check for updates** 可以檢查新版。發版機可以預設公司 Google Drive 嘅 `latest.json` 分享連結，亦支援喺 App 手動貼上同還原預設連結。0.3.4 開始，App 會驗證發版簽名同安裝檔 SHA-256。按 **Update & restart** 再確認先會安裝同重開。由 0.3.5 開始，Mac 自動更新唔成功時，已驗證嘅安裝檔會提供 **Open installer**。開啟後按 ⌘Q 退出 TunnelDeck，將磁碟映像內嘅 TunnelDeck 拖入 Applications，選擇 **Replace**，再由 Applications 重開。原版 0.3.3 或更舊版本要先用原有安裝程式升級一次。[首次設定、Drive 目錄結構同發版步驟](updates/README.md)

### 一鍵發佈到 Google Drive

喺發版 Mac 雙擊 [`menu`](menu)，揀 **部署管理（Google Drive）…**，或者喺專案目錄執行 `./menu deploy`。可以先預演、檢查 Google 登入、只打包或者用 Finder 查看安裝檔。喺視窗填好更新內容，揀 **正式發佈…**，核對版本同檔名再確認。部署工具只要求 [drive.file 指定檔案授權](updates/README.md#google-drive-指定檔案授權)。初次登入喺 Google Picker 同時揀 `releases` 同 `latest.json`，之後由工具建立新版本同更新原有清單。舊版用戶請先按 **轉用 drive.file**。

喺已設定好嘅發版 Mac，先用 `npm run deploy -- --dry-run` 查看現有同目標版本。正式發佈用以下指令，雙引號內可以改成更新內容，亦可以直接用 `npm run deploy`。

```bash
npm run deploy -- "支援 macOS 全機 VPN、拖放圖片回報同新版提示"
```

**正式指令會上載兩個安裝包，再更新用戶讀取嘅 `latest.json`。** 首次執行會開啟 Google 登入。之後會沿用本機授權。詳見[發版帳戶、權限同失敗重試](updates/README.md#一鍵發佈)。

## Build from source

由原始碼建置需要 Git，同埋符合 `node-gyp` 要求嘅 Node.js 版本。可用 22.x（22.22.2 起）、24.x（24.15.0 起）或 26.0.0 以上。直接使用安裝包毋須另裝 Node.js。

```bash
git clone https://github.com/chaukawai/tunneldeck.git
cd tunneldeck
npm install
npm run desktop:check
npm run desktop:test
```

`package.json` 嘅 `overrides` 只針對 `app-builder-lib` 引入嘅舊版套件。`plist`、`minimatch`、`semver` 同 `tar` 使用安全修補版本，`node-gyp` 13.2 起支援 `tar` 8 嘅串流解壓方式。日後升級打包工具時，可以用 `npm ls plist minimatch semver tar node-gyp` 同 `npm audit --include=dev` 覆核，再測試 macOS 通用版同 Windows 安裝包。上游支援修補版本後就可以移除對應設定。

Run shared app：

```bash
npm run desktop:fetch-runtime
npm run desktop:dev
```

`desktop:dev` 會直接使用 project source，並監察 `desktop/` 同 `package.json`；儲存改動後會完整 restart Electron，自動套用 main process、preload 同 renderer 更新。Project version 會沿用 installer version 嘅 per-user TunnelDeck data，但兩者唔可以同時運行。

或者喺 macOS 使用 project CLI；第一次執行會自動 `npm install`：

```bash
./tunnelctl desktop
```

### Build macOS release

必須喺 macOS build：

```bash
./tunnelctl build-desktop-mac
```

輸出位置：

```text
dist/desktop/TunnelDeck-0.3.6-universal.dmg
dist/desktop/TunnelDeck-0.3.6-universal.zip
```

### Build Windows installer

```bash
npm run desktop:build:windows
```

macOS developer亦可用：

```bash
./tunnelctl build-desktop-windows
```

輸出位置：

```text
dist/desktop/TunnelDeck Setup 0.3.6.exe
```

正式 Windows release 建議喺 Windows x64 或 Windows CI runner build 同 sign。`npm run desktop:build:all`／`./tunnelctl build-desktop-all` 會嘗試一次建立兩個平台 packages。

macOS 開發者亦可喺 Finder 雙擊 `menu`，選擇部署管理、Run、Build、Verify 或 Status。Windows 開發者直接使用上面嘅 `npm` commands。

## App usage

1. 按 `Import VPN config`，選擇完整 WireGuard `.conf`。
2. 選 profile，按 `Start tunnel`。
3. 從 `Verified` 選 Codex Desktop、Codex CLI 或 Claude Desktop，或者按 `Select application…` 加入 custom app。
4. Desktop app 按 `Launch <app>`；Codex CLI 按 `Open Codex CLI`，再選擇 project folder。之後可再 launch 其他 app 或 CLI session，共用同一 VPN profile。
   TunnelDeck 亦會啟用 Node environment proxy support，令 Codex Remote Control 使用嘅 HTTP/WebSocket client 沿用同一條 private route。
5. 如要轉 profile，直接用頂部 selector；live 時會先確認，然後短暫重啟 shared tunnel。
6. 完成後按 `Stop shared tunnel`。

### macOS Skydive（Control computer）

喺 `App only` 揀 Codex 桌面版，啟動 tunnel，然後按 `Route Skydive`，確認範圍同批准 macOS 管理員提示。已經用 TunnelDeck 開咗 Codex 嘅話，重新打開 `Control computer` 再按 `Retry` 即可。呢個選項預設關閉，唔會自行啟動電腦控制或變更螢幕錄製權限。

- 臨時規則將 `chatgpt.com`、`api.openai.com` 同佢哋子網域嘅 HTTP／HTTPS 請求交畀本機代理。其他跟隨 macOS 代理設定嘅程式訪問呢啲網域時亦會受影響。唔會寫入永久網絡偏好設定。
- TunnelDeck 會檢查兩個網域嘅代理設定，以及一個無關網域有冇保持直連。遇到現有代理衝突會停止設定。顯示啟用代表 macOS 已套用規則，服務授權、即時語音或直接 UDP 連線仍有機會失敗。需要涵蓋呢類流量時可以選用 `Whole device`。
- 按 `Stop Skydive proxy`、停止或切換 tunnel、轉去全機模式或退出 TunnelDeck 都會移除臨時規則。轉區後需要重新啟用。

### macOS Whole device

TunnelDeck 會喺 `/opt/homebrew/bin` 或 `/usr/local/bin` 偵測同一套 `wg-quick`、`wg`、`wireguard-go` 同 Bash 4+。單獨安裝 Mac App Store 版 WireGuard 未能提供呢套命令列工具。App only 唔需要安裝呢啲工具。

- 使用一個 peer、包含 DNS server IP 嘅標準 WireGuard profile。TunnelDeck 會拒絕 command hooks，只喺暫存副本將 `AllowedIPs` 改成 `0.0.0.0/0, ::/0`。
- 未連線時切換只會儲存選擇。連線期間改模式或地區要先確認，全機網絡會短暫中斷。由 App only 轉入全機模式前會停止本機 proxy，請重開之前由 TunnelDeck 啟動嘅 apps 同 CLI。
- 連線同停止時，macOS 可能要求管理員批准。[Darwin wg-quick](https://github.com/WireGuard/wireguard-tools/blob/master/src/wg-quick/darwin.bash) 負責系統路由同 DNS。TunnelDeck 會檢查 IPv4／IPv6 路由，再透過 VPN 介面向 `api.ipify.org` 測試連線。全機模式冇額外 kill switch，斷線期間流量可能經原有網絡傳送。
- 完成後按 `Stop whole-device VPN` 或用 ⌘Q 退出。只關閉視窗會保留連線。如果停止失敗或程式意外關閉，重新打開 TunnelDeck，再按停止掣並批准還原網絡。停止完成前請保留 WireGuard 工具。

### Windows routing scope

App only 使用內置 wireproxy，只向由 TunnelDeck 啟動嘅 apps 傳入 proxy flags／environment。未裝 WireGuard 時，可按 `Install WireGuard` 自動安裝官方版本；TunnelDeck 會根據 Windows 原生架構選擇官方 `1.1.1` MSI，只從 `download.wireguard.com` 下載，核對有效嘅 WireGuard LLC Authenticode 簽署後，要求管理員批准並用靜默安裝。安裝唔會自動重啟 Windows、啟動 VPN 或改變現有 route；如 MSI 要求重啟，UI 會提示。已安裝時會驗證並跳過下載。Whole device 使用已安裝、簽署有效嘅官方 WireGuard for Windows，建立 TunnelDeck 專用系統 tunnel service，唔需要 app 支援 proxy，更新流量亦會經 VPN。

Whole device 要求單一 peer、DNS server IPs 同標準 WireGuard config，拒絕 command hooks。TunnelDeck 只喺 runtime copy 將 AllowedIPs 設成 `0.0.0.0/0, ::/0`；原本匯入嘅 config 保持不變。WireGuard 嘅全域路由會啟用防洩漏 firewall；VPN provider 唔支援 IPv6 時，IPv6 唔會退回直連。Whole device 並唔會同 wireproxy 同時連線。

Idle 時切換 scope 只會保存選擇；live 時切換會先確認並短暫重連。已由 TunnelDeck 啟動嘅 apps／CLI 要重新開啟，先可以套用新 mode。切換失敗會嘗試還原舊路線；停止全機 VPN 或退出 TunnelDeck 時，會要求管理員批准移除專用 tunnel service，恢復原有 Windows 路由／DNS。若移除失敗，程式會保持開啟供你重試；crash 後會保留 runtime state 供下次啟動恢復。

### 本機資料同舊版設定

如果舊版異常退出後仍然指向 TunnelDeck 嘅臨時自動代理，macOS 版會提示你還原舊設定。只會處理仍然指向舊代理嘅網絡服務。

TunnelDeck 唔附帶任何預設地區、VPN config 或 private key。Profile 只會 copy 到 Electron 嘅 per-user data directory：

```text
macOS:  ~/Library/Application Support/tunneldeck/
Windows: %APPDATA%\tunneldeck\
```

主要資料：

```text
vpn-configs/              # Imported .conf files
vpn-profiles.json         # Profile labels and local paths
custom-apps.json          # User-selected applications
routing-settings.json     # App only / Whole device preference
runtime/whole-device/     # macOS / Windows tunnel config and recovery state
runtime/log/wireproxy.log
runtime/run/              # PID, state and generated proxy config
runtime/downloads/        # Verified routed installers
```

Local proxies：

- SOCKS5：`127.0.0.1:25344`
- HTTP：`127.0.0.1:25345`

## Compatibility boundary

Whole device 在 macOS 同 Windows 提供系統 VPN。App only 係 application proxy launcher，Registered integrations 已針對 app launch flags 驗證；Custom apps 只有喺本身支援 Chromium proxy flags、`HTTP_PROXY`／`HTTPS_PROXY`／`ALL_PROXY` 或等效設定時先會經 tunnel，所以 UI 會清楚標示 `Compatibility not verified`。

App only 啟動 desktop app 時亦會設定 `NODE_USE_ENV_PROXY=1`。支援呢個 Node runtime option 嘅 Electron main-process HTTP 同 WebSocket requests（包括 Codex Remote Control transport）會讀取同一組 `HTTP_PROXY`／`HTTPS_PROXY`／`NO_PROXY`，經 local HTTP proxy 路由；呢個係 per-process launch behavior，唔會開啟 macOS Automatic Proxy。


已經運行緊嘅 app 必須重啟先可以收到新 proxy flags。TunnelDeck 會先顯示 confirmation，唔會無提示強制重開。

Codex CLI 會從 `PATH`、常見 npm／Homebrew／standalone installer 路徑，以及已安裝 ChatGPT／Codex app resources 自動偵測。每次 `Open Codex CLI` 都會開一個新 Terminal session；App only 會向該 process 注入 TunnelDeck proxy environment，Whole device 則使用系統 VPN；已經運行緊嘅 CLI session唔會被改動。特殊安裝位置可用 `TUNNELDECK_CODEX_CLI_PATH` 指定完整 executable path。

## Validation

Shared desktop：

```bash
npm run desktop:check
npm run desktop:test
npm run desktop:fetch-runtime
```

Legacy macOS shell：

```bash
for f in tunnelctl core/*.sh apps/*/*.sh ui/macos/build_app.sh; do bash -n "$f"; done
```

Private keys、imported configs、logs、downloaded executables、`node_modules`、`.vendor` 同 `dist` 都不可放上 Git。
