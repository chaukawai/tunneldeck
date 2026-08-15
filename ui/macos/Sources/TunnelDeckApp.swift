import SwiftUI
import AppKit
import UniformTypeIdentifiers

struct AppDescriptor: Identifiable, Hashable, Codable {
    enum Kind: String, Codable {
        case registered
        case custom
    }

    let id: String
    let displayName: String
    let bundleIdentifier: String?
    let path: String?
    let kind: Kind

    var compatibilityLabel: String {
        kind == .registered ? "Verified route" : "Compatibility not verified"
    }

    var symbolName: String {
        switch id {
        case "registered:codex": return "chevron.left.forwardslash.chevron.right"
        case "registered:claude": return "sparkles"
        default: return "app.dashed"
        }
    }
}

/// Default install path for a registered app, used to detect a running instance
/// before relaunching it with new proxy settings. Add an entry here when
/// registering a new app in `apps/<app>/` and `tunnelctl`.
let registeredAppInstallCandidates: [String: [String]] = [
    "codex": ["/Applications/Codex.app", "/Applications/ChatGPT.app"],
    "claude": ["/Applications/Claude.app"]
]

/// Legacy display fallback for error copy.
let registeredAppDefaultPaths: [String: String] = [
    "codex": "/Applications/Codex.app",
    "claude": "/Applications/Claude.app"
]

let registeredAppBundleIdentifiers: [String: String] = [
    "codex": "com.openai.codex",
    "claude": "com.anthropic.claudefordesktop"
]

struct VPNProfile: Identifiable, Hashable, Codable {
    let id: String
    let label: String
    let configPath: String
}

@main
struct TunnelDeckApp: App {
    @StateObject private var controller = TunnelController()

    var body: some Scene {
        WindowGroup {
            DashboardView()
                .environmentObject(controller)
                .frame(minWidth: 900, minHeight: 620)
        }
        .windowStyle(.hiddenTitleBar)
        .commands {
            CommandGroup(replacing: .newItem) {}
        }
    }
}

struct DashboardView: View {
    @EnvironmentObject private var controller: TunnelController

    var body: some View {
        ZStack {
            LinearGradient(
                colors: [DeckColor.ink, DeckColor.deepWater],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
            .ignoresSafeArea()

            HStack(spacing: 0) {
                AppSidebar()
                    .frame(width: 246)

                Rectangle()
                    .fill(Color.white.opacity(0.075))
                    .frame(width: 1)

                VStack(alignment: .leading, spacing: 22) {
                    HeaderView()
                    RouteCard()
                    ControlGrid()
                    ActivityBar()
                }
                .padding(28)
            }

            if controller.busy {
                LoadingOverlay(message: controller.statusMessage)
                    .transition(.opacity.combined(with: .scale(scale: 0.97)))
                    .zIndex(10)
            }
        }
        .animation(.easeOut(duration: 0.18), value: controller.busy)
        .preferredColorScheme(.dark)
        .onAppear { controller.refresh() }
        .alert(
            "Stop the shared tunnel?",
            isPresented: $controller.showStopConfirmation
        ) {
            Button("Keep running", role: .cancel) {}
            Button("Stop for all apps", role: .destructive) {
                controller.confirmStopProxy()
            }
        } message: {
            Text(controller.stopConfirmationMessage)
        }
        .alert(
            "Switch VPN region?",
            isPresented: $controller.showRegionSwitchConfirmation
        ) {
            Button("Keep current region", role: .cancel) {
                controller.cancelRegionSwitch()
            }
            Button("Switch region") {
                controller.confirmRegionSwitch()
            }
        } message: {
            Text(controller.regionSwitchConfirmationMessage)
        }
        .alert(
            "Delete VPN profile?",
            isPresented: $controller.showDeleteProfileConfirmation
        ) {
            Button("Keep profile", role: .cancel) {}
            Button("Delete profile", role: .destructive) {
                controller.confirmDeleteProfile()
            }
        } message: {
            Text(controller.deleteProfileConfirmationMessage)
        }
        .alert(
            "VPN config not imported",
            isPresented: $controller.showImportError
        ) {
            Button("Choose another file") {
                controller.importVPNConfig()
            }
            Button("Close", role: .cancel) {}
        } message: {
            Text(controller.importErrorMessage)
        }
        .alert(
            "VPN profile is in use",
            isPresented: $controller.showProfileInUseAlert
        ) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(controller.profileInUseMessage)
        }
        .alert(
            "\(controller.selectedApp.displayName) is already open",
            isPresented: $controller.showRelaunchConfirmation
        ) {
            Button("Keep \(controller.selectedApp.displayName) open", role: .cancel) {}
            Button("Quit and relaunch") {
                controller.confirmRelaunch()
            }
        } message: {
            Text("TunnelDeck must close and reopen \(controller.selectedApp.displayName) to apply the selected VPN proxy. Unsaved work inside \(controller.selectedApp.displayName) could be affected.")
        }
    }
}

struct LoadingOverlay: View {
    let message: String
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack {
            Color.black.opacity(0.28)
                .ignoresSafeArea()

            VStack(spacing: 14) {
                ZStack {
                    Circle()
                        .stroke(Color.white.opacity(0.08), lineWidth: 1)
                        .frame(width: 54, height: 54)
                    ProgressView()
                        .controlSize(.regular)
                        .tint(DeckColor.mint)
                }

                Text(message)
                    .font(.system(size: 11, weight: .semibold, design: .monospaced))
                    .multilineTextAlignment(.center)
                    .lineLimit(2)
                    .frame(maxWidth: 280)

                Text("Keep this window open")
                    .font(.system(size: 9, design: .monospaced))
                    .foregroundStyle(.secondary)
            }
            .padding(.horizontal, 28)
            .padding(.vertical, 24)
            .background(.ultraThinMaterial)
            .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .stroke(Color.white.opacity(0.10), lineWidth: 1)
            )
            .shadow(color: Color.black.opacity(0.34), radius: 28, y: 14)
            .animation(reduceMotion ? nil : .easeInOut(duration: 0.2), value: message)
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Working")
        .accessibilityValue(message)
    }
}

