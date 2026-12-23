import SwiftUI
import AppKit
import UniformTypeIdentifiers

private extension Color {
    static let ink = Color(red: 9/255, green: 19/255, blue: 31/255)
    static let water = Color(red: 20/255, green: 40/255, blue: 58/255)
    static let mintSignal = Color(red: 103/255, green: 230/255, blue: 208/255)
    static let routeBlue = Color(red: 69/255, green: 135/255, blue: 1)
    static let amber = Color(red: 1, green: 181/255, blue: 107/255)
    static let muted = Color.white.opacity(0.71)
}

@MainActor final class Publisher: ObservableObject {
    @Published var local = "—"
    @Published var node = "—"
    @Published var live = ""
    @Published var target = ""
    @Published var custom = false
    @Published var saved = false
    @Published var legacy = false
    @Published var reuse = false
    @Published var verified = false
    @Published var notes = ""
    @Published var activity = "選擇「預演」檢查線上版本同本機安裝檔。"
    @Published var action = ""
    @Published var waiting = false
    @Published var problem = false
    @Published var success = false
    var busy: Bool { !action.isEmpty }
    private var started = false

    func send(_ message: [String: Any]) {
        guard var data = try? JSONSerialization.data(withJSONObject: message) else { return }
        data.append(10)
        try? FileHandle.standardOutput.write(contentsOf: data)
    }

    func request(_ name: String, file: String = "") {
        guard !busy else { return }
        action = name
        problem = false
        success = false
        activity = "準備操作…"
        send(["action": name, "notes": name == "publish" ? notes : "", "file": file])
    }

    func chooseClient() {
        let panel = NSOpenPanel()
        panel.title = "匯入 Google 電腦版 OAuth 用戶端"
        panel.message = "只選擇專供 TunnelDeck 發佈使用嘅 JSON。設定會儲存喺本機，並於下次登入使用。"
        panel.allowedContentTypes = [.json]
        panel.allowsMultipleSelection = false
        panel.canChooseDirectories = false
        panel.prompt = "匯入"
        if panel.runModal() == .OK, let url = panel.url { request("import", file: url.path) }
    }

    func receive(_ line: String) {
        guard let data = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any],
              let kind = data["kind"] as? String else { return }
        let detail = data["detail"] as? String ?? ""
        let title = data["heading"] as? String ?? ""
        switch kind {
        case "status":
            local = data["local"] as? String ?? "—"
            node = data["node"] as? String ?? "—"
            legacy = data["legacy"] as? Bool == true
            saved = data["saved"] as? Bool == true
            custom = data["custom"] as? Bool == true
            if !saved { verified = false }
        case "plan":
            live = data["previous"] as? String ?? ""
            target = data["version"] as? String ?? ""
            reuse = data["reuse"] as? Bool == true
        case "progress": activity = detail
        case "oauth":
            waiting = data["waiting"] as? Bool == true
            activity = waiting ? "請喺 Google Picker 同時揀 releases 同 latest.json，再按「插入」。" : "核對 Drive 資料夾…"
        case "confirm":
            let alert = NSAlert()
            alert.alertStyle = .warning
            alert.messageText = title
            alert.informativeText = detail
            alert.addButton(withTitle: "取消")
            alert.addButton(withTitle: data["button"] as? String ?? "確認")
            NSApp.activate(ignoringOtherApps: true)
            let accept = alert.runModal() == .alertSecondButtonReturn
            if !accept { activity = "已取消操作。" }
            send(["action": "answer", "accept": accept])
        case "result":
            success = true
            if ["login", "migrate", "reconnect", "publish"].contains(action) { verified = true }
            if action == "publish" { notes = "" }
            activity = title + (detail.isEmpty ? "" : "　" + detail)
        case "error":
            if ["login", "migrate", "reconnect", "publish"].contains(action) { verified = false }
            problem = true
            activity = detail
        case "idle": action = ""; waiting = false
        default: break
        }
    }

    func start() async {
        guard !started else { return }
        started = true
        do {
            for try await line in FileHandle.standardInput.bytes.lines { receive(line) }
        } catch {}
        NSApp.terminate(nil)
    }
}

private extension View {
    func pane(_ corner: CGFloat = 16) -> some View {
        self.padding(20).background(.white.opacity(0.044), in: RoundedRectangle(cornerRadius: corner))
            .overlay(RoundedRectangle(cornerRadius: corner).stroke(.white.opacity(0.095)))
    }
    func heading() -> some View { font(.system(size: 15, weight: .semibold)) }
}

struct Dashboard: View {
    @ObservedObject var state: Publisher
    @State private var guide = false

    func stage(_ name: String, _ value: String, _ icon: String, _ accent: Color) -> some View {
        HStack(spacing: 12) {
            Image(systemName: icon).font(.system(size: 19, weight: .medium)).foregroundStyle(accent)
                .frame(width: 42, height: 42).background(accent.opacity(0.11), in: Circle())
            VStack(alignment: .leading, spacing: 4) {
                Text(name).foregroundStyle(Color.muted).font(.system(size: 12))
                Text(value).font(.system(size: 18, weight: .semibold, design: .rounded)).monospacedDigit()
            }
        }.frame(maxWidth: .infinity, alignment: .leading)
    }

