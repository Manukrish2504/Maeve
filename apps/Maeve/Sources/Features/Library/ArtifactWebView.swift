import SwiftUI
import WebKit

/// `kind html|pdf` viewer (SPEC §4.9): loads the one-time ticketed URL, which the artifact origin answers with a 302 and the
/// scoped `maeve_art_<id>` cookie (PROTOCOL §4) — never a bearer token in a URL. External links open in the system browser;
/// the server's self-signed certificate is accepted through the pinned SPKI hash (`ServerTrust`).
struct ArtifactWebView: View {
    let artifactId: String
    @Environment(AppModel.self) private var model
    @Environment(\.openURL) private var openURL
    @State private var page: WebPage?
    @State private var error: String?

    var body: some View {
        Group {
            if let page {
                WebView(page)
                    .overlay(alignment: .top) {
                        if page.isLoading { ProgressView(value: page.estimatedProgress).progressViewStyle(.linear) }
                    }
            } else if let error {
                ContentUnavailableView {
                    Label("Couldn't load", systemImage: "exclamationmark.triangle")
                } description: {
                    Text(error)
                } actions: {
                    Button("Retry") { Task { await load() } }
                }
            } else {
                ProgressView()
            }
        }
        .task(id: artifactId) { await load() }
    }

    private func load() async {
        error = nil
        do {
            let url = try await model.artifactTicketURL(artifactId)
            let decider = ArtifactNavigationDecider(allowedHost: url.host(), allowedPort: url.port, trust: model.api.trust, openExternal: openURL)
            let page = WebPage(navigationDecider: decider)
            self.page = page
            _ = page.load(URLRequest(url: url))
        } catch {
            self.error = error.localizedDescription
        }
    }
}

/// Same-origin navigations (including the ticket redirect and relative sub-resources) proceed. A web or mail link the owner
/// clicks opens outside; anything else (a page sending itself elsewhere, other apps' schemes) is dropped.
struct ArtifactNavigationDecider: WebPage.NavigationDeciding {
    let allowedHost: String?
    let allowedPort: Int?
    let trust: ServerTrust
    let openExternal: OpenURLAction
    /// Same-origin URLs the host view handles itself (the Meetings tab's document downloads); `true` = handled, cancel the navigation.
    var intercept: (@MainActor (URL) -> Bool)? = nil

    func decidePolicy(for action: WebPage.NavigationAction, preferences: inout WebPage.NavigationPreferences) async -> WKNavigationActionPolicy {
        guard let url = action.request.url else { return .cancel }
        let internalScheme = ["about", "blob", "data"].contains(url.scheme ?? "")
        let sameOrigin = url.host() == allowedHost && url.port == allowedPort
        if sameOrigin, let intercept, intercept(url) { return .cancel }
        if internalScheme || sameOrigin { return .allow }
        if action.navigationType == .linkActivated, ["http", "https", "mailto"].contains(url.scheme?.lowercased() ?? "") { openExternal(url) }
        return .cancel
    }

    func decideAuthenticationChallengeDisposition(for challenge: URLAuthenticationChallenge) async -> (URLSession.AuthChallengeDisposition, URLCredential?) {
        let space = challenge.protectionSpace
        guard space.authenticationMethod == NSURLAuthenticationMethodServerTrust, let serverTrust = space.serverTrust else {
            return (.performDefaultHandling, nil)
        }
        return trust.accepts(serverTrust, host: space.host) ? (.useCredential, URLCredential(trust: serverTrust)) : (.cancelAuthenticationChallenge, nil)
    }
}
