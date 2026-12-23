import SwiftUI

/// Activity filter (SPEC §4.14 "Filter by thread or goal"): everything, one thread, or one goal.
enum ActivityFilter: Hashable {
    case thread(String)
    case goal(String)

    var threadId: String? { if case .thread(let id) = self { id } else { nil } }
    var goalId: String? { if case .goal(let id) = self { id } else { nil } }

    func matches(_ row: AuditRow) -> Bool {
        switch self {
        case .thread(let id): row.threadId == id
        case .goal(let id): row.goalId == id
        }
    }

    func matches(_ approval: Approval) -> Bool {
        switch self {
        case .thread(let id): approval.threadId == id || approval.cardThreadId == id
        case .goal(let id): approval.goalId == id
        }
    }

    func matches(_ goal: Goal) -> Bool {
        switch self {
        case .thread(let id): goal.threadId == id
        case .goal(let id): goal.id == id
        }
    }
}

/// Activity tab (SPEC §4.14; UI §3, §20.7): Usage header · Clear-warning banners · Needs you (approval deck + collapsed Decided)
/// · Upcoming (next goal runs + follow-ups) · Timeline (audit rows newest first, grouped by day). Everything derives from
/// AppModel state, so `audit`, `approval.*`, `goal.*` events update it live. Layout: a centred 720 pt column on `surface`.
struct ActivityView: View {
    @Environment(AppModel.self) private var model
    @State private var filter: ActivityFilter?
    @State private var focusApproval: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: MaeveSpace.m) {
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Activity").font(MaeveFont.title).foregroundStyle(MaeveColor.textPrimary)
                            .accessibilityAddTraits(.isHeader)
                        Text(Date.now.formatted(.dateTime.weekday(.wide).day().month(.wide))).font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary)
                    }
                    Spacer()
                    ActivityFilterMenu(filter: $filter)
                        .menuStyle(.button).menuIndicator(.hidden).buttonStyle(.icon(size: 36))
                        .fixedSize()
                }
                .padding(.bottom, MaeveSpace.s)
                UsageHeader()
                TaintBanners(threadId: filter?.threadId)
                if let filter { filterChip(filter) }
                if filter == nil, let day = model.awarenessDay {
                    AwarenessTodaySection(day: day, part: .stats)
                    pair { AwarenessTodaySection(day: day, part: .time).dashCard() } second: { AwarenessTodaySection(day: day, part: .plan).dashCard() }
                }
                pair { NeedsYouSection(filter: filter, focus: $focusApproval).dashCard() } second: { UpcomingSection(filter: filter, limit: 10).dashCard() }
                TimelineSection(filter: filter).dashCard()
            }
            .frame(maxWidth: 1040, alignment: .leading)
            .padding(.horizontal, MaeveSpace.xl)
            .padding(.top, MaeveSpace.xl)
            .padding(.bottom, MaeveSpace.l)
            .frame(maxWidth: .infinity)
        }
        .background { MaeveBackdrop() }
        .navigationTitle("Activity")
        #if os(iOS)
        .toolbarVisibility(.hidden, for: .navigationBar)
        #endif
        .task {
            await model.loadApprovals(status: "all")
            if model.audit.isEmpty { await model.loadAudit() }
        }
        .task(id: model.awarenessNow) { await model.loadAwarenessDay() }   // the line changes at most every 30 s
        .onAppear { consumeDeepLink() }
        .onChange(of: model.deepLink) { _, _ in consumeDeepLink() }
    }

    /// Two cards side by side when there is room (Mac, iPad), stacked on a phone or a narrow window.
    private func pair(@ViewBuilder _ first: () -> some View, @ViewBuilder second: () -> some View) -> some View {
        let a = first(), b = second()
        return ViewThatFits(in: .horizontal) {
            HStack(alignment: .top, spacing: MaeveSpace.m) { a.frame(minWidth: 320); b.frame(minWidth: 320) }
            VStack(spacing: MaeveSpace.m) { a; b }
        }
    }

    private func filterChip(_ filter: ActivityFilter) -> some View {
        HStack(spacing: MaeveSpace.s) {
            Label(filterTitle(filter), systemImage: "line.3.horizontal.decrease.circle.fill")
                .font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary).lineLimit(1)
            Spacer(minLength: MaeveSpace.s)
            Button("Show everything") { self.filter = nil }.buttonStyle(.capsule())
        }
        .innerBox(padding: MaeveSpace.s)
    }

    private func filterTitle(_ filter: ActivityFilter) -> String {
        switch filter {
        case .thread(let id): "Thread: \(model.thread(id)?.title ?? id)"
        case .goal(let id): "Goal: \(model.goals.first { $0.id == id }?.title ?? id)"
        }
    }

    /// Notification taps for approvals land here (AppModel.open → Activity); inputs go on to their thread's card.
    private func consumeDeepLink() {
        guard let ref = model.deepLink, ref.approvalId != nil || ref.inputId != nil else { return }
        model.deepLink = nil
        if let inputId = ref.inputId {
            if let input = model.inputs.first(where: { $0.id == inputId }) { model.select(thread: input.threadId) }
            return
        }
        focusApproval = ref.approvalId
    }
}

extension View {
    /// A dashboard card: full width, content at the top, the soft card look.
    fileprivate func dashCard() -> some View {
        frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading).softCard()
    }
}

// MARK: - Shared row pieces (Activity tab and status panel)

/// Section / day header ("Today", "Upcoming").
struct ActivityHeader: View {
    let title: String
    var body: some View {
        Text(title).font(MaeveFont.bodyEmphasized).foregroundStyle(MaeveColor.textPrimary)
            .accessibilityAddTraits(.isHeader)
    }
}

