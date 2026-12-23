import ImageIO
import QuickLook
import SwiftUI
import UniformTypeIdentifiers

/// Protected media (`/attachments/**`, `/artifacts/**` thumbnails, approval attachments) loads with the bearer header
/// through this loader and an in-memory cache — never `AsyncImage` (PROTOCOL §4, SPEC §12).
@MainActor
final class ChatMediaLoader {
    static let shared = ChatMediaLoader()
    private var images: [String: Image] = [:]
    private var inflight: [String: Task<Data?, Never>] = [:]

    func image(_ path: String, api: APIClient) async -> Image? {
        if let cached = images[path] { return cached }
        let task = inflight[path] ?? Task { try? await api.download(path, origin: Self.origin(path, api)) }
        inflight[path] = task
        let data = await task.value
        inflight[path] = nil
        guard let data, let cgImage = ChatImageData.decode(data) else { return nil }
        let image = Image(decorative: cgImage, scale: 1)
        images[path] = image
        return image
    }

    /// `/artifacts/**` lives on the artifact origin (PROTOCOL §4); everything else on the API origin.
    nonisolated static func origin(_ path: String, _ api: APIClient) -> URL? {
        path.hasPrefix("/artifacts/") ? api.endpoint.artifactOrigin : nil
    }
}

nonisolated enum ChatImageData {
    static func decode(_ data: Data) -> CGImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        return CGImageSourceCreateImageAtIndex(source, 0, nil)
    }

    /// SPEC §4.3: images ≤ 1600 px on the long side and ≤ 5 MB; re-encoded as JPEG only when they exceed either.
    /// `nil` when the data is not an image.
    static func prepareUpload(_ data: Data, maxPixels: Int = 1600, maxBytes: Int = 5_000_000) -> (data: Data, mediaType: String)? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil), CGImageSourceGetCount(source) > 0 else { return nil }
        let type = (CGImageSourceGetType(source) as String?).flatMap { UTType($0) }
        let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
        let width = properties?[kCGImagePropertyPixelWidth] as? Int ?? 0
        let height = properties?[kCGImagePropertyPixelHeight] as? Int ?? 0
        let accepted: [UTType] = [.jpeg, .png, .webP, .gif]
        if let type, accepted.contains(type), max(width, height) <= maxPixels, data.count <= maxBytes {
            return (data, type.preferredMIMEType ?? "image/jpeg")
        }
        let options: [CFString: Any] = [kCGImageSourceThumbnailMaxPixelSize: maxPixels, kCGImageSourceCreateThumbnailFromImageAlways: true,
                                        kCGImageSourceCreateThumbnailWithTransform: true]
        guard let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        let output = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(output, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(destination, thumbnail, [kCGImageDestinationLossyCompressionQuality: 0.85] as CFDictionary)
        guard CGImageDestinationFinalize(destination) else { return nil }
        return (output as Data, "image/jpeg")
    }
}

/// Any image reference: a protected relative path (bearer loader) or an absolute public URL (product images, favicons).
struct ChatRemoteImage: View {
    @Environment(AppModel.self) private var model
    let source: String
    var fill = true
    @State private var image: Image?
    @State private var failed = false

    var body: some View {
        if source.hasPrefix("/") {
            Group {
                if let image { sized(image) } else if failed { placeholder } else { ProgressView().controlSize(.small) }
            }
            .task(id: source) {
                image = await ChatMediaLoader.shared.image(source, api: model.api)
                failed = image == nil
            }
        } else {
            AsyncImage(url: URL(string: source)) { phase in
                if let image = phase.image { sized(image) } else if phase.error != nil { placeholder } else { ProgressView().controlSize(.small) }
            }
        }
    }

    @ViewBuilder private func sized(_ image: Image) -> some View {
        if fill { image.resizable().scaledToFill() } else { image.resizable().scaledToFit() }
    }

    private var placeholder: some View {
        ZStack {
            Rectangle().fill(MaeveColor.fillMuted)
            Image(systemName: "photo").foregroundStyle(MaeveColor.textTertiary)
        }
        .accessibilityLabel("Image not found")
    }
}

@MainActor
enum ChatFiles {
    /// Downloads a protected file with the bearer header (or a public URL without it) into a temp folder for
    /// QuickLook, ShareLink and Download. Secrets never enter the URL (PROTOCOL §4).
    static func localURL(for path: String, name: String?, api: APIClient) async throws -> URL {
        let data: Data
        if path.hasPrefix("http"), let url = URL(string: path) {
            data = try await URLSession.shared.data(from: url).0
        } else {
            data = try await api.download(path, origin: ChatMediaLoader.origin(path, api))
        }
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("maeve-chat/\(path.hashValue.magnitude)", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var fileName = name ?? URL(string: path)?.lastPathComponent ?? "file"
        if fileName.isEmpty || fileName == "/" { fileName = "file" }
        let url = folder.appendingPathComponent(fileName)
        try data.write(to: url, options: .atomic)
        return url
    }
}

/// Message attachments (SPEC §4.2): 1 image = full width, 2–4 = grid, files as chips → QuickLook.
struct ChatAttachments: View {
    @Environment(AppModel.self) private var model
    @Environment(ChatSession.self) private var session
    let attachments: [Attachment]
    @State private var preview: URL?
    @State private var busy = false

