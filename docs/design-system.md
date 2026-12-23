# TunnelDeck design system

## Product thesis

TunnelDeck gives technical desktop users one calm place to see and control which application uses a private route. The interface has one job: make the active path, its state, and the next safe action immediately legible across macOS and Windows.

The visual metaphor is a network operations deck at night: quiet, precise, low-glare, and alive only where traffic is moving.

## Design principles

1. **Show the route before the controls.** The origin → tunnel → app topology is the primary explanation of the product.
2. **State must be observable.** Never communicate live routing through color alone. Pair color with text, icon, and actionable status copy.
3. **One system, many apps.** Shared tunnel controls stay visually stable while the selected application changes.
4. **Calm until attention is needed.** Mint indicates healthy activity; amber is reserved for a condition requiring action.
5. **Desktop over ornamental.** Use platform-native dialogs, secure desktop behavior, and restrained materials. The shared UI must not read like a browser page.
6. **Technical without being hostile.** Use plain verbs for actions and monospace only for routing metadata, ports, IPs, and state labels.

## Color tokens

| Token | Hex | Use |
|---|---:|---|
| Ink | `#09131F` | Main background and deepest layer |
| Deep Water | `#14283A` | Background gradient and elevated depth |
| Mint | `#67E6D0` | Healthy/live route, focus accent, positive status |
| Route Blue | `#4587FF` | Primary launch action and selected route emphasis |
| Amber | `#FFB56B` | Warning, degraded route, user action required |
| Steel | `#718297` | Idle state and secondary telemetry |

Use white overlays rather than inventing extra grays:

- Elevated surface: white at 3.5–6.5%
- Hairline border: white at 7.5–9%
- Disabled content: 40% opacity
- Secondary text: system secondary foreground style

Do not use mint as a large background fill. It is a signal, not wallpaper.

## Typography

- Display/title: system rounded, semibold, 27–30 pt.
- Section/action: system default, semibold, 13–14 pt.
- Body/support: system default, regular, 11–12 pt.
- Telemetry/eyebrow: system monospaced, bold, 8–11 pt, tracking 1–1.8 pt.
- IP, port, region code, route state, and technical labels may use monospace.
- Sentences and button labels use sentence case. Avoid title case everywhere.

## Layout

The desktop control surface uses a stable two-zone frame:

```text
┌──────────────────┬───────────────────────────────────────────┐
│ Product + apps   │ Route context + region + live status      │
│                  ├───────────────────────────────────────────┤
│ App selection    │ This Mac ─── Surfshark ─── Selected app   │
│                  ├─────────────────────┬─────────────────────┤
│ Local telemetry  │ Route controls      │ App controls        │
│                  ├─────────────────────┴─────────────────────┤
│                  │ Activity / error / recovery guidance      │
└──────────────────┴───────────────────────────────────────────┘
```

- Minimum window: 860 × 620 pt.
- Sidebar: 218 pt.
- Main inset: 28 pt.
- Major vertical rhythm: 22 pt.
- Control gaps: 12 pt.
- Route card height: approximately 154 pt.
- Standard card radius: 14 pt; primary route surface: 20 pt.
- Keep a 1 px optical separator between navigation and workspace.

When the app list grows, preserve the route workspace and allow the sidebar list to scroll.

## Signature element: route rail

The route rail is TunnelDeck’s identifying element.

- Show exactly three conceptual nodes: current Mac, active tunnel provider/region, selected app.
- Use a one-pixel line for the physical route.
- When live, tint the rail mint and move a small illuminated packet from left to right.
- Drive the packet from an animation timeline rather than one-shot view state so reconnects and region switches cannot leave it stopped.
- When idle, keep the complete topology visible in steel/white at low opacity.
- Respect Reduce Motion: show a static illuminated rail instead of a moving packet.
- Never animate an error state continuously.

## Components

### App sidebar

- Show product identity once at the top.
- Separate applications into **Verified** and **Custom** sections.
- Label every custom app `Compatibility not verified`; never imply support from successful selection alone.
- Provide a native `Add app…` action below the Custom list.
- Use the selected custom app's real macOS icon when available.
- Use app name and a restrained SF Symbol.
- Indicate selection with surface contrast plus a mint dot.
- Distinguish selection from routing: use a route glyph and `Routed now` for apps launched on the shared tunnel.
- Keep proxy ports and project/runtime context in the quiet footer.

### Region control