struct AppSidebar: View {
    @EnvironmentObject private var controller: TunnelController

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 11) {
                ZStack {
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(DeckColor.mint.opacity(0.14))
                    Image(systemName: "point.3.connected.trianglepath.dotted")
                        .font(.system(size: 17, weight: .semibold))
                        .foregroundStyle(DeckColor.mint)
                }
                .frame(width: 36, height: 36)

                VStack(alignment: .leading, spacing: 1) {
                    Text("TUNNELDECK")
                        .font(.system(size: 11, weight: .bold, design: .monospaced))
                        .tracking(1.7)
                    Text("Per-app routing")
                        .font(.system(size: 10, design: .monospaced))
                        .foregroundStyle(.secondary)
                }
            }
            .padding(.bottom, 30)

            Text("VERIFIED")
                .utilityLabel()
                .padding(.horizontal, 4)
                .padding(.bottom, 9)

            ForEach(controller.registeredApps) { app in
                SidebarAppRow(
                    app: app,
                    selected: controller.selectedAppID == app.id,
                    routed: controller.routedAppIDs.contains(app.id)
                ) {
                    controller.select(app)
                }
            }

            HStack {
                Text("CUSTOM")
                    .utilityLabel()
                Spacer()
                Text("UNVERIFIED")
                    .font(.system(size: 7, weight: .bold, design: .monospaced))
                    .tracking(0.8)
                    .foregroundStyle(DeckColor.amber.opacity(0.85))
            }
            .padding(.horizontal, 4)
            .padding(.top, 22)
            .padding(.bottom, 9)

            ScrollView {
                VStack(spacing: 4) {
                    ForEach(controller.customApps) { app in
                        SidebarAppRow(
                            app: app,
                            selected: controller.selectedAppID == app.id,
                            routed: controller.routedAppIDs.contains(app.id)
                        ) {
                            controller.select(app)
                        }
                        .contextMenu {
                            Button("Remove from TunnelDeck", role: .destructive) {
                                controller.removeCustomApp(app)
                            }
                        }
                    }

                    Button(action: controller.selectCustomApplication) {
                        HStack(spacing: 9) {
                            Image(systemName: "plus")
                                .font(.system(size: 11, weight: .bold))
                            Text("Add app…")
                                .font(.system(size: 11, weight: .semibold))
                            Spacer()
                        }
                        .foregroundStyle(DeckColor.mint)
                        .padding(.horizontal, 12)
                        .frame(height: 38)
                        .background(Color.white.opacity(0.025))
                        .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: 9, style: .continuous)
                                .strokeBorder(style: StrokeStyle(lineWidth: 1, dash: [4, 4]))
                                .foregroundStyle(Color.white.opacity(0.10))
                        )
                    }
                    .buttonStyle(.plain)
                    .accessibilityHint("Choose a macOS application to add as an unverified custom route")
                }
            }

            Spacer()

            VStack(alignment: .leading, spacing: 9) {
                Label(controller.projectRoot.lastPathComponent, systemImage: "folder")
                    .lineLimit(1)
                Label("SOCKS5 :25344", systemImage: "network")
                Label("HTTP :25345", systemImage: "arrow.left.arrow.right")
            }
            .font(.system(size: 10, design: .monospaced))
            .foregroundStyle(.secondary)
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.white.opacity(0.035))
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        }
        .padding(24)
        .background(Color.black.opacity(0.10))
    }
}

struct SidebarAppRow: View {
    let app: AppDescriptor
    let selected: Bool
    let routed: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 11) {
                appIcon
                    .frame(width: 24, height: 24)
                VStack(alignment: .leading, spacing: 2) {
                    Text(app.displayName)
                        .font(.system(size: 12, weight: .semibold))
                        .lineLimit(1)
                    Text(routed ? "Routed now" : app.compatibilityLabel)
                        .font(.system(size: 8, design: .monospaced))
                        .foregroundStyle(
                            routed
                                ? DeckColor.mint
                                : (app.kind == .registered ? Color.secondary : DeckColor.amber)
                        )
                        .lineLimit(1)
                }
                Spacer()
                if routed {
                    Image(systemName: "point.3.connected.trianglepath.dotted")
                        .font(.system(size: 9, weight: .bold))
                        .foregroundStyle(DeckColor.mint)
                } else {
                    Circle()
                        .fill(selected ? DeckColor.mint : Color.clear)
                        .frame(width: 5, height: 5)
                }
            }
            .padding(.horizontal, 12)
            .frame(height: 48)
            .background(selected ? Color.white.opacity(0.075) : Color.clear)
            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(
            "\(app.displayName), \(routed ? "routed now" : app.compatibilityLabel)"
        )
    }

    @ViewBuilder
    private var appIcon: some View {
        if let path = app.path {
            Image(nsImage: NSWorkspace.shared.icon(forFile: path))
                .resizable()
                .scaledToFit()
        } else {
            Image(systemName: app.symbolName)
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(Color.white.opacity(0.88))
        }
    }
}

struct HeaderView: View {
    @EnvironmentObject private var controller: TunnelController

    var body: some View {
        HStack(alignment: .top, spacing: 18) {
            VStack(alignment: .leading, spacing: 5) {
                Text("PRIVATE ROUTE / \(controller.selectedApp.displayName.uppercased())")
                    .font(.system(size: 11, weight: .bold, design: .monospaced))
                    .tracking(1.8)
                    .foregroundStyle(DeckColor.mint)
                Text("A quiet lane through the noise.")
                    .font(.system(size: 27, weight: .semibold, design: .rounded))
                Text(controller.routeDescription)
                    .font(.system(size: 12))
                    .foregroundStyle(.secondary)
            }

            Spacer()

            Picker(
                "VPN profile",
                selection: Binding(
                    get: { controller.selectedRegion },
                    set: { controller.requestRegionChange($0) }
                )
            ) {
                if controller.profiles.isEmpty {
                    Text("No profiles").tag("")
                } else {
                    ForEach(controller.profiles) { profile in
                        Text(profile.label).tag(profile.id)
                    }
                }
            }
            .labelsHidden()
            .pickerStyle(.menu)
            .frame(width: 118)
            .disabled(controller.busy)
            .help(controller.proxyRunning ? "Switch the live shared tunnel region" : "Select tunnel region")

            HStack(spacing: 4) {
                Button(action: controller.importVPNConfig) {
                    Image(systemName: "plus")
                        .font(.system(size: 11, weight: .bold))
                        .frame(width: 26, height: 26)
                }
                .buttonStyle(ProfileToolButtonStyle(tint: DeckColor.mint))
                .help("Import VPN config")
                .accessibilityLabel("Import VPN config")

                Menu {
                    ForEach(controller.profiles) { profile in
                        Button(role: .destructive) {
                            controller.requestDeleteProfile(profile.id)
                        } label: {
                            Label(
                                profile.id == controller.selectedRegion && controller.proxyRunning
                                    ? "\(profile.label) · In use"
                                    : profile.label,
                                systemImage: profile.id == controller.selectedRegion && controller.proxyRunning
                                    ? "lock.fill"
                                    : "trash"
                            )
                        }
                    }
                } label: {
                    Image(systemName: "trash")
                        .font(.system(size: 11, weight: .semibold))
                        .frame(width: 26, height: 26)
                }
                .menuStyle(.borderlessButton)
                .menuIndicator(.hidden)
                .buttonStyle(ProfileToolButtonStyle(tint: DeckColor.amber))
                .disabled(controller.busy || controller.profiles.isEmpty)
                .help("Choose a VPN profile to delete")
                .accessibilityLabel("Choose a VPN profile to delete")
            }
            .padding(3)
            .background(Color.white.opacity(0.035))
            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .stroke(Color.white.opacity(0.075), lineWidth: 1)
            )

            StatusBadge(active: controller.proxyRunning)
        }
    }
}

