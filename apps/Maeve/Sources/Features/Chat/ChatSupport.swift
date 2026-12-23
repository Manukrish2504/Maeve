import SwiftUI
#if canImport(UIKit)
import UIKit
#else
import AppKit
#endif

/// Per-screen chat state shared by the rows, cards and composer: the reply quote, the lightbox, the product details
/// panel, in-thread search, the jump target and read-aloud. `ChatView` owns one and hands it down through `.environment`.
@MainActor
@Observable
final class ChatSession {
    var replyTo: Message?
    var lightbox: ChatLightboxItem?
    var product: ChatProductSelection?
    /// In-thread search text (SPEC §4.21, ⌘F); empty = not searching.
    var search = ""
    /// Message id to scroll to (reply jump, deep link); the list consumes and clears it.
    var scrollTarget: String?
    /// Which choice of the pending approval card the keyboard is on (Tab moves it, Return confirms).
    var approvalChoice = 0
    /// Set by the composer's keys; the approval's card carries it out and clears it.
    var keyDecision: ApprovalKeyDecision?
    /// Files dropped anywhere on the chat; the composer attaches them and clears this.
    var dropped: [URL] = []
    let readAloud = ChatReadAloud()
}

/// Which product the details panel (Mac) / sheet (iOS) shows (SPEC §4.8).
struct ChatProductSelection: Identifiable, Hashable {
    let card: ProductsCard
    let product: Product
    var id: String { card.id + "/" + product.id }
}

/// Images opened in the lightbox (SPEC §4.2): protected `/attachments/**` paths or absolute URLs.
struct ChatLightboxItem: Identifiable {
    let id = UUID()
    let sources: [String]
    let names: [String?]
    let index: Int
}

nonisolated enum ChatFormat {
    static func time(_ date: Date) -> String { date.formatted(date: .omitted, time: .shortened) }
    static func weekdayTime(_ date: Date) -> String { date.formatted(.dateTime.weekday(.abbreviated).hour().minute()) }
    /// Today → "14:02"; otherwise "Tue 09:00" (receipts and bubble timestamps, SPEC §4.6).
    static func stamp(_ date: Date) -> String { Calendar.current.isDateInToday(date) ? time(date) : weekdayTime(date) }
    static func day(_ date: Date) -> String {
        if Calendar.current.isDateInToday(date) { return "Today" }
        if Calendar.current.isDateInYesterday(date) { return "Yesterday" }
        return date.formatted(.dateTime.weekday(.wide).month(.abbreviated).day())
    }
    /// Centred chat timestamp: today → "9:41 AM"; otherwise "Yesterday at 9:41 AM" / "Tue, 20 Oct at 9:41 AM".
    static func centred(_ date: Date) -> String {
        if Calendar.current.isDateInToday(date) { return time(date) }
        if Calendar.current.isDateInYesterday(date) { return "Yesterday at \(time(date))" }
        return "\(date.formatted(.dateTime.weekday(.abbreviated).day().month(.abbreviated))) at \(time(date))"
    }
    static func relative(_ date: Date) -> String { date.formatted(.relative(presentation: .named)) }
    static func bytes(_ count: Int) -> String { ByteCountFormatter.string(fromByteCount: Int64(count), countStyle: .file) }
    /// Decimal string + ISO code → "$97.41" (PROTOCOL §1 Money); non-numeric text passes through.
    static func money(_ amount: String?, _ currency: String?) -> String? {
        guard let amount, !amount.isEmpty else { return nil }
        guard let value = Decimal(string: amount) else { return amount }
        return value.formatted(.currency(code: currency ?? "USD"))
    }
}

/// Button texts the app generates for card intents (PROTOCOL §6.1) and the labels on the buttons themselves.
nonisolated enum ChatIntentText {
    static func text(_ type: IntentType, product: Product?, merchant: String?, variant: IntentVariant?) -> String {
        let name = product?.name ?? "this"
        let merchant = product?.merchant ?? merchant
        switch type {
        case .addToCart: return variant.map { "Add \(name) (\($0.option)) to cart" } ?? "Add \(name) to cart"
        case .buy: return merchant.map { "Buy \(name) from \($0)" } ?? "Buy \(name)"
        case .book: return "Book \(name)"
        case .visit: return merchant.map { "Open \(name) on \($0)" } ?? "Open \(name)"
        case .directions: return "Directions to \(name)"
        case .viewMore: return product != nil ? "Show me options similar to \(name)" : "Show me more options"
        case .viewCart: return "Show me my cart at \(merchant ?? "the store")"
        case .checkout: return "Check out my cart at \(merchant ?? "the store")"
        default: return ""
        }
    }

    static func label(_ type: IntentType) -> String {
        switch type {
        case .addToCart: "Add to cart"
        case .buy: "Buy"
        case .book: "Book"
        case .visit: "Visit"
        case .directions: "Directions"
        case .viewMore: "View more"
        case .viewCart: "View cart"
        case .checkout: "Checkout"
        default: type.rawValue
        }
    }
}

@MainActor
enum ChatClipboard {
    static func copy(_ text: String) {
        #if os(macOS)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
        #else
        UIPasteboard.general.string = text
        #endif
        Toasts.shared.show("Copied", .success)
    }
}

/// Kind badge / state chip.
struct ChatChip: View {
    let text: String
    var tint: Color = MaeveColor.textSecondary

    var body: some View {
        Text(text)
            .font(.system(size: 11, weight: .semibold))
            .padding(.horizontal, MaeveSpace.s).padding(.vertical, 3)
            .background(tint.opacity(0.12), in: .capsule)
            .foregroundStyle(tint)
    }
}

/// "Label   value" detail row; renders nothing for an empty value.
struct ChatKeyValue: View {
    let label: String
    let value: String?
    var monospaced = false

    var body: some View {
        if let value, !value.isEmpty {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(label).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary).frame(width: 84, alignment: .trailing)
                Text(value).font(monospaced ? .system(.callout, design: .monospaced) : MaeveFont.secondary)
                    .foregroundStyle(MaeveColor.textPrimary).textSelection(.enabled)
                Spacer(minLength: 0)
            }
            .accessibilityElement(children: .combine)
        }
    }
}

/// Scrollable monospaced box for commands, diffs and digests.
struct ChatMonoBox: View {
    let text: String

    var body: some View {
        ScrollView([.horizontal, .vertical]) {
            Text(text).font(.system(.caption, design: .monospaced)).textSelection(.enabled).padding(8)
        }
        .frame(maxHeight: 180)
        .foregroundStyle(MaeveColor.textPrimary)
        .background(MaeveColor.fillMuted, in: .rect(cornerRadius: MaeveRadius.inner, style: .continuous))
    }
}

/// Read-only text sheet (status-card `ref.path` files, PROTOCOL §8.3).
struct ChatTextSheet: View {
    @Environment(\.dismiss) private var dismiss
    let title: String
    let text: String

    var body: some View {
        NavigationStack {
            ScrollView {
                Text(text).font(.system(.callout, design: .monospaced)).textSelection(.enabled).padding().frame(maxWidth: .infinity, alignment: .leading)
            }
            .navigationTitle(title)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        #if os(macOS)
        .frame(minWidth: 520, minHeight: 420)
        #endif
    }
}
