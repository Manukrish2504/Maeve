import SwiftUI

extension View {
    /// Presents `model.presentedArtifact` (SPEC §4.9; UI §1.3 route panel): Mac = split panel to the right of this content with
    /// Maximize / Restore split / Close; iOS = push onto the enclosing NavigationStack. `tab` keeps the hidden tabs' stacks
    /// from pushing too. The chat artifact card and Library both set `model.presentedArtifact`.
    func artifactSplitPanel(for tab: AppTab) -> some View { modifier(ArtifactSplitPanelModifier(tab: tab)) }
}

struct ArtifactSplitPanelModifier: ViewModifier {
    let tab: AppTab
    @Environment(AppModel.self) private var model
    @State private var maximized = false

    func body(content: Content) -> some View {
        #if os(macOS)
        HStack(spacing: 0) {
            if !(maximized && model.presentedArtifact != nil) { content.frame(minWidth: 380) }   // chat stays readable beside the panel
            if let artifact = model.presentedArtifact {
                Divider()
                ArtifactViewer(artifact: artifact, maximized: $maximized, close: { model.presentedArtifact = nil })
                    .id(artifact.id)   // fresh viewer state per artifact
                    .frame(minWidth: 360, maxWidth: maximized ? .infinity : 720)
            }
        }
        .animation(.default, value: maximized)
        #else
        content.navigationDestination(item: Binding(
            get: { model.selectedTab == tab ? model.presentedArtifact : nil },
            set: { model.presentedArtifact = $0 }
        )) { artifact in
            ArtifactViewer(artifact: artifact)
        }
        #endif
    }
}