struct ProfileToolButtonStyle: ButtonStyle {
    let tint: Color

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(tint)
            .background(
                RoundedRectangle(cornerRadius: 7, style: .continuous)
                    .fill(tint.opacity(configuration.isPressed ? 0.18 : 0.08))
            )
            .overlay(
                RoundedRectangle(cornerRadius: 7, style: .continuous)
                    .stroke(tint.opacity(configuration.isPressed ? 0.42 : 0.18), lineWidth: 1)
            )
            .scaleEffect(configuration.isPressed ? 0.94 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

struct RouteCard: View {
    @EnvironmentObject private var controller: TunnelController

    var body: some View {
        HStack(spacing: 0) {
            RouteNode(
                icon: "desktopcomputer",
                eyebrow: "ORIGIN",
                title: "This Mac",
                detail: controller.directIP
            )
            RouteRail(active: controller.proxyRunning)
            RouteNode(
                icon: "shield.lefthalf.filled",
                eyebrow: controller.selectedProfileLabel.uppercased(),
                title: "Surfshark",
                detail: controller.proxyRunning ? controller.proxyIP : "Tunnel offline",
                accent: true
            )
            RouteRail(active: controller.proxyRunning)
            RouteNode(
                icon: controller.selectedApp.symbolName,
                eyebrow: "DESTINATION",
                title: controller.selectedApp.displayName,
                detail: controller.selectedAppIsRouted
                    ? "Routed now"
                    : (controller.selectedApp.kind == .registered ? "Verified route" : "Unverified route")
            )
        }
        .padding(.horizontal, 20)
        .frame(height: 154)
        .background(
            LinearGradient(
                colors: [Color.white.opacity(0.062), Color.white.opacity(0.035)],
                startPoint: .top,
                endPoint: .bottom
            )
        )
        .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 20, style: .continuous)
                .stroke(Color.white.opacity(0.085), lineWidth: 1)
        )
    }
}

struct RouteNode: View {
    let icon: String
    let eyebrow: String
    let title: String
    let detail: String
    var accent = false

    var body: some View {
        VStack(spacing: 7) {
            ZStack {
                Circle()
                    .fill(accent ? DeckColor.mint.opacity(0.13) : Color.white.opacity(0.055))
                Image(systemName: icon)
                    .font(.system(size: 20, weight: .medium))
                    .foregroundStyle(accent ? DeckColor.mint : Color.white.opacity(0.88))
            }
            .frame(width: 48, height: 48)

            Text(eyebrow)
                .font(.system(size: 8, weight: .bold, design: .monospaced))
                .tracking(1.2)
                .foregroundStyle(.tertiary)
            Text(title)
                .font(.system(size: 13, weight: .semibold))
            Text(detail)
                .font(.system(size: 10, design: .monospaced))
                .foregroundStyle(.secondary)
                .lineLimit(1)
        }
        .frame(width: 142)
    }
}

struct RouteRail: View {
    let active: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        GeometryReader { geometry in
            ZStack(alignment: .leading) {
                Rectangle()
                    .fill(active ? DeckColor.mint.opacity(0.72) : Color.white.opacity(0.11))
                    .frame(height: 1)

                if active {
                    TimelineView(
                        .animation(
                            minimumInterval: 1.0 / 30.0,
                            paused: reduceMotion
                        )
                    ) { timeline in
                        let cycle = timeline.date.timeIntervalSinceReferenceDate
                            .truncatingRemainder(dividingBy: 1.8) / 1.8
                        let progress = reduceMotion ? 0.5 : cycle
                        Circle()
                            .fill(DeckColor.mint)
                            .shadow(color: DeckColor.mint.opacity(0.8), radius: 6)
                            .frame(width: 6, height: 6)
                            .offset(x: max(0, (geometry.size.width - 6) * progress))
                    }
                }
            }
            .frame(maxHeight: .infinity)
        }
        .frame(maxWidth: .infinity, minHeight: 8, maxHeight: 8)
        .accessibilityLabel(active ? "Tunnel active" : "Tunnel inactive")
    }
}

struct ControlGrid: View {
    @EnvironmentObject private var controller: TunnelController

    private let columns = [
        GridItem(.flexible(), spacing: 12),
        GridItem(.flexible(), spacing: 12)
    ]

    var body: some View {
        LazyVGrid(columns: columns, spacing: 12) {
            ControlCard(
                title: controller.hasConfig ? "VPN profile ready" : "Import VPN config",
                subtitle: controller.hasConfig ? "\(controller.selectedProfileLabel) is available" : "Choose a WireGuard .conf file",
                icon: controller.hasConfig ? "checkmark.shield.fill" : "doc.badge.plus",
                action: controller.importVPNConfig
            )

            ControlCard(
                title: controller.proxyRunning ? "Stop shared tunnel" : "Start tunnel",
                subtitle: controller.proxyRunning
                    ? controller.sharedTunnelSubtitle
                    : "Connect through \(controller.selectedProfileLabel)",
                icon: controller.proxyRunning ? "stop.fill" : "play.fill",
                disabled: controller.busy || !controller.hasConfig,
                action: controller.toggleProxy
            )

            ControlCard(
                title: controller.selectedAppIsRouted
                    ? "Launch another \(controller.selectedApp.displayName)"
                    : "Launch \(controller.selectedApp.displayName)",
                subtitle: controller.selectedAppIsRouted
                    ? "Keep the shared tunnel running"
                    : (controller.selectedApp.kind == .registered
                        ? "Add to the shared route"
                        : "Compatibility not verified"),
                icon: "paperplane.fill",
                prominent: true,
                disabled: controller.busy || !controller.hasConfig,
                action: controller.launchSelectedApp
            )

            ControlCard(
                title: "Inspect route",
                subtitle: "Compare direct and tunnel IP",
                icon: "scope",
                disabled: controller.busy,
                action: controller.checkIPs
            )
        }
    }
}

struct ControlCard: View {
    let title: String
    let subtitle: String
    let icon: String
    var prominent = false
    var disabled = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 14) {
                ZStack {
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(Color.white.opacity(prominent ? 0.13 : 0.055))
                    Image(systemName: icon)
                        .font(.system(size: 16, weight: .semibold))
                }
                .frame(width: 38, height: 38)

                VStack(alignment: .leading, spacing: 3) {
                    Text(title)
                        .font(.system(size: 13, weight: .semibold))
                    Text(subtitle)
                        .font(.system(size: 10))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                Spacer()
                Image(systemName: "arrow.up.right")
                    .font(.system(size: 10, weight: .bold))
                    .opacity(0.44)
            }
            .padding(.horizontal, 15)
            .frame(height: 72)
            .background(prominent ? DeckColor.blue.opacity(0.36) : Color.white.opacity(0.045))
            .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .stroke(
                        prominent ? DeckColor.blue.opacity(0.58) : Color.white.opacity(0.075),
                        lineWidth: 1
                    )
            )
        }
        .buttonStyle(.plain)
        .disabled(disabled)
        .opacity(disabled ? 0.4 : 1)
    }
}

struct ActivityBar: View {
    @EnvironmentObject private var controller: TunnelController

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            if controller.busy {
                ProgressView()
                    .controlSize(.small)
                    .padding(.top, 2)
            } else {
                Image(systemName: controller.lastError == nil ? "waveform.path.ecg" : "exclamationmark.triangle.fill")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(controller.lastError == nil ? DeckColor.mint : DeckColor.amber)
                    .padding(.top, 2)
            }

