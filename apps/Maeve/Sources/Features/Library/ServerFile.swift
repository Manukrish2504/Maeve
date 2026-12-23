import CoreTransferable
import SwiftUI
import UniformTypeIdentifiers
#if canImport(UIKit)
import UIKit
#else
import AppKit
#endif

/// A protected server file shared or saved as a **file** — never a URL with credentials (SPEC §4.9 "sharing never includes
/// the bearer", gate vector #47). The bytes are fetched with the bearer header only when the share sheet / exporter asks.
nonisolated struct ServerFile: Transferable, Sendable {
    let api: APIClient
    let path: String
    var query: [String: String?] = [:]
    var origin: URL? = nil
    let filename: String

    /// `GET /api/artifacts/:id/export?format=zip|entry` (PROTOCOL §3.9).
    static func export(_ artifact: Artifact, format: String, api: APIClient) -> ServerFile {
        ServerFile(api: api, path: "/api/artifacts/\(artifact.id)/export", query: ["format": format],
                   filename: format == "zip" ? "\(artifact.id).zip" : artifact.entryFilename)
    }

    /// A file under `/artifacts/**` or `/attachments/**`, fetched from the artifact origin with the bearer header (PROTOCOL §4).
    static func artifactOrigin(_ path: String, api: APIClient, filename: String? = nil) -> ServerFile {
        ServerFile(api: api, path: path, origin: api.endpoint.artifactOrigin,
                   filename: filename ?? (URL(string: path)?.lastPathComponent).flatMap { $0.isEmpty ? nil : $0 } ?? "file")
    }

    /// `GET /api/files/raw?path=` (PROTOCOL §3.20).
    static func raw(_ workspacePath: String, api: APIClient) -> ServerFile {
        ServerFile(api: api, path: "/api/files/raw", query: ["path": workspacePath], filename: (workspacePath as NSString).lastPathComponent)
    }

    var contentType: UTType { UTType(filenameExtension: (filename as NSString).pathExtension) ?? .data }

    /// Downloads into a fresh temp folder so the filename survives for QuickLook, Share and Save.
    func download() async throws -> URL {
        let data = try await api.download(path, query: query, origin: origin)
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let url = folder.appendingPathComponent(filename)
        try data.write(to: url)
        return url
    }

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(exportedContentType: .data) { file in SentTransferredFile(try await file.download()) }
    }
}

nonisolated extension Artifact {
    /// Entry file name (PROTOCOL §3.9 defaults by kind; required on the wire for `kind: file`).
    var entryFilename: String {
        if let entry, !entry.isEmpty { return entry }
        switch kind {
        case .html: return "index.html"
        case .md: return "index.md"
        case .pdf: return "index.pdf"
        case .file, .unknown: return id
        }
    }

    /// Type icon for grids, cards and the viewer header.
    var libraryGlyph: String {
        switch kind {
        case .html: "globe"
        case .md: "doc.text"
        case .pdf: "doc.richtext"
        case .file, .unknown: "doc"
        }
    }

    var libraryKindLabel: String {
        switch kind {
        case .html: "Page"
        case .md: "Markdown"
        case .pdf: "PDF"
        case .file, .unknown: ((entry as NSString?)?.pathExtension.uppercased()).flatMap { $0.isEmpty ? nil : $0 } ?? "File"
        }
    }
}

/// Protected image (`/artifacts/**`, `/attachments/**`) fetched with the bearer header — `AsyncImage` and cookies are never
/// used for them (SPEC §12, PROTOCOL §4).
struct BearerImage: View {
    let path: String
    @Environment(AppModel.self) private var model
    @State private var image: Image?
    @State private var failed = false

    var body: some View {
        if let image {
            image.resizable()
        } else {
            Rectangle().fill(MaeveColor.fillMuted)
                .overlay {
                    if failed { Image(systemName: "photo").foregroundStyle(MaeveColor.textSecondary) } else { ProgressView().controlSize(.small) }
                }
                .task(id: path) {
                    image = await BearerImageCache.shared.image(path, api: model.api)
                    failed = image == nil
                }
        }
    }
}

@MainActor
final class BearerImageCache {
    static let shared = BearerImageCache()
    private var images: [String: Image] = [:]

    func image(_ path: String, api: APIClient) async -> Image? {
        if let cached = images[path] { return cached }
        guard let data = try? await api.download(path, origin: api.endpoint.artifactOrigin), let image = Self.decode(data) else { return nil }
        if images.count > 200 { images.removeAll() }   // ponytail: flush-all cap; LRU if the media grid ever thrashes
        images[path] = image
        return image
    }

    private static func decode(_ data: Data) -> Image? {
        #if canImport(UIKit)
        UIImage(data: data).map { Image(uiImage: $0) }
        #else
        NSImage(data: data).map { Image(nsImage: $0) }
        #endif
    }
}

/// Image lightbox (UI §2.5 `media_lightbox`, `media_nav_prev/next`, `media_download`): prev/next, Share, Download.
struct MediaLightbox: View {
    let items: [MediaItem]
    @State var index: Int
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var saving = false

    private var item: MediaItem { items[min(index, items.count - 1)] }
    private var file: ServerFile { .artifactOrigin(item.url, api: model.api) }

    var body: some View {
        NavigationStack {
            ZStack {
                Color.black.ignoresSafeArea()
                BearerImage(path: item.url).aspectRatio(contentMode: .fit).id(item.id)
                HStack {
                    navButton("chevron.left", -1)
                    Spacer()
                    navButton("chevron.right", 1)
                }
                .padding()
            }
            .navigationTitle((item.path as NSString).lastPathComponent)
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } }
                ToolbarItemGroup(placement: .primaryAction) {
                    ShareLink(item: file, preview: SharePreview(file.filename, image: Image(systemName: "photo")))
                    Button("Download", systemImage: "arrow.down.circle") { saving = true }
                }
            }
            .fileExporter(isPresented: $saving, item: file, contentTypes: [file.contentType], defaultFilename: file.filename) { _ in }
        }
        #if os(macOS)
        .frame(minWidth: 640, minHeight: 480)
        #endif
    }

    private func navButton(_ icon: String, _ delta: Int) -> some View {
        Button {
            index = (index + delta + items.count) % items.count
        } label: {
            Image(systemName: icon).font(.title2).padding(10).background(.ultraThinMaterial, in: .circle)
        }
        .buttonStyle(.plain)
        .disabled(items.count < 2)
    }
}

#if os(macOS)
extension URL {
    /// The "downloaded" mark Gatekeeper checks, so a script or app among Maeve's files asks before it first runs.
    func markDownloaded() {
        var values = URLResourceValues()
        values.quarantineProperties = [kLSQuarantineAgentNameKey as String: "Maeve", kLSQuarantineTypeKey as String: kLSQuarantineTypeOtherDownload as String]
        var url = self
        try? url.setResourceValues(values)
    }
}
#endif
