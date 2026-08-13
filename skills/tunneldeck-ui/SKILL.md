---
name: tunneldeck-ui
description: Design, implement, review, or refine the shared TunnelDeck macOS and Windows desktop UI, plus legacy macOS SwiftUI components. Use for layout, colors, typography, route visualization, tunnel or app state, controls, accessibility, responsive window behavior, UI copy, integration presentation, or visual QA under desktop/ or ui/macos/.
---

# TunnelDeck UI

Build a calm, route-first desktop control surface without coupling the shared UI to one application or operating system.

## Load the design source

Read `../../docs/design-system.md` completely before making UI decisions.

For legacy SwiftUI work, read `references/swiftui-implementation.md`. For the shared app, inspect `desktop/main/`, `desktop/preload.js`, and `desktop/renderer/`.

## Workflow

1. Inspect `AGENTS.md`, the current UI source, and the affected service adapter.
2. Identify whether the change belongs to shared renderer, portable main-process service, platform adapter, or legacy macOS fallback.
3. List the required idle, busy, live, missing, degraded, and error states.
4. Preserve the route topology as the main information structure.
5. Derive every color, type, spacing, radius, and motion choice from the design system.
6. Keep renderer code sandboxed; use only the narrow preload API for filesystem, process, and tunnel mutations.
7. Implement keyboard, accessible names, contrast, and Reduce Motion behavior on macOS and Windows.
8. Build and validate the applicable installer or legacy universal app.
9. Open and visually inspect the app when display access is available. Check minimum size and a larger window.

## Decision rules

- Put provider, region, process, port, and health behavior in shared main-process services.
- Put launch paths, app labels, and OS-specific process behavior in an application service adapter.
- Use one prominent action per view; default to launching the selected app.
- Use Mint only for healthy route signal and focus, Route Blue for the prominent launch action, and Amber for attention.
- Keep telemetry in monospace and human instructions in the system body face.
- Show status with words and icons in addition to color.
- Prefer a static complete route over hiding unavailable nodes.
- Distinguish the selected app from the set of apps already routed through the shared tunnel.
- Reuse one live region for multiple apps; require explicit confirmation and loading feedback before switching the shared region.
- Never reveal credentials, private config contents, or sensitive logs in the UI.

## Review checklist

- Does the first screen explain which app uses which route?
- Can the user distinguish ready, idle, busy, live, degraded, and failed states?
- Does changing app or region avoid silently changing a live route?
- Does stopping a shared tunnel clearly identify the apps that will disconnect?
- Is shared code free of hard-coded Codex behavior?
- Are controls disabled only when necessary, with the prerequisite made clear?
- Are recovery messages specific and actionable?
- Are focus, VoiceOver, contrast, and Reduce Motion covered?
- Did JavaScript validation, runtime checksum verification, the applicable platform build, and package inspection pass?
