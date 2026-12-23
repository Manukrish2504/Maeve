import SwiftUI

/// v1 Markdown for assistant bubbles. Fenced code blocks get a monospaced box; everything else goes through
/// `AttributedString(markdown:)` in inline mode (bold/italic/code/links/strikethrough, newlines preserved).
/// Not rendered: tables, images, nested list indentation, heading sizes (headings are turned into bold lines).
struct MarkdownText: View {
    let markdown: String

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
                switch block {
                case .code(let code):
                    ScrollView(.horizontal) {
                        Text(code)
                            .font(.system(.callout, design: .monospaced))
                            .padding(8)
                    }
                    .background(.quaternary, in: RoundedRectangle(cornerRadius: 8))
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

    /// Headings → bold lines, then inline Markdown. Falls back to the raw text if parsing fails.
    static func inline(_ markdown: String) -> AttributedString {
        let fixed = markdown.replacing(/^#{1,6}\s+(.+)$/.anchorsMatchLineEndings()) { "**\($0.output.1)**" }
        return (try? AttributedString(markdown: fixed, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
            ?? AttributedString(markdown)
    }
}
