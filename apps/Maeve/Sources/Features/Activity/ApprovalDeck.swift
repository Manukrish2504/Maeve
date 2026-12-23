import QuickLook
import SwiftUI

/// "Needs you" (SPEC §4.6, §4.14; UI §3.3, §2.8): the pending approval deck (paged, newest first), pending inputs, and the
/// collapsed **Decided** list (`status_actioned_approvals_impression`), under the same header as the other Activity sections.
struct NeedsYouSection: View {
    var filter: ActivityFilter? = nil
    var todayOnly = false
    @Binding var focus: String?
    @Environment(AppModel.self) private var model
    @State private var index = 0
    @State private var showDecided = false
    @State private var inspecting: Approval?

    private var pending: [Approval] { model.pendingApprovals.filter { filter?.matches($0) ?? true } }
    private var decided: [Approval] {
        model.approvals.filter {
            $0.status != .pending && (filter?.matches($0) ?? true) && (!todayOnly || Calendar.current.isDateInToday($0.decidedAt ?? $0.createdAt))
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: MaeveSpace.m) {
            ActivityHeader(title: "Needs you")
            if pending.isEmpty, model.pendingInputs.isEmpty {
                ActivityEmpty(text: "Nothing needs you right now.")
            }
            if !pending.isEmpty {
                let current = min(index, pending.count - 1)
                VStack(alignment: .leading, spacing: MaeveSpace.s) {
                    if pending.count > 1 { pager(current) }
                    DeckApprovalCard(approval: pending[current]).id(pending[current].id)   // fresh draft/state per approval
                }
            }
            ForEach(model.pendingInputs) { input in
                Button { model.select(thread: input.threadId) } label: {
                    Label("Needs input: \(input.title) — open the chat", systemImage: "key")
                        .font(MaeveFont.secondary).foregroundStyle(MaeveColor.textPrimary)
                }
                .buttonStyle(.pressable)
            }
            if !decided.isEmpty {
                DisclosureGroup(isExpanded: $showDecided) {
                    VStack(alignment: .leading, spacing: MaeveSpace.s) {
                        ForEach(decided.prefix(50)) { approval in
                            Button { inspecting = approval } label: { DecidedRow(approval: approval) }.buttonStyle(.pressable)
                        }
                    }
                    .padding(.top, MaeveSpace.xs)
                } label: {
                    Text("Decided (\(decided.count))").font(MaeveFont.label).foregroundStyle(MaeveColor.textSecondary)
                }
                .disclosureGroupStyle(CardDisclosureStyle())
                .maeveSheet(item: $inspecting) { DeckRequestSheet(approval: $0) }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .onChange(of: focus, initial: true) { _, id in focusChanged(id) }
    }

    private func pager(_ current: Int) -> some View {
        HStack(spacing: MaeveSpace.xs) {
            Button("Previous approval", systemImage: "chevron.left") { withAnimation(Motion.snappy) { index = max(0, current - 1) } }
                .disabled(current == 0)
            Text("\(current + 1) of \(pending.count)").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary).monospacedDigit()
            Button("Next approval", systemImage: "chevron.right") { withAnimation(Motion.snappy) { index = min(pending.count - 1, current + 1) } }
                .disabled(current == pending.count - 1)
        }
        .buttonStyle(.icon(size: 28))
    }

    private func focusChanged(_ id: String?) {
        guard let id else { return }
        if let position = pending.firstIndex(where: { $0.id == id }) {
            index = position
        } else if let approval = decided.first(where: { $0.id == id }) {
            showDecided = true
            inspecting = approval
        }
        focus = nil
    }
}

struct DecidedRow: View {
    let approval: Approval
    @Environment(AppModel.self) private var model

