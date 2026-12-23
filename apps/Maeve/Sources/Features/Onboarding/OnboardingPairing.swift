#if os(iOS)
import SwiftUI
import UIKit

/// SPEC §13 iOS step 2: Bonjour list ("Maeve on <host>") or "Enter address" (host, port).
struct OnboardingFindMacStep: View {
    let onPick: (String, UInt16) -> Void
    @State private var bonjour = BonjourBrowser()
    @State private var manual = false
    @State private var host = ""
    @State private var portText = "7777"
    @State private var resolving: String?
    @State private var alert: String?

    var body: some View {
        VStack(spacing: 16) {
            Text("Find your Mac").font(MaeveFont.title).foregroundStyle(MaeveColor.textPrimary)
            Text("Keep Maeve open on your Mac, on the same Wi-Fi as this iPhone.").foregroundStyle(MaeveColor.textSecondary).multilineTextAlignment(.center)
            if bonjour.services.isEmpty {
                ProgressView("Looking for Maeve on your network…")
                if bonjour.status.hasPrefix("waiting") {
                    Text("Allow Local Network access for Maeve in Settings → Privacy & Security, then come back.")
                        .font(MaeveFont.timestamp).multilineTextAlignment(.center).foregroundStyle(MaeveColor.textSecondary)
                }
            }
            ForEach(bonjour.services) { service in
                Button {
                    pick(service)
                } label: {
                    HStack {
                        Label("Maeve on \(service.txt["host"] ?? service.name)", systemImage: "desktopcomputer")
                        Spacer()
                        if resolving == service.id { ProgressView().controlSize(.small) } else { Image(systemName: "chevron.right") }
                    }
                    .foregroundStyle(MaeveColor.textPrimary)
                    .softCard()
                }
                .buttonStyle(.pressable)
                .disabled(resolving != nil)
            }
            Button(manual ? "Hide address" : "Enter address") { manual.toggle() }.buttonStyle(.capsule(.secondary))
            if manual {
                VStack(spacing: 8) {
                    TextField("Host (IP or name.local)", text: $host).settingsCodeField().keyboardType(.URL).textFieldStyle(.maeve)
                    TextField("Port", text: $portText).keyboardType(.numberPad).textFieldStyle(.maeve)
                    Button("Continue") { onPick(host.trimmingCharacters(in: .whitespaces), UInt16(portText) ?? 7777) }
                        .buttonStyle(.capsule(.primary, fullWidth: true))
                        .disabled(host.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
        }
        .task { bonjour.start() }
        .onDisappear { bonjour.stop() }
        .settingsErrorAlert($alert)
    }

    private func pick(_ service: BonjourBrowser.Service) {
        resolving = service.id
        Task {
            defer { resolving = nil }
            do {
                let resolved = try await BonjourBrowser.resolve(service.endpoint)
                onPick(resolved.host, resolved.port)
            } catch {
                alert = "Couldn't reach that Mac: \(error.localizedDescription)"
            }
        }
    }
}

/// SPEC §13 iOS step 3: 6-digit code → `POST /pair` (PROTOCOL §2.4) with the documented error copy. Reused by Settings → Devices → Re-pair.
struct OnboardingPairingStep: View {
    let host: String
    let port: UInt16
    let onPaired: () -> Void
    @Environment(AppModel.self) private var model
    @State private var code = ""
    @State private var error: String?
    @State private var busy = false

    var body: some View {
        VStack(spacing: 16) {
            Text("Pair with \(host)").font(MaeveFont.title).foregroundStyle(MaeveColor.textPrimary)
            Text("On your Mac: Settings → Devices → Generate pairing code.").foregroundStyle(MaeveColor.textSecondary).multilineTextAlignment(.center)
            TextField("6-digit code", text: $code)
                .keyboardType(.numberPad)
                .font(.system(size: 36, weight: .semibold, design: .monospaced))
                .multilineTextAlignment(.center)
                .textFieldStyle(.plain)
                .padding(.vertical, MaeveSpace.m)
                .background(MaeveColor.fillMuted, in: .rect(cornerRadius: MaeveRadius.inner, style: .continuous))
                .onChange(of: code) { _, value in code = String(value.filter(\.isNumber).prefix(6)) }
            if let error { Text(error).foregroundStyle(MaeveColor.danger).multilineTextAlignment(.center) }
            Button("Pair") { pair() }
                .buttonStyle(.capsule(.primary, fullWidth: true))
                .disabled(code.count != 6 || busy)
            if busy { ProgressView() }
        }
        .task {
            // dev shortcut (MAEVE_PAIR=<host>:<port>:<code>): fill the code, pause for screenshots, then pair for real
            guard let devCode = Credentials.setting("MAEVE_PAIR")?.split(separator: ":").last, code.isEmpty else { return }
            code = String(devCode)
            try? await Task.sleep(for: .seconds(4))
            pair()
        }
    }

    private func pair() {
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do {
                try await model.pair(host: host, port: port, code: code, deviceName: UIDevice.current.name)
                onPaired()
            } catch let failure as APIError {
                error = Self.message(failure)
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    static func message(_ error: APIError) -> String {
        switch error.status {
        case 404: "That code didn't work (\(error.attemptsLeft.map(String.init) ?? "a few") tries left)"
        case 410: "Generate a new code on your Mac"
        case 429: "Too many wrong codes — generate a new code on your Mac"
        default: error.localizedDescription
        }
    }
}

private extension APIError {
    var attemptsLeft: Int? { if case .http(_, let error) = self { error?.details?.attemptsLeft } else { nil } }
}
#endif