            VStack(alignment: .leading, spacing: 4) {
                if let error = controller.lastError {
                    Text("Action failed")
                        .font(.system(size: 9, weight: .bold, design: .monospaced))
                        .tracking(0.8)
                        .foregroundStyle(DeckColor.amber)
                    Text(error)
                        .font(.system(size: 11))
                        .foregroundStyle(.primary)
                        .fixedSize(horizontal: false, vertical: true)
                } else {
                    Text(controller.statusMessage)
                        .font(.system(size: 10, design: .monospaced))
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }

            Spacer()

            Button {
                controller.clearError()
                controller.refresh()
            } label: {
                Label("Refresh", systemImage: "arrow.clockwise")
            }
            .buttonStyle(.plain)
            .font(.system(size: 10, weight: .semibold, design: .monospaced))
            .foregroundStyle(DeckColor.mint)
            .disabled(controller.busy)
        }
        .frame(minHeight: 44, alignment: .topLeading)
    }
}

struct StatusBadge: View {
    let active: Bool

    var body: some View {
        HStack(spacing: 8) {
            Circle()
                .fill(active ? DeckColor.mint : DeckColor.steel)
                .frame(width: 7, height: 7)
                .shadow(color: active ? DeckColor.mint.opacity(0.7) : .clear, radius: 5)
            Text(active ? "TUNNEL LIVE" : "TUNNEL IDLE")
                .font(.system(size: 9, weight: .bold, design: .monospaced))
                .tracking(1)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .background(Color.white.opacity(0.055))
        .clipShape(Capsule())
        .overlay(Capsule().stroke(Color.white.opacity(0.08), lineWidth: 1))
    }
}

@MainActor
final class TunnelController: ObservableObject {
    @Published var registeredApps = [
        AppDescriptor(
            id: "registered:codex",
            displayName: "Codex",
            bundleIdentifier: "com.openai.codex",
            path: nil,
            kind: .registered
        )
    ]
    @Published var customApps: [AppDescriptor] = []
    @Published var selectedAppID = "registered:codex"
    @Published var routedAppIDs: Set<String> = []
    @Published var showStopConfirmation = false
    @Published var showRegionSwitchConfirmation = false
    @Published var showDeleteProfileConfirmation = false
    @Published var showImportError = false
    @Published var showProfileInUseAlert = false
    @Published var showRelaunchConfirmation = false
    @Published var importErrorMessage = ""
    @Published var profileInUseMessage = ""
    @Published var pendingDeleteProfileID: String?
    @Published var pendingRegion: String?
    @Published var profiles: [VPNProfile] = []
    @Published var selectedRegion = "" {
        didSet { refreshConfigState() }
    }
    @Published var proxyRunning = false
    @Published var wireproxyInstalled = false
    @Published var hasConfig = false
    @Published var busy = false
    @Published var directIP = "Not checked"
    @Published var proxyIP = "Not checked"
    @Published var statusMessage = "Ready to inspect the route."
    @Published var lastError: String?

    let projectRoot: URL
    let dataRoot: URL
    private let fileManager = FileManager.default
    private var hasAttemptedWireproxyInstall = false

    init() {
        projectRoot = Self.resolveProjectRoot()
        dataRoot = Self.resolveDataRoot()
        if let saved = UserDefaults.standard.string(forKey: Self.selectedAppIDKey),
           !saved.isEmpty {
            selectedAppID = saved
        }
        loadCustomApps()
        loadVPNProfiles()
        restoreSelectedAppIfNeeded()
    }

    var selectedApp: AppDescriptor {
        (registeredApps + customApps).first(where: { $0.id == selectedAppID })
            ?? registeredApps[0]
    }

    var selectedProfile: VPNProfile? {
        profiles.first(where: { $0.id == selectedRegion })
    }

    var selectedProfileLabel: String {
        selectedProfile?.label ?? "No VPN profile"
    }

    var routeDescription: String {
        if !routedAppIDs.isEmpty {
            let count = routedAppIDs.count
            return "\(count) \(count == 1 ? "app is" : "apps are") sharing the \(selectedProfileLabel) tunnel. Select another app to add it."
        }
        if selectedApp.kind == .registered {
            return "Only \(selectedApp.displayName) uses this tunnel. Everything else stays on your usual network."
        }
        return "\(selectedApp.displayName) will launch with standard proxy settings. Compatibility has not been verified."
    }

    var selectedAppIsRouted: Bool {
        routedAppIDs.contains(selectedApp.id)
    }

    var sharedTunnelSubtitle: String {
        routedAppIDs.isEmpty
            ? "Close the shared proxy"
            : "Disconnect \(routedAppIDs.count) routed \(routedAppIDs.count == 1 ? "app" : "apps")"
    }

    var stopConfirmationMessage: String {
        let names = (registeredApps + customApps)
            .filter { routedAppIDs.contains($0.id) }
            .map(\.displayName)
            .joined(separator: ", ")
        return names.isEmpty
            ? "Any application using the local proxy will lose its route."
            : "\(names) will lose the private route."
    }

    var regionSwitchConfirmationMessage: String {
        let target = regionLabel(pendingRegion ?? selectedRegion)
        if routedAppIDs.isEmpty {
            return "The shared tunnel will restart in \(target). Connections may pause briefly."
        }
        return "\(routedAppIDs.count) routed \(routedAppIDs.count == 1 ? "app" : "apps") will pause briefly while the shared tunnel moves to \(target)."
    }

    var deleteProfileConfirmationMessage: String {
        guard let profile = profilePendingDeletion else { return "No VPN profile is selected." }
        return "\(profile.label) and its imported WireGuard config will be permanently removed."
    }

    var profilePendingDeletion: VPNProfile? {
        profiles.first(where: { $0.id == pendingDeleteProfileID })
    }

    func clearError() {
        lastError = nil
    }

    func refresh() {
        refreshConfigState()
        wireproxyInstalled = isWireproxyAvailable()
        if !wireproxyInstalled && !hasAttemptedWireproxyInstall {
            hasAttemptedWireproxyInstall = true
            installWireproxy()
            return
        }
        proxyRunning = processIsRunning(pidFromDisk())
        if proxyRunning,
           let activeRegion = activeRegionFromDisk(),
           profiles.contains(where: { $0.id == activeRegion }),
           activeRegion != selectedRegion {
            selectedRegion = activeRegion
        }
        if !proxyRunning {
            routedAppIDs.removeAll()
        }
        loadRegisteredApps()
        if lastError == nil {
            if proxyRunning {
                statusMessage = routedAppIDs.isEmpty
                    ? "Tunnel is live and ready for apps."
                    : "\(routedAppIDs.count) \(routedAppIDs.count == 1 ? "app is" : "apps are") sharing the \(selectedProfileLabel) tunnel."
            } else if hasConfig {
                statusMessage = "Route is ready to start."
            } else {
                statusMessage = "Import a WireGuard config to continue."
            }
        }
    }

    func toggleProxy() {
        if proxyRunning {
            if routedAppIDs.isEmpty {
                stopProxy()
            } else {
                showStopConfirmation = true
            }
        } else {
            startProxy()
        }
    }

    func startProxy() {
        guard let profile = selectedProfile else {
            statusMessage = "Import a VPN config to continue."
            return
        }
        guard wireproxyInstalled else {
            statusMessage = "Preparing Wireproxy. Try starting the tunnel again shortly."
            return
        }
        execute("Starting \(profile.label) tunnel…", arguments: ["start", profile.id, profile.configPath])
    }