    var body: some View {
        HStack(spacing: MaeveSpace.m) {
            Image(systemName: approval.kindSymbol)
                .font(.system(size: 13))
                .foregroundStyle(MaeveColor.textSecondary)
                .frame(width: 28, height: 28)
                .background(MaeveColor.fillMuted, in: .rect(cornerRadius: 8, style: .continuous))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(approval.title).font(MaeveFont.cardTitle).foregroundStyle(MaeveColor.textPrimary).lineLimit(1)
                Text(approval.deckReceipt(agentName: model.agentName)).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary).lineLimit(1)
            }
            Spacer()
            Image(systemName: "chevron.right").font(.system(size: 11, weight: .semibold)).foregroundStyle(MaeveColor.textTertiary)
        }
        .padding(.vertical, 2)
        .contentShape(.rect)
    }
}

nonisolated extension Approval {
    /// Kind badge copy (SPEC §4.6 "kind badge"; `action` = "Confirm", PROTOCOL §3.4).
    var kindBadge: String {
        switch kind {
        case .money: "Purchase"
        case .send: details.channel == "booking" ? "Booking" : (details.channel == "post" ? "Post" : (details.channel == "calendar" ? "Invite" : (details.channel == "call" ? "Call" : "Send")))
        case .action: "Confirm"
        case .delete: "Delete"
        case .browserInput: "Browser"
        case .actionRemote: "App"
        case .bash: "On your Mac"
        case .networkBash: "Internet"
        case .firstRun: "New tool"
        case .localWrite: "File"
        case .selfEdit: "Memory"
        case .computer: "Your Mac"
        case .unknown: "Approval"
        }
    }

    /// Kinds whose `details` are technical (commands, paths, raw arguments): they sit behind a collapsed "Details" disclosure.
    var isTechnical: Bool { [.bash, .networkBash, .firstRun, .localWrite, .selfEdit, .actionRemote, .browserInput, .unknown].contains(kind) }

    /// SF Symbol for the kind, used in approval headers and decided rows (ref 1 shows a monitor for desktop actions).
    var kindSymbol: String {
        switch kind {
        case .money: "creditcard"
        case .send: details.channel == "booking" ? "calendar" : (details.channel == "email" ? "envelope" : (details.channel == "call" ? "phone" : "paperplane"))
        case .action, .unknown: "desktopcomputer"
        case .delete: "trash"
        case .browserInput: "safari"
        case .actionRemote: "puzzlepiece.extension"
        case .bash, .networkBash: "terminal"
        case .firstRun: "play.circle"
        case .localWrite: "square.and.pencil"
        case .selfEdit: "wand.and.stars"
        case .computer: "cursorarrow.rays"
        }
    }

    /// "Allow Maeve to move 3 old files to Trash?" from the title ("Confirm: Move 3 old files to Trash"). A short one-word
    /// prefix ("Confirm:") is dropped; the first letter is lowered unless the word looks like a name or acronym.
    func question(agentName: String) -> String {
        var action = title.trimmingCharacters(in: .whitespacesAndNewlines)
        if let colon = action.range(of: ": "), action[..<colon.lowerBound].count <= 12, !action[..<colon.lowerBound].contains(" ") {
            action = String(action[colon.upperBound...])
        }
        if action.hasSuffix("?") || action.lowercased().hasPrefix("allow ") { return action }
        let letters = Array(action)
        if letters.count > 1, letters[0].isUppercase, letters[1].isLowercase { action = action.prefix(1).lowercased() + action.dropFirst() }
        return "Allow \(agentName) to \(action)?"
    }

    /// The "Task summary" line: the summary, else what the owner asked, else the title.
    var taskSummary: String {
        if let summary, !summary.isEmpty { return summary }
        if let ownerAsked, !ownerAsked.isEmpty { return ownerAsked }
        return title
    }

    /// One-line receipt for decided cards (SPEC §4.6 Rendering).
    func deckReceipt(agentName: String) -> String {
        let when = decidedAt ?? createdAt
        let time = when.formatted(date: .omitted, time: .shortened)
        switch status {
        case .allowed:
            let how: String = switch decision?.scope {
            case .task?: background ? "for this goal" : "for this task"
            case .hour?: "for 1 hour"
            case .always?: "always"
            default: "once"
            }
            return "Allowed \(how) · \(time)" + (decision?.edited == true ? " · edited" : "")
        case .denied:
            return "Denied · \(time)"
        case .expired:
            return "Expired · \(when.formatted(.dateTime.weekday(.abbreviated).hour().minute()))"
        case .cancelled:
            switch cancelReason {
            case .stop?: return "Cancelled — you stopped \(agentName) · \(time)"
            case .serverRestart?: return "Cancelled — \(agentName) restarted before you answered; she'll ask again if it's still needed"
            case .threadDeleted?: return "Cancelled — the thread was deleted · \(time)"
            default: return "Cancelled · \(time)"
            }
        case .pending, .unknown:
            return "Waiting for you"
        }
    }
}

