import QuickLook
import SwiftUI

/// Library sections (UI §6.1 sidebar: Recent · files · Media; SPEC §4.9 "sections Artifacts · Files · Media").
enum LibrarySection: String, CaseIterable, Identifiable {
    case artifacts = "Artifacts", media = "Media"
    var id: Self { self }
    var icon: String {
        switch self {
        case .artifacts: "square.grid.2x2"
        case .media: "photo.on.rectangle"
        }
    }
}

/// Library tab (SPEC §4.9; UI §6, §20.6). Artifacts: Recent strip, grid/list, search, sort, select mode + bulk delete;
/// Files: read-only workspace tree with QuickLook; Media: image grid with the lightbox. The viewer opens through
/// `model.presentedArtifact` (Mac split panel / iOS push), shared with the chat artifact card.
struct LibraryView: View {
    @Environment(AppModel.self) private var model
    @State private var section: LibrarySection = .artifacts

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: MaeveSpace.m) {
                #if os(macOS)
                Text("Library").font(MaeveFont.title).foregroundStyle(MaeveColor.textPrimary).accessibilityAddTraits(.isHeader)
                Spacer(minLength: MaeveSpace.m)
                #endif
                PillTabs(selection: $section, tabs: LibrarySection.allCases.map { PillTab(value: $0, title: $0.rawValue, systemImage: $0.icon) })
                #if os(iOS)
                Spacer(minLength: 0)
                #endif
            }
            .padding(.horizontal, MaeveLayout.gutter)
            .padding(.top, MaeveSpace.l)
            .padding(.bottom, MaeveSpace.s)
            Group {
                switch section {
                case .artifacts: ArtifactsSection()
                case .media: MediaSection()
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .transition(.opacity)
        }
        .background { MaeveBackdrop() }
        .animation(Motion.gentle, value: section)
        .navigationTitle("Library")
        .artifactSplitPanel(for: .library)
        .onAppear { consumeDeepLink() }
        .onChange(of: model.deepLink) { _, _ in consumeDeepLink() }
    }

    /// `notification.ref.artifact_id` / status-card refs land here (AppModel.open selects the Library tab).
    private func consumeDeepLink() {
        guard let id = model.deepLink?.artifactId else { return }
        model.deepLink = nil
        if let artifact = model.artifacts.first(where: { $0.id == id }) {
            model.presentedArtifact = artifact
        } else {
            Task {
                if let artifact = try? await model.api.artifact(id) {
                    model.upsert(artifact: artifact)
                    model.presentedArtifact = artifact
                }
            }
        }
    }
}

// MARK: - Artifacts

private struct ArtifactsSection: View {
    @Environment(AppModel.self) private var model
    @State private var query = ""
    @State private var sortByTitle = false
    @State private var layout: LayoutKind = .grid
    @State private var selecting = false
    @State private var selection: Set<String> = []
    @State private var bulkDeleteConfirm = false
    @State private var renaming: Artifact?
    @State private var newTitle = ""
    @State private var deleting: Artifact?
    @State private var nextBefore: String?
    @State private var hasMore = false
    @State private var loadingMore = false

    /// Pinned first (PROTOCOL §3.9), then by date or title; deleted rows stay, greyed (SPEC §4.9).
    private var visible: [Artifact] {
        let needle = query.trimmingCharacters(in: .whitespaces).lowercased()
        return model.artifacts
            .filter { needle.isEmpty || $0.title.lowercased().contains(needle) || ($0.description?.lowercased().contains(needle) ?? false) }
            .sorted { a, b in
                if a.pinned != b.pinned { return a.pinned }
                if sortByTitle { return a.title.localizedCaseInsensitiveCompare(b.title) == .orderedAscending }
                return (a.updatedAt ?? a.createdAt) > (b.updatedAt ?? b.createdAt)
            }
    }

