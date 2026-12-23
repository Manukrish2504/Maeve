import SwiftUI

nonisolated struct ChatListItem: Hashable, Sendable {
    var marker: String
    var text: String
}

nonisolated struct ChatTaskItem: Hashable, Sendable {
    var line: Int
    var done: Bool
    var text: String
}

nonisolated enum ChatMarkdownBlock: Hashable, Sendable {
    case code(String)
    case paragraph(String)
    case quote(String)
    case list([ChatListItem])
    case tasks([ChatTaskItem])
}

/// Chat Markdown (SPEC §4.2 A; APPLE §7.13 v1 renderer): bold, italics, inline code, links, fenced code, bullet and
/// ordered lists, task lists (visual-only toggles persisted locally per message), block quotes, headings as bold lines.
/// Images: the server moves artifact images into `attachments`; a leftover remote `![]()` becomes a link and a missing
/// local one the "image not found" placeholder. `highlight` marks in-thread search matches (SPEC §4.21).
/// `live` (the streaming bubble) fades newly arrived words in through `StreamingText`; history renders plainly.
struct ChatMarkdown: View {
    let markdown: String
    var messageId: String? = nil
    var highlight = ""
    var live = false

    /// More items than this draw as one text: a 1,500-line list as 1,500 rows kept the Mac at 100% CPU re-measuring them.
    static let longList = 40

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(Array(ChatMarkdownCache.blocks(markdown).enumerated()), id: \.offset) { _, block in
                switch block {
                case .code(let code):
                    ScrollView(.horizontal) {
                        Text(code).font(.system(.callout, design: .monospaced)).padding(MaeveSpace.s)
                    }
                    .background(MaeveColor.hairline, in: .rect(cornerRadius: MaeveRadius.inner, style: .continuous))
                case .paragraph(let text):
                    StreamingText(attributed: ChatMarkdownCache.inline(text, highlight: highlight), live: live)
                case .quote(let text):
                    HStack(alignment: .top, spacing: MaeveSpace.s) {
                        RoundedRectangle(cornerRadius: 1.5).fill(MaeveColor.textTertiary).frame(width: 3)
                        Text(ChatMarkdownCache.inline(text, highlight: highlight)).opacity(0.75)
                    }
                case .list(let items):
                    if items.count > Self.longList {
                        StreamingText(attributed: ChatMarkdownCache.list(items, highlight: highlight), live: live)
                    } else {
                        VStack(alignment: .leading, spacing: 3) {
                            ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                                HStack(alignment: .firstTextBaseline, spacing: 6) {
                                    Text(item.marker).opacity(0.6).frame(minWidth: 14, alignment: .trailing)
                                    StreamingText(attributed: ChatMarkdownCache.inline(item.text, highlight: highlight), live: live)
                                }
                            }
                        }
                    }
                case .tasks(let items):
                    VStack(alignment: .leading, spacing: 4) {
                        ForEach(items, id: \.line) { item in
                            ChatTaskRow(messageId: messageId, item: item, highlight: highlight)
                        }
                    }
                }
            }
        }
        .textSelection(.enabled)
    }

    /// Line-oriented block splitter. An unterminated fence (mid-stream) still renders as code.
    nonisolated static func blocks(_ markdown: String) -> [ChatMarkdownBlock] {
        var out: [ChatMarkdownBlock] = []
        var paragraph: [String] = []
        var code: [String] = []
        var list: [ChatListItem] = []
        var tasks: [ChatTaskItem] = []
        var inCode = false
        func flushParagraph() {
            let joined = paragraph.joined(separator: "\n")
            if !joined.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { out.append(.paragraph(joined)) }
            paragraph = []
        }
        func flushList() { if !list.isEmpty { out.append(.list(list)); list = [] } }
        func flushTasks() { if !tasks.isEmpty { out.append(.tasks(tasks)); tasks = [] } }
        func flushAll() { flushParagraph(); flushList(); flushTasks() }

        for (index, raw) in markdown.split(separator: "\n", omittingEmptySubsequences: false).enumerated() {
            let line = String(raw)
            if line.hasPrefix("```") {
                if inCode { out.append(.code(code.joined(separator: "\n"))); code = [] } else { flushAll() }
                inCode.toggle()
                continue
            }
            if inCode { code.append(line); continue }
            if let task = line.wholeMatch(of: /^\s*[-*+] \[([ xX])\] (.*)$/) {
                flushParagraph(); flushList()
                tasks.append(ChatTaskItem(line: index, done: task.output.1 != " ", text: String(task.output.2)))
                continue
            }
            if let bullet = line.wholeMatch(of: /^\s*[-*+] (.*)$/) {
                flushParagraph(); flushTasks()
                list.append(ChatListItem(marker: "•", text: String(bullet.output.1)))
                continue
            }
            if let ordered = line.wholeMatch(of: /^\s*(\d+)[.)] (.*)$/) {
                flushParagraph(); flushTasks()
                list.append(ChatListItem(marker: "\(ordered.output.1).", text: String(ordered.output.2)))
                continue
            }
            if let quote = line.wholeMatch(of: /^>\s?(.*)$/) {
                flushAll()
                out.append(.quote(String(quote.output.1)))
                continue
            }
            if line.trimmingCharacters(in: .whitespaces).isEmpty { flushAll(); continue }
            flushList(); flushTasks()
            paragraph.append(line)
        }
        if inCode, !code.isEmpty { out.append(.code(code.joined(separator: "\n"))) }
        flushAll()
        return out
    }

    /// Headings → bold lines, images → links or the placeholder, then inline Markdown; search hits get a highlight.
    nonisolated static func inline(_ text: String, highlight: String = "") -> AttributedString {
        var fixed = text.replacing(/^#{1,6}\s+(.+)$/.anchorsMatchLineEndings()) { "**\($0.output.1)**" }
        fixed = fixed.replacing(/!\[([^\]]*)\]\(([^)]+)\)/) { match in
            let url = String(match.output.2)
            guard url.hasPrefix("http") else { return "_(image not found)_" }
            let alt = match.output.1.isEmpty ? url : String(match.output.1)
            return "[\(alt)](\(url))"
        }
        var attributed = (try? AttributedString(markdown: fixed, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
            ?? AttributedString(fixed)
        if !highlight.isEmpty {
            var start = attributed.startIndex
            while start < attributed.endIndex, let range = attributed[start...].range(of: highlight, options: .caseInsensitive) {
                attributed[range].backgroundColor = MaeveColor.warning.opacity(0.35)
                start = range.upperBound
            }
        }
        return attributed
    }
}

