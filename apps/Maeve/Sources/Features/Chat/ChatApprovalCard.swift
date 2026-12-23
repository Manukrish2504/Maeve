import QuickLook
import SwiftUI

/// SPEC §4.6 approval and checkout cards.
/// Approval (ref 1): kind icon + "Allow Maeve to <action>?", a "Task summary" box that expands to "You asked", "Maeve says"
/// and the kind's details, then Allow · Always allow (offer labels) · Deny (right-click / long-press: deny with a note).
/// Checkout (ref 2): `CheckoutSummary` with full-width Deny / Allow. Both: editable draft, attachments, taint banner;
/// decided cards collapse to a receipt with the 60-second Undo pill.
struct ChatApprovalCard: View {
    @Environment(AppModel.self) private var model
    @Environment(ChatSession.self) private var session
    let approval: Approval
    let message: Message
    @State private var showDeny = false
    @State private var denyNote = ""
    @State private var showRequest = false
    @State private var draft = Draft()
    @State private var edited = false
    @State private var busy = false
    @State private var failure: String?
    @State private var preview: URL?

    var body: some View {
        VStack(alignment: .leading, spacing: MaeveSpace.m) {
            if approval.isCheckout {
                CheckoutSummary(approval: approval, agentName: model.agentName) { showRequest = true }
            } else {
                ApprovalHeader(approval: approval, agentName: model.agentName) { showRequest = true }
                ApprovalSummaryBox(summary: approval.taskSummary) {
                    ApprovalContext(approval: approval, agentName: model.agentName)
                    if approval.isTechnical { DetailsDisclosure { ChatApprovalDetails(approval: approval) } } else { ChatApprovalDetails(approval: approval) }
                }
            }
            if approval.tainted {
                ApprovalTaintBanner(text: "This follows content that tried to instruct \(model.agentName)")
            }
            if approval.draft != nil, approval.status == .pending {
                ChatDraftEditor(draft: $draft, editable: approval.draft?.editable ?? ["to", "cc", "bcc", "subject", "body"])
            }
            if !approval.attachments.isEmpty { attachments }
            if approval.status == .pending {
                ApprovalButtons(approval: approval, busy: busy, selected: keySelected, decide: { decide($0, scope: $1) }, denyWithNote: { showDeny = true })
            } else {
                ApprovalReceipt(approval: approval, text: Self.receipt(approval, agentName: model.agentName)) {
                    Task { do { try await model.undo(approval) } catch { failure = error.localizedDescription } }
                }
            }
            if let failure { Text(failure).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.danger) }
        }
        .onAppear { if let incoming = approval.draft { draft = incoming } }
        .onChange(of: draft) { _, current in edited = approval.draft.map { $0 != current } ?? false }
        .onChange(of: session.keyDecision) { _, decision in   // Tab / Return / Esc in the composer
            guard let decision, decision.approvalId == approval.id, approval.status == .pending, !busy else { return }
            session.keyDecision = nil
            decide(decision.kind, scope: decision.scope)
        }
        .maeveSheet(isPresented: $showDeny, outsideClickCloses: false) { denySheet }
        .maeveSheet(isPresented: $showRequest) { ChatApprovalRequestSheet(approval: approval) }
        .quickLookPreview($preview)
    }

    /// The keyboard's choice, shown on the oldest card waiting in this chat (the one the composer's keys answer).
    private var keySelected: Int? {
        #if os(macOS)
        model.pendingApprovals.first { ($0.cardThreadId ?? $0.threadId) == message.threadId }?.id == approval.id ? session.approvalChoice : nil
        #else
        nil
        #endif
    }

    // MARK: Pieces

    private var attachments: some View {
        ScrollView(.horizontal) {
            HStack(spacing: MaeveSpace.s) {
                ForEach(Array(approval.attachments.enumerated()), id: \.offset) { _, attachment in
                    if attachment.mediaType?.hasPrefix("image/") == true, let url = attachment.url {
                        Button { session.lightbox = ChatLightboxItem(sources: [url], names: [attachment.name], index: 0) } label: {
                            ChatRemoteImage(source: url).frame(width: 72, height: 72)
                                .clipShape(.rect(cornerRadius: MaeveRadius.inner, style: .continuous))
                        }
                        .buttonStyle(.pressable)
                        .accessibilityLabel(attachment.name)
                    } else {
                        Button { open(attachment) } label: {
                            HStack(spacing: MaeveSpace.s) {
                                Image(systemName: "doc.fill").foregroundStyle(MaeveColor.textSecondary)
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(attachment.name).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textPrimary).lineLimit(1)
                                    if let bytes = attachment.bytes {
                                        Text(ChatFormat.bytes(bytes)).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
                                    }
                                }
                            }
                            .innerBox(padding: MaeveSpace.s)
                        }
                        .buttonStyle(.pressable)
                        .accessibilityLabel("Preview \(attachment.name)")
                    }
                }
            }
        }
        .scrollIndicators(.hidden)
    }

    private var denySheet: some View {
        NavigationStack {
            Form {
                Section("Tell \(model.agentName) why (optional)") {
                    TextField("Note", text: $denyNote, prompt: Text("e.g. Use my work address instead"), axis: .vertical).lineLimit(2...5).labelsHidden()
                }
            }
            .formStyle(.maeve)
            .navigationTitle("Deny")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { showDeny = false } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Deny", role: .destructive) {
                        showDeny = false
                        let note = denyNote.trimmingCharacters(in: .whitespacesAndNewlines)
                        decide(.deny, scope: nil, note: note.isEmpty ? nil : String(note.prefix(500)))
                    }
                }
            }
        }
        #if os(macOS)
        .frame(minWidth: 440, minHeight: 240)
        #endif
    }

    // MARK: Actions

    private func decide(_ kind: DecisionKind, scope: Scope?, note: String? = nil) {
        busy = true
        let draftBody: Draft? = (kind != .deny && approval.draft != nil && edited)
            ? Draft(to: draft.to, cc: draft.cc, bcc: draft.bcc, subject: draft.subject, body: draft.body, editable: nil) : nil
        Task {
            do { _ = try await model.decide(approval.id, kind, scope: scope, note: note, draft: draftBody); failure = nil }
            catch { failure = error.localizedDescription }
            busy = false
        }
    }

    private func open(_ attachment: ApprovalAttachment) {
        guard let url = attachment.url else { return }
        Task { preview = try? await ChatFiles.localURL(for: url, name: attachment.name, api: model.api) }
    }

    // MARK: Copy

    /// SPEC §4.6 receipts: "Allowed once · 14:02", "Allowed for this task · 14:02", "Denied · 14:02", "Expired · Tue 09:00",
    /// "Cancelled — you stopped Maeve · 14:02", "Cancelled — Maeve restarted before you answered; she'll ask again if it's still needed".
    nonisolated static func receipt(_ approval: Approval, agentName: String) -> String {
        let when = approval.decidedAt.map { " · \(ChatFormat.stamp($0))" } ?? ""
        switch approval.status {
        case .allowed:
            var base = "Allowed once"
            if approval.decision?.kind == .allowScope, let scope = approval.decision?.scope {
                let label = approval.offer.first { $0.scope == scope }?.label
                switch scope {
                case .task, .hour:
                    let lowered = label.map { String($0.prefix(1)).lowercased() + String($0.dropFirst()) }
                    base = "Allowed " + (lowered ?? (scope == .task ? "for this task" : "for 1 hour"))
                default:
                    base = "Allowed · " + (label ?? "always")
                }
            }
            if approval.decision?.edited == true { base += " · edited" }
            return base + when
        case .denied:
            return "Denied" + when
        case .expired:
            return "Expired · " + ChatFormat.weekdayTime(approval.decidedAt ?? approval.expiresAt ?? approval.createdAt)
        case .cancelled:
            switch approval.cancelReason {
            case .stop: return "Cancelled — you stopped \(agentName)" + when
            case .serverRestart: return "Cancelled — \(agentName) restarted before you answered; she'll ask again if it's still needed"
            default: return "Cancelled" + when
            }
        default:
            return ""
        }
    }
}

