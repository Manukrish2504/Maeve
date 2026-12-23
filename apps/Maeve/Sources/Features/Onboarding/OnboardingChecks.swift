#if os(macOS)
import AppKit
import SwiftUI
import UniformTypeIdentifiers

/// SPEC §13 step 2: rows with spinner → check/cross and a Fix button with a defined action.
struct OnboardingCheck: Identifiable {
    enum Status { case checking, ok(String?), fail(String?), info(String) }

    let id: String
    let title: String
    var status: Status = .checking
    var fix: String?

    var passed: Bool { if case .ok = status { true } else { false } }
}

struct OnboardingChecksView: View {
    let onContinue: () -> Void
    @Environment(AppModel.self) private var model
    @Environment(\.openURL) private var openURL
    @AppStorage("repo.path") private var repoPath = ""
    @State private var checks: [OnboardingCheck] = OnboardingChecksView.initial
    @State private var running = false
    @State private var fixing: String?
    @State private var locating = false
    @State private var alert: String?

    static let initial: [OnboardingCheck] = [
        OnboardingCheck(id: "login", title: "Claude login", fix: "Open Terminal and run claude"),
        OnboardingCheck(id: "bun", title: "Bun", fix: "Install Bun"),
        OnboardingCheck(id: "checkout", title: "Maeve checkout", fix: "Locate the Maeve folder"),
        OnboardingCheck(id: "workspace", title: "Workspace (~/Maeve)", fix: "Create workspace"),
        OnboardingCheck(id: "server", title: "Maeve Core", fix: "Start server"),
        OnboardingCheck(id: "browser_profile", title: "Browser profile"),
        OnboardingCheck(id: "playwright", title: "Playwright browser"),
        OnboardingCheck(id: "bonjour", title: "Bonjour"),
        OnboardingCheck(id: "whatsapp_bridge", title: "WhatsApp bridge binary"),
    ]

    private var ready: Bool {
        checks.first { $0.id == "server" }?.passed == true && model.hasCredentials && model.settings != nil
    }

