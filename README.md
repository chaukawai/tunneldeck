# TunnelDeck

TunnelDeck 係一個 macOS per-app VPN launcher：本機及其他程式維持原有網絡，只讓指定 app 經 WireGuard-compatible VPN proxy 連線。

## Current version

| Item | Current snapshot |
|---|---|
| App version | `0.1.0` (build `1`) |
| Snapshot date | `2026-07-21` |
| Source baseline | `e3e393b` |
| macOS | macOS 13+ |
| Architectures | Apple Silicon `arm64` + Intel `x86_64` |
| Verified apps | Codex、Claude |
| VPN protocol | Standard WireGuard `.conf` via `wireproxy` |

目前版本包括：

- 原生 SwiftUI route dashboard
- User-imported VPN profiles；repo／App 唔附帶預設地區或 private config
- 嚴格 WireGuard config validation 及錯誤提示
- VPN profile import、target delete、live-profile protection
- 多 app 共用單一 live tunnel
- Live VPN profile switch、loading 及受影響 apps 提示
- Codex／Claude 已運行時嘅 quit-and-relaunch confirmation
- Localhost bypass：`localhost`、`127.0.0.1`、`::1`、`*.local`
- Watchdog、IP inspection、runtime logs

目前支援：

- Registered apps：已驗證 integration，例如 Codex、Claude
- Custom apps：由使用者選擇，使用標準 proxy settings，compatibility 不保證

架構已預留 `apps/<app>/`，之後可以加入其他程式而毋須複製 proxy engine。

## Structure

```text
tunneldeck/
├── tunnelctl              # Project CLI
├── core/                  # 共用 proxy lifecycle、health check、watchdog
├── apps/
│   ├── codex/             # Codex launcher、monitor
│   ├── claude/            # Claude launcher、monitor
│   └── custom/            # User-selected app launcher
├── ui/macos/              # 原生 SwiftUI 控制台
├── bin/                   # wireproxy binary（不納入 Git）
└── runtime/
    ├── log/
    └── run/
```

`bin/` 與 `runtime/` 只適用於由 project folder 執行 CLI。從 `.app` 啟動時，TunnelDeck 會將可寫資料放於：

```text
~/Library/Application Support/TunnelDeck/
├── bin/                  # wireproxy（如由 app runtime 使用）
└── runtime/
    ├── log/
    └── run/
```

本機 proxy：

- SOCKS5：`127.0.0.1:25344`
- HTTP：`127.0.0.1:25345`

## Setup

TunnelDeck 唔附帶任何預設 VPN config 或地區。首次開啟 App：

1. 按 `Import VPN config`
2. 選擇 VPN provider 匯出嘅 WireGuard `.conf`
3. TunnelDeck 會驗證 `[Interface]`、`[Peer]`、keys、Address、AllowedIPs 及 Endpoint
4. 每個有效檔案會成為一個可選 VPN profile

匯入檔案只會儲存於：

```text
~/Library/Application Support/TunnelDeck/vpn-configs/
```

Profile metadata：

```text
~/Library/Application Support/TunnelDeck/vpn-profiles.json
```

Importing another profile while a tunnel is live only adds it to the selector. It does not switch or restart the current tunnel.

TunnelDeck launchers always bypass the VPN proxy for:

```text
localhost, 127.0.0.1, ::1, *.local
```

```bash
chmod +x tunnelctl core/*.sh apps/*/*.sh
./tunnelctl install
```

## Usage

管理共用 tunnel：

```bash
./tunnelctl start <profile-id> "<config-path>"
./tunnelctl status
./tunnelctl check
./tunnelctl stop
```

啟動指定 app：

```bash
./tunnelctl apps
./tunnelctl run codex <profile-id> "<config-path>"
./tunnelctl run claude <profile-id> "<config-path>"
./tunnelctl observe codex
./tunnelctl observe claude
```

## Native macOS UI

TunnelDeck 提供原生 SwiftUI dashboard，設計語言取自 route topology：左側選擇 app、中央顯示 Mac → VPN Gateway → app 路線，並提供 profile、tunnel lifecycle、launch 及 IP inspection。

```bash
./tunnelctl build-ui
./tunnelctl ui
```

輸出：

```text
dist/TunnelDeck.app
```

`build-ui` 只會 build 原生 app，適合開發者在本機測試或直接打開：

```bash
./tunnelctl build-ui
open dist/TunnelDeck.app
```

`package-ui` 會先 build app，再建立可雙擊安裝的 macOS package，適合派發給一般使用者：

```bash
./tunnelctl package-ui
```

開發人員如想用簡單 GUI 選單處理常用操作，可在 Finder 雙擊 `menu`，或在 project folder 執行：

```bash
./menu
```