/// The approval / checkout card with every control (SPEC §4.6 Rendering), in the same look as the chat card (ref 1 / ref 2):
/// header (kind icon, "Allow Maeve to …?", kind · site · goal · agent · time, Open request), the "Task summary" box that
/// expands to "You asked", "<agent> says" and the kind's details, editable draft, attachments, taint banner,
/// Allow · Always allow · Deny (deny with note on its context menu), then the receipt + 60 s Undo once decided.
/// Used by the Activity deck and the status panel's Approvals tab.
struct DeckApprovalCard: View {
    let approval: Approval
    @Environment(AppModel.self) private var model
    @State private var draft: Draft?
    @State private var denying = false
    @State private var note = ""
    @State private var inspecting = false
    @State private var busy = false
    @State private var failure: String?
    @State private var quickLook: URL?

    var body: some View {
        VStack(alignment: .leading, spacing: MaeveSpace.m) {
            if approval.isCheckout {
                CheckoutSummary(approval: approval, agentName: model.agentName) { inspecting = true }
            } else {
                ApprovalHeader(approval: approval, agentName: model.agentName, showTime: true) { inspecting = true }
                ApprovalSummaryBox(summary: approval.taskSummary) {
                    ApprovalContext(approval: approval, agentName: model.agentName)
                    if approval.isTechnical { DetailsDisclosure { ApprovalDetailsView(approval: approval, compact: true) } } else { ApprovalDetailsView(approval: approval, compact: true) }
                }
            }
            if approval.status == .pending, approval.draft != nil {
                DraftEditor(draft: Binding(get: { draft ?? approval.draft ?? Draft() }, set: { draft = $0 }))
            }
            attachments
            if approval.tainted {
                ApprovalTaintBanner(text: "This request came from a thread that read untrusted content. Check it carefully.")
            }
            if approval.status == .pending {
                ApprovalButtons(approval: approval, busy: busy,
                                decide: { kind, scope in Task { await decide(kind, scope: scope) } },
                                denyWithNote: { denying = true })
            } else {
                ApprovalReceipt(approval: approval, text: approval.deckReceipt(agentName: model.agentName)) {
                    Task { do { try await model.undo(approval) } catch { failure = error.localizedDescription } }
                }
            }
            if let failure { Text(failure).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.danger) }
        }
        .disclosureGroupStyle(CardDisclosureStyle())   // the List's outline style drops the chevrons inside a row (macOS)
        .cardChrome()
        .onAppear { draft = approval.draft }
        .maeveSheet(isPresented: $inspecting) { DeckRequestSheet(approval: approval) }
        .maeveSheet(isPresented: $denying, outsideClickCloses: false) {
            DenySheet(agentName: model.agentName, note: $note) { Task { await decide(.deny, note: note.isEmpty ? nil : note) } }
        }
        .quickLookPreview($quickLook)
    }

    @ViewBuilder private var attachments: some View {
        if !approval.attachments.isEmpty {
            ScrollView(.horizontal) {
                HStack(spacing: 8) {
                    ForEach(approval.attachments, id: \.self) { attachment in
                        Button { open(attachment) } label: {
                            if attachment.mediaType?.hasPrefix("image/") == true, let url = attachment.url {
                                BearerImage(path: url).aspectRatio(contentMode: .fill).frame(width: 72, height: 72)
                                    .clipShape(.rect(cornerRadius: MaeveRadius.inner, style: .continuous))
                            } else {
                                Label(attachment.name + (attachment.bytes.map { " · " + ByteCountFormatter.string(fromByteCount: Int64($0), countStyle: .file) } ?? ""),
                                      systemImage: "paperclip")
                                    .font(MaeveFont.timestamp)
                                    .foregroundStyle(MaeveColor.textPrimary)
                                    .padding(.horizontal, MaeveSpace.m).padding(.vertical, 6)
                                    .background(MaeveColor.fillMuted, in: .capsule)
                            }
                        }
                        .buttonStyle(.pressable)
                    }
                }
            }
            .scrollIndicators(.hidden)
        }
    }

    private func open(_ attachment: ApprovalAttachment) {
        guard let url = attachment.url else { return }
        Task {
            do { quickLook = try await ServerFile.artifactOrigin(url, api: model.api, filename: attachment.name).download() } catch { failure = error.localizedDescription }
        }
    }

    private func decide(_ kind: DecisionKind, scope: Scope? = nil, note: String? = nil) async {
        busy = true
        defer { busy = false }
        var payload: Draft? = nil
        if kind != .deny, approval.draft != nil, let draft, draft != approval.draft {
            payload = draft
            payload?.editable = nil
        }
        do { _ = try await model.decide(approval.id, kind, scope: scope, note: note, draft: payload) } catch { failure = error.localizedDescription }
    }
}

