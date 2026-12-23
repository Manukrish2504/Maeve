import SwiftUI
import UniformTypeIdentifiers

/// SPEC §4.12/§4.15 Memory: CLAUDE.md + the five files with size and last modified, editor with Save + History, Import.
struct MemorySection: View {
    @Environment(AppModel.self) private var model
    @Environment(SettingsRouter.self) private var router
    @State private var editing: MemoryFile?
    @State private var importing = false

    private static let order = ["CLAUDE", "profile", "preferences", "people", "routines", "projects"]

    private var files: [MemoryFile] {
        let known = Self.order.compactMap { name in model.memoryFiles.first { $0.name == name } }
        let others = model.memoryFiles.filter { !Self.order.contains($0.name) }
        return known + others
    }

    var body: some View {
        Form {
            Section {
                if files.isEmpty { SettingsNotConnected() }
                ForEach(files) { file in
                    Button { editing = file } label: {
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(SettingsUI.displayName(memory: file.name))
                                Text(subtitle(file)).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
                            }
                            Spacer()
                            Image(systemName: "chevron.right").foregroundStyle(MaeveColor.textTertiary)
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            } header: {
                Text("Files")
            } footer: {
                Text("\(model.agentName) reads these before acting. Edit anything; the blocks Maeve Core maintains are shown read-only.")
            }
            Section {
                Button("Import memory…") { importing = true }
            } footer: {
                Text("Paste what another assistant knows about you, or upload its export. \(model.agentName) merges it into these files.")
            }
        }
        .formStyle(.maeve)
        .maeveSheet(item: $editing, outsideClickCloses: false) { MemoryEditorSheet(name: $0.name) }
        .maeveSheet(isPresented: $importing, outsideClickCloses: false) { ImportMemorySheet() }
        .onChange(of: router.memoryFile, initial: true) { _, name in
            guard let name else { return }
            editing = model.memoryFiles.first { $0.name == name } ?? MemoryFile(name: name, path: name == "CLAUDE" ? "CLAUDE.md" : "memory/\(name).md")
            router.memoryFile = nil
        }
    }

    private func subtitle(_ file: MemoryFile) -> String {
        var parts: [String] = []
        if let bytes = file.bytes { parts.append(ByteCountFormatter.string(fromByteCount: Int64(bytes), countStyle: .file)) }
        if let lines = file.lines { parts.append("\(lines) lines") }
        let when = file.updatedAt.map { $0.formatted(date: .abbreviated, time: .shortened) } ?? "—"
        switch file.updatedBy {
        case .reflection: parts.append("rewritten by reflection at \(when)")
        case .maeve: parts.append("updated by \(model.agentName) \(when)")
        case .import: parts.append("imported \(when)")
        case .owner: parts.append("edited by you \(when)")
        default: parts.append("updated \(when)")
        }
        return parts.joined(separator: " · ")
    }
}

/// Plain-text editor; `readonly_ranges` from `GET /api/memory/:name` are rendered as locked blocks between editable segments
/// (PROTOCOL §3.10). Save → `PUT /api/memory/:name`; History lists `.history/` copies with Restore.
struct MemoryEditorSheet: View {
    let name: String
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var loaded = false
    @State private var segments: [Segment] = []
    @State private var showHistory = false
    @State private var busy = false
    @State private var alert: String?

    struct Segment: Identifiable {
        let id = UUID()
        var text: String
        var readonlyLabel: String?
    }

    var body: some View {
        NavigationStack {
            Group {
                if !loaded {
                    ProgressView("Loading…")
                } else {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 10) {
                            ForEach($segments) { $segment in
                                if let label = segment.readonlyLabel {
                                    VStack(alignment: .leading, spacing: 4) {
                                        Label(label, systemImage: "lock").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
                                        Text(segment.text)
                                            .font(.system(.caption, design: .monospaced))
                                            .foregroundStyle(MaeveColor.textSecondary)
                                            .textSelection(.enabled)
                                            .frame(maxWidth: .infinity, alignment: .leading)
                                    }
                                    .padding(10)
                                    .background(MaeveColor.fillMuted, in: .rect(cornerRadius: 8))
                                } else {
                                    TextEditor(text: $segment.text)
                                        .font(.system(.body, design: .monospaced))
                                        .frame(minHeight: 140)
                                        .scrollContentBackground(.hidden)
                                        .padding(6)
                                        .background(.background, in: .rect(cornerRadius: 8))
                                        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(MaeveColor.hairline))
                                }
                            }
                        }
                        .padding()
                    }
                }
            }
            .navigationTitle(SettingsUI.displayName(memory: name))
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .secondaryAction) { Button("History") { showHistory = true } }
                ToolbarItem(placement: .confirmationAction) { Button("Save") { save() }.disabled(!loaded || busy) }
            }
        }
        .frame(minWidth: 560, minHeight: 480)
        .task { await load() }
        .maeveSheet(isPresented: $showHistory) { MemoryHistorySheet(name: name) { Task { await load() } } }
        .settingsErrorAlert($alert)
    }

    private func load() async {
        do {
            let document = try await model.api.memoryFile(name)
            segments = Self.split(document.content, ranges: document.readonlyRanges ?? [])
            loaded = true
        } catch {
            alert = error.localizedDescription
        }
    }

    private func save() {
        busy = true
        SettingsUI.attempt($alert) {
            defer { busy = false }
            try await model.saveMemory(name, content: segments.map(\.text).joined(separator: "\n"))
            dismiss()
        }
    }

    /// Lines are 1-indexed on the wire; zero-line gaps are skipped so joining with "\n" reproduces the file exactly.
    static func split(_ content: String, ranges: [ReadonlyRange]) -> [Segment] {
        let lines = content.components(separatedBy: "\n")
        var out: [Segment] = []
        var cursor = 1
        for range in ranges.sorted(by: { $0.startLine < $1.startLine }) {
            let start = max(range.startLine, cursor)
            let end = min(range.endLine, lines.count)
            guard start <= end else { continue }
            if start > cursor { out.append(Segment(text: lines[(cursor - 1)..<(start - 1)].joined(separator: "\n"))) }
            out.append(Segment(text: lines[(start - 1)..<end].joined(separator: "\n"), readonlyLabel: range.label ?? "Maintained by Maeve Core"))
            cursor = end + 1
        }
        if cursor <= lines.count { out.append(Segment(text: lines[(cursor - 1)...].joined(separator: "\n"))) }
        if out.isEmpty { out.append(Segment(text: content)) }
        return out
    }
}

