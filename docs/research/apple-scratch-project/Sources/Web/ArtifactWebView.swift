import SwiftUI
import WebKit

/// Native SwiftUI web view (iOS 26 / macOS 26). `WebPage` is @MainActor @Observable: title/url/isLoading/estimatedProgress drive the UI.
struct ArtifactWebView: View {
    let url: URL
    @State private var page = WebPage()

    var body: some View {
        WebView(page)
            .task(id: url) { page.load(URLRequest(url: url)) }
            .overlay(alignment: .top) {
                if page.isLoading { ProgressView(value: page.estimatedProgress).progressViewStyle(.linear) }
            }
            .navigationTitle(page.title)
            .toolbar {
                ShareLink(item: url)                                                   // system share sheet, both platforms
                Link(destination: url) { Label("Open in Browser", systemImage: "safari") }  // default browser / Safari
            }
    }
}

/// WKWebView escape hatch: only when artifact pages must call back into the app
/// (`window.webkit.messageHandlers.maeve.postMessage("add-to-cart:123")`) or need WKWebViewConfiguration.
struct BridgedWebView: PlatformViewRepresentable {
    let url: URL
    var onMessage: (String) -> Void = { _ in }

    func makeCoordinator() -> Coordinator { Coordinator(onMessage: onMessage) }

    private func makeWebView(_ context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.userContentController.add(context.coordinator, name: "maeve")
        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = context.coordinator
        return webView
    }

    private func update(_ webView: WKWebView, _ context: Context) {
        guard context.coordinator.requested != url else { return }   // compare against what we asked for, not webView.url (redirects)
        context.coordinator.requested = url
        webView.load(URLRequest(url: url))
    }

    #if canImport(UIKit)
    func makeUIView(context: Context) -> WKWebView { makeWebView(context) }
    func updateUIView(_ webView: WKWebView, context: Context) { update(webView, context) }
    #else
    func makeNSView(context: Context) -> WKWebView { makeWebView(context) }
    func updateNSView(_ webView: WKWebView, context: Context) { update(webView, context) }
    #endif

    final class Coordinator: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
        var requested: URL?
        let onMessage: (String) -> Void
        init(onMessage: @escaping (String) -> Void) { self.onMessage = onMessage }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            if let body = message.body as? String { onMessage(body) }
        }
    }
}