    private func installWireproxy() {
        guard !busy else { return }
        busy = true
        lastError = nil
        statusMessage = "Preparing Wireproxy for this Mac…"
        let cli = projectRoot.appendingPathComponent("tunnelctl")
        let commandEnvironment = self.commandEnvironment

        DispatchQueue.global(qos: .userInitiated).async {
            do {
                _ = try Self.runChecked(
                    executable: cli,
                    arguments: ["install"],
                    environment: commandEnvironment
                )
                Task { @MainActor in
                    self.wireproxyInstalled = self.isWireproxyAvailable()
                    self.busy = false
                    guard self.wireproxyInstalled else {
                        self.presentError("Wireproxy was downloaded but could not be prepared. Try again.")
                        return
                    }
                    self.statusMessage = self.hasConfig
                        ? "Wireproxy is ready. Start the tunnel when you are ready."
                        : "Wireproxy is ready. Import a WireGuard config to continue."
                    self.refresh()
                }
            } catch {
                Task { @MainActor in self.show(error) }
            }
        }
    }

    func stopProxy() {
        execute("Stopping tunnel…", arguments: ["stop"])
    }

    func confirmStopProxy() {
        showStopConfirmation = false
        stopProxy()
    }

    func requestRegionChange(_ region: String) {
        guard region != selectedRegion else { return }
        if proxyRunning {
            pendingRegion = region
            showRegionSwitchConfirmation = true
        } else {
            selectedRegion = region
            lastError = nil
            statusMessage = hasConfig
                ? "\(regionLabel(region)) route is ready to start."
                : "Import a VPN config to continue."
        }
    }

    func cancelRegionSwitch() {
        pendingRegion = nil
        showRegionSwitchConfirmation = false
    }

    func confirmRegionSwitch() {
        guard let target = pendingRegion else { return }
        guard let profile = profiles.first(where: { $0.id == target }) else { return }
        pendingRegion = nil
        showRegionSwitchConfirmation = false
        selectedRegion = target
        execute(
            "Switching shared tunnel to \(regionLabel(target))…",
            arguments: ["switch", target, profile.configPath]
        )
    }

    func launchSelectedApp() {
        if selectedApp.kind == .registered && registeredAppIsRunning(selectedApp) {
            showRelaunchConfirmation = true
            return
        }
        launchSelectedAppConfirmed()
    }

    func confirmRelaunch() {
        showRelaunchConfirmation = false
        launchSelectedAppConfirmed()
    }

    private func launchSelectedAppConfirmed() {
        let app = selectedApp
        guard let profile = selectedProfile else {
            statusMessage = "Import a VPN config to continue."
            return
        }
        if app.kind == .registered, resolvedRegisteredAppPath(for: app) == nil {
            let name = app.id.replacingOccurrences(of: "registered:", with: "")
            let candidates = registeredAppInstallCandidates[name]?.joined(separator: " or ")
                ?? registeredAppDefaultPaths[name]
                ?? "its default install location"
            let message =
                "\(app.displayName) was not found at \(candidates). Select another app in the sidebar, or install \(app.displayName) first."
            presentError(message)
            return
        }
        if app.kind == .registered {
            let registeredID = app.id.replacingOccurrences(of: "registered:", with: "")
            var environment: [String: String] = [:]
            if let path = resolvedRegisteredAppPath(for: app) {
                switch registeredID {
                case "codex":
                    environment["CODEX_APP"] = path
                case "claude":
                    environment["CLAUDE_APP"] = path
                default:
                    break
                }
            }
            execute(
                "Launching \(app.displayName) through \(profile.label)…",
                arguments: ["run", registeredID, profile.id, profile.configPath],
                routedAppID: app.id,
                environment: environment
            )
        } else if let path = app.path {
            execute(
                "Launching \(app.displayName). Compatibility is not verified…",
                arguments: ["run-custom", path, profile.id, profile.configPath],
                routedAppID: app.id
            )
        }
    }

    private func registeredAppIsRunning(_ app: AppDescriptor) -> Bool {
        guard let appPath = resolvedRegisteredAppPath(for: app) else { return false }
        let normalizedPath = URL(fileURLWithPath: appPath).standardizedFileURL.path
        return NSWorkspace.shared.runningApplications.contains { application in
            guard let executableURL = application.executableURL else { return false }
            return executableURL.standardizedFileURL.path.hasPrefix(normalizedPath + "/")
        }
    }

    func select(_ app: AppDescriptor) {
        selectedAppID = app.id
        UserDefaults.standard.set(app.id, forKey: Self.selectedAppIDKey)
        lastError = nil
        statusMessage = app.kind == .registered
            ? "\(app.displayName) uses a verified TunnelDeck route."
            : "\(app.displayName) compatibility is not verified."
    }

    private func registeredAppIsInstalled(_ app: AppDescriptor) -> Bool {
        resolvedRegisteredAppPath(for: app) != nil
    }

    private func resolvedRegisteredAppPath(for app: AppDescriptor) -> String? {
        let name = app.id.replacingOccurrences(of: "registered:", with: "")
        return Self.resolvedRegisteredAppPath(for: name)
    }

    private static func resolvedRegisteredAppPath(for name: String) -> String? {
        if let bundleID = registeredAppBundleIdentifiers[name],
           let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleID) {
            return url.path
        }
        for candidate in registeredAppInstallCandidates[name] ?? [] {
            if FileManager.default.fileExists(atPath: candidate) {
                return candidate
            }
        }
        return nil
    }

    private func restoreSelectedAppIfNeeded() {
        let allApps = registeredApps + customApps
        if allApps.contains(where: { $0.id == selectedAppID }),
           selectedApp.kind != .registered || registeredAppIsInstalled(selectedApp) {
            return
        }

        if let installed = registeredApps.first(where: registeredAppIsInstalled) {
            selectedAppID = installed.id
            UserDefaults.standard.set(installed.id, forKey: Self.selectedAppIDKey)
            return
        }

        if let custom = customApps.first {
            selectedAppID = custom.id
            UserDefaults.standard.set(custom.id, forKey: Self.selectedAppIDKey)
            return
        }

        if let first = registeredApps.first {
            selectedAppID = first.id
            UserDefaults.standard.set(first.id, forKey: Self.selectedAppIDKey)
        }
    }

    func selectCustomApplication() {
        let panel = NSOpenPanel()
        panel.title = "Add app"
        panel.prompt = "Add"
        panel.directoryURL = URL(fileURLWithPath: "/Applications", isDirectory: true)
        panel.allowedContentTypes = [.applicationBundle]
        panel.allowsMultipleSelection = false
        panel.canChooseDirectories = false
        panel.canChooseFiles = true

        guard panel.runModal() == .OK, let url = panel.url else { return }
        addCustomApplication(url)
    }

    func removeCustomApp(_ app: AppDescriptor) {
        customApps.removeAll { $0.id == app.id }
        if selectedAppID == app.id {
            selectedAppID = registeredApps[0].id
        }
        saveCustomApps()
        statusMessage = "\(app.displayName) was removed from custom applications."
    }

