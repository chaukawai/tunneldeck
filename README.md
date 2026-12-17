# TunnelDeck

TunnelDeck 係一個 macOS／Windows private routing desktop app。App only 會建立一條 WireGuard-compatible local proxy tunnel，將由 TunnelDeck 啟動、而且支援 proxy settings 嘅 applications 放入該路線；其他程式維持原有網絡。Windows Whole device 則透過官方 WireGuard 將全機 internet traffic 放入 VPN。

## Current version

| Item | Current snapshot |
|---|---|
| App version | `0.3.5` |
| Snapshot date | `2026-12-17` |
| Shared UI | Electron，macOS／Windows 共用 codebase |
| macOS package | Universal Apple Silicon + Intel，macOS 13+ |
| Windows package | x64 per-user installer，Windows 10/11 |
| Verified apps | Codex Desktop、Codex CLI、Claude Desktop |
| VPN protocol | Standard WireGuard `.conf`; bundled `wireproxy` for App only, official Windows WireGuard for Whole device |

今次 cross-platform revamp 包括：

- 一套 `desktop/` UI、profile、tunnel 同 app-launch logic 同時供 macOS／Windows 使用
- 安裝包已內置 Electron runtime 同經 checksum 驗證嘅 `wireproxy`；一般使用者毋須安裝 Swift、Node.js、Go、Homebrew 或 PowerShell libraries
- Registered apps 同保存於本機嘅 Custom apps
- Codex CLI auto detection；開啟時只需選 project folder，毋須手動選 executable
- 多個 apps 共用單一 live VPN profile
- Windows 可用 App only／Whole device 按鈕切換 routing scope；Whole device 使用官方 WireGuard tunnel service，支援 TCP、UDP 同 app updates
- Live profile switch confirmation、loading、health state 同 error recovery
- Import 錯誤格式會拒絕；live tunnel 期間 import 只會新增 profile，唔會自動轉線
- Delete menu 可刪除任何 inactive profile；使用中 profile 會顯示保護提示
- App 已開啟時，TunnelDeck 會先提示重啟，因為 proxy flags 只會喺 process 啟動時套用
- macOS Codex built-in updater mode：以限時 PAC 將 OpenAI domains 經 live tunnel，保留 Codex 原生檢查、下載同安裝流程
- Updater mode 會保存原有 macOS Automatic Proxy 設定，並於 30 分鐘後、手動停止、停止 tunnel 或退出 TunnelDeck 前還原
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

1. 下載 `TunnelDeck Setup 0.3.5.exe`。
2. Double-click installer；預設係 current-user install，通常唔需要 administrator password。
3. 從 Desktop shortcut 或 Start Menu 打開 TunnelDeck。
4. Import 自己 VPN provider 匯出嘅 WireGuard `.conf`。
5. 預設係 App only：Start tunnel，然後喺 Registered 或 Custom 選擇並 launch application；Codex CLI 會自動偵測。
6. 要全機 VPN：如果未安裝 WireGuard，按 `Install WireGuard`；TunnelDeck 會自動下載、驗證同安裝官方 WireGuard，只需要批准 Windows 管理員提示。裝完後選 Whole device 同 Start whole-device VPN。

Installer 已包含 Windows x64 Electron runtime 同 `wireproxy.exe`。其他非標準位置安裝嘅 application 可用 `Select application…` 選擇實際 `.exe`；佢會標示 `Compatibility not verified`。

**ChatGPT／Codex 桌面版用 App only**：先喺系統匣完全退出桌面版，再喺 TunnelDeck 揀 `Codex`。睇 `Launch Codex` 下面嘅提示就知道 TunnelDeck 偵測到邊種啟動方式。

- `Alias detected` 表示 Windows 已經幫桌面程式登記咗啟動別名，例如 `chatgpt-desktop.exe`。TunnelDeck 會透過呢個別名將 proxy 設定傳畀程式。
- `No alias detected` 表示 TunnelDeck 會直接試開套件內嘅 `app\ChatGPT.exe` 或舊版 `app\Codex.exe`。如果 Windows 拒絕啟動，更新桌面版，喺 Windows 設定搜尋 `App execution aliases`，確認 `chatgpt-desktop.exe` 已開啟，再返 TunnelDeck 按 `Refresh route`。

### macOS

