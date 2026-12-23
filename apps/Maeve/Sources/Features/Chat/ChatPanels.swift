import SwiftUI

/// Empty thread: mascot plus conversation starters — a "For you" group from
/// open ideas with `urgency: now|soon` and one starter per skill (SPEC §4.3). Tap → `user_message` with `intent.type: starter`.
struct ChatEmptyState: View {
    @Environment(AppModel.self) private var model
    let threadId: String
    @State private var failure: String?

    private var forYou: [Idea] {
        Array(model.ideas.filter { $0.status == .new && ($0.urgency == .now || $0.urgency == .soon) }.prefix(3))
    }
    private var skills: [Skill] { model.skills.filter { !($0.starter ?? "").isEmpty } }

    var body: some View {
        VStack(spacing: MaeveSpace.l) {
            MascotView(state: model.mascot, celebrate: model.celebrateCount)
                .frame(width: 132, height: 132)
                .background(MaeveColor.avatarBackdrop.opacity(0.6), in: .circle)
                .clipShape(.circle)
                .padding(.top, MaeveSpace.xl)
            VStack(spacing: MaeveSpace.s) {
                Text(threadId == "main" ? "Hi, I'm \(model.agentName)." : "A fresh side chat")
                    .font(MaeveFont.title).foregroundStyle(MaeveColor.textPrimary)
                Text(threadId == "main"
                     ? "Tell me what you want done. I do the work and check with you before anything hard to undo."
                     : "Same \(model.agentName), separate context for this topic.")
                    .font(MaeveFont.body).foregroundStyle(MaeveColor.textSecondary).multilineTextAlignment(.center)
                    .frame(maxWidth: 420)
            }
            if !forYou.isEmpty {
                group("For you") {
                    ForEach(forYou) { idea in starter(idea.title, text: idea.prompt, icon: "sparkles") }
                }
            }
            if !skills.isEmpty {
                group("Try asking") {
                    ForEach(skills) { skill in
                        starter(skill.starter ?? "", text: skill.starter ?? "", caption: skill.name.replacingOccurrences(of: "-", with: " "))
                    }
                }
            }
            if let failure { Text(failure).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.danger) }
        }
        .frame(maxWidth: 600)
        .padding(.horizontal, MaeveSpace.l)
        .frame(maxWidth: .infinity)
    }

    private func group<Content: View>(_ title: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: MaeveSpace.s) {
            Text(title).font(MaeveFont.timestamp.weight(.semibold)).foregroundStyle(MaeveColor.textTertiary)
                .padding(.leading, MaeveSpace.xs)
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 180), spacing: MaeveSpace.s, alignment: .top)], alignment: .leading, spacing: MaeveSpace.s) {
                content()
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.top, MaeveSpace.s)
    }

    /// A starter chip: a raised rounded tile with an optional skill caption.
    private func starter(_ label: String, text: String, caption: String? = nil, icon: String? = nil) -> some View {
        Button {
            Task { do { try await model.sendMessage(text, threadId: threadId, intent: Intent(type: .starter)) } catch { failure = error.localizedDescription } }
        } label: {
            VStack(alignment: .leading, spacing: 3) {
                if let caption {
                    Text(caption.capitalized).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textTertiary).lineLimit(1)
                }
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    if let icon { Image(systemName: icon).foregroundStyle(MaeveColor.accent).font(MaeveFont.timestamp) }
                    Text(label).font(MaeveFont.secondary).foregroundStyle(MaeveColor.textPrimary).multilineTextAlignment(.leading).lineLimit(3)
                }
            }
            .padding(.horizontal, 14).padding(.vertical, MaeveSpace.m)
            .frame(maxWidth: .infinity, minHeight: 56, alignment: .leading)
            .background(MaeveColor.surfaceRaised, in: .rect(cornerRadius: MaeveRadius.tile, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: MaeveRadius.tile, style: .continuous).strokeBorder(MaeveColor.hairline))
            .softShadow(small: true)
            .contentShape(.rect(cornerRadius: MaeveRadius.tile))
        }
        .buttonStyle(.pressable)
        .accessibilityHint("Sends this message")
    }
}
