import SwiftUI

/// Every design-system component in light and dark, side by side. Dev only: launch with env or UserDefaults
/// `MAEVE_GALLERY=1` (see RootView), e.g. `defaults write com.manushresth.maeve.mac MAEVE_GALLERY 1`.
/// Two pages (switch with the pill tabs; `MAEVE_GALLERY_PAGE=2` opens the second) so each fits one window capture.
struct DesignGallery: View {
    @State private var page = Credentials.setting("MAEVE_GALLERY_PAGE") == "2" ? 2 : 1

    var body: some View {
        VStack(spacing: 0) {
            PillTabs(selection: $page, tabs: [PillTab(value: 1, title: "Chat & cards", systemImage: "bubble.left"),
                                              PillTab(value: 2, title: "Controls", systemImage: "slider.horizontal.3")])
                .padding(.vertical, MaeveSpace.m)
            ScrollView {
                HStack(alignment: .top, spacing: 0) {
                    GalleryColumn(title: "Light", page: page).environment(\.colorScheme, .light)
                    GalleryColumn(title: "Dark", page: page).environment(\.colorScheme, .dark)
                }
            }
        }
        .background { MaeveBackdrop() }
        #if os(macOS)
        .frame(minWidth: 1280, minHeight: 980)
        #endif
    }
}

private enum GalleryTab: Hashable { case chat, search, library, ideas, goals, activity, settings }
private enum PanelTab: Hashable { case activity, approvals, upcoming, identity }

private struct GalleryColumn: View {
    let title: String
    let page: Int
    @State private var rail = GalleryTab.chat
    @State private var panel = PanelTab.activity
    @State private var bottom = GalleryTab.chat
    @State private var draft = ""
    @State private var running = false
    @State private var recording = true
    @FocusState private var focused: Bool

    var body: some View {
        HStack(alignment: .top, spacing: 0) {
            IconRail(selection: $rail, items: [
                RailItem(value: .chat, title: "Chat", systemImage: "bubble.left"),
                RailItem(value: .search, title: "Search", systemImage: "magnifyingglass", action: {}),
                RailItem(value: .library, title: "Library", systemImage: "books.vertical"),
                RailItem(value: .ideas, title: "Ideas", systemImage: "lightbulb"),
                RailItem(value: .goals, title: "Goals", systemImage: "checkmark.square", badge: 2),
                RailItem(value: .activity, title: "Activity", systemImage: "square.grid.2x2"),
            ], footer: [RailItem(value: .settings, title: "Settings", systemImage: "gearshape")])
            .frame(height: 620)

            VStack(alignment: .leading, spacing: MaeveSpace.xl) {
                Text(title).font(MaeveFont.title).foregroundStyle(MaeveColor.textPrimary)
                if page == 1 {
                    swatches
                    chat
                    approval
                    composer
                } else {
                    tabs
                    buttons
                    statusPanel
                    waveform
                }
            }
            .padding(MaeveSpace.xl)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .background { MaeveBackdrop() }
    }

    private func section(_ name: String) -> some View {
        Text(name.uppercased()).font(.system(size: 11, weight: .semibold)).tracking(0.6).foregroundStyle(MaeveColor.textTertiary)
    }

    private var swatches: some View {
        VStack(alignment: .leading, spacing: MaeveSpace.s) {
            section("Tokens")
            let colors: [(String, Color)] = [("surface", MaeveColor.surface), ("rail", MaeveColor.surfaceRail), ("raised", MaeveColor.surfaceRaised),
                                             ("muted", MaeveColor.fillMuted), ("owner", MaeveColor.ownerBubble), ("accent", MaeveColor.accent),
                                             ("success", MaeveColor.success), ("warning", MaeveColor.warning), ("danger", MaeveColor.danger)]
            HStack(spacing: MaeveSpace.s) {
                ForEach(colors, id: \.0) { name, color in
                    VStack(spacing: 4) {
                        Circle().fill(color).frame(width: 28, height: 28).overlay(Circle().strokeBorder(MaeveColor.hairline))
                        Text(name).font(.system(size: 10)).foregroundStyle(MaeveColor.textSecondary)
                    }
                }
            }
            HStack(alignment: .firstTextBaseline, spacing: MaeveSpace.m) {
                Text("Primary").foregroundStyle(MaeveColor.textPrimary)
                Text("Secondary").foregroundStyle(MaeveColor.textSecondary)
                Text("Tertiary").foregroundStyle(MaeveColor.textTertiary)
                Text("Card title").font(MaeveFont.cardTitle).foregroundStyle(MaeveColor.textPrimary)
                Text("9:41 AM").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
            }
            .font(MaeveFont.body)
        }
    }

    private var chat: some View {
        VStack(spacing: MaeveSpace.m) {
            VStack(spacing: 4) {
                AvatarBadge()
                Text("Maeve").font(MaeveFont.label).foregroundStyle(MaeveColor.textPrimary)
                    .padding(.horizontal, 10).padding(.vertical, 3)
                    .background(MaeveColor.surfaceRaised, in: .capsule).softShadow(small: true)
                ReasoningText()
            }
            Text("9:41 AM").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
            HStack {
                Spacer(minLength: 80)
                Text("My downloads folder is a mess. Organise it and trash anything older than 6 months.").ownerBubble()
            }
            HStack {
                Text("I'll read your Downloads folder first.").maeveBubble()
                    .hoverActions(onReply: {}, onCopy: {}) { Button("👍 Helpful") {} } more: { Button("Delete", role: .destructive) {} }
                Spacer(minLength: 80)
            }
            HStack {
                StreamingDemo().maeveBubble()
                Spacer(minLength: 80)
            }
            HStack(spacing: MaeveSpace.s) {
                Text("Hover actions").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textTertiary)
                HoverActions(onReply: {}, onCopy: {}) { Button("👍 Helpful") {} } more: { Button("Delete", role: .destructive) {} }
                Spacer()
            }
        }
    }