    func checkIPs() {
        guard !busy else { return }
        busy = true
        lastError = nil
        statusMessage = "Inspecting direct and tunnel routes…"

        DispatchQueue.global(qos: .userInitiated).async {
            do {
                let direct = try Self.runChecked(
                    executable: URL(fileURLWithPath: "/usr/bin/curl"),
                    arguments: ["-s", "--max-time", "10", "https://ifconfig.me"]
                ).trimmed
                let proxy = try Self.runChecked(
                    executable: URL(fileURLWithPath: "/usr/bin/curl"),
                    arguments: [
                        "-s", "--max-time", "20",
                        "--socks5-hostname", "127.0.0.1:25344",
                        "https://ifconfig.me"
                    ]
                ).trimmed

                Task { @MainActor in
                    self.directIP = direct.isEmpty ? "Unavailable" : direct
                    self.proxyIP = proxy.isEmpty ? "Unavailable" : proxy
                    self.busy = false
                    self.statusMessage = "Route inspection complete."
                    self.refresh()
                }
            } catch {
                Task { @MainActor in self.show(error) }
            }
        }
    }

    func importVPNConfig() {
        let panel = NSOpenPanel()
        let openDelegate = ConfFileOpenPanelDelegate()
        panel.title = "Import VPN config"
        panel.prompt = "Import"
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = false
        // WireGuard exports are often typed as public.plain-text / public.data, so
        // UTType(filenameExtension: "conf") alone greys them out. Enable by extension.
        panel.allowedContentTypes = [
            UTType(importedAs: "local.tunneldeck.wireguard-config"),
            UTType(filenameExtension: "conf") ?? .data,
            .plainText,
            .utf8PlainText,
            .text,
            .data
        ]
        panel.delegate = openDelegate

        guard panel.runModal() == .OK, let source = panel.url else { return }
        _ = openDelegate

        do {
            let contents = try String(contentsOf: source, encoding: .utf8)
            try validateWireGuardConfig(contents)

            try fileManager.createDirectory(
                at: vpnConfigsDirectory,
                withIntermediateDirectories: true,
                attributes: [.posixPermissions: 0o700]
            )
            let id = UUID().uuidString.lowercased()
            let destination = vpnConfigsDirectory.appendingPathComponent("\(id).conf")
            try contents.write(to: destination, atomically: true, encoding: .utf8)
            try fileManager.setAttributes(
                [.posixPermissions: 0o600],
                ofItemAtPath: destination.path
            )
            let label = source.deletingPathExtension().lastPathComponent
            profiles.append(VPNProfile(id: id, label: label, configPath: destination.path))
            profiles.sort {
                $0.label.localizedCaseInsensitiveCompare($1.label) == .orderedAscending
            }
            if !proxyRunning {
                selectedRegion = id
            }
            saveVPNProfiles()
            lastError = nil
            statusMessage = proxyRunning
                ? "\(label) was imported. The live tunnel remains on \(selectedProfileLabel)."
                : "\(label) VPN profile was imported and selected."
        } catch {
            importErrorMessage = error.localizedDescription
            showImportError = true
            lastError = error.localizedDescription
            statusMessage = error.localizedDescription
        }
    }

    private func validateWireGuardConfig(_ contents: String) throws {
        var section = ""
        var interface: [String: String] = [:]
        var peer: [String: String] = [:]

        for rawLine in contents.components(separatedBy: .newlines) {
            let line = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
            if line.isEmpty || line.hasPrefix("#") || line.hasPrefix(";") { continue }
            if line.hasPrefix("[") && line.hasSuffix("]") {
                section = String(line.dropFirst().dropLast()).lowercased()
                continue
            }
            let parts = line.split(separator: "=", maxSplits: 1).map {
                String($0).trimmingCharacters(in: .whitespaces)
            }
            guard parts.count == 2 else { continue }
            if section == "interface" {
                interface[parts[0].lowercased()] = parts[1]
            } else if section == "peer" {
                peer[parts[0].lowercased()] = parts[1]
            }
        }

        guard !interface.isEmpty else {
            throw DeckError.message("Missing or empty [Interface] section.")
        }
        guard !peer.isEmpty else {
            throw DeckError.message("Missing or empty [Peer] section.")
        }

        let keyPattern = #"^[A-Za-z0-9+/]{43}=$"#
        guard let privateKey = interface["privatekey"],
              privateKey.range(of: keyPattern, options: .regularExpression) != nil else {
            throw DeckError.message("PrivateKey is missing, malformed, or still a placeholder.")
        }
        guard let address = interface["address"], address.contains("/") else {
            throw DeckError.message("Interface Address is missing or malformed.")
        }
        guard let publicKey = peer["publickey"],
              publicKey.range(of: keyPattern, options: .regularExpression) != nil else {
            throw DeckError.message("Peer PublicKey is missing or malformed.")
        }
        guard let allowedIPs = peer["allowedips"], allowedIPs.contains("/") else {
            throw DeckError.message("Peer AllowedIPs is missing or malformed.")
        }
        guard let endpoint = peer["endpoint"],
              endpoint.range(
                of: #"^(\[[0-9A-Fa-f:]+\]|[^:\s]+):[0-9]{1,5}$"#,
                options: .regularExpression
              ) != nil,
              let portText = endpoint.split(separator: ":").last,
              let port = Int(portText),
              (1...65535).contains(port) else {
            throw DeckError.message("Peer Endpoint must contain a valid host and port.")
        }
    }

    func requestDeleteProfile(_ profileID: String) {
        guard let profile = profiles.first(where: { $0.id == profileID }) else { return }
        if proxyRunning && profileID == selectedRegion {
            profileInUseMessage = "\(profile.label) is powering the live shared tunnel. Stop the tunnel before deleting this profile."
            showProfileInUseAlert = true
            lastError = profileInUseMessage
            statusMessage = profileInUseMessage
            return
        }
        pendingDeleteProfileID = profileID
        showDeleteProfileConfirmation = true
    }

    func confirmDeleteProfile() {
        showDeleteProfileConfirmation = false
        guard let profile = profilePendingDeletion else { return }
        pendingDeleteProfileID = nil

        do {
            if fileManager.fileExists(atPath: profile.configPath) {
                try fileManager.removeItem(atPath: profile.configPath)
            }
            profiles.removeAll { $0.id == profile.id }
            if selectedRegion == profile.id {
                selectedRegion = profiles.first?.id ?? ""
            }
            saveVPNProfiles()
            lastError = nil
            statusMessage = "\(profile.label) VPN profile was deleted."
        } catch {
            show(error)
        }
    }

    private func execute(
        _ message: String,
        arguments: [String],
        routedAppID: String? = nil,
        environment: [String: String] = [:]
    ) {
        guard !busy else { return }
        busy = true
        lastError = nil
        statusMessage = message
        let cli = projectRoot.appendingPathComponent("tunnelctl")
        let commandEnvironment = self.commandEnvironment.merging(environment) { _, new in new }

        DispatchQueue.global(qos: .userInitiated).async {
            do {
                let output = try Self.runChecked(
                    executable: cli,
                    arguments: arguments,
                    environment: commandEnvironment
                ).trimmed
                Task { @MainActor in
                    self.busy = false
                    if let routedAppID {
                        self.routedAppIDs.insert(routedAppID)
                        let count = self.routedAppIDs.count
                        self.statusMessage = "\(count) \(count == 1 ? "app is" : "apps are") now sharing the tunnel."
                    } else {
                        self.statusMessage = output.isEmpty ? "Action completed." : output
                    }
                    self.refresh()
                }
            } catch {
                Task { @MainActor in self.show(error) }
            }
        }
    }

