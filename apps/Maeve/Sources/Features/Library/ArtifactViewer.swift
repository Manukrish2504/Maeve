import QuickLook
import SwiftUI
import UniformTypeIdentifiers
#if canImport(UIKit)
import UIKit
#else
import AppKit
import PDFKit
#endif

/// Artifact viewer (SPEC §4.9; UI §2.7 toolbar: share, open in browser, download, copy, save, source toggle, rename, history,
/// pin, delete). Mac: hosted in the split panel (Maximize / Close); iOS: pushed. Reads the live row so rename / pin / re-publish /
/// delete update in place. `html|pdf` → ticketed web view; `md` → native Markdown; `file` → QuickLook.
struct ArtifactViewer: View {
    let artifact: Artifact
    var maximized: Binding<Bool>? = nil
    var close: (() -> Void)? = nil
    @Environment(AppModel.self) private var model
    @Environment(\.openURL) private var openURL
    @State private var showSource = false
    @State private var source: String?
    @State private var fileURL: URL?
    @State private var quickLook: URL?
    @State private var exporting: ServerFile?
    @State private var renaming = false
    @State private var newTitle = ""
    @State private var historyPresented = false
    @State private var deleteConfirm = false
    @State private var failure: String?

    private var live: Artifact { model.artifacts.first { $0.id == artifact.id } ?? artifact }
    private var api: APIClient { model.api }
    private var hasSource: Bool { live.kind == .html || live.kind == .md }
    private var isFile: Bool { live.kind == .file || live.kind == .unknown }

