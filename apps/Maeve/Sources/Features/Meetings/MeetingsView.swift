import SwiftUI
import WebKit
import QuickLook
#if os(macOS)
import AppKit
#endif

/// The Meetings tab: Maeve Core's meetings dashboard (`/meetings/`, server/meetings-web) in a web view. Paste a Meet / Zoom / Teams
/// link and Maeve joins from her own browser; notes, transcript, documents and "Ask Maeve" for every call live here.
/// The bearer reaches the page as `window.MAEVE_TOKEN` (a user script, never a URL); the page sends it as the Authorization header.
struct MeetingsView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.openURL) private var openURL
    @State private var page: WebPage?
    @State private var exported: URL?

    var body: some View {
        Group {
            if let page { WebView(page) } else { ProgressView() }
        }
        .task(id: model.api.endpoint.baseURL) { load() }   // the Mac's address changed (home ⇄ Tailscale): open the dashboard there
        .quickLookPreview($exported)
    }

    private func load() {
        let api = model.api
        let base = api.endpoint.baseURL
        let configuration = WebPage.Configuration()
        let token = String(data: (try? JSONEncoder().encode(api.endpoint.token)) ?? Data("\"\"".utf8), encoding: .utf8) ?? "\"\""
        configuration.userContentController.addUserScript(
            // only the dashboard itself gets the token, never another page served from the same address
            WKUserScript(source: "if (location.pathname.startsWith('/meetings/')) window.MAEVE_TOKEN = \(token);", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        // Document downloads (…/export?format=pdf&name=Plan): fetched with the bearer header, then shown / saved as a file.
        let decider = ArtifactNavigationDecider(allowedHost: base.host(), allowedPort: base.port, trust: api.trust, openExternal: openURL) { url in
            guard url.path.hasSuffix("/export"), let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
                  let format = items.first(where: { $0.name == "format" })?.value else { return false }
            let name = (items.first { $0.name == "name" }?.value ?? "document").replacingOccurrences(of: "/", with: " ")
            Task { @MainActor in await export(ServerFile(api: api, path: url.path, query: ["format": format], filename: "\(name).\(format)")) }
            return true
        }
        let page = WebPage(configuration: configuration, navigationDecider: decider)
        self.page = page
        _ = page.load(URLRequest(url: base.appendingPathComponent("meetings/")))
    }

    private func export(_ file: ServerFile) async {
        do {
            let temp = try await file.download()
            #if os(macOS)
            // into ~/Downloads (numbered when the name is taken), revealed in Finder
            let folder = try FileManager.default.url(for: .downloadsDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            var target = folder.appendingPathComponent(file.filename)
            var n = 2
            while FileManager.default.fileExists(atPath: target.path) {
                let stem = (file.filename as NSString).deletingPathExtension, ext = (file.filename as NSString).pathExtension
                target = folder.appendingPathComponent("\(stem) \(n).\(ext)")
                n += 1
            }
            try FileManager.default.moveItem(at: temp, to: target)
            target.markDownloaded()
            NSWorkspace.shared.activateFileViewerSelecting([target])
            #else
            exported = temp   // Quick Look: view, share, save to Files
            #endif
        } catch {
            model.report(error)
        }
    }
}