選單提供 Build app、Build installer、Open built app、Verify bundle 與 Show tunnel status。由 Terminal／Finder 啟動時，`menu` 會自動最小化 Terminal，完成後用 GUI dialog 顯示結果；如要保留 Terminal，可用 `MENU_KEEP_TERMINAL=1 ./menu`。`tunnelctl` 保持為一般 command-line interface；執行 `./tunnelctl` 只會顯示 Usage。

Build app 或 Build installer 前，請先完全 Quit `TunnelDeck.app`。macOS 不應在 app 正在運行時覆寫它的 bundle；menu 會顯示明確提示，關閉 app 後再重試即可。

Build 後，`.app` 會包含 `tunnelctl`、`core/` 與 `apps/` 控制 scripts；不會記錄 build machine 的絕對 project path。可將 `TunnelDeck.app` 壓縮成 zip 交付，接收者毋須設定 `TUNNELDECK_ROOT`。

`wireproxy` 不會納入 Git，但每次 build 會下載指定版本、驗證 checksum，並將 Apple Silicon 與 Intel 版本直接放入 `.app`。所以接收者首次開啟 app 不需要 Swift、Xcode、Terminal、Homebrew、Go 或網絡下載；VPN 仍必須由使用者按 `Start tunnel` 才會連線。

如要以 CLI 使用或自行 build，則可用：

```bash
git clone https://github.com/chaukawai/tunneldeck.git
cd tunneldeck
./tunnelctl install
./tunnelctl build-ui
open dist/TunnelDeck.app
```


App 會自動讀取 build 時已註冊的 integrations。Build 為 Apple Silicon + Intel universal binary，最低支援 macOS 13。

### Double-click installer

如要交付給不熟悉 Swift 或 Terminal 的使用者，build `.pkg` installer：

```bash
./tunnelctl package-ui
```

輸出在 `dist/TunnelDeck-0.1.0.pkg`。一般使用者應下載這個檔案，而不是 clone repo：只需雙擊 `.pkg`，按 macOS Installer 的步驟安裝，app 會放到 `/Applications/TunnelDeck.app`，然後一 click app 即可使用，毋須 Swift、Xcode、Terminal 或 build。

目前 installer 尚未以 Apple Developer ID notarize；要避免其他 Mac 的 Gatekeeper 警告，需在 release 前加入 Developer ID Application／Installer certificate 和 Apple notarization。

Sidebar 將應用程式分為：

- **Verified**：由 TunnelDeck adapter 提供及測試
- **Custom**：使用者透過原生 app picker 加入，顯示 `Compatibility not verified`

Custom app 清單儲存於：

```text
~/Library/Application Support/TunnelDeck/custom-apps.json
```

## Multiple apps

多個 apps 可以同時共用一條 tunnel：

```bash
./tunnelctl run codex <profile-id> "<config-path>"
./tunnelctl run-custom "/Applications/Example.app" <profile-id> "<config-path>"
```

第二個 app 會重用現有 tunnel，不會重啟 wireproxy。所有 routed apps 必須共用同一 VPN profile。

可由 UI 直接切換 live region；TunnelDeck 會先確認影響、顯示 loading，然後短暫重啟 shared tunnel。CLI 用法：

```bash
./tunnelctl switch <profile-id> "<config-path>"
```

若 Codex 不在 `/Applications/Codex.app`：

```bash
CODEX_APP="/Applications/YourCodex.app" \
  ./tunnelctl run codex <profile-id> "<config-path>"
```

若 Claude 不在 `/Applications/Claude.app`：

```bash
CLAUDE_APP="/Applications/YourClaude.app" \
  ./tunnelctl run claude <profile-id> "<config-path>"
```

## Adding another app

新增 `apps/<app>/launch.sh`，再喺 `tunnelctl` 註冊 app command。共用 WireGuard、proxy ports、watchdog、imported profiles 仍由 core／TunnelDeck UI 管理。

## Troubleshooting

```bash
./tunnelctl check
./tunnelctl status
tail -f runtime/log/wireproxy.log
tail -f runtime/log/wireproxy_watchdog.log
```

若由 `TunnelDeck.app` 啟動，logs 改為：

```bash
tail -f "$HOME/Library/Application Support/TunnelDeck/runtime/log/wireproxy.log"
tail -f "$HOME/Library/Application Support/TunnelDeck/runtime/log/wireproxy_watchdog.log"
```

請勿同時由兩個 TunnelDeck copies 啟動 wireproxy。如果舊 instance 仍佔用 ports，先從原本位置停止佢。

如果 app 或 in-app browser 顯示 `ERR_PROXY_CONNECTION_FAILED`：

1. 執行 `./tunnelctl status` 及 `./tunnelctl check`
2. 確認 `127.0.0.1:25344`／`:25345` 正在 listen
3. 已開啟嘅 Codex／Claude 必須經 TunnelDeck 確認重開一次，先會套用最新 proxy flags
4. Localhost 測試應使用 bypass；唔應經 VPN proxy