    private var approval: some View {
        VStack(alignment: .leading, spacing: MaeveSpace.m) {
            Label("Allow Maeve to move files to Trash?", systemImage: "desktopcomputer")
                .font(MaeveFont.cardTitle).foregroundStyle(MaeveColor.textPrimary)
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Task summary").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
                    Text("Delete files in your Downloads folder that are over 6 months old").font(MaeveFont.secondary).foregroundStyle(MaeveColor.textPrimary)
                }
                Spacer()
                Image(systemName: "chevron.down").foregroundStyle(MaeveColor.textSecondary)
            }
            .innerBox()
            HStack(spacing: MaeveSpace.s) {
                Button("Allow") {}.buttonStyle(.capsule(.primary))
                Button("Always allow") {}.buttonStyle(.capsule())
                Button("Deny") {}.buttonStyle(.capsule())
            }
        }
        .softCard()
    }

    private var composer: some View {
        VStack(spacing: MaeveSpace.m) {
            NewMessagesPill(count: 9) {}
            ComposerCapsule(action: running ? .stop : draft.isEmpty ? .mic : .send, isFocused: focused, onAction: { action in
                switch action {
                case .send: running = true; draft = ""
                case .stop: running = false
                case .mic: recording.toggle()
                }
            }) {
                TextField("Message", text: $draft, axis: .vertical).lineLimit(1...6).focused($focused)
            } leading: {
                Button("Add", systemImage: "plus") {}.buttonStyle(.icon)
            }
            ComposerCapsule(action: .send, onAction: { _ in }) {
                Text("Plan a weekend in Lisbon with my sister, something relaxed, good food, and one day trip somewhere by train.")
                    .fixedSize(horizontal: false, vertical: true)
            } leading: {
                Button("Add", systemImage: "plus") {}.buttonStyle(.icon)
            }
            ComposerCapsule(action: .stop, isFocused: true, onAction: { _ in }) {
                Text("Message").foregroundStyle(MaeveColor.textTertiary)
            } leading: {
                Button("Add", systemImage: "plus") {}.buttonStyle(.icon)
            } trailing: {
                WaveformBars(active: true, barCount: 24).frame(width: 64, height: 20).padding(.bottom, 6)
            }
        }
    }

    private var tabs: some View {
        VStack(alignment: .leading, spacing: MaeveSpace.m) {
            section("Pill tabs")
            PillTabs(selection: $panel, tabs: [
                PillTab(value: .activity, title: "Activity", systemImage: "list.bullet"),
                PillTab(value: .approvals, title: "Approvals", systemImage: "checkmark.shield", badge: 1),
                PillTab(value: .upcoming, title: "Upcoming", systemImage: "clock"),
                PillTab(value: .identity, title: "Identity", systemImage: "touchid"),
            ])
            PillTabs(selection: $bottom, tabs: [
                PillTab(value: .chat, title: "Chat", systemImage: "bubble.left"),
                PillTab(value: .library, title: "Library", systemImage: "books.vertical"),
                PillTab(value: .ideas, title: "Ideas", systemImage: "lightbulb"),
                PillTab(value: .goals, title: "Goals", systemImage: "checkmark.square"),
                PillTab(value: .activity, title: "Activity", systemImage: "square.grid.2x2"),
            ])
            .softShadow()
        }
    }

    private var buttons: some View {
        VStack(alignment: .leading, spacing: MaeveSpace.m) {
            section("Buttons")
            HStack(spacing: MaeveSpace.s) {
                Button("Primary") {}.buttonStyle(.capsule(.primary))
                Button("Secondary") {}.buttonStyle(.capsule(.secondary))
                Button("Destructive") {}.buttonStyle(.capsule(.destructive))
                Button("Disabled") {}.buttonStyle(.capsule(.primary)).disabled(true)
                Button { } label: { Label("Call", systemImage: "phone") }.buttonStyle(.capsule())
                Button("Chats", systemImage: "line.3.horizontal") {}.buttonStyle(.icon(size: 36, filled: true))
                Button("Search", systemImage: "magnifyingglass") {}.buttonStyle(.icon(size: 36, filled: true))
            }
            HStack(spacing: MaeveSpace.s) {
                Button("Deny") {}.buttonStyle(.capsule(.secondary, fullWidth: true))
                Button("Allow") {}.buttonStyle(.capsule(.primary, fullWidth: true))
            }
            SlideToConfirm(title: "Slide to end call", systemImage: "phone.down.fill", tint: MaeveColor.danger) {}.frame(maxWidth: 280)
        }
    }

    private var statusPanel: some View {
        HStack(alignment: .top, spacing: MaeveSpace.xl) {
            VStack(spacing: MaeveSpace.s) {
                AvatarBadge(size: MaeveLayout.panelAvatar, onEdit: {})
                Text("Maeve").font(MaeveFont.title).foregroundStyle(MaeveColor.textPrimary)
                HStack(spacing: 6) {
                    Circle().fill(MaeveColor.success).frame(width: 8, height: 8)
                    Text("Connected").font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary)
                }
            }
            VStack(alignment: .leading, spacing: MaeveSpace.m) {
                Text("Today").font(MaeveFont.cardTitle).foregroundStyle(MaeveColor.textPrimary)
                activityRow("Create robotic voice", "Created and saved robotic voice 'Circuit'", "0:55")
                activityRow("Set assistant name", "Set name to 'Maeve' and finished onboarding", "0:52")
                HStack(spacing: MaeveSpace.m) {
                    AvatarBadge(size: 44, status: MaeveColor.success)
                    AvatarBadge(size: 44, status: MaeveColor.warning)
                    AvatarBadge(size: 28)
                }
                Text("Couldn't load the mailbox.").font(MaeveFont.secondary).foregroundStyle(MaeveColor.danger)
                Button("Retry") {}.buttonStyle(.capsule())
            }
        }
    }

    private func activityRow(_ title: String, _ subtitle: String, _ time: String) -> some View {
        HStack(alignment: .top, spacing: MaeveSpace.m) {
            Image(systemName: "checkmark.circle")
                .font(.system(size: 16)).foregroundStyle(MaeveColor.textPrimary)
                .frame(width: 32, height: 32).background(MaeveColor.fillMuted, in: .rect(cornerRadius: 8))
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(MaeveFont.cardTitle).foregroundStyle(MaeveColor.textPrimary)
                Text(subtitle).font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary)
                Text(time).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textTertiary)
            }
        }
    }

    private var waveform: some View {
        VStack(alignment: .leading, spacing: MaeveSpace.s) {
            section("Waveform (tap to toggle)")
            WaveformBars(active: recording, color: MaeveColor.accent)
                .frame(height: 36)
                .contentShape(.rect)
                .onTapGesture { recording.toggle() }
            WaveformBars(active: false).frame(height: 36)
        }
    }
}

/// Replays a reply word by word so the fade is visible; restarts every few seconds.
private struct StreamingDemo: View {
    @State private var text = ""
    private static let reply = "Here are a few things we can get started on today: **manage your inbox**, plan a trip, or watch for a price drop and buy something you want."

    var body: some View {
        StreamingText(text, live: true)
            .frame(maxWidth: 380, alignment: .leading)
            .task {
                let words = Self.reply.split(separator: " ", omittingEmptySubsequences: false)
                while !Task.isCancelled {
                    text = ""
                    var index = 0
                    while index < words.count, !Task.isCancelled {
                        let chunk = min(words.count - index, Int.random(in: 1...3))
                        text += (index == 0 ? "" : " ") + words[index..<index + chunk].joined(separator: " ")
                        index += chunk
                        try? await Task.sleep(for: .milliseconds(140))
                    }
                    try? await Task.sleep(for: .seconds(3))
                }
            }
    }
}
