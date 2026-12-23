import SwiftUI

/// SPEC §4.15/§4.17 Devices. Mac: Generate pairing code (6 digits, 10-minute countdown) + paired devices with Remove.
/// iOS: the paired Mac and Re-pair.
struct DevicesSection: View {
    @Environment(AppModel.self) private var model
    @State private var code: PairingCode?
    @State private var removing: Device?
    @State private var repairing = false
    @State private var alert: String?

    /// The Mac removes any other device; a phone can remove only itself (the server refuses the rest).
    private func canRemove(_ device: Device) -> Bool {
        #if os(macOS)
        device.id != "mac"
        #else
        device.current
        #endif
    }

    var body: some View {
        Form {
            #if os(macOS)
            Section {
                if let code { PairingCodeView(code: code) }
                Button(code == nil ? "Generate pairing code" : "Generate a new code") {
                    SettingsUI.attempt($alert) { code = try await model.createPairingCode() }
                }
            } header: {
                Text("Pair a device")
            } footer: {
                Text("On your iPhone, open Maeve, choose this Mac and enter the code. A code works once and expires after 10 minutes; generating a new one cancels the old.")
            }
            RemoteAccessSection()
            #else
            Section {
                LabeledContent("Address", value: model.endpoint.map { "\($0.host):\($0.port)" } ?? "—")
                LabeledContent("Server", value: model.status?.version ?? model.hello?.version ?? "—")
                LabeledContent("Server id", value: model.endpoint?.serverId ?? "—")
                Button("Re-pair…") { repairing = true }
            } header: {
                Text("Paired Mac")
            } footer: {
                Text("Re-pair after the Mac rotated its certificate or removed this iPhone: generate a new code there and enter it here.")
            }
            #endif
            Section {
                if model.devices.isEmpty { Text("No devices yet.").foregroundStyle(MaeveColor.textSecondary) }
                ForEach(model.devices) { device in
                    HStack {
                        Image(systemName: device.platform == .mac ? "desktopcomputer" : "iphone")
                        VStack(alignment: .leading, spacing: 2) {
                            Text(device.name + (device.current ? " (this device)" : ""))
                            Text(detail(device)).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
                        }
                        Spacer()
                        if canRemove(device) {
                            Button("Remove", role: .destructive) { removing = device }.buttonStyle(.borderless)
                        }
                    }
                }
            } header: {
                Text("Paired devices")
            }
        }
        .formStyle(.maeve)
        .confirmationDialog("Remove \(removing?.name ?? "")?", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), titleVisibility: .visible) {
            Button("Remove", role: .destructive) {
                guard let device = removing else { return }
                SettingsUI.attempt($alert) { try await model.deleteDevice(device.id) }
            }
        } message: {
            Text("Its token is revoked and its connection closed. Pair it again with a new code.")
        }
        #if os(iOS)
        .maeveSheet(isPresented: $repairing) {
            NavigationStack {
                OnboardingPairingStep(host: model.endpoint?.host ?? "", port: model.endpoint?.port ?? 7777) { repairing = false }
                    .padding()
                    .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { repairing = false } } }
            }
        }
        #endif
        .settingsErrorAlert($alert)
    }

    private func detail(_ device: Device) -> String {
        var parts = [device.platform == .mac ? "Mac" : "iPhone"]
        if let seen = device.lastSeenAt { parts.append("last seen \(seen.formatted(.relative(presentation: .named)))") } else if device.id != "mac" { parts.append("never connected") }
        if let ip = device.lastIp { parts.append(ip) }
        return parts.joined(separator: " · ")
    }
}

/// Big 6-digit code with a live countdown to `expires_at` (PROTOCOL §2.3).
struct PairingCodeView: View {
    let code: PairingCode

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in
            countdown(at: context.date)
        }
    }

    private func countdown(at date: Date) -> some View {
        let remaining = Int(code.expiresAt.timeIntervalSince(date).rounded(.down))
        return VStack(alignment: .center, spacing: 8) {
            Text(spaced(code.code))
                .font(.system(size: 44, weight: .semibold, design: .monospaced))
                .textSelection(.enabled)
            Text(remaining > 0 ? "Expires in \(remaining / 60):\(String(format: "%02d", remaining % 60))" : "Expired — generate a new code")
                .font(MaeveFont.secondary)
                .foregroundStyle(remaining > 0 ? MaeveColor.textSecondary : MaeveColor.danger)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 8)
    }

    private func spaced(_ digits: String) -> String {
        let characters = Array(digits)
        guard characters.count == 6 else { return digits }
        return String(characters[0..<3]) + " " + String(characters[3..<6])
    }
}