/// Empty / loading line under a header.
struct ActivityEmpty: View {
    let text: String
    var body: some View {
        Text(text).font(MaeveFont.secondary).foregroundStyle(MaeveColor.textTertiary)
    }
}

/// Inline error with a Retry capsule (status panel error state, ref 4).
struct ActivityError: View {
    let text: String
    let retry: () -> Void
    var body: some View {
        VStack(alignment: .leading, spacing: MaeveSpace.s) {
            Text(text).font(MaeveFont.secondary).foregroundStyle(MaeveColor.danger)
            Button("Retry", action: retry).buttonStyle(.capsule())
        }
    }
}

/// Ref 3 activity row: an icon in a 32 pt rounded square, a semibold title, a secondary subtitle and a tertiary time.
struct ActivityRow<Accessory: View>: View {
    let icon: String
    var tint: Color = MaeveColor.textPrimary
    let title: String
    var subtitle: String? = nil
    var time: String? = nil
    var titleLines: Int? = 2
    @ViewBuilder var accessory: Accessory

    var body: some View {
        HStack(alignment: .top, spacing: MaeveSpace.m) {
            Image(systemName: icon)
                .font(.system(size: 16))
                .foregroundStyle(tint)
                .frame(width: 32, height: 32)
                .background(MaeveColor.fillMuted, in: .rect(cornerRadius: 8, style: .continuous))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(MaeveFont.cardTitle).foregroundStyle(MaeveColor.textPrimary).lineLimit(titleLines)
                if let subtitle, !subtitle.isEmpty {
                    Text(subtitle).font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary).lineLimit(2)
                }
                if let time { Text(time).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textTertiary).monospacedDigit() }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            accessory
        }
        .contentShape(.rect)
    }
}

extension ActivityRow where Accessory == EmptyView {
    init(icon: String, tint: Color = MaeveColor.textPrimary, title: String, subtitle: String? = nil, time: String? = nil, titleLines: Int? = 2) {
        self.init(icon: icon, tint: tint, title: title, subtitle: subtitle, time: time, titleLines: titleLines) { EmptyView() }
    }
}

/// Thread / goal filter menu.
struct ActivityFilterMenu: View {
    @Binding var filter: ActivityFilter?
    @Environment(AppModel.self) private var model

    var body: some View {
        Menu {
            Button("Everything") { filter = nil }
            Section("Threads") {
                ForEach(model.threads) { thread in Button(thread.title) { filter = .thread(thread.id) } }
            }
            Section("Goals") {
                ForEach(model.goals.filter { $0.kind == .goal }) { goal in Button(goal.title) { filter = .goal(goal.id) } }
            }
        } label: {
            Label("Filter", systemImage: filter == nil ? "line.3.horizontal.decrease.circle" : "line.3.horizontal.decrease.circle.fill")
        }
    }
}

/// Usage line from `GET /api/status.rate_limit` (SPEC §4.14; UI §8.14 `settings_usage_impression`, §3.7 `status_limit_reached_impression`).
struct UsageHeader: View {
    @Environment(AppModel.self) private var model

    private var rate: RateLimit? { model.status?.rateLimit }
    private var limitReached: Bool { rate?.status == .rejected }

    var body: some View {
        if let text {
            let label = Label("Usage", systemImage: limitReached ? "exclamationmark.triangle.fill" : "gauge.with.dots.needle.33percent")
                .foregroundStyle(MaeveColor.textSecondary)
            let value = Text(text).foregroundStyle(limitReached ? MaeveColor.danger : MaeveColor.textPrimary)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: MaeveSpace.s) { label; Spacer(minLength: MaeveSpace.s); value.lineLimit(1) }
                VStack(alignment: .leading, spacing: 2) { label; value }
            }
            .font(MaeveFont.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .innerBox()
            .accessibilityElement(children: .combine)
        }
    }

    private var text: String? {
        guard let rate else { return nil }
        let resets = rate.resetsAt.map { "resets \($0.formatted(date: .omitted, time: .shortened))" }
        if limitReached { return "Limit reached" + (resets.map { " — \($0)" } ?? "") }
        guard let utilization = rate.utilization else { return nil }
        let window: String = switch rate.type {
        case "five_hour"?: "5-hour"
        case "seven_day"?: "7-day"
        case let type?: type.replacingOccurrences(of: "_", with: " ")
        case nil: "usage"
        }
        return "\(Int((utilization * 100).rounded())) % of the \(window) window" + (resets.map { " · \($0)" } ?? "")
    }
}

/// "Clear warning" for tainted threads (SPEC §4.14, §6.7: `POST /api/threads/:id/clear-taint`).
struct TaintBanners: View {
    var threadId: String? = nil
    @Environment(AppModel.self) private var model

    var body: some View {
        ForEach(model.threads.filter { $0.tainted && (threadId == nil || $0.id == threadId) }) { thread in
            VStack(alignment: .leading, spacing: MaeveSpace.s) {
                Label("\(thread.title) read content that tried to steer \(model.agentName). Sends, purchases and deletes ask again until you clear this.",
                      systemImage: "exclamationmark.shield.fill")
                    .font(MaeveFont.secondary)
                    .foregroundStyle(MaeveColor.textPrimary)
                    .labelStyle(TintedIconLabelStyle(tint: MaeveColor.warning))
                Button("Clear warning") { Task { try? await model.clearTaint(thread.id) } }
                    .buttonStyle(.capsule())
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .innerBox()
        }
    }
}

/// A label whose icon carries a status tint while the text keeps the primary colour.
private struct TintedIconLabelStyle: LabelStyle {
    let tint: Color
    func makeBody(configuration: Configuration) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: MaeveSpace.s) {
            configuration.icon.foregroundStyle(tint)
            configuration.title
        }
    }
}