    /// Recent = last 10 by `updated_at` (SPEC §4.9; UI §6.1 `library_recent_nav_click`).
    private var recent: [Artifact] {
        Array(model.artifacts.filter { $0.deletedAt == nil }.sorted { ($0.updatedAt ?? $0.createdAt) > ($1.updatedAt ?? $1.createdAt) }.prefix(10))
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: MaeveSpace.xl) {
                #if os(macOS)
                controls
                #endif
                if model.artifacts.isEmpty {
                    ContentUnavailableView("No artifacts yet", systemImage: "books.vertical",
                                           description: Text("Ask \(model.agentName) for a page, a tracker or a report and it lands here."))
                        .foregroundStyle(MaeveColor.textSecondary)
                        .frame(minHeight: 320)
                } else {
                    if query.isEmpty, !selecting, !recent.isEmpty { recentStrip }
                    VStack(alignment: .leading, spacing: MaeveSpace.m) {
                        SectionHeader(title: query.isEmpty ? "All artifacts" : "Results") {
                            Text("\(visible.count)").foregroundStyle(MaeveColor.textTertiary)
                        }
                        if layout == .list { listRows } else { grid }
                    }
                    if hasMore, query.isEmpty {
                        Button(loadingMore ? "Loading…" : "Load more") { Task { await loadPage(before: nextBefore) } }
                            .buttonStyle(.capsule(.secondary))
                            .disabled(loadingMore)
                            .frame(maxWidth: .infinity)
                    }
                }
            }
            .padding(.horizontal, MaeveLayout.gutter)
            .padding(.top, MaeveSpace.m)
            .padding(.bottom, selecting ? 88 : MaeveSpace.xl)
        }
        .task { await loadPage(before: nil) }
        #if os(iOS)
        .searchable(text: $query, prompt: "Search artifacts")
        .toolbar {
            ToolbarItemGroup(placement: .primaryAction) {
                if selecting {
                    Button("Done") { selecting = false; selection = [] }
                } else {
                    viewMenu
                }
            }
        }
        #endif
        .overlay(alignment: .bottom) {
            if selecting {
                selectionBar.transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .animation(Motion.snappy, value: selecting)
        .confirmationDialog("Delete ^[\(selection.count) artifact](inflect: true)?", isPresented: $bulkDeleteConfirm, titleVisibility: .visible) {
            Button("Delete", role: .destructive) {
                let ids = selection
                Task {
                    for id in ids { try? await model.deleteArtifact(id) }
                    selection = []
                    selecting = false
                }
            }
        } message: {
            Text("Removes the files from ~/Maeve/artifacts. Cards in chat will read Deleted.")
        }
        .alert("Rename", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
            TextField("Title", text: $newTitle)
            Button("Save") { if let artifact = renaming { Task { try? await model.patchArtifact(artifact.id, title: newTitle) } } }
            Button("Cancel", role: .cancel) {}
        }
        .confirmationDialog("Delete \"\(deleting?.title ?? "")\"?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
                            titleVisibility: .visible, presenting: deleting) { artifact in
            Button("Delete", role: .destructive) { Task { try? await model.deleteArtifact(artifact.id) } }
        } message: { _ in
            Text("Removes the files from ~/Maeve/artifacts. The card in chat will read Deleted.")
        }
    }

    /// `GET /api/artifacts?before=` pages (PROTOCOL §1): the first fetch gives the cursor AppModel's own load discards.
    private func loadPage(before: String?) async {
        loadingMore = true
        defer { loadingMore = false }
        guard let page = try? await model.api.artifacts(before: before) else { return }
        for artifact in page.items { model.upsert(artifact: artifact) }
        nextBefore = page.nextBefore
        hasMore = page.hasMore ?? false
    }

    #if os(macOS)
    /// Mac: capsule search field and the View menu above the content (iOS uses `.searchable` and the navigation bar).
    private var controls: some View {
        HStack(spacing: MaeveSpace.s) {
            HStack(spacing: MaeveSpace.s) {
                Image(systemName: "magnifyingglass").foregroundStyle(MaeveColor.textSecondary)
                TextField("Search artifacts", text: $query)
                    .textFieldStyle(.plain)
                    .font(MaeveFont.body)
                if !query.isEmpty {
                    Button("Clear search", systemImage: "xmark.circle.fill") { query = "" }
                        .labelStyle(.iconOnly)
                        .buttonStyle(.pressable)
                        .foregroundStyle(MaeveColor.textTertiary)
                }
            }
            .padding(.horizontal, 14)
            .frame(height: 36)
            .searchLens()
            .frame(maxWidth: 420)
            Spacer(minLength: 0)
            if selecting {
                Button("Done") { selecting = false; selection = [] }.buttonStyle(.capsule(.primary))
            } else {
                viewMenu
                    .menuStyle(.button)
                    .buttonStyle(.icon)
                    .menuIndicator(.hidden)
                    .fixedSize()
                    .help("Sort, layout and select")
            }
        }
    }
    #endif

    private var viewMenu: some View {
        Menu {
            Picker("Sort", selection: $sortByTitle) {
                Text("Date").tag(false)
                Text("Title").tag(true)
            }
            Picker("Layout", selection: $layout) {
                Label("Grid", systemImage: "square.grid.2x2").tag(LayoutKind.grid)
                Label("List", systemImage: "list.bullet").tag(LayoutKind.list)
            }
            Button("Select", systemImage: "checkmark.circle") { selecting = true }
        } label: {
            Label("View", systemImage: "arrow.up.arrow.down")
        }
    }

    private var recentStrip: some View {
        VStack(alignment: .leading, spacing: MaeveSpace.m) {
            SectionHeader(title: "Recent", systemImage: "clock")
            ScrollView(.horizontal) {
                HStack(spacing: MaeveSpace.s) {
                    ForEach(recent) { artifact in
                        Button { tap(artifact) } label: {
                            HStack(spacing: MaeveSpace.s) {
                                thumbnail(artifact, glyph: 16)
                                    .frame(width: 40, height: 40)
                                    .clipShape(.rect(cornerRadius: 11, style: .continuous))
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(artifact.title).font(MaeveFont.label).foregroundStyle(MaeveColor.textPrimary).lineLimit(1)
                                    Text((artifact.updatedAt ?? artifact.createdAt).formatted(.relative(presentation: .named)))
                                        .font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary).lineLimit(1)
                                }
                                Spacer(minLength: 0)
                            }
                            .padding(7).padding(.trailing, 6)
                            .frame(width: 210)
                            .maeveGlass(.rect(cornerRadius: 17, style: .continuous), interactive: true)
                            .contentShape(.rect(cornerRadius: 17))
                            .hoverLift()
                        }
                        .buttonStyle(.pressable)
                    }
                }
                .padding(.vertical, 8).padding(.horizontal, 4)
            }
            .scrollIndicators(.hidden)
            .padding(.vertical, -8).padding(.horizontal, -4)
        }
    }

    private var grid: some View {
        #if os(macOS)
        let minimum: CGFloat = 180
        #else
        let minimum: CGFloat = 150   // two columns on iPhone
        #endif
        return LazyVGrid(columns: [GridItem(.adaptive(minimum: minimum, maximum: 280), spacing: MaeveSpace.m, alignment: .top)], alignment: .leading, spacing: MaeveSpace.m) {
            ForEach(visible) { artifact in tile(artifact) }
        }
    }

    /// Artifact tile: thumbnail on top (or the kind glyph on `fillMuted`), title and kind · date · thread below, on a raised card.
    private func tile(_ artifact: Artifact) -> some View {
        let picked = selection.contains(artifact.id)
        return Button { tap(artifact) } label: {
            thumbnail(artifact)
                .frame(height: 190)
                .frame(maxWidth: .infinity)
                .overlay(alignment: .topTrailing) {
                    if selecting {
                        Image(systemName: picked ? "checkmark.circle.fill" : "circle")
                            .font(.system(size: 20)).padding(MaeveSpace.s)
                            .foregroundStyle(picked ? Color.white : MaeveColor.textSecondary, MaeveColor.accent)
                    }
                }
                .overlay(alignment: .bottom) {
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(alignment: .firstTextBaseline, spacing: 4) {
                            if artifact.pinned { Image(systemName: "pin.fill").font(.system(size: 10)).foregroundStyle(MaeveColor.accent) }
                            Text(artifact.title).font(MaeveFont.cardTitle).foregroundStyle(MaeveColor.textPrimary).lineLimit(1)
                        }
                        Text(subtitle(artifact)).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary).lineLimit(1)
                    }
                    .padding(.horizontal, 12).padding(.vertical, 9)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .maeveGlass(.rect(cornerRadius: 14, style: .continuous))
                    .padding(6)
                }
                .clipShape(.rect(cornerRadius: MaeveRadius.card, style: .continuous))
                .overlay {
                    RoundedRectangle(cornerRadius: MaeveRadius.card, style: .continuous)
                        .strokeBorder(selecting && picked ? MaeveColor.accent : MaeveColor.hairline, lineWidth: selecting && picked ? 2 : 1)
                }
                .hoverLift()
            .contentShape(.rect(cornerRadius: MaeveRadius.card))
        }
        .buttonStyle(.pressable)
        .opacity(artifact.deletedAt == nil ? 1 : 0.45)
        .disabled(artifact.deletedAt != nil && !selecting)
        .contextMenu { if artifact.deletedAt == nil { menu(artifact) } }
        .hoverDelete(alignment: .topTrailing, enabled: artifact.deletedAt == nil && !selecting) { Task { try? await model.deleteArtifact(artifact.id) } }
    }

    private var listRows: some View {
        VStack(spacing: 0) {
            ForEach(visible) { artifact in
                if artifact.id != visible.first?.id {
                    Rectangle().fill(MaeveColor.hairline).frame(height: 1).padding(.leading, 60)
                }
                Button { tap(artifact) } label: {
                    HStack(spacing: MaeveSpace.m) {
                        if selecting {
                            Image(systemName: selection.contains(artifact.id) ? "checkmark.circle.fill" : "circle")
                                .foregroundStyle(selection.contains(artifact.id) ? MaeveColor.accent : MaeveColor.textTertiary)
                        }
                        Image(systemName: artifact.libraryGlyph)
                            .foregroundStyle(MaeveColor.textPrimary)
                            .frame(width: 32, height: 32)
                            .background(MaeveColor.accent.opacity(0.12), in: .rect(cornerRadius: 10, style: .continuous))
                        VStack(alignment: .leading, spacing: 2) {
                            HStack(spacing: 4) {
                                if artifact.pinned { Image(systemName: "pin.fill").font(.system(size: 10)).foregroundStyle(MaeveColor.accent) }
                                Text(artifact.title).font(MaeveFont.cardTitle).foregroundStyle(MaeveColor.textPrimary).lineLimit(1)
                            }
                            Text(subtitle(artifact)).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary).lineLimit(1)
                        }
                        Spacer()
                        Text(artifact.createdAt.formatted(date: .abbreviated, time: .omitted)).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textTertiary)
                    }
                    .padding(.horizontal, MaeveSpace.m)
                    .padding(.vertical, 10)
                    .contentShape(.rect)
                }
                .buttonStyle(.pressable)
                .opacity(artifact.deletedAt == nil ? 1 : 0.45)
                .disabled(artifact.deletedAt != nil && !selecting)
                .contextMenu { if artifact.deletedAt == nil { menu(artifact) } }
                .hoverDelete(enabled: artifact.deletedAt == nil && !selecting) { Task { try? await model.deleteArtifact(artifact.id) } }
            }
        }
        .softCard(padding: 0)
    }

    /// Selection bar (UI §6.3 `library_artifact_selection_bar_impression`): count, Select all, Delete → confirm.
    private var selectionBar: some View {
        HStack(spacing: MaeveSpace.s) {
            Text("\(selection.count) selected")
                .font(MaeveFont.label)
                .foregroundStyle(MaeveColor.textPrimary)
                .padding(.leading, MaeveSpace.s)
            Spacer(minLength: MaeveSpace.l)
            Button(selection.count == visible.count ? "Deselect all" : "Select all") {
                selection = selection.count == visible.count ? [] : Set(visible.map(\.id))
            }
            .buttonStyle(.capsule(.secondary))
            Button("Delete", role: .destructive) { bulkDeleteConfirm = true }
                .buttonStyle(.capsule(.destructive))
                .disabled(selection.isEmpty)
        }
        .padding(MaeveSpace.s)
        .maeveGlass()
        .frame(maxWidth: 480)
        .padding(MaeveSpace.l)
    }

    @ViewBuilder private func menu(_ artifact: Artifact) -> some View {
        Button(artifact.pinned ? "Unpin" : "Pin", systemImage: artifact.pinned ? "pin.slash" : "pin") {
            Task { try? await model.patchArtifact(artifact.id, pinned: !artifact.pinned) }
        }
        Button("Rename", systemImage: "pencil") { newTitle = artifact.title; renaming = artifact }
        Button("Select", systemImage: "checkmark.circle") { selecting = true; selection = [artifact.id] }
        Divider()
        Button("Delete", systemImage: "trash", role: .destructive) { deleting = artifact }
    }

    @ViewBuilder private func thumbnail(_ artifact: Artifact, glyph: CGFloat = 34) -> some View {
        if let thumbnail = artifact.thumbnail, artifact.deletedAt == nil {
            Color.clear.overlay { BearerImage(path: thumbnail).aspectRatio(contentMode: .fill) }
        } else if glyph > 20, artifact.deletedAt == nil, artifact.kind == .html || artifact.kind == .pdf {
            // No stored thumbnail: show the page itself, drawn at desktop width and scaled down. Not clickable (the tile is).
            // ponytail: one live web view per visible tile; have the server render thumbnails if the grid grows past a few dozen.
            GeometryReader { proxy in
                let scale = proxy.size.width / 1000
                ArtifactWebView(artifactId: artifact.id).id(artifact.updatedAt)
                    .frame(width: 1000, height: proxy.size.height / max(scale, 0.01))
                    .scaleEffect(scale, anchor: .topLeading)
            }
            .background(Color.white)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
        } else {
            ZStack {
                LinearGradient(colors: [MaeveColor.accent.opacity(0.28), MaeveColor.accent.opacity(0.08)], startPoint: .topLeading, endPoint: .bottomTrailing)
                Image(systemName: artifact.libraryGlyph).font(.system(size: glyph, weight: .light)).foregroundStyle(MaeveColor.accent)
                    .padding(.bottom, glyph > 20 ? 44 : 0)   // clear of the caption on a tile
            }
        }
    }

    /// Kind · created · source thread (SPEC §4.9 grid: kind icon, title, relative date; task: created, source thread).
    private func subtitle(_ artifact: Artifact) -> String {
        if artifact.deletedAt != nil { return "Deleted" }
        var parts = [artifact.libraryKindLabel, artifact.createdAt.formatted(.relative(presentation: .named))]
        if let threadId = artifact.threadId, let thread = model.thread(threadId) { parts.append(thread.title) }
        return parts.joined(separator: " · ")
    }

    private func tap(_ artifact: Artifact) {
        if selecting {
            if selection.contains(artifact.id) { selection.remove(artifact.id) } else { selection.insert(artifact.id) }
        } else if artifact.deletedAt == nil {
            model.presentedArtifact = artifact
        }
    }
}