    var versions: some View {
        HStack(spacing: 19) {
            stage("Drive 線上版本", state.live.isEmpty ? "未檢查" : state.live, "cloud", .routeBlue)
            arrow
            stage("本機版本", state.local, "desktopcomputer", .white)
            arrow
            stage("目標版本", state.target.isEmpty ? "待預演" : state.target, "shippingbox", .mintSignal)
        }.padding(.horizontal, 8).pane(18)
    }
    var arrow: some View {
        HStack(spacing: 0) {
            Rectangle().frame(width: 30, height: 1)
            Image(systemName: "chevron.right").font(.system(size: 10, weight: .medium))
        }.foregroundStyle(Color.muted).accessibilityHidden(true)
    }

    var release: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Label("發佈內容", systemImage: "shippingbox").heading()
                Spacer()
                Button { state.request("reveal") } label: { Label("顯示安裝檔", systemImage: "folder") }.buttonStyle(.borderless)
            }
            let version = state.target.isEmpty ? state.local : state.target
            VStack(alignment: .leading, spacing: 9) {
                Label("TunnelDeck-\(version)-universal.dmg", systemImage: "apple.logo")
                Label("TunnelDeck Setup \(version).exe", systemImage: "square.grid.2x2.fill")
            }.font(.system(size: 12, design: .monospaced)).foregroundStyle(Color.muted).textSelection(.enabled)
            Divider()
            HStack {
                Text("更新內容").heading()
                Text("選填").foregroundStyle(Color.muted)
                Spacer()
                Text("\(state.notes.utf16.count) / 300").monospacedDigit().foregroundStyle(state.notes.utf16.count > 300 ? Color.amber : .muted)
            }
            ZStack(alignment: .topLeading) {
                TextEditor(text: $state.notes).scrollContentBackground(.hidden)
                    .font(.system(size: 13)).padding(7).accessibilityLabel("用戶會見到嘅更新內容")
                if state.notes.isEmpty {
                    Text("簡單講下今次更新咗啲咩…").foregroundStyle(Color.muted)
                        .padding(.top, 8).padding(.leading, 12).allowsHitTesting(false)
                }
            }.frame(minHeight: 68).background(Color.ink.opacity(0.52), in: RoundedRectangle(cornerRadius: 9))
            Text(state.target.isEmpty ? "預演後會顯示目標版本同安裝檔狀態。" : state.reuse ? "已核對現有安裝檔，可以沿用。" : "會重新打包 macOS 通用版同 Windows x64 版。")
                .font(.system(size: 12)).foregroundStyle(state.reuse ? Color.mintSignal : .muted)
        }.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading).pane()
    }

    var google: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Label("Google Drive", systemImage: "externaldrive.connected.to.line.below").heading()
                Spacer()
                Text(state.legacy ? "待轉換" : state.verified ? "已驗證" : state.saved ? "已儲存授權" : "未登入")
                    .font(.system(size: 12, weight: .medium)).foregroundStyle(state.verified ? Color.mintSignal : .muted)
            }
            Label("drive.file  ·  指定檔案授權", systemImage: "lock.shield")
                .foregroundStyle(state.verified ? Color.mintSignal : .muted)
            VStack(alignment: .leading, spacing: 8) {
                Label(state.legacy ? "舊授權未撤銷" : state.custom ? "已設定專用 OAuth 用戶端" : "需要專用用戶端",
                      systemImage: state.legacy || !state.custom ? "exclamationmark.triangle" : "checkmark.seal")
                    .foregroundStyle(state.legacy || !state.custom ? Color.amber : .mintSignal).fontWeight(.semibold)
                Text(state.legacy ? "已停止使用完整 Drive 權限。轉換後請重新登入，選取 releases 同 latest.json。" :
                     !state.custom ? "請先啟用 Drive 同 Picker API，再匯入 Google 電腦版 OAuth JSON。" :
                     state.saved ? "部署時沿用已授權嘅 releases 同 latest.json。換帳戶或授權失效可重新登入。" :
                     "登入後，喺 Google Picker 同時揀 releases 資料夾同 latest.json，再按「插入」。")
                    .foregroundStyle(Color.muted).fixedSize(horizontal: false, vertical: true).lineSpacing(3)
                HStack(spacing: 14) {
                    Button("設定說明") { guide.toggle() }.buttonStyle(.link)
                    if state.saved {
                        Button("重新授權") { state.request("reconnect") }.buttonStyle(.link)
                    }
                }
                    .popover(isPresented: $guide) {
                        VStack(alignment: .leading, spacing: 12) {
                            Text("設定專用 Google 用戶端").heading()
                            Text("1. 喺發版專案啟用 Google Drive 同 Google Picker API。")
                            Link("開啟 Google Drive API", destination: URL(string: "https://console.cloud.google.com/apis/library/drive.googleapis.com")!)
                            Link("開啟 Google Picker API", destination: URL(string: "https://console.cloud.google.com/apis/library/picker.googleapis.com")!)
                            Text("2. 在 Google Auth Platform 設定同意畫面，存取範圍只揀 drive.file。")
                            Text("3. 建立 OAuth 用戶端，類型揀「電腦版應用程式」，下載 JSON。")
                            Link("開啟 Google OAuth 用戶端", destination: URL(string: "https://console.cloud.google.com/auth/clients")!)
                            Text("4. 返回呢度匯入 JSON，再登入。唔好分享 JSON 或上載到發佈資料夾。")
                        }.frame(width: 330, alignment: .leading).fixedSize(horizontal: false, vertical: true).padding(20)
                    }
            }.font(.system(size: 12)).padding(12).frame(maxWidth: .infinity, alignment: .leading)
                .background((state.custom ? Color.mintSignal : Color.amber).opacity(0.07), in: RoundedRectangle(cornerRadius: 10))
            HStack(spacing: 10) {
                Button("匯入 OAuth JSON…") { state.chooseClient() }
                Button(state.legacy ? "轉用 drive.file" : state.saved ? "檢查連線" : "登入 Google") {
                    state.request(state.legacy ? "migrate" : "login")
                }.disabled(!state.custom)
            }.controlSize(.large)
            Spacer(minLength: 0)
            Divider()
            Label("憑證只存喺本機。每次發佈建立新版安裝檔，保留原本嘅更新連結。", systemImage: "lock.shield")
                .font(.system(size: 12)).foregroundStyle(Color.muted).fixedSize(horizontal: false, vertical: true)
        }.frame(width: 316, alignment: .leading).frame(maxHeight: .infinity, alignment: .top).pane()
    }

    var body: some View {
        VStack(spacing: 18) {
            HStack(spacing: 14) {
                Image(nsImage: NSApp.applicationIconImage).resizable().frame(width: 54, height: 54)
                    .frame(width: 46, height: 46).clipShape(RoundedRectangle(cornerRadius: 12)).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 3) {
                    Text("部署管理").font(.system(size: 27, weight: .semibold, design: .rounded))
                    Text("TunnelDeck   /   Node \(state.node)").font(.system(size: 12, design: .monospaced)).foregroundStyle(Color.muted)
                }
                Spacer()
                Button { state.request("preview") } label: { Label("預演", systemImage: "arrow.clockwise") }
                    .controlSize(.large).disabled(state.busy).keyboardShortcut("r")
            }
            versions
            HStack(spacing: 16) { release; google }.disabled(state.busy)
            HStack(spacing: 12) {
                if state.busy {
                    ProgressView().controlSize(.small).accessibilityLabel("執行中")
                } else {
                    Image(systemName: state.problem ? "exclamationmark.triangle.fill" : state.success ? "checkmark.circle.fill" : "info.circle")
                        .foregroundStyle(state.problem ? Color.amber : state.success ? Color.mintSignal : Color.muted)
                }
                ScrollView {
                    Text(state.activity).font(.system(size: 12)).foregroundStyle(state.problem ? Color.amber : .muted)
                        .frame(maxWidth: .infinity, minHeight: 40, alignment: .leading).textSelection(.enabled)
                }.frame(height: 40)
                if state.waiting {
                    Button("取消登入") { state.send(["action": "cancel"]) }.controlSize(.large)
                } else {
                    Button("只打包…") { state.request("prepare") }.controlSize(.large).disabled(state.busy)
                    Button { state.request("publish") } label: {
                        Label("正式發佈…", systemImage: "arrow.up.circle.fill").fontWeight(.semibold)
                            .foregroundStyle(Color.white).padding(.horizontal, 15).frame(height: 34)
                            .background(Color.routeBlue.opacity(0.80), in: Capsule())
                    }.buttonStyle(.plain).opacity(state.busy || state.legacy || !state.custom || state.notes.utf16.count > 300 ? 0.5 : 1)
                        .disabled(state.busy || state.legacy || !state.custom || state.notes.utf16.count > 300)
                }
            }
        }.padding(26).frame(minWidth: 880, minHeight: 620)
            .background(LinearGradient(colors: [.water, .ink], startPoint: .topLeading, endPoint: .bottomTrailing))
            .preferredColorScheme(.dark)
    }
}

@MainActor final class AppDelegate: NSObject, NSApplicationDelegate {
    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.regular)
        NSApp.applicationIconImage = NSImage(contentsOfFile: "ui/macos/Resources/AppIcon-1024.png")
        NSApp.activate(ignoringOtherApps: true)
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}

@main struct DeployWindow: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) var appDelegate
    @StateObject var state = Publisher()
    var body: some Scene {
        Window("TunnelDeck · 部署管理", id: "deployment") {
            Dashboard(state: state).task { await state.start() }
                .interactiveDismissDisabled(state.busy)
        }.defaultSize(width: 920, height: 650).windowResizability(.contentMinSize)
    }
}