// MARK: - Shared approval pieces (chat card + Activity deck)

/// Kind icon + "Allow Maeve to <action>?" (the plain title once decided), a secondary meta line, and the Open request button.
struct ApprovalHeader: View {
    let approval: Approval
    let agentName: String
    var showTime = false
    let openRequest: () -> Void

    var body: some View {
        ChatCardHeader(approval.status == .pending ? approval.question(agentName: agentName) : approval.title,
                       subtitle: meta, systemImage: approval.kindSymbol) {
            ApprovalOpenButton(action: openRequest)
        }
    }

    private var meta: String {
        // "Confirm" (generic actions) says nothing the title doesn't, so the header stays one line like ref 1.
        [approval.kind == .action ? nil : approval.kindBadge, approval.site, approval.background ? (approval.goalTitle ?? "Goal") : nil,
         approval.agent.map { $0.type ?? "agent" }, showTime ? approval.createdAt.formatted(date: .omitted, time: .shortened) : nil]
            .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
    }
}

/// The round "Open request" button at the end of approval headers.
struct ApprovalOpenButton: View {
    let action: () -> Void

    var body: some View {
        Button("Open request", systemImage: "arrow.up.left.and.arrow.down.right", action: action)
            .buttonStyle(.icon(size: 28))
            .help("Open request")
            .accessibilityHint("Opens the full request")
    }
}