1. 下載並打開 `TunnelDeck-0.3.5-universal.dmg`。
2. 將 TunnelDeck 拖入 Applications。
3. 打開 TunnelDeck，import WireGuard `.conf`，然後 start tunnel 同 launch application。

Release build 預設使用 macOS ad hoc 簽署，未設定 Apple notarization 或 Windows Authenticode signing，所以測試 package 可能出現 Gatekeeper／SmartScreen warning；正式公開派發前應用獨立 release config 加入兩個平台嘅 code signing。

### Google Drive 更新

左上角 **Check for updates** 可以檢查新版。發版機可以預設公司 Google Drive 嘅 `latest.json` 分享連結，亦支援喺 App 手動貼上同還原預設連結。0.3.4 開始，App 會驗證發版簽名同安裝檔 SHA-256。按 **Update & restart** 再確認先會安裝同重開。由 0.3.5 開始，Mac 自動更新唔成功時，已驗證嘅安裝檔會提供 **Open installer**。開啟後按 ⌘Q 退出 TunnelDeck，將磁碟映像內嘅 TunnelDeck 拖入 Applications，選擇 **Replace**，再由 Applications 重開。原版 0.3.3 或更舊版本要先用原有安裝程式升級一次。[首次設定、Drive 目錄結構同發版步驟](updates/README.md)

## Build from source

開發者需要 Git 同 Node.js 22 LTS 或以上。End user installer 唔需要 Node.js。

```bash
git clone https://github.com/chaukawai/tunneldeck.git
cd tunneldeck
npm install
npm run desktop:check
npm run desktop:test
```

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
dist/desktop/TunnelDeck-0.3.5-universal.dmg
dist/desktop/TunnelDeck-0.3.5-universal.zip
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
dist/desktop/TunnelDeck Setup 0.3.5.exe
```

正式 Windows release 建議喺 Windows x64 或 Windows CI runner build 同 sign。`npm run desktop:build:all`／`./tunnelctl build-desktop-all` 會嘗試一次建立兩個平台 packages。

macOS 開發者亦可喺 Finder double-click `menu`，使用 GUI 選擇 Run、Build、Verify 或 Status。Windows 開發者直接使用上面嘅 `npm` commands。

## App usage

1. 按 `Import VPN config`，選擇完整 WireGuard `.conf`。
2. 選 profile，按 `Start tunnel`。
3. 從 `Verified` 選 Codex Desktop、Codex CLI 或 Claude Desktop，或者按 `Select application…` 加入 custom app。
4. Desktop app 按 `Launch <app>`；Codex CLI 按 `Open Codex CLI`，再選擇 project folder。之後可再 launch 其他 app 或 CLI session，共用同一 VPN profile。
   TunnelDeck 亦會啟用 Node environment proxy support，令 Codex Remote Control 使用嘅 HTTP/WebSocket client 沿用同一條 private route；呢個機制唔依賴 macOS updater mode。
5. macOS Codex 內置 updater 唔會沿用 Chromium per-app proxy。選中 Codex 並保持 tunnel live，按 `Enable updater mode`，確認提示後批准 macOS administrator request。
6. TunnelDeck 會打開／帶到 Codex；喺 Codex 選單按 `Check for Updates`，繼續使用原生 updater 完成檢查、下載同安裝。
7. 更新完成後返 TunnelDeck 按 `Restore network`。如未手動還原，TunnelDeck 會於 30 分鐘後、停止 shared tunnel 或正常退出前嘗試還原。
8. 如要轉 profile，直接用頂部 selector；live 時會先確認，然後短暫重啟 shared tunnel。
9. 完成後按 `Stop shared tunnel`。

### Windows routing scope

App only 使用內置 wireproxy，只向由 TunnelDeck 啟動嘅 apps 傳入 proxy flags／environment。未裝 WireGuard 時，可按 `Install WireGuard` 自動安裝官方版本；TunnelDeck 會根據 Windows 原生架構選擇官方 `1.1.1` MSI，只從 `download.wireguard.com` 下載，核對有效嘅 WireGuard LLC Authenticode 簽署後，要求管理員批准並用靜默安裝。安裝唔會自動重啟 Windows、啟動 VPN 或改變現有 route；如 MSI 要求重啟，UI 會提示。已安裝時會驗證並跳過下載。Whole device 使用已安裝、簽署有效嘅官方 WireGuard for Windows，建立 TunnelDeck 專用系統 tunnel service，唔需要 app 支援 proxy，更新流量亦會經 VPN。macOS 暫時只提供 App only 同原有 built-in updater mode。

Whole device 要求單一 peer、DNS server IPs 同標準 WireGuard config，拒絕 command hooks。TunnelDeck 只喺 runtime copy 將 AllowedIPs 設成 `0.0.0.0/0, ::/0`；原本匯入嘅 config 保持不變。WireGuard 嘅全域路由會啟用防洩漏 firewall；VPN provider 唔支援 IPv6 時，IPv6 唔會退回直連。Whole device 並唔會同 wireproxy 同時連線。

Idle 時切換 scope 只會保存選擇；live 時切換會先確認並短暫重連。已由 TunnelDeck 啟動嘅 apps／CLI 要重新開啟，先可以套用新 mode。切換失敗會嘗試還原舊路線；停止全機 VPN 或退出 TunnelDeck 時，會要求管理員批准移除專用 tunnel service，恢復原有 Windows 路由／DNS。若移除失敗，程式會保持開啟供你重試；crash 後會保留 runtime state 供下次啟動恢復。

### macOS built-in updater mode

呢個模式係一個有時限、可復原嘅 macOS Automatic Proxy 設定，唔會修改 Codex app bundle 或取代 Sparkle updater：

- PAC 由 `127.0.0.1:25346` 提供；匹配 `chatgpt.com`、`openai.com` 同 `oaistatic.com` 嘅 requests 會送到 TunnelDeck HTTP proxy `127.0.0.1:25345`
- 其他 domains 由 PAC 回傳 `DIRECT`，維持原有網絡路線
- 因為 macOS Automatic Proxy 屬於 active network service 設定，啟用及還原都可能要求 administrator approval；模式期間其他 OpenAI apps 或 browser tabs 亦可能使用 tunnel
- 啟用前，TunnelDeck 會記錄原本 PAC URL 同 enabled state；啟用失敗會 rollback
- 正常退出 TunnelDeck 或停止 shared tunnel 前會先還原；如果 app 被強制終止，重新打開 TunnelDeck 會重新提供 PAC recovery service，並顯示 `Restore network`
- 原有 snapshot 只會寫入 per-user runtime directory，權限係 `0600`；成功還原後會刪除

請保持 TunnelDeck 同 shared tunnel 運行，直至 Codex 完成下載。如果 macOS 拒絕還原，TunnelDeck 會保持開啟並顯示 recovery instruction，避免留下指向已停止 local PAC server 嘅設定。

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
runtime/whole-device/     # Windows tunnel config and recovery state
runtime/log/wireproxy.log
runtime/run/              # PID, state and generated proxy config
runtime/downloads/        # Verified routed installers
runtime/updater-proxy.json  # Temporary macOS PAC snapshot; removed after restore
```