/// `body` runs again on every layout pass of the chat list, not only when the text changes: parse each text once.
/// While a reply streams only the newest paragraph or list item misses.
@MainActor enum ChatMarkdownCache {
    final class Blocks { let value: [ChatMarkdownBlock]; init(_ value: [ChatMarkdownBlock]) { self.value = value } }
    final class Inline { let value: AttributedString; init(_ value: AttributedString) { self.value = value } }
    private static let blockCache: NSCache<NSString, Blocks> = { let c = NSCache<NSString, Blocks>(); c.countLimit = 64; return c }()
    private static let inlineCache: NSCache<NSString, Inline> = { let c = NSCache<NSString, Inline>(); c.countLimit = 4_000; return c }()

    static func blocks(_ markdown: String) -> [ChatMarkdownBlock] {
        let key = markdown as NSString
        if let hit = blockCache.object(forKey: key) { return hit.value }
        let value = ChatMarkdown.blocks(markdown)
        blockCache.setObject(Blocks(value), forKey: key)
        return value
    }

    static func inline(_ text: String, highlight: String) -> AttributedString {
        let key = "\(highlight)\u{0}\(text)" as NSString
        if let hit = inlineCache.object(forKey: key) { return hit.value }
        let value = ChatMarkdown.inline(text, highlight: highlight)
        inlineCache.setObject(Inline(value), forKey: key)
        return value
    }

    /// A long list as one text, "marker item" per line, each item's inline Markdown kept.
    static func list(_ items: [ChatListItem], highlight: String) -> AttributedString {
        var out = AttributedString()
        for (index, item) in items.enumerated() {
            if index > 0 { out.append(AttributedString("\n")) }
            out.append(AttributedString("\(item.marker) "))
            out.append(inline(item.text, highlight: highlight))
        }
        return out
    }
}

/// One task-list line. Toggling is visual-only and persisted per message id (SPEC §4.2 decision: never sends anything).
struct ChatTaskRow: View {
    let messageId: String?
    let item: ChatTaskItem
    let highlight: String
    @State private var toggled = false

    private var checked: Bool { item.done != toggled }

    var body: some View {
        Button {
            toggled.toggle()
            if let messageId { ChatTaskToggles.set(messageId, line: item.line, toggled: toggled) }
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Image(systemName: checked ? "checkmark.square.fill" : "square").foregroundStyle(checked ? MaeveColor.accent : MaeveColor.textSecondary)
                Text(ChatMarkdown.inline(item.text, highlight: highlight)).strikethrough(checked, color: MaeveColor.textSecondary)
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .onAppear { if let messageId { toggled = ChatTaskToggles.isToggled(messageId, line: item.line) } }
        .accessibilityLabel(Text(item.text))
        .accessibilityValue(checked ? "Done" : "Not done")
        .accessibilityAddTraits(.isToggle)
    }
}

nonisolated enum ChatTaskToggles {
    private static func key(_ messageId: String) -> String { "chat.tasks.\(messageId)" }

    static func isToggled(_ messageId: String, line: Int) -> Bool {
        (UserDefaults.standard.array(forKey: key(messageId)) as? [Int])?.contains(line) ?? false
    }

    static func set(_ messageId: String, line: Int, toggled: Bool) {
        var lines = Set((UserDefaults.standard.array(forKey: key(messageId)) as? [Int]) ?? [])
        if toggled { lines.insert(line) } else { lines.remove(line) }
        UserDefaults.standard.set(lines.sorted(), forKey: key(messageId))
    }
}