/// The muted "Task summary" box with a chevron (ref 1). Collapsed: two lines of summary. Expanded: the full summary and `details`.
struct ApprovalSummaryBox<Details: View>: View {
    let summary: String
    @ViewBuilder var details: Details
    @State private var open = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(alignment: .leading, spacing: MaeveSpace.m) {
            Button {
                withAnimation(reduceMotion ? Motion.gentle : Motion.snappy) { open.toggle() }
            } label: {
                HStack(spacing: MaeveSpace.m) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Task summary").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
                        Text(summary).font(MaeveFont.secondary).foregroundStyle(MaeveColor.textPrimary)
                            .lineLimit(open ? nil : 2).multilineTextAlignment(.leading)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.down")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(MaeveColor.textSecondary)
                        .rotationEffect(.degrees(open ? 180 : 0))
                }
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Task summary")
            .accessibilityValue(summary)
            .accessibilityHint(open ? "Hides the details" : "Shows the details")
            if open {
                VStack(alignment: .leading, spacing: 6) { details }
                    .font(MaeveFont.secondary)
                    .foregroundStyle(MaeveColor.textPrimary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .transition(.opacity)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .innerBox()
    }
}

/// "You asked" and "<agent> says" lines inside the expanded task summary.
struct ApprovalContext: View {
    let approval: Approval
    let agentName: String

    var body: some View {
        if let asked = approval.ownerAsked, !asked.isEmpty { line("You asked", asked) }
        if let says = approval.maeveSays, !says.isEmpty { line("\(agentName) says", says) }
    }

    private func line(_ label: String, _ text: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
            Text(text).font(MaeveFont.secondary).foregroundStyle(MaeveColor.textPrimary).textSelection(.enabled)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Every choice is its own button, in keyboard order: Allow (primary) · each longer offer ("Always allow …") · Deny.
/// `selected` rings the choice Return would confirm. Deny with a note is on Deny's context menu (right-click / long-press).
struct ApprovalButtons: View {
    let approval: Approval
    let busy: Bool
    var selected: Int? = nil
    let decide: (DecisionKind, Scope?) -> Void
    let denyWithNote: () -> Void

    private var choices: [(label: String, kind: DecisionKind, scope: Scope?)] { approval.keyChoices }

    var body: some View {
        Group {
            if approval.isCheckout {
                VStack(alignment: .leading, spacing: MaeveSpace.s) {
                    HStack(spacing: MaeveSpace.s) {
                        button(choices.count - 1, fullWidth: true)
                        button(0, fullWidth: true)
                    }
                    FlowLayout { ForEach(1..<(choices.count - 1), id: \.self) { button($0, fullWidth: false) } }
                }
            } else {
                FlowLayout { ForEach(choices.indices, id: \.self) { button($0, fullWidth: false) } }
            }
        }
        .disabled(busy)
        .animation(Motion.snappy, value: selected)
    }

    @ViewBuilder private func button(_ index: Int, fullWidth: Bool) -> some View {
        let choice = choices[index]
        let base = Button(choice.label) { decide(choice.kind, choice.scope) }
            .buttonStyle(.capsule(index == 0 ? .primary : .secondary, fullWidth: fullWidth))
            .padding(3)
            .overlay(Capsule().strokeBorder(MaeveColor.accent.opacity(selected == index ? 0.9 : 0), lineWidth: 2))
        if choice.kind == .deny {
            base.contextMenu { Button("Deny with note…", systemImage: "text.bubble", action: denyWithNote) }
                .accessibilityAction(named: "Deny with note", denyWithNote)
                .help("Right-click to deny with a note")
        } else {
            base
        }
    }
}

/// Decided state: status icon, receipt text, device, note, and the 60 s Undo pill (SPEC §4.6).
struct ApprovalReceipt: View {
    let approval: Approval
    let text: String
    let undo: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: MaeveSpace.xs) {
            HStack(spacing: MaeveSpace.s) {
                Image(systemName: icon).foregroundStyle(tint).accessibilityHidden(true)
                Text(text).font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary)
                if let device = approval.decision?.deviceName {
                    Text("· \(device)").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textTertiary).lineLimit(1)
                }
                Spacer(minLength: 0)
                if let until = approval.undoUntil, until > .now { undoPill(until) }
            }
            if let note = approval.decision?.note, !note.isEmpty {
                Text("“\(note)”").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
            }
        }
    }

