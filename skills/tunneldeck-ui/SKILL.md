---
name: tunneldeck-ui
description: Design, implement, review, or refine TunnelDeck user interfaces and native macOS SwiftUI components. Use for changes involving layout, colors, typography, route visualization, tunnel or app state, controls, accessibility, responsive window behavior, UI copy, app integration presentation, or visual QA under ui/macos/.
---

# TunnelDeck UI

Build a calm, route-first macOS control surface without coupling the shared UI to one application.

## Load the design source

Read `../../docs/design-system.md` completely before making UI decisions.

For SwiftUI implementation details, state ownership, and validation commands, read `references/swiftui-implementation.md`.

## Workflow

1. Inspect `AGENTS.md`, the current UI source, `tunnelctl`, and the affected app adapter.
2. Identify whether the change belongs to shared tunnel UI or `apps/<app>/`.
3. List the required idle, busy, live, missing, degraded, and error states.
4. Preserve the route topology as the main information structure.
5. Derive every color, type, spacing, radius, and motion choice from the design system.
6. Keep shell lifecycle behavior in `core/`; invoke `tunnelctl` from Swift for mutations.
7. Implement native keyboard, VoiceOver, contrast, and Reduce Motion behavior.
8. Build and validate the universal app.
9. Open and visually inspect the app when display access is available. Check minimum size and a larger window.

## Decision rules

- Put provider, region, process, port, and health behavior in shared core/UI.
- Put launch paths, app icons, app labels, and app-specific monitoring in an app adapter.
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
- Did the build, plist, architecture, and signature checks pass?
