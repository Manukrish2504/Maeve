import SwiftUI

struct ChatView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        VStack(spacing: 0) {
            header
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 12) {
                    ForEach(model.messages) { message in
                        MessageBubble(message: message)
                    }
                }
                .padding()
            }
            .defaultScrollAnchor(.bottom)
            ComposerView()
                .padding()
        }
        .navigationTitle("Chat")
    }

    private var header: some View {
        HStack(spacing: 12) {
            MascotAvatar(state: model.mascot)
                .frame(width: 56, height: 56)
            VStack(alignment: .leading) {
                Text("Maeve").font(.headline)
                if !model.statusLine.isEmpty {
                    Text(model.statusLine).font(.caption).foregroundStyle(.secondary)   // tool-activity line
                }
            }
            Spacer()
        }
        .padding(.horizontal)
        .padding(.vertical, 8)
    }
}

struct MessageBubble: View {
    @Environment(AppModel.self) private var model
    let message: ChatMessage

    var body: some View {
        HStack {
            if message.role == .owner { Spacer(minLength: 40) }
            VStack(alignment: .leading, spacing: 6) {
                MarkdownText(markdown: message.text)
                if message.role == .maeve {
                    HStack {
                        Button(model.readAloud.isSpeaking ? "Stop" : "Read aloud",
                               systemImage: model.readAloud.isSpeaking ? "stop.fill" : "speaker.wave.2") {
                            if model.readAloud.isSpeaking { model.readAloud.stop() } else { model.readAloud.speak(message.text) }
                        }
                        ShareLink(item: message.text) { Label("Share", systemImage: "square.and.arrow.up") }
                    }
                    .buttonStyle(.borderless)
                    .labelStyle(.iconOnly)
                    .font(.caption)
                }
            }
            .padding(10)
            .background(message.role == .owner ? AnyShapeStyle(.tint.opacity(0.15)) : AnyShapeStyle(.quaternary),
                        in: RoundedRectangle(cornerRadius: 14))
            if message.role == .maeve { Spacer(minLength: 40) }
        }
    }
}