struct MemoryHistorySheet: View {
    let name: String
    let onRestored: () -> Void
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var versions: [MemoryVersion]?
    @State private var alert: String?

    var body: some View {
        NavigationStack {
            Group {
                if let versions {
                    if versions.isEmpty {
                        ContentUnavailableView("No history yet", systemImage: "clock.arrow.circlepath", description: Text("A copy is kept every time this file is rewritten."))
                    } else {
                        List(versions) { version in
                            HStack {
                                VStack(alignment: .leading) {
                                    Text(version.ts.map { $0.formatted(date: .abbreviated, time: .shortened) } ?? version.id)
                                    if let bytes = version.bytes { Text(ByteCountFormatter.string(fromByteCount: Int64(bytes), countStyle: .file)).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary) }
                                }
                                Spacer()
                                Button("Restore") {
                                    SettingsUI.attempt($alert) {
                                        try await model.restoreMemory(name, id: version.id)
                                        onRestored()
                                        dismiss()
                                    }
                                }
                                .buttonStyle(.borderless)
                            }
                        }
                    }
                } else {
                    ProgressView()
                }
            }
            .navigationTitle("History")
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } } }
        }
        .frame(minWidth: 420, minHeight: 320)
        .task {
            do { versions = try await model.api.memoryHistory(name) } catch { alert = error.localizedDescription; versions = [] }
        }
        .settingsErrorAlert($alert)
    }
}

/// Memory import: paste, add an archive, copy a prompt for another assistant (SPEC §4.12).
struct ImportMemorySheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var file: ImportFile?
    @State private var fileName: String?
    @State private var picking = false
    @State private var busy = false
    @State private var copied = false
    @State private var alert: String?

    static let prompt = "Summarise what you know about me as plain facts: who I am, where I live and work, the people in my life, my preferences (food, shopping, travel, writing style), my routines and my ongoing projects. One fact per line, no commentary."

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextEditor(text: $text).font(.body).frame(minHeight: 140)
                } header: {
                    Text("Paste memory")
                }
                Section {
                    Button(fileName.map { "File: \($0)" } ?? "Add archive…") { picking = true }
                    if file != nil { Button("Remove file", role: .destructive) { file = nil; fileName = nil } }
                } header: {
                    Text("Or upload an export")
                } footer: {
                    Text("Text, Markdown or JSON up to 2 MB.")
                }
                Section {
                    Button(copied ? "Copied" : "Copy prompt for another assistant") {
                        SettingsUI.copyToClipboard(Self.prompt)
                        copied = true
                    }
                } footer: {
                    Text("Run it in the assistant you're moving from, then paste its answer above.")
                }
            }
            .formStyle(.maeve)
            .navigationTitle("Import memory")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Import") { importNow() }.disabled((text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && file == nil) || busy)
                }
            }
        }
        .frame(minWidth: 480, minHeight: 440)
        .fileImporter(isPresented: $picking, allowedContentTypes: [.plainText, .json, UTType(filenameExtension: "md") ?? .plainText]) { result in
            switch result {
            case .success(let url): pick(url)
            case .failure(let error): alert = error.localizedDescription
            }
        }
        .settingsErrorAlert($alert)
    }

    private func pick(_ url: URL) {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        do {
            let data = try Data(contentsOf: url)
            guard data.count <= 2 * 1024 * 1024 else { alert = "That file is larger than 2 MB."; return }
            let mediaType: String
            switch url.pathExtension.lowercased() {
            case "md", "markdown": mediaType = "text/markdown"
            case "json": mediaType = "application/json"
            default: mediaType = "text/plain"
            }
            file = ImportFile(name: url.lastPathComponent, mediaType: mediaType, data: data.base64EncodedString())
            fileName = url.lastPathComponent
        } catch {
            alert = error.localizedDescription
        }
    }

    private func importNow() {
        busy = true
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        SettingsUI.attempt($alert) {
            defer { busy = false }
            try await model.importMemory(text: trimmed.isEmpty ? nil : trimmed, file: file)
            dismiss()
        }
    }
}