    private func undoPill(_ until: Date) -> some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in
            let remaining = max(0, Int(until.timeIntervalSince(context.date).rounded(.up)))
            if remaining > 0 {
                Button("Undo (\(remaining) s)", systemImage: "arrow.uturn.backward", action: undo)
                    .buttonStyle(.capsule())
                    .accessibilityLabel("Undo, \(remaining) seconds left")
            }
        }
    }

    private var icon: String {
        switch approval.status {
        case .allowed: "checkmark.circle.fill"
        case .denied: "xmark.circle.fill"
        case .expired: "clock.badge.xmark"
        default: "minus.circle"
        }
    }

    private var tint: Color {
        switch approval.status {
        case .allowed: MaeveColor.success
        case .denied: MaeveColor.danger
        default: MaeveColor.textSecondary
        }
    }
}

/// Untrusted-content warning inside approval cards.
struct ApprovalTaintBanner: View {
    let text: String

    var body: some View {
        Label(text, systemImage: "exclamationmark.shield.fill")
            .font(MaeveFont.timestamp)
            .foregroundStyle(MaeveColor.warning)
            .padding(MaeveSpace.s)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(MaeveColor.warning.opacity(0.12), in: .rect(cornerRadius: MaeveRadius.inner, style: .continuous))
    }
}

/// Checkout card body (ref 2): cart icon + "Checkout · Maeve wants to place an order at <merchant>", a subtitle, the item
/// preview with a "Review order" pill, item lines, the payment row, totals and "Estimated total". Decided: title, summary, total.
struct CheckoutSummary: View {
    let approval: Approval
    let agentName: String
    let openRequest: () -> Void

    private var d: ApprovalDetails { approval.details }
    private var pending: Bool { approval.status == .pending }
    private var previewImage: String? { d.items?.lazy.compactMap(\.image).first { !$0.isEmpty } }
    private var merchant: String { d.merchant ?? approval.site ?? "this store" }

