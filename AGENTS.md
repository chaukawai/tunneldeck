# TunnelDeck project rules

TunnelDeck is a macOS per-app routing tool. The repository root is the product root; `apps/<app>/` contains app-specific integrations.

Read in this order:

1. User request
2. This file
3. `docs/design-system.md` for UI work
4. `skills/tunneldeck-ui/SKILL.md` for UI implementation or review
5. Relevant source files

## Architecture

- Keep shared tunnel lifecycle, WireGuard, health checks, and watchdog logic in `core/`.
- Keep application launch and application-specific monitoring in `apps/<app>/`.
- Keep the native control surface in `ui/macos/`.
- Register new applications through `tunnelctl`; never hard-code Codex into shared core behavior.
- Store generated state under `runtime/`, downloaded executables under `bin/`, and imported WireGuard profiles under `~/Library/Application Support/TunnelDeck/vpn-configs/`.
- Never commit private keys, runtime files, logs, downloaded binaries, or build output.

## UI rule

All user-facing UI changes must follow `docs/design-system.md`.

- Preserve the route-first mental model: origin → tunnel → selected app.
- Treat connection state as operational information, not decoration.
- Use the established navy, mint, blue, amber, and steel tokens.
- Prefer native SwiftUI and SF Symbols; do not introduce a web shell for the macOS app.
- Keep the UI app-agnostic. App identity belongs in selection and adapter metadata.
- Do not duplicate shell lifecycle logic inside Swift. Invoke `tunnelctl` for state-changing operations.
- Provide useful idle, busy, success, unavailable, and error states.
- Keep keyboard focus, VoiceOver labels, contrast, and reduced-motion behavior intact.

## Required verification

For shell changes:

```bash
for f in tunnelctl core/*.sh apps/*/*.sh ui/macos/build_app.sh; do bash -n "$f"; done
```

For macOS UI changes:

```bash
./tunnelctl build-ui
plutil -lint ui/macos/Resources/Info.plist dist/TunnelDeck.app/Contents/Info.plist
lipo -archs dist/TunnelDeck.app/Contents/MacOS/TunnelDeck
codesign --verify --deep --strict dist/TunnelDeck.app
```

Visually inspect the built app when display access is available. Do not start, stop, or switch a live tunnel merely to validate layout.