    var body: some View {
        VStack(alignment: .leading, spacing: MaeveSpace.l) {
            VStack(spacing: 0) {
                ForEach(checks) { check in
                    if check.id != checks.first?.id {
                        Rectangle().fill(MaeveColor.hairline).frame(height: 1).padding(.leading, 46)
                    }
                    HStack(spacing: MaeveSpace.m) {
                        icon(check.status)
                        Text(check.title).font(MaeveFont.body).foregroundStyle(MaeveColor.textPrimary).layoutPriority(1)
                        Spacer(minLength: MaeveSpace.m)
                        // one quiet line on the right: the list reads as a column of ticks, not a wall of paths
                        if let detail = detail(check.status) {
                            Text(detail).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textTertiary).lineLimit(1).truncationMode(.middle).help(detail)
                        }
                        if case .fail = check.status, let fix = check.fix {
                            Button(fix) { Task { await self.fix(check.id) } }.buttonStyle(.capsule(.secondary)).disabled(fixing != nil)
                        }
                    }
                    .padding(.horizontal, MaeveSpace.l)
                    .padding(.vertical, 9)
                }
            }
            .softCard(padding: 0)
            if !model.hasCredentials, checks.first(where: { $0.id == "server" })?.passed == true {
                Text("Waiting for ~/Maeve/config.json…").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
            }
            HStack {
                Button("Re-check", systemImage: "arrow.clockwise") { Task { await runAll() } }.buttonStyle(.capsule(.secondary)).disabled(running || fixing != nil)
                Spacer()
                Button("Continue", action: onContinue).buttonStyle(.capsule(.primary)).disabled(!ready)
            }
        }
        .task { await runAll() }
        .onChange(of: model.connectionState) { _, state in if state == .connected { Task { await runAll() } } }
        .fileImporter(isPresented: $locating, allowedContentTypes: [.folder]) { result in
            if case .success(let url) = result {
                repoPath = url.path
                Task { await runAll() }
            }
        }
        .settingsErrorAlert($alert)
    }

    @ViewBuilder
    private func icon(_ status: OnboardingCheck.Status) -> some View {
        switch status {
        case .checking: ProgressView().controlSize(.small).frame(width: 20)
        case .ok: Image(systemName: "checkmark.circle.fill").foregroundStyle(MaeveColor.success).frame(width: 20)
        case .fail: Image(systemName: "xmark.circle.fill").foregroundStyle(MaeveColor.danger).frame(width: 20)
        case .info: Image(systemName: "info.circle").foregroundStyle(MaeveColor.textSecondary).frame(width: 20)
        }
    }

    private func detail(_ status: OnboardingCheck.Status) -> String? {
        switch status {
        case .checking: nil
        case .ok(let text): text
        case .fail(let text): text
        case .info(let text): text
        }
    }

    private func set(_ id: String, _ status: OnboardingCheck.Status) {
        if let index = checks.firstIndex(where: { $0.id == id }) { checks[index].status = status }
    }

    private var repoValid: Bool {
        !repoPath.isEmpty && FileManager.default.fileExists(atPath: repoPath + "/server/src/index.ts")
    }

    private func runAll() async {
        guard !running else { return }
        running = true
        defer { running = false }
        for check in checks { set(check.id, .checking) }

        let health = try? await model.api.health()
        set("server", health.map { .ok("v\($0.version) · \($0.host ?? "this Mac")") } ?? .fail("Not running"))
        if health != nil, !model.hasCredentials { model.reloadCredentials() }

        if let email = model.status?.account?.email {
            set("login", .ok(email))
        } else if let claude = OnboardingShell.which("claude") {
            let result = await OnboardingShell.run(claude, ["auth", "status"])
            set("login", result.status == 0 ? .ok("Logged in") : .fail("Not logged in"))
        } else {
            set("login", .fail("The claude command was not found"))
        }

        set("bun", OnboardingShell.which("bun").map { .ok($0) } ?? .fail("Not installed"))
        set("checkout", repoValid ? .ok(repoPath) : .fail(repoPath.isEmpty ? "Not located" : "No server/src/index.ts in \(repoPath)"))

        let home = Credentials.maeveHome
        set("workspace", FileManager.default.fileExists(atPath: home.appendingPathComponent("CLAUDE.md").path) ? .ok(home.path) : .fail("Not created yet"))
        set("browser_profile", FileManager.default.fileExists(atPath: home.appendingPathComponent("browser-profile").path) ? .ok(nil) : .info("Created on first browser use"))

        let serverChecks = model.status?.checks
        func informational(_ id: String, _ value: Bool?) {
            switch value {
            case .some(true): set(id, .ok(nil))
            case .some(false): set(id, .info("Not set up yet, optional"))
            case .none: set(id, .info(health == nil ? "Known once Maeve Core runs" : "Not reported"))
            }
        }
        informational("playwright", serverChecks?.playwright)
        informational("bonjour", serverChecks?.bonjour)
        informational("whatsapp_bridge", serverChecks?.whatsappBridge)
    }

    private func fix(_ id: String) async {
        fixing = id
        defer { fixing = nil }
        switch id {
        case "login":
            if let terminal = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.apple.Terminal") { NSWorkspace.shared.open(terminal) }
            SettingsUI.copyToClipboard("claude")
            alert = "Terminal is open. Run `claude` (copied to your clipboard), sign in with your Claude account, then press Re-check."
        case "bun":
            if let url = URL(string: "https://bun.sh") { openURL(url) }
        case "checkout":
            locating = true
        case "workspace":
            guard repoValid else { alert = "Locate the Maeve folder first."; return }
            let result = await OnboardingShell.run("/bin/bash", [repoPath + "/scripts/install.sh", "--workspace"], cwd: repoPath, timeout: .seconds(600))
            if result.status != 0 { alert = "install.sh --workspace failed:\n\(result.output.suffix(800))" }
            model.reloadCredentials()
            await runAll()
        case "server":
            await model.startServerIfNeeded()
            for _ in 0..<20 {
                try? await Task.sleep(for: .seconds(1))
                if (try? await model.api.health()) != nil { break }
            }
            model.reloadCredentials()
            await runAll()
        default:
            break
        }
    }
}

/// Runs a command with a GUI-safe PATH; the app has no shell, so executables are located by hand.
nonisolated enum OnboardingShell {
    static var searchPaths: [String] {
        let home = NSHomeDirectory()
        return ["\(home)/.bun/bin", "\(home)/.local/bin", "\(home)/.claude/local", "\(home)/.npm-global/bin", "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"]
    }

    static func which(_ name: String) -> String? {
        searchPaths.map { "\($0)/\(name)" }.first { FileManager.default.isExecutableFile(atPath: $0) }
    }

    static func run(_ executable: String, _ arguments: [String], cwd: String? = nil, timeout: Duration = .seconds(30)) async -> (status: Int32, output: String) {
        await withCheckedContinuation { continuation in
            let process = Process()
            process.executableURL = URL(fileURLWithPath: executable)
            process.arguments = arguments
            if let cwd { process.currentDirectoryURL = URL(fileURLWithPath: cwd) }
            var environment = ProcessInfo.processInfo.environment
            environment["PATH"] = searchPaths.joined(separator: ":")
            process.environment = environment
            let pipe = Pipe()
            process.standardOutput = pipe
            process.standardError = pipe
            process.terminationHandler = { finished in
                let data = pipe.fileHandleForReading.readDataToEndOfFile()
                continuation.resume(returning: (finished.terminationStatus, String(decoding: data, as: UTF8.self)))
            }
            do {
                try process.run()
            } catch {
                process.terminationHandler = nil
                continuation.resume(returning: (-1, error.localizedDescription))
                return
            }
            let running = process
            Task {
                try? await Task.sleep(for: timeout)
                if running.isRunning { running.terminate() }
            }
        }
    }
}
#endif