    var body: some View {
        VStack(alignment: .leading, spacing: MaeveSpace.m) {
            HStack(alignment: .top, spacing: MaeveSpace.s) {
                Image(systemName: "cart")
                    .font(.system(size: 16, weight: .medium))
                    .foregroundStyle(MaeveColor.textPrimary)
                    .frame(width: 22, height: 22)
                    .accessibilityHidden(true)
                Text("\(Text("Checkout").fontWeight(.semibold)) · \(agentName) wants to place an order at \(merchant)")
                    .font(MaeveFont.body)
                    .foregroundStyle(MaeveColor.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 1)
                Spacer(minLength: 0)
                ApprovalOpenButton(action: openRequest)
            }
            Text(approval.summary?.isEmpty == false ? approval.summary! : "Verify the details and terms of your order on the merchant's website carefully before approving.")
                .font(MaeveFont.secondary)
                .foregroundStyle(MaeveColor.textSecondary)
                .lineLimit(pending ? 3 : 2)
                .fixedSize(horizontal: false, vertical: true)
            if pending {
                if let previewImage { preview(previewImage) }
                // A single previewed item is already in the photo and the summary; lists of several still show each line.
                if let items = d.items, !items.isEmpty, previewImage == nil || items.count > 1 {
                    VStack(alignment: .leading, spacing: MaeveSpace.xs) { ForEach(Array(items.enumerated()), id: \.offset) { _, item in itemRow(item) } }
                }
                paymentRow
            }
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline) {
                    Text("Estimated total").foregroundStyle(MaeveColor.textPrimary)
                    Spacer(minLength: MaeveSpace.l)
                    Text(ChatFormat.money(d.total, d.currency) ?? "—").fontWeight(.semibold).foregroundStyle(MaeveColor.textPrimary)
                }
                .font(MaeveFont.body)
                .accessibilityElement(children: .combine)
                if pending, !breakdown.isEmpty {
                    Text(breakdown).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
                }
            }
        }
    }

    /// "Subtotal A$112.00 · Shipping A$0.00 · Tax …" under the total (ref 2 keeps the card to one total row); merchant and
    /// terms links live in the request sheet.
    private var breakdown: String {
        var parts: [String] = []
        if d.source == "gate_click" { parts.append("Totals read from the page") }
        for (label, amount) in [("Subtotal", d.subtotal), ("Shipping", d.shipping), ("Tax", d.tax)] {
            if let text = ChatFormat.money(amount, d.currency) { parts.append("\(label) \(text)") }
        }
        return parts.joined(separator: " · ")
    }

    private func preview(_ source: String) -> some View {
        // A framed preview, like ref 2's page shot: the photo keeps its own backdrop on the raised surface.
        ChatRemoteImage(source: source, fill: false)
            .clipShape(.rect(cornerRadius: MaeveRadius.inner, style: .continuous))
            .frame(maxWidth: .infinity)
            .frame(height: 140)
            .padding(MaeveSpace.s)
            .background(MaeveColor.surfaceRaised, in: .rect(cornerRadius: MaeveRadius.inner, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: MaeveRadius.inner, style: .continuous).strokeBorder(MaeveColor.hairline))
            .overlay(alignment: .bottomTrailing) {
                Button(action: openRequest) {
                    Label("Review order", systemImage: "arrow.up.left.and.arrow.down.right")
                        .font(MaeveFont.label)
                        .foregroundStyle(MaeveColor.textPrimary)
                        .padding(.horizontal, MaeveSpace.m).padding(.vertical, 6)
                        .background(MaeveColor.surfaceRaised, in: .capsule)
                        .softShadow(small: true)
                }
                .buttonStyle(.pressable)
                .padding(MaeveSpace.s)
            }
            .accessibilityElement(children: .contain)
    }

    private func itemRow(_ item: CheckoutItem) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: MaeveSpace.s) {
            Text(item.name).foregroundStyle(MaeveColor.textPrimary).lineLimit(2)
            if let qty = item.qty, qty > 1 { Text("× \(qty)").foregroundStyle(MaeveColor.textSecondary) }
            Spacer(minLength: MaeveSpace.m)
            if let price = ChatFormat.money(item.price, d.currency) { Text(price).foregroundStyle(MaeveColor.textSecondary) }
        }
        .font(MaeveFont.secondary)
    }

    private var paymentRow: some View {
        Button(action: openRequest) {
            HStack(spacing: MaeveSpace.m) {
                Image(systemName: "creditcard.fill")
                    .font(.system(size: 13))
                    .foregroundStyle(MaeveColor.textSecondary)
                    .frame(width: 34, height: 24)
                    .background(MaeveColor.surfaceRaised, in: .rect(cornerRadius: 5, style: .continuous))
                VStack(alignment: .leading, spacing: 2) {
                    Text(d.paymentHint ?? "Saved payment in the browser")
                        .font(MaeveFont.body).foregroundStyle(MaeveColor.textPrimary).lineLimit(1)
                    if let shipTo = d.shippingTo, !shipTo.isEmpty {
                        Text("Ships to \(shipTo)").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary).lineLimit(1)
                    }
                    if let eta = d.eta, !eta.isEmpty {
                        Text("Arrives \(eta)").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary).lineLimit(1)
                    }
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.right").font(.system(size: 12, weight: .semibold)).foregroundStyle(MaeveColor.textTertiary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .innerBox()
            .contentShape(.rect)
        }
        .buttonStyle(.pressable)
        .accessibilityLabel("Payment: \(d.paymentHint ?? "Saved payment in the browser")")
        .accessibilityHint("Opens the full request")
    }
}

// MARK: Checkout sections (PROTOCOL §8.3 `checkout`, UI §7.2)