- Place region selection beside global tunnel status.
- Do not ship hard-coded regions or default configs.
- Populate the selector only from user-imported WireGuard profiles.
- Provide `Import VPN config` beside the selector and as the primary empty-state action.
- Group import and delete into one compact bordered tool cluster with equal hit targets and distinct Mint/Amber hierarchy.
- Make delete a target menu listing all imported profiles; choosing a delete target must not change the active selection.
- Confirm before deleting both metadata and the copied `.conf`.
- Allow deleting inactive profiles while a tunnel is live. Protect only the profile backing the live tunnel and direct the user to stop first.
- Mark the live profile `In use` with a lock in the delete menu; selecting it must show a dedicated explanatory alert.
- Changing an idle selection updates readiness state without starting the tunnel.
- Show `App only` and `Whole device` as a compact routing scope control above the route rail. Pair the selected state with text and `aria-pressed`.
- Whole device uses macOS `wg-quick` or WireGuard for Windows and changes the destination to `All applications`. On macOS, explain how to install missing Homebrew tools. Show the automatic installer only on Windows. Hide App only proxy ports during whole-device routing. Keep its prerequisites, administrator approval, connection interruption and app restart guidance visible. Unsupported platforms show an explanation, rather than offering a nonfunctional action.
- Changing an idle scope saves the choice without connecting. Changing a live scope requires confirmation, asynchronous reconnection, accurate health feedback and recovery on failure. Stop the native VPN before restoring App only; do not run both transports concurrently.
- Keep region selection available while live. Require confirmation, explain the brief interruption, then show loading while the shared tunnel restarts.
- Preserve the routed-app set across a successful region switch.

### Status badge

- Use `TUNNEL LIVE`, `TUNNEL IDLE`, or `TUNNEL DEGRADED`.
- Combine dot, text, and color.
- Do not label the shared tunnel as “Codex VPN”.

### Control cards

- Use four primary capabilities: prepare config, start/stop tunnel, launch selected app, inspect route.
- Keep one visually prominent action: launching the selected app.
- Use exact active verbs: “Start tunnel”, “Stop tunnel”, “Launch Codex”, “Inspect route”.
- When multiple apps are routed, label the destructive action `Stop shared tunnel` and state how many apps will disconnect.
- Explain the consequence in one short supporting line.
- Disabled cards must remain readable and explain prerequisites through nearby state copy.

### Activity bar

- Show one current event or recovery instruction.
- Busy state uses progress plus present participle: “Starting TW tunnel…”.
- Errors state what failed and the next corrective action.
- Never display raw private config contents or private keys.

### Problem reports

- Keep `Report a problem` beside the sidebar diagnostics. Open a keyboard-accessible dialog that preserves the current route.
- Dropping local images on the sidebar report button opens a draft with thumbnails. Highlight the drop target during file drags, accept files anywhere in the open dialog, show the remaining capacity and keep a keyboard-accessible picker. Never fetch a dragged URL.
- Show `Report now` beside activity and update errors. Prefill an editable, filtered summary of the specific error selected. Keep manual reports blank. Never send on opening the dialog.
- Accept plain text, up to three pasted, dropped or selected PNG, JPEG, WebP, GIF, BMP or AVIF images, or both. Show the per-image 12 MB limit, a first-frame notice for animations and thumbnails with individually labelled removal buttons.
- Rebuild offline images from decoded pixels. Keep JPEG photos as JPEG and store other screenshots as PNG. Never include original filenames or source files.
- Keep the filtered plain-text log unchecked by default. Include the platform and route summary only in that optional log. Show exactly what it contains in Preview. Never include raw logs or hidden profile data.
- Always allow ZIP export. Show online submission only when a receiver is configured, describe the destination, and wait for an explicit send action.
- Preserve the draft on a cancelled save or failed delivery. Distinguish a saved file from a confirmed delivery with a reference number.

### App updates

- Check in the background without blocking tunnel startup or application launch.
- Show available updates as a compact Amber operational notice after the route controls.
- When a newer release is available, show a compact Amber version button below the sidebar update controls. Activating it reveals and focuses the update notice without starting a download. Background checks must preserve scroll position and keyboard focus.
- State the target version and release notes, with one `Download update` action.
- A failed background check stays silent; a user-requested check returns actionable feedback.
- Keep the installed version and `Check for updates` in the sidebar. Offer a manual Google Drive file link and a way to restore a configured default.
- Show a downward download icon and progress without blocking route controls. Change the icon to a check mark when the installer has been verified. After verifying the signed release and installer hash, offer `Update & restart` and require explicit confirmation in a native dialog. Keep cancellation safe and preserve the verified download.
- Explain active routing restrictions beside the install action. Require users to stop whole-device VPN on either platform or stop App only routing on Windows. Disable conflicting controls during installation and announce the restart through the loading overlay.
- Show installation failures beside the verified update. Offer `Open installer` for project builds and recoverable installation failures only.
- For manual installation on Mac, keep the full instructions visible beside `Open installer`. Explain how to quit, drag TunnelDeck into Applications, choose Replace and reopen. Keep the user's current app running until they quit it.
- After installing a verified, ad-hoc signed Mac update, show `Before you open TunnelDeck` before the first launch attempt. Explain that `Done` keeps the app and `Move to Trash` removes it. Wait for the user to choose `Open TunnelDeck` or `Restore Previous Version`.
- If macOS blocks the launch, wait for the user to dismiss the system warning. On a confirmed Gatekeeper denial, explain when to use `Open Anyway` and offer `Open Privacy & Security` and `Restore Previous Version`. Only open Settings after the user chooses it and the reminder closes. Leave system approval to the user. Never time out the decision or roll back on a timer.
- Offer a validated Google Drive browser link for a transport failure. Do not offer a fallback when signature or integrity validation fails.