Local proxies：

- SOCKS5：`127.0.0.1:25344`
- HTTP：`127.0.0.1:25345`
- PAC control：`127.0.0.1:25346`（只喺 macOS updater mode／recovery 期間）

## Compatibility boundary

App only 係 application proxy launcher；Windows Whole device 透過官方 WireGuard tunnel service 提供系統 VPN。Registered integrations 已針對 app launch flags 驗證；Custom apps 只有喺本身支援 Chromium proxy flags、`HTTP_PROXY`／`HTTPS_PROXY`／`ALL_PROXY` 或等效設定時先會經 tunnel，所以 UI 會清楚標示 `Compatibility not verified`。

TunnelDeck 啟動 desktop app 時亦會設定 `NODE_USE_ENV_PROXY=1`。支援呢個 Node runtime option 嘅 Electron main-process HTTP 同 WebSocket requests（包括 Codex Remote Control transport）會讀取同一組 `HTTP_PROXY`／`HTTPS_PROXY`／`NO_PROXY`，經 local HTTP proxy 路由；呢個係 per-process launch behavior，唔會開啟 macOS Automatic Proxy，亦唔會取代 updater mode。

macOS built-in updater mode 係例外：Sparkle 使用系統 networking，唔會讀取 Chromium flags，所以 TunnelDeck 需要暫時修改 active network service 嘅 Automatic Proxy 設定。PAC 只匹配指定 OpenAI domains，但呢個限制係 domain-based，唔係 process-based；真正只攔截單一 process 需要已簽署並取得 entitlement 嘅 macOS Network Extension。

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