/// Kind-specific `details` (PROTOCOL §8.4). `compact` collapses long sections for the card; the request sheet shows everything.
struct ApprovalDetailsView: View {
    let approval: Approval
    var compact = true
    @State private var itemsOpen = true
    @State private var totalsOpen = true
    @State private var paymentOpen = false

    private var d: ApprovalDetails { approval.details }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            switch approval.kind {
            case .money: money
            case .send: send
            case .action: action
            case .delete: delete
            case .browserInput: browser
            case .actionRemote: remote
            case .bash, .networkBash: bash
            case .firstRun: firstRun
            case .localWrite, .selfEdit: write
            case .computer: action
            case .unknown: EmptyView()
            }
        }
        .font(MaeveFont.secondary)
        .onAppear { if !compact { paymentOpen = true } }
    }

    // MARK: money (checkout: Items / Totals / Payment — UI §7.2; gate click copy — SPEC §4.6)

    @ViewBuilder private var money: some View {
        if approval.isCheckout {
            if d.source == "gate_click" { Text("Totals read from the page").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary) }
            if let items = d.items, !items.isEmpty {
                DisclosureGroup("Items (\(items.count))", isExpanded: $itemsOpen) {
                    ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                        HStack(alignment: .top, spacing: 8) {
                            if let image = item.image, let url = URL(string: image) {
                                AsyncImage(url: url) { $0.resizable().aspectRatio(contentMode: .fit) } placeholder: { Color.clear }.frame(width: 40, height: 40)
                            }
                            VStack(alignment: .leading) {
                                if let url = item.url.flatMap(URL.init) { Link(item.name, destination: url) } else { Text(item.name) }
                                if let qty = item.qty { Text("Qty \(qty)").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary) }
                            }
                            Spacer()
                            if let price = item.price { Text(money(price)) }
                        }
                    }
                }
            }
            DisclosureGroup("Totals", isExpanded: $totalsOpen) {
                row("Subtotal", d.subtotal.map(money))
                row("Shipping", d.shipping.map(money))
                row("Tax", d.tax.map(money))
                row("Total", d.total.map(money)).bold()
            }
            DisclosureGroup("Payment", isExpanded: $paymentOpen) {
                row("Payment", d.paymentHint)
                row("Ships to", d.shippingTo)
                row("Arrives", d.eta)
            }
            HStack(spacing: 12) {
                if let merchant = d.merchant { Text(merchant) }
                if let url = d.merchantUrl.flatMap(URL.init) { Link("Visit merchant", destination: url) }
                if let legal = d.legalUrl.flatMap(URL.init) { Link("Terms", destination: legal) }
            }
            .font(MaeveFont.timestamp)
            .tint(MaeveColor.accent)
        } else if d.element != nil || d.action != nil {
            Text("Click '\(d.element?.name ?? "the button")' on \(d.host ?? "this site")")
            row("URL", d.url)
        } else {
            row("Merchant", d.merchant)
            row("Total", d.total.map(money))
            row("Payment", d.paymentHint)
            row("URL", d.url ?? d.merchantUrl)
        }
    }

    private func money(_ amount: String) -> String {
        guard let value = Decimal(string: amount) else { return amount }
        return value.formatted(.currency(code: d.currency ?? "USD"))
    }

    // MARK: send (every recipient-bearing field from the raw input — SPEC §4.6)

    @ViewBuilder private var send: some View {
        row("To", d.to?.joined(separator: ", "))
        row("Cc", d.cc?.joined(separator: ", "))
        row("Bcc", d.bcc?.joined(separator: ", "))
        row("Reply-To", d.replyTo)
        row("From", d.from)
        row("Subject", d.subject)
        if let body = d.bodyPreview, !body.isEmpty {
            Text(body).lineLimit(compact ? 6 : nil).padding(MaeveSpace.s).frame(maxWidth: .infinity, alignment: .leading)
                .background(MaeveColor.surfaceRaised, in: .rect(cornerRadius: MaeveRadius.inner, style: .continuous))
        }
        if let attachments = d.attachments, !attachments.isEmpty {
            row("Attachments", attachments.map { ($0.name ?? "file") + ($0.bytes.map { " (\(ByteCountFormatter.string(fromByteCount: Int64($0), countStyle: .file)))" } ?? "") }.joined(separator: ", "))
        }
        if let other = d.otherAddresses, !other.isEmpty {
            Label("Also mentions: \(other.joined(separator: ", "))", systemImage: "exclamationmark.triangle").foregroundStyle(MaeveColor.warning)
        }
        row("Venue", d.venue)
        row("Date", d.date)
        row("Time", d.time)
        row("Party", d.party?.description)
        row("Charge", d.charge?.description)
        row("Policy", d.policy)
        row("Link", d.url)
        row("Connector", d.connector)
    }

    @ViewBuilder private var action: some View {
        if case .lines(let lines)? = d.lines {
            ForEach(Array(lines.enumerated()), id: \.offset) { _, line in row(line.label, line.value) }
        }
        row("Link", d.url)
    }

    @ViewBuilder private var delete: some View {
        row("Target", d.target)
        row("Count", d.count?.description)
        row("Connector", d.connector)
        if let reversible = d.reversible {
            Label(reversible ? "Reversible — Undo available for 60 s afterwards" : "Permanent — cannot be undone",
                  systemImage: reversible ? "arrow.uturn.backward" : "exclamationmark.triangle")
                .foregroundStyle(reversible ? MaeveColor.textSecondary : MaeveColor.danger)
        }
    }

    @ViewBuilder private var browser: some View {
        if let pii = d.piiKind {
            Text("Share your \(pii) with \(d.host ?? "this site")?")
        } else {
            Text("\((d.action ?? "act").capitalized)\(d.element?.name.map { " '\($0)'" } ?? "")\(d.element?.role.map { " (\($0))" } ?? "") on \(d.host ?? "this site")")
        }
        row("Text", d.textPreview)
        row("URL", d.url)
        row("Link", d.element?.href)
    }

    @ViewBuilder private var remote: some View {
        row("Connector", d.connector)
        row("Method", d.method)
        row("Arguments", d.argsDigest)
    }

    @ViewBuilder private var bash: some View {
        if let command = d.command { mono(command) }
        row("Directory", d.cwd)
        if let hosts = d.hosts, !hosts.isEmpty { row("Hosts", hosts.joined(separator: ", ")) }
    }

    @ViewBuilder private var firstRun: some View {
        row("Path", d.path)
        row("SHA-256", d.sha256.map { String($0.prefix(16)) + "…" })
        if case .count(let count)? = d.lines { row("Lines", "\(count)") }
        if let diff = d.diff { mono(diff) }
        if let files = d.files, !files.isEmpty { row("Files", files.map(\.description).joined(separator: ", ")) }
    }

    @ViewBuilder private var write: some View {
        row("Path", d.path)
        row("Operation", d.op)
        if let diff = d.diffPreview { mono(diff) }
    }

    @ViewBuilder private func row(_ label: String, _ value: String?) -> some View {
        if let value, !value.isEmpty {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(label).foregroundStyle(MaeveColor.textSecondary).frame(minWidth: 72, alignment: .leading)
                Text(value).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    private func mono(_ text: String) -> some View {
        ScrollView(.horizontal) {
            Text(text).font(.system(.callout, design: .monospaced)).textSelection(.enabled).padding(MaeveSpace.s)
        }
        .frame(maxHeight: compact ? 140 : nil)
        .background(MaeveColor.surfaceRaised, in: .rect(cornerRadius: MaeveRadius.inner, style: .continuous))
    }
}

/// Editable draft on send-like approvals (SPEC §4.6; UI §2.8 `hatch_approval_message_editor`). Only `draft.editable` fields are shown.
struct DraftEditor: View {
    @Binding var draft: Draft

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("Edit before sending").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
            if editable("to", draft.to != nil) { listField("To", \.to) }
            if editable("cc", draft.cc != nil) { listField("Cc", \.cc) }
            if editable("bcc", draft.bcc != nil) { listField("Bcc", \.bcc) }
            if editable("subject", draft.subject != nil) {
                TextField("Subject", text: Binding(get: { draft.subject ?? "" }, set: { draft.subject = $0 })).cardField()
            }
            if editable("body", draft.body != nil) {
                TextEditor(text: Binding(get: { draft.body ?? "" }, set: { draft.body = $0 }))
                    .font(MaeveFont.secondary)
                    .frame(minHeight: 90, maxHeight: 220)
                    .scrollContentBackground(.hidden)
                    .padding(MaeveSpace.xs)
                    .background(MaeveColor.fillMuted, in: .rect(cornerRadius: MaeveRadius.inner, style: .continuous))
            }
        }
    }

    private func editable(_ field: String, _ present: Bool) -> Bool {
        draft.editable.map { $0.contains(field) } ?? present
    }

    private func listField(_ label: String, _ keyPath: WritableKeyPath<Draft, [String]?>) -> some View {
        TextField(label, text: Binding(
            get: { draft[keyPath: keyPath]?.joined(separator: ", ") ?? "" },
            set: { draft[keyPath: keyPath] = $0.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty } }
        ))
        .cardField()
        #if os(iOS)
        .textInputAutocapitalization(.never)
        .keyboardType(.emailAddress)
        #endif
    }
}