### Loading overlay

- Show a compact blocking overlay for start, stop, launch, region operations, and route inspection.
- Pair the native progress indicator with the current active-voice status message.
- Keep the route visible behind a low-opacity scrim so users retain context.
- Disable underlying actions while loading and expose the message through VoiceOver.
- Respect Reduce Motion when presenting or changing the overlay.

## State language

| State | Visual | Example copy |
|---|---|---|
| Ready | Mint icon, neutral surface | Route is ready to start. |
| Idle | Steel dot | Tunnel is idle. |
| Busy | Progress indicator | Starting TW tunnel… |
| Live | Mint rail and badge | Tunnel is live. Codex can use the private route. |
| Missing config | Amber icon | Add the TW WireGuard config to continue. |
| Degraded | Amber badge | Tunnel process is running, but the proxy IP is unavailable. |
| Error | Amber icon and recovery | Port 25344 is in use. Stop the other tunnel and try again. |

Avoid vague copy such as “Something went wrong”, “Submit”, or “OK” as a primary action.

## Interaction rules

- Keep state-changing work asynchronous; never freeze the window while shell commands run.
- Disable conflicting controls while an operation is running.
- Refresh state on launch, after each operation, and when the app returns to foreground.
- Do not start a tunnel merely because the user changed app or region.
- Confirm before replacing credentials or stopping a tunnel used by another registered app.
- Reuse a healthy tunnel when launching additional apps in the same region.
- Restart the shared tunnel only after explicit region-switch confirmation; warn every routed app about the brief interruption.
- Preserve the selected app and region between launches when preferences are introduced.
- Use native file panels for importing configs and native workspace APIs for opening folders/apps.
- Validate WireGuard sections and field values before creating a profile. Show an actionable error alert when validation fails.
- Importing a profile while the tunnel is live must not select or activate it. Confirm that the current route remains unchanged.
- Before launching a verified app that must be restarted to apply proxy flags, detect whether it is already running and confirm the quit/relaunch consequence.

## Accessibility

- Maintain at least 4.5:1 contrast for body text and 3:1 for large text/icons.
- Give route rails and icon-only elements VoiceOver labels.
- Keep a visible keyboard focus treatment using Mint.
- Support full keyboard traversal and activation.
- Do not encode live, idle, warning, or error solely by color.
- Honour Reduce Motion for the packet animation.
- Avoid truncating the recovery instruction; allow the activity message to wrap to two lines.

## App extensibility

Adding an app must not require redesigning the dashboard.

- Discover registered apps through `./tunnelctl apps`.
- Keep app display metadata and launch behavior under `apps/<app>/`.
- Let the UI derive labels and icons from app metadata when that layer is added.
- Keep tunnel provider, region, ports, and health in the shared core.
- Use “selected app” in shared UI logic; use real app names only in rendered labels.

## Anti-patterns

- Generic glassmorphism with large blur and glowing gradients.
- A grid of unrelated metrics above the route.
- Green for every clickable control.
- Huge marketing headlines in an operational utility.
- Hard-coded Codex identity in shared tunnel components.
- Reimplementing proxy lifecycle inside SwiftUI instead of calling `tunnelctl`.
- Presenting logs as the default interface.
- Starting or switching a live route without an explicit user action.

## Definition of done

- The route and selected app are understandable within five seconds.
- Idle, busy, live, missing-config, degraded, and error states are represented.
- App-specific behavior remains under `apps/<app>/`.
- Swift and shell code compile or parse successfully.
- The universal app bundle passes plist, architecture, and code-sign validation.
- The built app is visually inspected at minimum size and a larger desktop size when display access is available.
- Keyboard, VoiceOver labels, contrast, and Reduce Motion are checked for changed components.
