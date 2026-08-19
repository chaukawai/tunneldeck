# TunnelDeck

TunnelDeck 係一個 macOS／Windows per-app private routing desktop app。佢會建立一條 WireGuard-compatible local proxy tunnel，再只將由 TunnelDeck 啟動、而且支援 proxy settings 嘅 applications 放入該路線；其他程式維持原有網絡。

## Current version

| Item | Current snapshot |
|---|---|
| App version | `0.2.0` |
| Snapshot date | `2026-08-19` |
| Shared UI | Electron，macOS／Windows 共用 codebase |
| macOS package | Universal Apple Silicon + Intel，macOS 13+ |
| Windows package | x64 per-user installer，Windows 10/11 |
| Verified apps | Codex Desktop、Codex CLI、Claude Desktop |
| VPN protocol | Standard WireGuard `.conf` via bundled `wireproxy` |

今次 cross-platform revamp 包括：

- 一套 `desktop/` UI、profile、tunnel 同 app-launch logic 同時供 macOS／Windows 使用
- 安裝包已內置 Electron runtime 同經 checksum 驗證嘅 `wireproxy`；一般使用者毋須安裝 Swift、Node.js、Go、Homebrew 或 PowerShell libraries
- Registered apps 同保存於本機嘅 Custom apps
- Codex CLI auto detection；開啟時只需選 project folder，毋須手動選 executable
- 多個 apps 共用單一 live VPN profile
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

1. 下載 `TunnelDeck Setup 0.2.0.exe`。
2. Double-click installer；預設係 current-user install，通常唔需要 administrator password。
3. 從 Desktop shortcut 或 Start Menu 打開 TunnelDeck。
4. Import 自己 VPN provider 匯出嘅 WireGuard `.conf`。
5. Start tunnel，然後喺 Registered 或 Custom 選擇並 launch application；Codex CLI 會自動偵測。

Installer 已包含 Windows x64 Electron runtime 同 `wireproxy.exe`。TunnelDeck 會自動偵測 Microsoft Store 版 Codex，並直接啟動佢嘅 FullTrust executable，將 private-route proxy flags 同 process environment 傳入 Codex GUI 及其 app-server。其他非標準位置安裝嘅 application 可用 `Select application…` 選擇實際 `.exe`；佢會標示 `Compatibility not verified`。

### macOS

1. 下載並打開 `TunnelDeck-0.2.0-universal.dmg`。
2. 將 TunnelDeck 拖入 Applications。
3. 打開 TunnelDeck，import WireGuard `.conf`，然後 start tunnel 同 launch application。

Release build 預設關閉 macOS identity auto-discovery，亦未設定 Apple notarization 或 Windows Authenticode signing，所以測試 package 可能出現 Gatekeeper／SmartScreen warning；正式公開派發前應用獨立 release config 加入兩個平台嘅 code signing。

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
dist/desktop/TunnelDeck-0.2.0-universal.dmg
dist/desktop/TunnelDeck-0.2.0-universal.zip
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
dist/desktop/TunnelDeck Setup 0.2.0.exe
```

正式 Windows release 建議喺 Windows x64 或 Windows CI runner build 同 sign。`npm run desktop:build:all`／`./tunnelctl build-desktop-all` 會嘗試一次建立兩個平台 packages。

macOS 開發者亦可喺 Finder double-click `menu`，使用 GUI 選擇 Run、Build、Verify 或 Status。Windows 開發者直接使用上面嘅 `npm` commands。

## App usage

1. 按 `Import VPN config`，選擇完整 WireGuard `.conf`。
2. 選 profile，按 `Start tunnel`。
3. 從 `Verified` 選 Codex Desktop、Codex CLI 或 Claude Desktop，或者按 `Select application…` 加入 custom app。
4. Desktop app 按 `Launch <app>`；Codex CLI 按 `Open Codex CLI`，再選擇 project folder。之後可再 launch 其他 app 或 CLI session，共用同一 VPN profile。
5. macOS Codex 內置 updater 唔會沿用 Chromium per-app proxy。選中 Codex 並保持 tunnel live，按 `Enable updater mode`，確認提示後批准 macOS administrator request。
6. TunnelDeck 會打開／帶到 Codex；喺 Codex 選單按 `Check for Updates`，繼續使用原生 updater 完成檢查、下載同安裝。
7. 更新完成後返 TunnelDeck 按 `Restore network`。如未手動還原，TunnelDeck 會於 30 分鐘後、停止 shared tunnel 或正常退出前嘗試還原。
8. 如要轉 profile，直接用頂部 selector；live 時會先確認，然後短暫重啟 shared tunnel。
9. 完成後按 `Stop shared tunnel`。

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

TunnelDeck 目前係 application proxy launcher，唔係 Windows Filtering Platform／macOS Network Extension system VPN。Registered integrations 已針對 app launch flags 驗證；Custom apps 只有喺本身支援 Chromium proxy flags、`HTTP_PROXY`／`HTTPS_PROXY`／`ALL_PROXY` 或等效設定時先會經 tunnel，所以 UI 會清楚標示 `Compatibility not verified`。

macOS built-in updater mode 係例外：Sparkle 使用系統 networking，唔會讀取 Chromium flags，所以 TunnelDeck 需要暫時修改 active network service 嘅 Automatic Proxy 設定。PAC 只匹配指定 OpenAI domains，但呢個限制係 domain-based，唔係 process-based；真正只攔截單一 process 需要已簽署並取得 entitlement 嘅 macOS Network Extension。

已經運行緊嘅 app 必須重啟先可以收到新 proxy flags。TunnelDeck 會先顯示 confirmation，唔會無提示強制重開。

Codex CLI 會從 `PATH`、常見 npm／Homebrew／standalone installer 路徑，以及已安裝 ChatGPT／Codex app resources 自動偵測。每次 `Open Codex CLI` 都會開一個新 Terminal session，並只向該 process 注入 TunnelDeck proxy environment；已經運行緊嘅 CLI session唔會被改動。特殊安裝位置可用 `TUNNELDECK_CODEX_CLI_PATH` 指定完整 executable path。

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
