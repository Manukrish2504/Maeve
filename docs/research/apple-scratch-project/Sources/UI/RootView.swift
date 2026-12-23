import SwiftUI

enum AppSection: String, CaseIterable, Identifiable {
    case chat, goals, ideas, library, activity, settings
    var id: Self { self }
    var title: String { rawValue.capitalized }
    var icon: String {
        switch self {
        case .chat: "bubble.left.and.text.bubble.right"
        case .goals: "target"
        case .ideas: "lightbulb"
        case .library: "books.vertical"
        case .activity: "clock.arrow.circlepath"
        case .settings: "gearshape"
        }
    }
}

/// Mac: sidebar + detail. iPhone: tab bar. iPad: sidebar-adaptable tabs. The section views are shared.
struct RootView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.scenePhase) private var scenePhase
    @State private var selection: AppSection? = .chat

    var body: some View {
        content
            .onChange(of: scenePhase) { _, phase in
                model.isForeground = phase == .active
                if phase == .active { model.server.connect() }   // iOS drops sockets in the background; reconnect on return
            }
    }

    @ViewBuilder
    private var content: some View {
        #if os(macOS)
        NavigationSplitView {
            List(AppSection.allCases, selection: $selection) { section in
                Label(section.title, systemImage: section.icon)
            }
            .navigationSplitViewColumnWidth(min: 180, ideal: 200)
        } detail: {
            SectionView(section: selection ?? .chat)
        }
        #else
        TabView(selection: Binding(get: { selection ?? .chat }, set: { selection = $0 })) {
            ForEach(AppSection.allCases) { section in
                Tab(section.title, systemImage: section.icon, value: section) {
                    SectionView(section: section)
                }
            }
        }
        .tabViewStyle(.sidebarAdaptable)
        #endif
    }
}

struct SectionView: View {
    let section: AppSection

    var body: some View {
        NavigationStack {
            switch section {
            case .chat: ChatView()
            case .goals: PlaceholderView(title: "Goals")
            case .ideas: PlaceholderView(title: "Ideas")
            case .library: LibraryView()
            case .activity: PlaceholderView(title: "Activity")
            case .settings: SettingsView()
            }
        }
    }
}

struct PlaceholderView: View {
    let title: String
    var body: some View { ContentUnavailableView(title, systemImage: "hammer") }
}