struct ChatCheckoutSections: View {
    let details: ApprovalDetails
    @State private var itemsOpen = true
    @State private var totalsOpen = true
    @State private var paymentOpen = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let merchant = details.merchant {
                if let text = details.merchantUrl, let url = URL(string: text) {
                    Link(destination: url) { Label(merchant, systemImage: "storefront") }.font(MaeveFont.secondary)
                } else {
                    Label(merchant, systemImage: "storefront").font(MaeveFont.secondary)
                }
            }
            if details.source == "gate_click" {
                Text("Totals read from the page").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
            }
            if let items = details.items, !items.isEmpty {
                DisclosureGroup(isExpanded: $itemsOpen) {
                    ForEach(Array(items.enumerated()), id: \.offset) { _, item in itemRow(item) }
                } label: {
                    Text("Items (\(items.count))").font(MaeveFont.cardTitle)
                }
            }
            DisclosureGroup(isExpanded: $totalsOpen) {
                totalRow("Subtotal", details.subtotal)
                totalRow("Shipping", details.shipping)
                totalRow("Tax", details.tax)
                totalRow("Total", details.total, bold: true)
                textRow("Arrives", details.eta)
                textRow("Ship to", details.shippingTo)
            } label: {
                HStack {
                    Text("Totals").font(MaeveFont.cardTitle)
                    Spacer()
                    if let total = ChatFormat.money(details.total, details.currency) { Text(total).bold() }
                }
            }
            DisclosureGroup(isExpanded: $paymentOpen) {
                ChatKeyValue(label: "Payment", value: details.paymentHint ?? "Saved payment in the browser")
                if let legal = details.legalUrl, let url = URL(string: legal) {
                    Link("Merchant terms", destination: url).font(MaeveFont.timestamp).tint(MaeveColor.accent)
                }
            } label: {
                Text("Payment").font(MaeveFont.cardTitle)
            }
        }
    }

    private func itemRow(_ item: CheckoutItem) -> some View {
        HStack(alignment: .top, spacing: 8) {
            if let image = item.image, !image.isEmpty {
                ChatRemoteImage(source: image).frame(width: 40, height: 40).clipShape(.rect(cornerRadius: MaeveRadius.inner / 2, style: .continuous))
            }
            VStack(alignment: .leading, spacing: 1) {
                if let text = item.url, let url = URL(string: text) { Link(item.name, destination: url).font(MaeveFont.secondary) } else { Text(item.name).font(MaeveFont.secondary) }
                if let qty = item.qty, qty > 1 { Text("× \(qty)").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary) }
            }
            Spacer(minLength: 0)
            if let price = ChatFormat.money(item.price, details.currency) { Text(price).font(MaeveFont.secondary) }
        }
    }

    /// Same layout as the money rows above it (label left, value right), so the Totals section lines up.
    @ViewBuilder private func textRow(_ label: String, _ value: String?) -> some View {
        if let value, !value.isEmpty {
            HStack(alignment: .firstTextBaseline) {
                Text(label).foregroundStyle(MaeveColor.textSecondary)
                Spacer(minLength: 16)
                Text(value).multilineTextAlignment(.trailing)
            }
            .font(MaeveFont.secondary)
        }
    }

    @ViewBuilder private func totalRow(_ label: String, _ amount: String?, bold: Bool = false) -> some View {
        if let text = ChatFormat.money(amount, details.currency) {
            HStack {
                Text(label).foregroundStyle(MaeveColor.textSecondary)
                Spacer()
                Text(text).fontWeight(bold ? .bold : .regular)
            }
            .font(MaeveFont.secondary)
        }
    }
}

// MARK: Details by kind (PROTOCOL §8.4)

struct ChatApprovalDetails: View {
    let approval: Approval