    private func loadRegisteredApps() {
        let cli = projectRoot.appendingPathComponent("tunnelctl")
        guard fileManager.isExecutableFile(atPath: cli.path),
              let output = try? Self.runChecked(
                executable: cli,
                arguments: ["apps"],
                environment: commandEnvironment
              ) else { return }
        let discovered = output
            .split(separator: "\n")
            .map(String.init)
            .filter { !$0.isEmpty }
        if !discovered.isEmpty {
            registeredApps = discovered.map { name in
                AppDescriptor(
                    id: "registered:\(name)",
                    displayName: name.capitalized,
                    bundleIdentifier: registeredAppBundleIdentifiers[name],
                    path: nil,
                    kind: .registered
                )
            }
            if !(registeredApps + customApps).contains(where: { $0.id == selectedAppID }) {
                selectedAppID = registeredApps[0].id
            }
            restoreSelectedAppIfNeeded()
        }
    }

    private static let selectedAppIDKey = "selectedAppID"

    private var customAppsURL: URL {
        let base = fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return base
            .appendingPathComponent("TunnelDeck", isDirectory: true)
            .appendingPathComponent("custom-apps.json")
    }

    private var appSupportDirectory: URL {
        fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("TunnelDeck", isDirectory: true)
    }

    private var vpnProfilesURL: URL {
        appSupportDirectory.appendingPathComponent("vpn-profiles.json")
    }

    private var vpnConfigsDirectory: URL {
        appSupportDirectory.appendingPathComponent("vpn-configs", isDirectory: true)
    }

    private func addCustomApplication(_ url: URL) {
        guard url.pathExtension.lowercased() == "app",
              let bundle = Bundle(url: url) else {
            show(DeckError.message("Select a valid macOS application bundle."))
            return
        }

        let displayName =
            bundle.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String
            ?? bundle.object(forInfoDictionaryKey: "CFBundleName") as? String
            ?? url.deletingPathExtension().lastPathComponent
        let bundleID = bundle.bundleIdentifier
        let id = "custom:\(bundleID ?? url.standardizedFileURL.path)"
        let descriptor = AppDescriptor(
            id: id,
            displayName: displayName,
            bundleIdentifier: bundleID,
            path: url.standardizedFileURL.path,
            kind: .custom
        )

        if let index = customApps.firstIndex(where: { $0.id == id }) {
            customApps[index] = descriptor
        } else {
            customApps.append(descriptor)
            customApps.sort {
                $0.displayName.localizedCaseInsensitiveCompare($1.displayName) == .orderedAscending
            }
        }
        selectedAppID = id
        saveCustomApps()
        lastError = nil
        statusMessage = "\(displayName) was added. Compatibility is not verified."
    }

    private func loadCustomApps() {
        guard let data = try? Data(contentsOf: customAppsURL),
              let decoded = try? JSONDecoder().decode([AppDescriptor].self, from: data) else {
            return
        }
        customApps = decoded.filter {
            $0.kind == .custom && $0.path.map(fileManager.fileExists(atPath:)) == true
        }
    }

    private func saveCustomApps() {
        do {
            let directory = customAppsURL.deletingLastPathComponent()
            try fileManager.createDirectory(
                at: directory,
                withIntermediateDirectories: true,
                attributes: [.posixPermissions: 0o700]
            )
            let data = try JSONEncoder().encode(customApps)
            try data.write(to: customAppsURL, options: .atomic)
            try fileManager.setAttributes(
                [.posixPermissions: 0o600],
                ofItemAtPath: customAppsURL.path
            )
        } catch {
            show(error)
        }
    }

    private func loadVPNProfiles() {
        guard let data = try? Data(contentsOf: vpnProfilesURL),
              let decoded = try? JSONDecoder().decode([VPNProfile].self, from: data) else {
            profiles = []
            selectedRegion = ""
            return
        }
        profiles = decoded.filter { fileManager.fileExists(atPath: $0.configPath) }
        if !profiles.contains(where: { $0.id == selectedRegion }) {
            selectedRegion = profiles.first?.id ?? ""
        }
    }

    private func saveVPNProfiles() {
        do {
            try fileManager.createDirectory(
                at: appSupportDirectory,
                withIntermediateDirectories: true,
                attributes: [.posixPermissions: 0o700]
            )
            let data = try JSONEncoder().encode(profiles)
            try data.write(to: vpnProfilesURL, options: .atomic)
            try fileManager.setAttributes(
                [.posixPermissions: 0o600],
                ofItemAtPath: vpnProfilesURL.path
            )
        } catch {
            show(error)
        }
    }

    private func refreshConfigState() {
        hasConfig = selectedProfile.map {
            fileManager.fileExists(atPath: $0.configPath)
        } ?? false
    }

    private func pidFromDisk() -> Int32? {
        let file = dataRoot.appendingPathComponent("runtime/run/wireproxy.pid")
        guard let value = try? String(contentsOf: file, encoding: .utf8) else { return nil }
        return Int32(value.trimmed)
    }

    private func isWireproxyAvailable() -> Bool {
        let managedBinary = dataRoot.appendingPathComponent("bin/wireproxy").path
        #if arch(arm64)
        let bundledBinary = projectRoot.appendingPathComponent("bin/wireproxy-arm64").path
        #elseif arch(x86_64)
        let bundledBinary = projectRoot.appendingPathComponent("bin/wireproxy-x86_64").path
        #else
        let bundledBinary = ""
        #endif
        let commonInstallLocations = [
            "/opt/homebrew/bin/wireproxy",
            "/usr/local/bin/wireproxy",
            "/usr/bin/wireproxy"
        ]
        return fileManager.isExecutableFile(atPath: managedBinary)
            || fileManager.isExecutableFile(atPath: bundledBinary)
            || commonInstallLocations.contains(where: fileManager.isExecutableFile(atPath:))
    }

    private func activeRegionFromDisk() -> String? {
        let file = dataRoot.appendingPathComponent("runtime/run/wireproxy.state")
        guard let value = try? String(contentsOf: file, encoding: .utf8) else { return nil }
        return value
            .split(separator: "\n")
            .first(where: { $0.hasPrefix("region=") })
            .map { String($0.dropFirst("region=".count)) }
    }

    private nonisolated func processIsRunning(_ pid: Int32?) -> Bool {
        guard let pid else { return false }
        return kill(pid, 0) == 0
    }

    private func presentError(_ message: String) {
        lastError = message
        statusMessage = message
    }

    private func show(_ error: Error) {
        busy = false
        let message = Self.humanizeCommandError(error.localizedDescription)
        presentError(message)
        refreshConfigState()
        proxyRunning = processIsRunning(pidFromDisk())
        if proxyRunning,
           let activeRegion = activeRegionFromDisk(),
           profiles.contains(where: { $0.id == activeRegion }) {
            selectedRegion = activeRegion
        }
    }

