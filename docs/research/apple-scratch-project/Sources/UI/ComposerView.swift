import PhotosUI
import SwiftUI

struct ComposerView: View {
    @Environment(AppModel.self) private var model
    @State private var text = ""
    @State private var photoItem: PhotosPickerItem?
    @State private var attachment: Data?

    var body: some View {
        let hasAttachment = attachment != nil   // read state outside the picker's label closure (it is @Sendable)
        HStack(alignment: .bottom, spacing: 8) {
            // Out-of-process picker: no photo-library permission key needed on either platform.
            PhotosPicker(selection: $photoItem, matching: .images) {
                Image(systemName: hasAttachment ? "photo.fill" : "photo")
            }
            .buttonStyle(.borderless)
            .onChange(of: photoItem) { _, item in
                Task { attachment = try? await item?.loadTransferable(type: Data.self) }
            }

            TextField("Message Maeve", text: $text, axis: .vertical)
                .textFieldStyle(.roundedBorder)
                .lineLimit(1...6)
                .onSubmit(send)

            // Push-to-talk: hold to dictate, release to stop. The live transcript lands in the text field.
            Image(systemName: model.speech.isListening ? "mic.fill" : "mic")
                .font(.title2)
                .foregroundStyle(model.speech.isListening ? Color.red : Color.accentColor)
                .onLongPressGesture(minimumDuration: 0.05, pressing: { pressing in
                    if pressing { startDictation() } else { model.speech.stop() }
                }, perform: {})
                .onChange(of: model.speech.transcript) { _, transcript in
                    if !transcript.isEmpty { text = transcript }
                }

            Button("Send", systemImage: "arrow.up.circle.fill", action: send)
                .labelStyle(.iconOnly)
                .buttonStyle(.borderless)
                .font(.title2)
                .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
    }

    private func startDictation() {
        Task {
            guard await model.speech.requestAccess() else { return }
            try? model.speech.start()
        }
    }

    private func send() {
        let message = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !message.isEmpty else { return }
        model.send(message)
        text = ""
        attachment = nil
        photoItem = nil
    }
}