    private var details: ApprovalDetails { approval.details }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            switch approval.kind {
            case .money, .browserInput: browserRows
            case .send: sendRows
            case .action, .computer: actionRows
            case .delete: deleteRows
            case .actionRemote: remoteRows
            case .bash, .networkBash: bashRows
            case .firstRun: firstRunRows
            case .localWrite, .selfEdit: writeRows
            case .unknown: EmptyView()
            }
        }
    }

    /// "Click 'Place your order' on www.amazon.com" (money without totals, browser_input).
    @ViewBuilder private var browserRows: some View {
        if let action = details.action, let element = details.element?.name {
            Text("\(action.capitalized) ‘\(element)’\(details.host.map { " on \($0)" } ?? "")").font(MaeveFont.secondary)
        }
        ChatKeyValue(label: "Page", value: details.url)
        if let element = details.element {
            ChatKeyValue(label: "Element", value: [element.role, element.name].compactMap { $0 }.joined(separator: " · "))
            ChatKeyValue(label: "Link", value: element.href)
        }
        ChatKeyValue(label: "Types", value: details.textPreview)
        if let pii = details.piiKind {
            Label("Shares your \(pii) with \(details.host ?? "this site")", systemImage: "person.text.rectangle").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.warning)
        }
    }

    @ViewBuilder private var sendRows: some View {
        if let channel = details.channel { ChatChip(text: details.connector == "whatsapp" ? "WhatsApp" : channel.capitalized) }
        ChatKeyValue(label: "To", value: details.to?.joined(separator: ", "))
        ChatKeyValue(label: "Cc", value: details.cc?.joined(separator: ", "))
        ChatKeyValue(label: "Bcc", value: details.bcc?.joined(separator: ", "))
        ChatKeyValue(label: "Reply-to", value: details.replyTo)
        ChatKeyValue(label: "From", value: details.from)
        ChatKeyValue(label: "Subject", value: details.subject)
        if let body = details.bodyPreview, !body.isEmpty {
            Text(body).font(MaeveFont.secondary).padding(MaeveSpace.s).frame(maxWidth: .infinity, alignment: .leading)
                .background(MaeveColor.surfaceRaised, in: .rect(cornerRadius: MaeveRadius.inner, style: .continuous)).textSelection(.enabled)
        }
        if let attachments = details.attachments, !attachments.isEmpty {
            ChatKeyValue(label: "Attachments", value: attachments.map { "\($0.name ?? "file")\($0.bytes.map { " (\(ChatFormat.bytes($0)))" } ?? "")" }.joined(separator: ", "))
        }
        if let others = details.otherAddresses, !others.isEmpty {
            Label("Also mentions: \(others.joined(separator: ", "))", systemImage: "exclamationmark.triangle.fill").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.warning)
        }
        ChatKeyValue(label: "Venue", value: details.venue)
        ChatKeyValue(label: "Date", value: details.date)
        ChatKeyValue(label: "Time", value: details.time)
        ChatKeyValue(label: "Party", value: details.party?.description)
        ChatKeyValue(label: "Charge", value: details.charge?.description)
        ChatKeyValue(label: "Policy", value: details.policy)
        ChatKeyValue(label: "Link", value: details.url)
        ChatKeyValue(label: "Via", value: details.connector)
    }

    @ViewBuilder private var actionRows: some View {
        if case .lines(let lines)? = details.lines {
            ForEach(Array(lines.enumerated()), id: \.offset) { _, line in ChatKeyValue(label: line.label, value: line.value) }
        }
        ChatKeyValue(label: "Link", value: details.url)
        ChatKeyValue(label: "Site", value: details.host)
    }

    @ViewBuilder private var deleteRows: some View {
        ChatKeyValue(label: "Target", value: details.target)
        ChatKeyValue(label: "Count", value: details.count?.description)
        ChatKeyValue(label: "Via", value: details.connector)
        if let reversible = details.reversible {
            Label(reversible ? "Reversible\(details.inverse.map { " (\($0))" } ?? "")" : "Permanent — cannot be undone",
                  systemImage: reversible ? "arrow.uturn.backward" : "exclamationmark.triangle.fill")
                .font(MaeveFont.timestamp).foregroundStyle(reversible ? MaeveColor.textSecondary : MaeveColor.danger)
        }
    }

    @ViewBuilder private var remoteRows: some View {
        ChatKeyValue(label: "Connector", value: details.connector)
        ChatKeyValue(label: "Method", value: details.method, monospaced: true)
        ChatKeyValue(label: "Arguments", value: details.argsDigest, monospaced: true)
    }

    @ViewBuilder private var bashRows: some View {
        if let command = details.command { ChatMonoBox(text: command) }
        ChatKeyValue(label: "Folder", value: details.cwd, monospaced: true)
        if let hosts = details.hosts, !hosts.isEmpty { ChatKeyValue(label: "Hosts", value: hosts.joined(separator: ", ")) }
    }

    @ViewBuilder private var firstRunRows: some View {
        ChatKeyValue(label: "Path", value: details.path, monospaced: true)
        ChatKeyValue(label: "SHA-256", value: details.sha256.map { String($0.prefix(12)) + "…" }, monospaced: true)
        if case .count(let count)? = details.lines { ChatKeyValue(label: "Lines", value: "\(count)") }
        if let files = details.files, !files.isEmpty { ChatKeyValue(label: "Files", value: files.map(\.description).joined(separator: ", "), monospaced: true) }
        if let diff = details.diff, !diff.isEmpty { ChatMonoBox(text: diff) }
    }

    @ViewBuilder private var writeRows: some View {
        ChatKeyValue(label: "Path", value: details.path, monospaced: true)
        ChatKeyValue(label: "Change", value: details.op)
        if let diff = details.diffPreview, !diff.isEmpty { ChatMonoBox(text: diff) }
    }
}

// MARK: Draft editor (SPEC §4.6: shown iff `draft != null`)

struct ChatDraftEditor: View {
    @Binding var draft: Draft
    let editable: [String]

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("Edit before \(editable.contains("body") ? "sending" : "approving")").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
            if editable.contains("to") { listField("To", $draft.to) }
            if editable.contains("cc") { listField("Cc", $draft.cc) }
            if editable.contains("bcc") { listField("Bcc", $draft.bcc) }
            if editable.contains("subject") {
                TextField("Subject", text: textBinding($draft.subject)).cardField().accessibilityLabel("Subject")
            }
            if editable.contains("body") {
                TextEditor(text: textBinding($draft.body))
                    .font(MaeveFont.secondary)
                    .frame(minHeight: 90, maxHeight: 220)
                    .scrollContentBackground(.hidden)
                    .padding(MaeveSpace.xs)
                    .background(MaeveColor.fillMuted, in: .rect(cornerRadius: MaeveRadius.inner, style: .continuous))
                    .accessibilityLabel("Message body")
            }
        }
    }

    private func listField(_ label: String, _ list: Binding<[String]?>) -> some View {
        TextField(label, text: Binding(
            get: { (list.wrappedValue ?? []).joined(separator: ", ") },
            set: { list.wrappedValue = $0.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty } }))
            .cardField()
            .autocorrectionDisabled()
            .accessibilityLabel(label)
    }

    private func textBinding(_ value: Binding<String?>) -> Binding<String> {
        Binding(get: { value.wrappedValue ?? "" }, set: { value.wrappedValue = $0 })
    }
}