    private var images: [Attachment] { attachments.filter { $0.kind == .image } }
    private var files: [Attachment] { attachments.filter { $0.kind != .image } }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if images.count == 1, let one = images.first {
                tile(one, index: 0, fill: false).frame(maxWidth: 320, maxHeight: 280)
            } else if !images.isEmpty {
                LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 6) {
                    ForEach(Array(images.enumerated()), id: \.offset) { index, image in
                        tile(image, index: index, fill: true).aspectRatio(1, contentMode: .fit)
                    }
                }
                .frame(maxWidth: 330)
            }
            ForEach(Array(files.enumerated()), id: \.offset) { _, file in fileChip(file) }
        }
        .quickLookPreview($preview)
    }

    private func tile(_ attachment: Attachment, index: Int, fill: Bool) -> some View {
        Button {
            session.lightbox = ChatLightboxItem(sources: images.map(\.url), names: images.map(\.name), index: index)
        } label: {
            ChatRemoteImage(source: attachment.url, fill: fill)
                .clipShape(.rect(cornerRadius: MaeveRadius.tile, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: MaeveRadius.tile, style: .continuous).strokeBorder(MaeveColor.hairline))
        }
        .buttonStyle(.pressable)
        .accessibilityLabel(attachment.name ?? "Image")
        .accessibilityHint("Opens the image viewer")
    }

    private func fileChip(_ file: Attachment) -> some View {
        Button {
            guard !busy else { return }
            busy = true
            Task {
                preview = try? await ChatFiles.localURL(for: file.url, name: file.name, api: model.api)
                busy = false
            }
        } label: {
            HStack(spacing: MaeveSpace.m) {
                Image(systemName: "doc.fill")
                    .foregroundStyle(MaeveColor.accent)
                    .frame(width: 36, height: 36)
                    .background(MaeveColor.accent.opacity(0.12), in: .rect(cornerRadius: 10, style: .continuous))
                VStack(alignment: .leading, spacing: 1) {
                    Text(file.name ?? "File").font(MaeveFont.secondary.weight(.medium)).foregroundStyle(MaeveColor.textPrimary).lineLimit(1)
                    if let bytes = file.bytes { Text(ChatFormat.bytes(bytes)).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary) }
                }
                if busy { ProgressView().controlSize(.mini) }
            }
            .padding(.leading, MaeveSpace.s).padding(.trailing, MaeveSpace.l).padding(.vertical, MaeveSpace.s)
            .background(MaeveColor.surfaceRaised, in: .rect(cornerRadius: MaeveRadius.tile, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: MaeveRadius.tile, style: .continuous).strokeBorder(MaeveColor.hairline))
        }
        .buttonStyle(.pressable)
        .accessibilityLabel("Open \(file.name ?? "file")")
    }
}

/// Lightbox with prev/next, Download and Share (SPEC §4.2).
struct ChatLightbox: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let item: ChatLightboxItem
    @State private var index: Int
    @State private var file: URL?
    @State private var saved = false

    init(item: ChatLightboxItem) {
        self.item = item
        _index = State(initialValue: min(item.index, max(0, item.sources.count - 1)))
    }

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            if item.sources.indices.contains(index) {
                ChatRemoteImage(source: item.sources[index], fill: false).padding(24)
            }
            VStack {
                HStack(spacing: 16) {
                    Button("Close", systemImage: "xmark") { dismiss() }
                    Spacer()
                    Text("\(index + 1) of \(item.sources.count)").font(.caption).foregroundStyle(.white.opacity(0.8))
                    Spacer()
                    #if os(macOS)
                    Button(saved ? "Saved to Downloads" : "Download", systemImage: saved ? "checkmark.circle" : "arrow.down.circle") { download() }
                        .disabled(file == nil || saved)
                    #endif
                    if let file {
                        ShareLink(item: file) { Label("Share", systemImage: "square.and.arrow.up") }
                    }
                }
                .labelStyle(.iconOnly)
                .font(.title3)
                .foregroundStyle(.white)
                .padding()
                Spacer()
                if item.sources.count > 1 {
                    HStack {
                        Button("Previous", systemImage: "chevron.left") { index -= 1 }.disabled(index == 0)
                        Spacer()
                        Button("Next", systemImage: "chevron.right") { index += 1 }.disabled(index >= item.sources.count - 1)
                    }
                    .labelStyle(.iconOnly)
                    .font(.title2)
                    .foregroundStyle(.white)
                    .padding()
                }
            }
        }
        .task(id: index) {
            saved = false
            file = nil
            guard item.sources.indices.contains(index) else { return }
            file = try? await ChatFiles.localURL(for: item.sources[index], name: item.names[index], api: model.api)
        }
        #if os(macOS)
        .frame(minWidth: 640, minHeight: 480)
        #endif
    }

    #if os(macOS)
    private func download() {
        guard let file, let downloads = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first else { return }
        var target = downloads.appendingPathComponent(file.lastPathComponent)
        var attempt = 1
        while FileManager.default.fileExists(atPath: target.path) {
            target = downloads.appendingPathComponent("\(file.deletingPathExtension().lastPathComponent)-\(attempt).\(file.pathExtension)")
            attempt += 1
        }
        saved = (try? FileManager.default.copyItem(at: file, to: target)) != nil
        if saved { target.markDownloaded() }
    }
    #endif
}
