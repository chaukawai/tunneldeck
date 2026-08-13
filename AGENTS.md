# TunnelDeck project rules

TunnelDeck is a cross-platform desktop per-app routing tool. The repository root is the product root; `desktop/` is the shared macOS/Windows app and `apps/<app>/` contains legacy macOS app-specific integrations.

Read in this order:

1. User request
2. This file
3. `docs/design-system.md` for UI work
4. `skills/tunneldeck-ui/SKILL.md` for UI implementation or review
5. Relevant source files

## Architecture

- Keep the portable tunnel lifecycle, WireGuard validation, health checks, and application launch behavior in `desktop/main/services/`.
- Isolate operating-system branches inside service adapters; renderer code must not branch on filesystem or process APIs.
- Keep the shared desktop control surface in `desktop/`.
- Treat `core/`, `apps/<app>/`, `ui/macos/`, and the Bash lifecycle as legacy macOS fallbacks until the shared desktop app reaches release parity.
- Register verified applications in the shared application launcher and, while legacy support remains, mirror the entry in `tunnelctl`; never hard-code Codex into tunnel lifecycle behavior.
- Store generated state through Electron's platform user-data directory: macOS Application Support or Windows AppData. Never store writable runtime state inside an installed app bundle.
- Never commit private keys, runtime files, logs, downloaded binaries, or build output.

## UI rule

All user-facing UI changes must follow `docs/design-system.md`.

- Preserve the route-first mental model: origin → tunnel → selected app.
- Treat connection state as operational information, not decoration.
- Use the established navy, mint, blue, amber, and steel tokens.
- Keep Electron context isolation enabled, disable renderer Node integration, and expose only narrow preload APIs.
- Keep the UI app-agnostic. App identity belongs in selection and adapter metadata.
- Do not invoke shell strings from the renderer. Expose narrow validated actions through the preload bridge and main-process services.
- Provide useful idle, busy, success, unavailable, and error states.
- Keep keyboard focus, VoiceOver labels, contrast, and reduced-motion behavior intact.

## Required verification

For legacy shell changes:

```bash
for f in tunnelctl core/*.sh apps/*/*.sh ui/macos/build_app.sh; do bash -n "$f"; done
```

For legacy macOS UI changes:

```bash
./tunnelctl build-ui
plutil -lint ui/macos/Resources/Info.plist dist/TunnelDeck.app/Contents/Info.plist
lipo -archs dist/TunnelDeck.app/Contents/MacOS/TunnelDeck
codesign --verify --deep --strict dist/TunnelDeck.app
```

Visually inspect the built app when display access is available. Do not start, stop, or switch a live tunnel merely to validate layout.

For shared desktop changes:

```bash
npm run desktop:check
npm run desktop:test
npm run desktop:fetch-runtime
```

Build the relevant platform package when its toolchain is available. Do not commit `node_modules/`, `.vendor/`, or `dist/`.
