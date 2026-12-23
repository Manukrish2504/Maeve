import SwiftUI

// SPEC §4.17 away from home. iOS Settings → Connection: the address in use and how it connected, every known address with a status dot,
// Add address, Test, and the Tailscale steps. Mac Settings → Devices: the Tailscale addresses Maeve Core detected, or the same steps.

/// The setup steps, shared by both platforms.
struct AwayFromHomeSteps: View {
    static let steps = [
        "Install Tailscale on your Mac (tailscale.com/download or the Mac App Store) and on your iPhone from the App Store.",
        "Sign in to Tailscale with the same account on both.",
        "Keep Maeve Core running on your Mac. If macOS asks whether to accept incoming connections, allow them.",
        "Open Maeve on your iPhone once on your home Wi-Fi so it learns your Mac's Tailscale address. After that it reaches your Mac on any network.",
    ]

    var body: some View {
        VStack(alignment: .leading, spacing: MaeveSpace.s) {
            Text("Tailscale is a private network between your own devices. Maeve Core stays off the public internet.")
            ForEach(Array(Self.steps.enumerated()), id: \.offset) { index, step in
                HStack(alignment: .firstTextBaseline, spacing: MaeveSpace.s) {
                    Text("\(index + 1).").monospacedDigit().foregroundStyle(MaeveColor.textPrimary)
                    Text(step)
                }
            }
        }
        .font(MaeveFont.secondary)
        .foregroundStyle(MaeveColor.textSecondary)
        .padding(.vertical, MaeveSpace.xs)
    }
}

#if os(iOS)
struct ConnectionAddressSections: View {
    @Environment(AppModel.self) private var model
    @State private var newHost = ""
    @State private var alert: String?
    private var monitor: HostMonitor { .shared }

    var body: some View {
        Group { sections }.settingsErrorAlert($alert)
    }

    @ViewBuilder private var sections: some View {
        if let endpoint = model.endpoint {
            Section {
                LabeledContent("Connected via") {
                    VStack(alignment: .trailing, spacing: 2) {
                        Text(endpoint.host).foregroundStyle(MaeveColor.textPrimary)
                        Text(HostKind(endpoint.host).label).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
                    }
                }
                ForEach(endpoint.candidates, id: \.self) { host in
                    row(host, endpoint: endpoint)
                        .swipeActions {
                            if endpoint.hosts.contains(host), host != endpoint.host {
                                Button("Remove", role: .destructive) { model.removeHost(host) }
                            }
                        }
                }
                HStack {
                    TextField("Add address (e.g. my-mac.tailnet.ts.net)", text: $newHost)
                        .settingsCodeField()
                        .keyboardType(.URL)
                        .onSubmit(add)
                    Button("Add", action: add).disabled(newHost.trimmingCharacters(in: .whitespaces).isEmpty)
                }
                Button(monitor.probing ? "Testing…" : "Test") { Task { await monitor.testAll() } }.disabled(monitor.probing)
            } header: {
                Text("Addresses")
            } footer: {
                Text("Maeve tries your home network first, then Tailscale and other addresses, and remembers the last one that worked. It checks again whenever your network changes.")
            }
        }
        Section("Away from home") { AwayFromHomeSteps() }
    }

    private func row(_ host: String, endpoint: ServerEndpoint) -> some View {
        HStack(spacing: MaeveSpace.m) {
            Circle().fill(dot(host, endpoint: endpoint)).frame(width: MaeveSpace.s, height: MaeveSpace.s)
            VStack(alignment: .leading, spacing: 2) {
                Text(host).font(MaeveFont.body).foregroundStyle(MaeveColor.textPrimary).lineLimit(1).truncationMode(.middle)
                Text(caption(host, endpoint: endpoint)).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
            }
            Spacer()
            if host == endpoint.host { SettingsChip(text: "In use", color: model.connectionState == .connected ? MaeveColor.success : MaeveColor.warning) }
        }
        .accessibilityElement(children: .combine)
    }

    private func dot(_ host: String, endpoint: ServerEndpoint) -> Color {
        if host == endpoint.host, model.connectionState == .connected { return MaeveColor.success }
        switch monitor.reachable[host] {
        case true?: return MaeveColor.success
        case false?: return MaeveColor.danger
        case nil: return MaeveColor.textTertiary
        }
    }

    private func caption(_ host: String, endpoint: ServerEndpoint) -> String {
        let kind: String = switch HostKind(host) {
        case .lan: "Home Wi-Fi"
        case .bonjour: "Home Wi-Fi · Bonjour"
        case .tailscale: "Tailscale"
        case .other: "Other"
        }
        let source = endpoint.remoteHosts.contains(host) ? " · from your Mac" : ""
        let state = switch monitor.reachable[host] { case true?: " · reachable"; case false?: " · not reachable"; case nil: "" }
        return kind + source + state
    }

    private func add() {
        if model.addHost(newHost) { newHost = "" } else { alert = "That doesn't look like an address. Enter a name like my-mac.tailnet.ts.net or an IP like 100.101.102.103." }
    }
}
#endif

#if os(macOS)
/// Mac Settings → Devices: what a paired iPhone will use away from home.
struct RemoteAccessSection: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Section {
            if let hosts = model.status?.remoteHosts, !hosts.isEmpty {
                ForEach(hosts, id: \.self) { host in
                    HStack(spacing: MaeveSpace.m) {
                        Circle().fill(MaeveColor.success).frame(width: MaeveSpace.s, height: MaeveSpace.s)
                        Text(host).textSelection(.enabled)
                        Spacer()
                        Text("Tailscale").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
                    }
                }
            } else {
                Label("Tailscale not detected", systemImage: "network.slash").foregroundStyle(MaeveColor.textSecondary)
                AwayFromHomeSteps()
            }
            Button("Check again") { Task { await model.loadStatus() } }
        } header: {
            Text("Away from home")
        } footer: {
            Text(model.status?.remoteHosts?.isEmpty == false
                 ? "Paired iPhones pick these up the next time they connect at home, then reach this Mac over Tailscale on any network."
                 : "Without Tailscale, your iPhone reaches this Mac only on the same Wi-Fi.")
        }
    }
}
#endif