    var body: some View {
        VStack(spacing: 0) {
            header
            content
        }
        .background { MaeveBackdrop() }
        .alert("Rename", isPresented: $renaming) {
            TextField("Title", text: $newTitle)
            Button("Save") { Task { await run { try await model.patchArtifact(live.id, title: newTitle) } } }
            Button("Cancel", role: .cancel) {}
        }
        .confirmationDialog("Delete \"\(live.title)\"?", isPresented: $deleteConfirm, titleVisibility: .visible) {
            Button("Delete", role: .destructive) {
                Task {
                    await run { try await model.deleteArtifact(live.id) }
                    close?()
                }
            }
        } message: {
            Text("Removes the files from ~/Maeve/artifacts. The card in chat will read Deleted.")
        }
        .maeveSheet(isPresented: $historyPresented) { ArtifactHistorySheet(artifact: live) }
        .fileExporter(isPresented: Binding(get: { exporting != nil }, set: { if !$0 { exporting = nil } }), item: exporting,
                      contentTypes: exporting.map { [$0.contentType] } ?? [], defaultFilename: exporting?.filename) { _ in exporting = nil }
        .quickLookPreview($quickLook)
        .alert("Something went wrong", isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })) {
            Button("OK") {}
        } message: {
            Text(failure ?? "")
        }
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
    }

    // MARK: Header (UI §2.7 artifact toolbar)

    private var header: some View {
        HStack(spacing: 8) {
            Image(systemName: live.libraryGlyph)
                .foregroundStyle(MaeveColor.textPrimary)
                .frame(width: 28, height: 28)
                .background(MaeveColor.fillMuted, in: .rect(cornerRadius: 8, style: .continuous))
            Text(live.title).font(MaeveFont.cardTitle).foregroundStyle(MaeveColor.textPrimary).lineLimit(1)
            if live.pinned { Image(systemName: "pin.fill").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary) }
            Spacer()
            if live.deletedAt == nil {
                ShareLink(item: ServerFile.export(live, format: "entry", api: api), preview: SharePreview(live.title, image: Image(systemName: live.libraryGlyph))) {
                    Image(systemName: "square.and.arrow.up")
                }
                .help("Share")
                Button("Open in browser", systemImage: "safari") {
                    Task { await run { openURL(try await model.artifactTicketURL(live.id)) } }
                }
                .help("Open in browser")
                Menu { moreMenu } label: { Image(systemName: "ellipsis") }
                    .menuStyle(.button)
                    .menuIndicator(.hidden)
                    .fixedSize()
                    .accessibilityLabel("More")
            }
            if let maximized {
                Button(maximized.wrappedValue ? "Restore split" : "Maximize",
                       systemImage: maximized.wrappedValue ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right") {
                    maximized.wrappedValue.toggle()
                }
                .help(maximized.wrappedValue ? "Restore split" : "Maximize")
            }
            if let close {
                Button("Close", systemImage: "xmark") { close() }.help("Close")
            }
        }
        .labelStyle(.iconOnly)
        .buttonStyle(.icon)
        .padding(.horizontal, MaeveSpace.m)
        .padding(.vertical, MaeveSpace.s)
        .background { MaeveBackdrop() }
        .overlay(alignment: .bottom) { Rectangle().fill(MaeveColor.hairline).frame(height: 1) }
    }

    @ViewBuilder private var moreMenu: some View {
        Button("Download", systemImage: "arrow.down.circle") {
            download(ServerFile.export(live, format: live.kind == .html ? "zip" : "entry", api: api))
        }
        if hasSource {
            Button("Copy source", systemImage: "doc.on.doc") { Task { await run { copy(try await loadSource()) } } }
        }
        Button("Save to Files", systemImage: "folder") { exporting = ServerFile.export(live, format: "entry", api: api) }
        if hasSource {
            Button(showSource ? "Show rendered" : "Show source", systemImage: "chevron.left.forwardslash.chevron.right") { showSource.toggle() }
        }
        if isFile {
            Button("Print", systemImage: "printer") { Task { await run { printFile(try await entryURL()) } } }
        }
        Divider()
        Button("Rename", systemImage: "pencil") { newTitle = live.title; renaming = true }
        Button("History", systemImage: "clock.arrow.circlepath") { historyPresented = true }
        Button(live.pinned ? "Unpin" : "Pin", systemImage: live.pinned ? "pin.slash" : "pin") {
            Task { await run { try await model.patchArtifact(live.id, pinned: !live.pinned) } }
        }
        Divider()
        Button("Delete", systemImage: "trash", role: .destructive) { deleteConfirm = true }
    }

    // MARK: Content

    @ViewBuilder private var content: some View {
        if live.deletedAt != nil {
            ContentUnavailableView("Deleted", systemImage: "trash", description: Text("This artifact was deleted."))
        } else if showSource {
            SourceText(text: source)
                .task(id: live.updatedAt) { await reloadSource() }
        } else {
            switch live.kind {
            case .html, .pdf:
                ArtifactWebView(artifactId: live.id).id(live.updatedAt)
            case .md:
                ScrollView {
                    if let source {
                        ArtifactMarkdown(markdown: source).padding().frame(maxWidth: .infinity, alignment: .leading)
                    } else {
                        ProgressView().padding()
                    }
                }
                .task(id: live.updatedAt) { await reloadSource() }
            case .file, .unknown:
                fileCard
            }
        }
    }

    /// `kind: file` (UI §2.6 `sandbox_file_card_impression`): document icon with the extension, filename, size; opens in QuickLook.
    private var fileCard: some View {
        VStack(spacing: 16) {
            Image(systemName: "doc.fill")
                .font(.system(size: 64))
                .foregroundStyle(MaeveColor.textSecondary)
                .overlay(alignment: .bottom) {
                    Text(live.libraryKindLabel).font(.caption2.bold()).padding(.horizontal, 5).padding(.vertical, 1)
                        .background(MaeveColor.surface, in: .capsule).offset(y: -10)
                }
            Text(live.entryFilename).font(MaeveFont.cardTitle)
            if let bytes = live.entryBytes ?? live.bytes {
                Text(ByteCountFormatter.string(fromByteCount: Int64(bytes), countStyle: .file)).foregroundStyle(MaeveColor.textSecondary)
            }
            if let description = live.description { Text(description).font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary).multilineTextAlignment(.center) }
            Button("Open") { Task { await run { quickLook = try await entryURL() } } }.buttonStyle(.capsule(.primary))
        }
        .padding()
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .task(id: live.updatedAt) {
            fileURL = nil
            await run { quickLook = try await entryURL() }
        }
    }

    // MARK: Actions

    private func entryURL() async throws -> URL {
        if let fileURL { return fileURL }
        let url = try await ServerFile.export(live, format: "entry", api: api).download()
        fileURL = url
        return url
    }

    private func loadSource() async throws -> String {
        if let source { return source }
        let text = String(decoding: try await api.artifactFile(live.id, path: live.entryFilename), as: UTF8.self)
        source = text
        return text
    }

    private func reloadSource() async {
        source = nil
        await run { _ = try await loadSource() }
    }

    private func run(_ work: () async throws -> Void) async {
        do { try await work() } catch { failure = error.localizedDescription }
    }

    private func copy(_ text: String) {
        #if canImport(UIKit)
        UIPasteboard.general.string = text
        #else
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
        #endif
    }

    /// Mac: straight into ~/Downloads and reveal (UI §2.6 `document_download_click`); iOS: the Files exporter.
    private func download(_ file: ServerFile) {
        #if os(macOS)
        Task {
            await run {
                let temp = try await file.download()
                let downloads = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask)[0]
                let base = (file.filename as NSString).deletingPathExtension
                let ext = (file.filename as NSString).pathExtension
                var target = downloads.appendingPathComponent(file.filename)
                var n = 2
                while FileManager.default.fileExists(atPath: target.path) {
                    target = downloads.appendingPathComponent(ext.isEmpty ? "\(base) \(n)" : "\(base) \(n).\(ext)")
                    n += 1
                }
                try FileManager.default.moveItem(at: temp, to: target)
                target.markDownloaded()
                NSWorkspace.shared.activateFileViewerSelecting([target])
            }
        }
        #else
        exporting = file
        #endif
    }

    private func printFile(_ url: URL) {
        #if canImport(UIKit)
        let controller = UIPrintInteractionController.shared
        controller.printingItem = url
        _ = controller.present(animated: true)
        #else
        let pageRect = NSRect(x: 0, y: 0, width: 612, height: 792)
        if let document = PDFDocument(url: url) {
            document.printOperation(for: .shared, scalingMode: .pageScaleToFit, autoRotate: true)?.run()
        } else if let image = NSImage(contentsOf: url) {
            let imageView = NSImageView(image: image)
            imageView.frame = NSRect(origin: .zero, size: image.size)
            NSPrintOperation(view: imageView).run()
        } else {
            let textView = NSTextView(frame: pageRect)
            textView.string = (try? String(contentsOf: url, encoding: .utf8)) ?? ""
            NSPrintOperation(view: textView).run()
        }
        #endif
    }
}