// MARK: Open request sheet (SPEC §4.6)

struct ChatApprovalRequestSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let approval: Approval
    @State private var audit: [AuditRow] = []

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Text(approval.title).font(MaeveFont.cardTitle)
                    if let summary = approval.summary, !summary.isEmpty { Text(summary) }
                }
                Section("Request") {
                    ChatKeyValue(label: "Kind", value: approval.kindBadge)
                    ChatKeyValue(label: "Site", value: approval.site)
                    ChatKeyValue(label: "Thread", value: model.thread(approval.threadId).map { $0.kind == .main ? model.agentName : $0.title } ?? approval.threadId)
                    ChatKeyValue(label: "Goal", value: approval.goalTitle)
                    ChatKeyValue(label: "Asked", value: ChatFormat.stamp(approval.createdAt))
                    if approval.background, let expires = approval.expiresAt { ChatKeyValue(label: "Expires", value: ChatFormat.stamp(expires)) }
                    if let agent = approval.agent { ChatKeyValue(label: "Agent", value: agent.type ?? agent.id) }
                }
                if let asked = approval.ownerAsked, !asked.isEmpty { Section("You asked") { Text(asked) } }
                if let says = approval.maeveSays, !says.isEmpty { Section("\(model.agentName) says") { Text(says) } }
                Section("Details") {
                    if approval.isCheckout { ChatCheckoutSections(details: approval.details) } else { ChatApprovalDetails(approval: approval) }
                    ChatKeyValue(label: "Tool", value: approval.tool, monospaced: true)
                }
                if let draft = approval.draft {
                    Section("Draft") {
                        ChatKeyValue(label: "To", value: draft.to?.joined(separator: ", "))
                        ChatKeyValue(label: "Cc", value: draft.cc?.joined(separator: ", "))
                        ChatKeyValue(label: "Bcc", value: draft.bcc?.joined(separator: ", "))
                        ChatKeyValue(label: "Subject", value: draft.subject)
                        if let body = draft.body { Text(body).font(MaeveFont.secondary).textSelection(.enabled) }
                    }
                }
                if !approval.attachments.isEmpty {
                    Section("Attachments") {
                        ForEach(Array(approval.attachments.enumerated()), id: \.offset) { _, attachment in
                            Label("\(attachment.name)\(attachment.bytes.map { " · \(ChatFormat.bytes($0))" } ?? "")", systemImage: "doc")
                        }
                    }
                }
                Section("If you allow") {
                    ForEach(Array(approval.offer.enumerated()), id: \.offset) { _, offer in
                        HStack {
                            Text(offer.label)
                            Spacer()
                            Text(ruleText(offer)).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary).multilineTextAlignment(.trailing)
                        }
                    }
                }
                if !audit.isEmpty {
                    Section("Audit") {
                        ForEach(audit) { row in
                            VStack(alignment: .leading, spacing: 2) {
                                Text(row.line ?? TimelineRow.humanTool(row.tool)).font(MaeveFont.secondary)
                                HStack(spacing: 4) {
                                    Text(row.decision.rawValue.capitalized)
                                    if let source = row.decisionSource { Text("· \(source.rawValue)") }
                                    if let ms = row.durationMs { Text("· \(ms) ms") }
                                }
                                .font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
                                if let result = row.resultSummary, !result.isEmpty { Text(result).font(MaeveFont.timestamp) }
                            }
                        }
                    }
                }
                if approval.status != .pending {
                    Section("Decision") {
                        Text(ChatApprovalCard.receipt(approval, agentName: model.agentName))
                        if let device = approval.decision?.deviceName { Text("Decided from \(device)").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary) }
                        if let note = approval.decision?.note, !note.isEmpty { Text("Note: \(note)").font(MaeveFont.timestamp) }
                    }
                }
            }
            .navigationTitle("Request")
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .task { audit = (try? await model.api.audit(approvalId: approval.id).items) ?? [] }
        }
        #if os(macOS)
        .frame(minWidth: 540, minHeight: 540)
        #endif
    }

    /// SPEC §6.5 scopes: `task`/`hour` are temporary grants, `always` creates the labelled rule.
    private func ruleText(_ offer: ScopeOffer) -> String {
        switch offer.scope {
        case .once: "No rule — just this call"
        case .task: "Temporary grant until this task ends"
        case .hour: "Temporary grant for 60 minutes"
        case .always: "Creates the rule “\(offer.label)”"
        case .unknown: ""
        }
    }
}
