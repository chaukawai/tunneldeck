# SwiftUI implementation reference

## Source map

- Main UI: `ui/macos/Sources/TunnelDeckApp.swift`
- Bundle metadata: `ui/macos/Resources/Info.plist`
- Build script: `ui/macos/build_app.sh`
- Shared CLI: `tunnelctl`
- Shared lifecycle: `core/`
- App adapters: `apps/<app>/`

Treat `tunnelctl` as the mutation boundary. SwiftUI may read non-sensitive state files and execute read-only health checks, but must call the CLI to start, stop, or launch routes.

## State ownership

Use one `@MainActor ObservableObject` controller for dashboard-wide operational state:

- registered apps and selected app
- available regions and selected region
- config readiness
- proxy process and health
- direct and proxy IP display
- busy state, current activity, and last error

Run blocking processes away from the main actor. Publish results on the main actor. Disable only conflicting controls while busy.

Do not infer a healthy tunnel solely from a PID. Distinguish:

1. process exists
2. local port listens
3. proxy IP responds

Expose a degraded state when these disagree.

## Component boundaries

Keep view components small and semantic:

- `AppSidebar`
- `HeaderView`
- `RouteCard`
- `RouteNode`
- `RouteRail`
- `ControlGrid`
- `ControlCard`
- `ActivityBar`
- `StatusBadge`

Pass rendered state into leaf components. Keep commands in the controller.

When app metadata grows, introduce a shared app descriptor rather than adding app-name conditionals throughout views:

```swift
struct AppDescriptor: Identifiable {
    let id: String
    let displayName: String
    let symbolName: String
}
```

## Motion

Use one route packet animation as the signature motion. Drive repeating motion with `TimelineView(.animation)` so view updates and reconnects do not strand one-shot animation state. Read `accessibilityReduceMotion` from the environment:

```swift
@Environment(\.accessibilityReduceMotion) private var reduceMotion
```

When enabled, render the live rail and packet statically. Avoid perpetual animation elsewhere.

## Copy

Use active, operational language:

- Start tunnel
- Stop tunnel
- Launch Codex
- Inspect route
- Add the TW WireGuard config to continue.
- Port 25344 is in use. Stop the other tunnel and try again.

Do not show multiline command output directly as the main status. Parse or summarize it, and send detailed diagnostics to logs.

For WireGuard import panels, do not rely on `UTType(filenameExtension: "conf")` alone — Launch Services often types exports as `public.plain-text` / `public.data`, which greys them out. Declare `local.tunneldeck.wireguard-config` in Info.plist, allow that type plus plain text / data, and use `NSOpenSavePanelDelegate.panel(_:shouldEnable:)` to enable only `.conf` by extension. Content is still validated by `validateWireGuardConfig`.

## Validation

Run:

```bash
for f in tunnelctl core/*.sh apps/*/*.sh ui/macos/build_app.sh; do bash -n "$f"; done
./tunnelctl build-ui
plutil -lint ui/macos/Resources/Info.plist dist/TunnelDeck.app/Contents/Info.plist
lipo -archs dist/TunnelDeck.app/Contents/MacOS/TunnelDeck
codesign --verify --deep --strict dist/TunnelDeck.app
```

Expected architectures:

```text
x86_64 arm64
```

If display access exists, open with `./tunnelctl ui` and inspect:

- 860 × 620 minimum window
- a larger desktop window
- long app names and status messages
- keyboard focus order
- live and idle rail
- missing config and command failure
- Reduce Motion