/// Deny with an optional note (≤ 500 chars) returned to the model as "The owner declined: <note>" (PROTOCOL §6.3).
struct DenySheet: View {
    let agentName: String
    @Binding var note: String
    let confirm: () -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                Section("Tell \(agentName) why (optional)") {
                    TextField("Note", text: $note, axis: .vertical).lineLimit(2...6)
                }
            }
            .formStyle(.maeve)
            .navigationTitle("Deny")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Deny", role: .destructive) { confirm(); dismiss() } }
            }
            .onChange(of: note) { _, value in if value.count > 500 { note = String(value.prefix(500)) } }
        }
        #if os(macOS)
        .frame(minWidth: 400, minHeight: 220)
        #endif
    }
}

/// The **Open request** sheet (SPEC §4.6; UI §2.8 `chat_inline_approval_open_request`): complete details, expanded "says",
/// attachments, tool / site / thread / goal, the rule each offered scope would create, the linked audit row, decided-by.
struct DeckRequestSheet: View {
    let approval: Approval
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var auditRow: AuditRow?
    @State private var quickLook: URL?

    private var live: Approval { model.approvals.first { $0.id == approval.id } ?? approval }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Text(live.title).font(MaeveFont.cardTitle)
                    if let summary = live.summary { Text(summary) }
                    if let asked = live.ownerAsked { LabeledContent("You asked", value: asked) }
                }
                if let says = live.maeveSays { Section("\(model.agentName) says") { Text(says) } }
                Section("Details") {
                    ApprovalDetailsView(approval: live, compact: false)
                    LabeledContent("Tool", value: live.tool)
                }
                if !live.attachments.isEmpty {
                    Section("Attachments") {
                        ForEach(live.attachments, id: \.self) { attachment in
                            Button { open(attachment) } label: { Label(attachment.name, systemImage: "paperclip") }
                        }
                    }
                }
                Section("Request") {
                    LabeledContent("Kind", value: live.kindBadge)
                    if let site = live.site { LabeledContent("Site", value: site) }
                    LabeledContent("Thread", value: model.thread(live.threadId)?.title ?? live.threadId)
                    if let goal = live.goalTitle { LabeledContent("Goal", value: goal) }
                    if let agent = live.agent { LabeledContent("Agent", value: agent.type ?? agent.id) }
                    LabeledContent("Asked", value: live.createdAt.formatted(date: .abbreviated, time: .shortened))
                    if let expires = live.expiresAt { LabeledContent("Expires", value: expires.formatted(date: .abbreviated, time: .shortened)) }
                    if live.tainted { Label("Raised from a tainted thread", systemImage: "exclamationmark.shield.fill").foregroundStyle(MaeveColor.warning) }
                }
                if !live.offer.isEmpty {
                    Section("If you allow") {
                        ForEach(live.offer, id: \.scope) { offer in LabeledContent(scopeTitle(offer.scope), value: offer.label) }
                    }
                }
                if let row = auditRow {
                    Section("Audit") {
                        LabeledContent("Decision", value: [row.decision.rawValue, row.decisionSource?.rawValue].compactMap { $0 }.joined(separator: " · "))
                        if let result = row.resultSummary { LabeledContent("Result", value: result) }
                        if let ms = row.durationMs { LabeledContent("Duration", value: Duration.milliseconds(ms).formatted(.units(allowed: [.seconds, .milliseconds], width: .narrow))) }
                    }
                }
                if live.status != .pending {
                    Section("Decision") {
                        Text(live.deckReceipt(agentName: model.agentName))
                        if let by = live.decision?.deviceName { LabeledContent("Decided by", value: by) }
                        if let note = live.decision?.note, !note.isEmpty { LabeledContent("Note", value: note) }
                    }
                }
            }
            .navigationTitle("Request")
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .task { auditRow = try? await model.api.audit(approvalId: approval.id, limit: 1).items.first }
            .quickLookPreview($quickLook)
        }
        #if os(macOS)
        .frame(minWidth: 480, minHeight: 540)
        #endif
    }

    private func scopeTitle(_ scope: Scope) -> String {
        switch scope {
        case .once: "Just once"
        case .task: live.background ? "This goal" : "This task"
        case .hour: "1 hour"
        case .always: "Always"
        case .unknown: scope.rawValue
        }
    }

    private func open(_ attachment: ApprovalAttachment) {
        guard let url = attachment.url else { return }
        Task { quickLook = try? await ServerFile.artifactOrigin(url, api: model.api, filename: attachment.name).download() }
    }
}

/// Technical detail (commands, paths, raw arguments, tool names) lives only behind this collapsed "Details" disclosure.
struct DetailsDisclosure<Content: View>: View {
    @ViewBuilder var content: Content
    @State private var open = false

    var body: some View {
        DisclosureGroup(isExpanded: $open) {
            VStack(alignment: .leading, spacing: 6) { content }
        } label: {
            Text("Details").font(MaeveFont.label).foregroundStyle(MaeveColor.textSecondary)
        }
        .disclosureGroupStyle(CardDisclosureStyle())
        .accessibilityHint(open ? "Hides the technical details" : "Shows the technical details")
    }
}

/// Plain chevron + label disclosure for content nested inside a List row.
struct CardDisclosureStyle: DisclosureGroupStyle {
    func makeBody(configuration: Configuration) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Button { withAnimation(Motion.snappy) { configuration.isExpanded.toggle() } } label: {
                HStack(spacing: 4) {
                    Image(systemName: "chevron.right").font(.system(size: 10, weight: .bold)).foregroundStyle(MaeveColor.textSecondary)
                        .rotationEffect(.degrees(configuration.isExpanded ? 90 : 0))
                    configuration.label
                }
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            if configuration.isExpanded { configuration.content }
        }
    }
}