// MARK: - Media (PROTOCOL §3.20 `GET /api/files/media`; UI §6.4 `library_media_nav_click`, §2.5 lightbox)

private struct LightboxIndex: Identifiable {
    let index: Int
    var id: Int { index }
}

private struct MediaSection: View {
    @Environment(AppModel.self) private var model
    @State private var items: [MediaItem]?
    @State private var failure: String?
    @State private var lightbox: LightboxIndex?

    var body: some View {
        ScrollView {
            if let items {
                if items.isEmpty {
                    ContentUnavailableView("No media yet", systemImage: "photo.on.rectangle",
                                           description: Text("Images \(model.agentName) saves under artifacts and attachments show here."))
                        .frame(minHeight: 320)
                } else {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 140, maximum: 220), spacing: MaeveSpace.m)], spacing: MaeveSpace.m) {
                        ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                            Button { lightbox = LightboxIndex(index: index) } label: {
                                Color.clear
                                    .aspectRatio(1, contentMode: .fit)
                                    .overlay { BearerImage(path: item.url).aspectRatio(contentMode: .fill) }
                                    .clipShape(.rect(cornerRadius: MaeveRadius.tile, style: .continuous))
                                    .overlay(RoundedRectangle(cornerRadius: MaeveRadius.tile, style: .continuous).strokeBorder(MaeveColor.hairline))
                                    .contentShape(.rect)
                            }
                            .buttonStyle(.pressable)
                        }
                    }
                    .padding(.horizontal, MaeveLayout.gutter)
                    .padding(.vertical, MaeveSpace.m)
                }
            } else if let failure {
                ContentUnavailableView("Couldn't load media", systemImage: "exclamationmark.triangle", description: Text(failure))
                    .frame(minHeight: 320)
            } else {
                ProgressView().padding(MaeveSpace.xl).frame(maxWidth: .infinity)
            }
        }
        .task { await load() }
        .refreshable { await load() }
        #if os(iOS)
        .fullScreenCover(item: $lightbox) { selection in MediaLightbox(items: items ?? [], index: selection.index).environment(model) }
        #else
        .maeveSheet(item: $lightbox) { selection in MediaLightbox(items: items ?? [], index: selection.index).environment(model) }
        #endif
    }

    private func load() async {
        do { items = try await model.media(); failure = nil } catch { failure = error.localizedDescription }
    }
}
