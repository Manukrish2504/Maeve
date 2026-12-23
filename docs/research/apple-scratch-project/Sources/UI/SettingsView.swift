import SwiftUI

struct SettingsView: View {
    @Environment(AppModel.self) private var model
    @AppStorage("server.host") private var host = "127.0.0.1"
    @AppStorage("server.port") private var port = 7777
    @State private var token = Keychain.load(account: "token") ?? ""
    @State private var code = ""

    var body: some View {
        Form {
            Section("Connection") {
                LabeledContent("Status", value: statusText)
                TextField("Host", text: $host)
                TextField("Port", value: $port, format: .number)
                SecureField("Token", text: $token)
                Button("Connect", action: connect)
            }
            #if os(iOS)
            Section("Find your Mac") {
                ForEach(model.bonjour.services) { service in
                    Button(service.name) { pick(service) }
                }
                Text(model.bonjour.status).font(.caption).foregroundStyle(.secondary)
            }
            Section("Pair") {
                TextField("6-digit code (Mac → Settings → Devices)", text: $code)
                    .keyboardType(.numberPad)
                Button("Pair") { Task { await pair() } }
                    .disabled(code.count != 6)
            }
            #endif
        }
        .formStyle(.grouped)
        .navigationTitle("Settings")
        .task {
            #if os(iOS)
            model.bonjour.start()
            #endif
        }
    }

    private var statusText: String {
        switch model.server.state {
        case .connected: "Connected"
        case .connecting: "Connecting…"
        case .disconnected: "Disconnected"
        }
    }

    private func connect() {
        try? Keychain.save(token, account: "token")
        model.connect(host: host, port: UInt16(clamping: port), token: token)
    }

    #if os(iOS)
    private func pick(_ service: BonjourBrowser.Service) {
        Task {
            if let resolved = try? await BonjourBrowser.resolve(service.endpoint) {
                host = resolved.host
                port = Int(resolved.port)
            }
        }
    }

    /// POST /pair { code } → { token } (ARCHITECTURE.md: the code is valid for 10 minutes).
    private func pair() async {
        struct PairResponse: Decodable { let token: String }
        guard let url = URL(string: "http://\(host):\(port)/pair") else { return }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try? JSONEncoder().encode(["code": code])
        guard let (data, _) = try? await URLSession.shared.data(for: request),
              let response = try? JSONDecoder().decode(PairResponse.self, from: data) else { return }
        token = response.token
        connect()
    }
    #endif
}