/// Version history (UI §2.7 `artifact_history_click`): `.history/<ts>/` copies with Restore (PROTOCOL §3.9).
struct ArtifactHistorySheet: View {
    let artifact: Artifact
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var versions: [ArtifactVersion]?
    @State private var failure: String?

    var body: some View {
        NavigationStack {
            Form {
                if let versions {
                    if versions.isEmpty { Text("No earlier versions.").foregroundStyle(MaeveColor.textSecondary) }
                    ForEach(versions, id: \.ts) { version in
                        HStack {
                            VStack(alignment: .leading) {
                                Text(version.ts.formatted(date: .abbreviated, time: .shortened))
                                if let bytes = version.bytes {
                                    Text(ByteCountFormatter.string(fromByteCount: Int64(bytes), countStyle: .file)).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
                                }
                            }
                            Spacer()
                            Button("Restore") {
                                Task {
                                    do { try await model.restoreArtifact(artifact.id, ts: version.ts); dismiss() } catch { failure = error.localizedDescription }
                                }
                            }
                        }
                    }
                } else if let failure {
                    Text(failure).foregroundStyle(MaeveColor.textSecondary)
                } else {
                    ProgressView()
                }
                if let failure, versions != nil { Text(failure).foregroundStyle(MaeveColor.danger) }
            }
            .formStyle(.maeve)
            .navigationTitle("History")
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .task {
                do { versions = try await model.api.artifactHistory(artifact.id) } catch { failure = error.localizedDescription }
            }
        }
        #if os(macOS)
        .frame(minWidth: 380, minHeight: 300)
        #endif
    }
}

/// Native Markdown for `kind: md` artifacts (SPEC §4.9; APPLE §7.13): fenced code → monospaced box, headings → bold lines,
/// inline Markdown (bold, italic, code, links) otherwise.
struct ArtifactMarkdown: View {
    let markdown: String

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
                switch block {
                case .code(let code):
                    ScrollView(.horizontal) {
                        Text(code).font(.system(.callout, design: .monospaced)).padding(8)
                    }
                    .background(MaeveColor.fillMuted, in: .rect(cornerRadius: 8))
                case .text(let text):
                    Text(Self.inline(text))
                }
            }
        }
        .textSelection(.enabled)
    }

    private enum Block { case text(String), code(String) }

    private var blocks: [Block] {
        var blocks: [Block] = []
        var buffer: [Substring] = []
        var inCode = false
        func flush() {
            let joined = buffer.joined(separator: "\n")
            if !joined.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { blocks.append(inCode ? .code(joined) : .text(joined)) }
            buffer.removeAll()
        }
        for line in markdown.split(separator: "\n", omittingEmptySubsequences: false) {
            if line.hasPrefix("```") { flush(); inCode.toggle() } else { buffer.append(line) }
        }
        flush()
        return blocks
    }

    static func inline(_ markdown: String) -> AttributedString {
        let fixed = markdown.replacing(/^#{1,6}\s+(.+)$/.anchorsMatchLineEndings()) { "**\($0.output.1)**" }
        return (try? AttributedString(markdown: fixed, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
            ?? AttributedString(markdown)
    }
}

/// Source toggle target (UI §2.7 `artifact_source_view_toggle_click`): the raw entry text.
struct SourceText: View {
    let text: String?

    var body: some View {
        ScrollView([.horizontal, .vertical]) {
            if let text {
                Text(text)
                    .font(.system(.callout, design: .monospaced))
                    .textSelection(.enabled)
                    .padding()
                    .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                ProgressView().padding()
            }
        }
    }
}
