import SwiftUI

struct Artifact: Identifiable, Hashable, Codable, Sendable {
    let id: String
    let title: String
    let url: URL          // http://<mac>:7777/artifacts/<id>/
}

struct LibraryView: View {
    @State private var artifacts: [Artifact] = []   // fill from the server (PROTOCOL.md)

    var body: some View {
        List(artifacts) { artifact in
            NavigationLink(artifact.title, value: artifact)
        }
        .navigationDestination(for: Artifact.self) { ArtifactWebView(url: $0.url) }
        .navigationTitle("Library")
        .overlay {
            if artifacts.isEmpty { ContentUnavailableView("No artifacts yet", systemImage: "books.vertical") }
        }
    }
}