    private static func humanizeCommandError(_ raw: String) -> String {
        let lines = raw
            .components(separatedBy: .newlines)
            .map(\.trimmed)
            .filter { !$0.isEmpty }

        for line in lines {
            if line.contains("找不到 Codex app") || line.contains("Codex app:") {
                return "Codex was not found. Install the Codex desktop app (it may appear as ChatGPT.app in /Applications)."
            }
            if line.contains("找不到 Claude app") || line.contains("Claude app:") {
                return "Claude is not installed at /Applications/Claude.app. Select another app in the sidebar, or install Claude first."
            }
            if line.contains("Tunnel is already running in region") {
                return "The tunnel is already live on a different VPN profile. Stop the tunnel, switch profile, then launch again."
            }
            if line.contains("找不到 wireproxy") {
                return "Wireproxy could not be prepared. Check your internet connection, then reopen TunnelDeck."
            }
            if line.contains("Port"), line.contains("已被其他程序佔用") {
                return "Proxy port is already in use by another app. Run ./tunnelctl stop, or quit the other tunnel first."
            }
            if line.contains("未能經 SOCKS5") || line.contains("VPN 未連通") {
                return "The tunnel started but could not connect through the VPN. Check your WireGuard config and network."
            }
            if line.contains("仍然無法保持運行") || line.contains("啟動後立即退出") {
                return "The app launched but exited immediately. Check TunnelDeck logs in Application Support."
            }
            if line.contains("placeholder PrivateKey") {
                return "This WireGuard config still has a placeholder private key. Export a real config from your VPN provider."
            }
            if line.contains("Imported WireGuard config is missing") {
                return "The imported VPN config file is missing. Import the profile again in TunnelDeck."
            }
            if line.contains("wireproxy 啟動失敗") || line.contains("wireproxy 啟動後很快退出") {
                return "wireproxy failed to start. Check TunnelDeck logs in Application Support."
            }
            if line.contains("SOCKS5 127.0.0.1:25344 未就緒") || line.contains("HTTP 127.0.0.1:25345 未就緒") {
                return "The local proxy ports are not ready. Stop the tunnel and start it again."
            }
            if line.contains("Unsupported app") {
                return "This app is not registered with TunnelDeck yet."
            }
        }

        let cleaned = lines
            .map { $0.replacingOccurrences(of: "❌ ", with: "") }
            .filter {
                !$0.hasPrefix("===")
                    && !$0.hasPrefix("✅")
                    && !$0.hasPrefix("wireproxy:")
                    && !$0.hasPrefix("App:")
                    && !$0.hasPrefix("Exec:")
                    && !$0.hasPrefix("SOCKS5:")
                    && !$0.hasPrefix("HTTP:")
                    && !$0.hasPrefix("Direct IP:")
                    && !$0.hasPrefix("Proxy IP:")
                    && !$0.hasPrefix("注意：")
                    && !$0.hasPrefix("請用 ")
            }

        if let summary = cleaned.last(where: {
            $0.hasPrefix("Stop the")
                || $0.hasPrefix("Import")
                || $0.localizedCaseInsensitiveContains("missing")
                || $0.localizedCaseInsensitiveContains("not found")
        }) {
            return summary
        }

        if let last = cleaned.last, !last.isEmpty {
            return last
        }

        if raw.localizedCaseInsensitiveContains("command failed with status") {
            return "TunnelDeck could not complete the action. Check runtime/log for details."
        }

        return raw
    }

    private func regionLabel(_ id: String) -> String {
        profiles.first(where: { $0.id == id })?.label ?? "VPN profile"
    }

    private static func resolveProjectRoot() -> URL {
        if let override = ProcessInfo.processInfo.environment["TUNNELDECK_ROOT"], !override.isEmpty {
            return URL(fileURLWithPath: override).standardizedFileURL
        }
        if let bundledRoot = Bundle.main.resourceURL?.appendingPathComponent("tunneldeck"),
           FileManager.default.isExecutableFile(atPath: bundledRoot.appendingPathComponent("tunnelctl").path) {
            return bundledRoot
        }
        if let bundled = Bundle.main.url(forResource: "project-root", withExtension: "txt"),
           let value = try? String(contentsOf: bundled, encoding: .utf8),
           !value.trimmed.isEmpty {
            return URL(fileURLWithPath: value.trimmed).standardizedFileURL
        }
        return URL(fileURLWithPath: fileManagerCurrentDirectory())
    }

    private static func resolveDataRoot() -> URL {
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return support.appendingPathComponent("TunnelDeck", isDirectory: true)
    }

    private var commandEnvironment: [String: String] {
        ["TUNNELDECK_DATA_DIR": dataRoot.path]
    }

    private nonisolated static func runChecked(
        executable: URL,
        arguments: [String],
        environment: [String: String] = [:]
    ) throws -> String {
        let process = Process()
        let output = Pipe()
        let errors = Pipe()
        process.executableURL = executable
        process.arguments = arguments
        process.standardOutput = output
        process.standardError = errors
        if !environment.isEmpty {
            var env = ProcessInfo.processInfo.environment
            for (key, value) in environment {
                env[key] = value
            }
            process.environment = env
        }
        try process.run()
        process.waitUntilExit()

        let data = output.fileHandleForReading.readDataToEndOfFile()
        let errorData = errors.fileHandleForReading.readDataToEndOfFile()
        guard process.terminationStatus == 0 else {
            let stdout = String(data: data, encoding: .utf8)?.trimmed ?? ""
            let stderr = String(data: errorData, encoding: .utf8)?.trimmed ?? ""
            let detail = [stderr, stdout].filter { !$0.isEmpty }.joined(separator: "\n")
            throw DeckError.message(
                detail.isEmpty
                    ? "TunnelDeck could not complete the action (exit \(process.terminationStatus))."
                    : detail
            )
        }
        return String(data: data, encoding: .utf8) ?? ""
    }
}

enum DeckError: LocalizedError {
    case message(String)

    var errorDescription: String? {
        switch self {
        case .message(let message): return message
        }
    }
}

private final class ConfFileOpenPanelDelegate: NSObject, NSOpenSavePanelDelegate {
    func panel(_ sender: Any, shouldEnable url: URL) -> Bool {
        var isDirectory: ObjCBool = false
        guard FileManager.default.fileExists(atPath: url.path, isDirectory: &isDirectory) else {
            return false
        }
        if isDirectory.boolValue {
            return true
        }
        return url.pathExtension.lowercased() == "conf"
    }
}

enum DeckColor {
    static let ink = Color(hex: 0x09131F)
    static let deepWater = Color(hex: 0x14283A)
    static let mint = Color(hex: 0x67E6D0)
    static let blue = Color(hex: 0x4587FF)
    static let amber = Color(hex: 0xFFB56B)
    static let steel = Color(hex: 0x718297)
}

extension View {
    func utilityLabel() -> some View {
        font(.system(size: 9, weight: .bold, design: .monospaced))
            .tracking(1.5)
            .foregroundStyle(Color.secondary)
    }
}

extension String {
    var trimmed: String {
        trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

extension Color {
    init(hex: UInt) {
        self.init(
            .sRGB,
            red: Double((hex >> 16) & 0xff) / 255,
            green: Double((hex >> 8) & 0xff) / 255,
            blue: Double(hex & 0xff) / 255,
            opacity: 1
        )
    }
}

private func fileManagerCurrentDirectory() -> String {
    FileManager.default.currentDirectoryPath
}
