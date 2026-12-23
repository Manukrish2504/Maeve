import SwiftUI

/// Timeline (SPEC §4.14; UI §3.2 `timeline_impression`, `timeline_task_expand_click`): audit rows newest first, grouped by day.
/// Row = decision icon, tool line, thread or goal name · decision, time; expand → input summary, result summary, duration, decision
/// source, agent badge. Live rows come from `model.audit` (`audit` events upsert by id); filtered and older pages are fetched here.
/// `byDay: true` (status panel) drops the "Timeline" title and uses the day names ("Today", "Yesterday") as the headers.
struct TimelineSection: View {
    var filter: ActivityFilter? = nil
    var todayOnly = false
    var byDay = false
    @Environment(AppModel.self) private var model
    @State private var fetched: [AuditRow] = []
    @State private var nextBefore: String?
    @State private var hasMore = false
    @State private var loading = false
    @State private var expanded: Set<String> = []
    @State private var failure: String?

    private var rows: [AuditRow] {
        var seen = Set<String>()
        return (model.audit + fetched)
            .filter { seen.insert($0.id).inserted }
            .filter { filter?.matches($0) ?? true }
            .filter { !todayOnly || Calendar.current.isDateInToday($0.ts) }
            .sorted { $0.ts > $1.ts }
    }

    private var days: [(day: Date, rows: [AuditRow])] {
        let grouped = Dictionary(grouping: rows) { Calendar.current.startOfDay(for: $0.ts) }
        return grouped.keys.sorted(by: >).map { (day: $0, rows: grouped[$0] ?? []) }
    }

    var body: some View {
        LazyVStack(alignment: .leading, spacing: MaeveSpace.m) {
            if !byDay || rows.isEmpty { ActivityHeader(title: todayOnly || byDay ? "Today" : "Timeline") }
            if rows.isEmpty {
                ActivityEmpty(text: loading ? "Loading…" : (todayOnly ? "Nothing yet today." : "No activity yet."))
            }
            ForEach(days, id: \.day) { group in
                if byDay {
                    ActivityHeader(title: dayTitle(group.day)).padding(.top, group.day == days.first?.day ? 0 : MaeveSpace.s)
                } else if !todayOnly {
                    Text(dayTitle(group.day)).font(MaeveFont.label).foregroundStyle(MaeveColor.textSecondary).padding(.top, MaeveSpace.xs)
                        .accessibilityAddTraits(.isHeader)
                }
                ForEach(group.rows) { row in
                    TimelineRow(row: row, expanded: expanded.contains(row.id)) {
                        withAnimation(Motion.gentle) {
                            if expanded.contains(row.id) { expanded.remove(row.id) } else { expanded.insert(row.id) }
                        }
                    }
                }
            }
            if let failure { ActivityError(text: failure) { Task { await loadFirstPage() } } }
            if !todayOnly, hasMore, !rows.isEmpty {
                Button(loading ? "Loading…" : "Load older") { Task { await loadMore() } }
                    .buttonStyle(.capsule())
                    .disabled(loading)
            }
        }
        .task(id: filter) { await loadFirstPage() }
    }

    private func dayTitle(_ day: Date) -> String {
        if Calendar.current.isDateInToday(day) { return "Today" }
        if Calendar.current.isDateInYesterday(day) { return "Yesterday" }
        return day.formatted(.dateTime.weekday(.wide).month(.abbreviated).day())
    }

    /// The server page carries the opaque cursor the model's own load discards, so the timeline fetches its own first page.
    private func loadFirstPage() async {
        loading = true
        defer { loading = false }
        do {
            let page = try await model.api.audit(threadId: filter?.threadId, goalId: filter?.goalId)
            fetched = page.items
            nextBefore = page.nextBefore
            hasMore = page.hasMore ?? false
            failure = nil
            if Credentials.setting("MAEVE_EXPAND_ACTIVITY") != nil, let first = rows.first { expanded.insert(first.id) }   // dev shortcut: screenshots of an expanded row
        } catch {
            failure = error.localizedDescription
        }
    }

    private func loadMore() async {
        guard let before = nextBefore, !loading else { return }
        loading = true
        defer { loading = false }
        do {
            let page = try await model.api.audit(threadId: filter?.threadId, goalId: filter?.goalId, before: before)
            fetched += page.items
            nextBefore = page.nextBefore
            hasMore = page.hasMore ?? false
        } catch {
            failure = error.localizedDescription
        }
    }
}

struct TimelineRow: View {
    let row: AuditRow
    let expanded: Bool
    let toggle: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: MaeveSpace.s) {
            Button(action: toggle) {
                ActivityRow(icon: decision.icon, tint: decision.tint, title: row.line ?? Self.humanTool(row.tool),
                            subtitle: [row.goalTitle ?? row.threadTitle ?? row.threadId, decision.title].compactMap { $0 }.joined(separator: " · "),
                            time: row.ts.formatted(date: .omitted, time: .shortened), titleLines: expanded ? nil : 2) {
                    if row.injectionFlag || row.tainted {
                        Image(systemName: "exclamationmark.shield.fill").foregroundStyle(MaeveColor.warning)
                            .accessibilityLabel("Content tried to steer the agent")
                    }
                }
            }
            .buttonStyle(.pressable)
            .accessibilityValue(expanded ? "Expanded" : "Collapsed")
            if expanded {
                // the friendly title stays the row; raw input/result, the tool and the decision source live only here, under "Details"
                VStack(alignment: .leading, spacing: MaeveSpace.xs) {
                    Text("Details").font(MaeveFont.label).foregroundStyle(MaeveColor.textSecondary)
                    detail("Decision", decisionText)
                    if let ms = row.durationMs { detail("Took", Duration.milliseconds(ms).formatted(.units(allowed: [.minutes, .seconds, .milliseconds], width: .narrow))) }
                    detail("Site", row.site)
                    detail("Input", row.inputSummary)
                    detail("Result", row.resultSummary)
                    detail("Tool", row.tool)
                    if row.agentId != nil {
                        Label("Helper agent", systemImage: "person.2")
                            .padding(.horizontal, MaeveSpace.s).padding(.vertical, 2)
                            .background(MaeveColor.surfaceRaised, in: .capsule)
                    }
                    if row.injectionFlag {
                        Label("Content tried to steer the agent", systemImage: "exclamationmark.shield.fill").foregroundStyle(MaeveColor.warning)
                    }
                }
                .font(MaeveFont.timestamp)
                .foregroundStyle(MaeveColor.textPrimary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .innerBox()
                .padding(.leading, 44)
                .transition(.opacity)
            }
        }
    }

    private var decision: (title: String, icon: String, tint: Color) {
        if row.ok == false { return ("Failed", "exclamationmark.circle", MaeveColor.danger) }
        switch row.decision {
        case .allow: return ("Allowed", "checkmark.circle", MaeveColor.textPrimary)
        case .ask: return ("Asked", "questionmark.circle", MaeveColor.warning)
        case .deny: return ("Denied", "xmark.circle", MaeveColor.danger)
        case .defer: return ("Deferred", "clock", MaeveColor.textSecondary)
        case .unknown: return (row.decision.rawValue, "circle", MaeveColor.textSecondary)
        }
    }

    /// "Allowed automatically", "Allowed by you", "Denied — protected" … instead of `allow · gate_allow`.
    private var decisionText: String {
        let how: String? = switch row.decisionSource {
        case .gateRead?, .gateAllow?: "automatically"
        case .gateRule?: "by your rule"
        case .gateGrant?, .ownerOnce?, .ownerScope?: "by you"
        case .ownerDeny?: "by you"
        case .hardDeny?, .ruleDeny?: "by a safety rule"
        case .expired?: "(expired)"
        case .cancelled?: "(cancelled)"
        case .server?: "automatically"
        default: nil
        }
        return [decision.title, how].compactMap { $0 }.joined(separator: " ")
    }

    @ViewBuilder private func detail(_ label: String, _ value: String?) -> some View {
        if let value, !value.isEmpty {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(label).foregroundStyle(MaeveColor.textSecondary).frame(minWidth: 56, alignment: .leading)
                Text(value).textSelection(.enabled)
            }
        }
    }

    /// Fallback row title when an old row has no `line`: `mcp__claude.ai Gmail__send_message` → "Using Gmail", `Bash` → "Working on your Mac".
    static func humanTool(_ tool: String) -> String {
        let parts = tool.components(separatedBy: "__")
        if parts.count >= 3, parts[0] == "mcp" {
            let server = parts[1].replacingOccurrences(of: "claude.ai ", with: "").replacingOccurrences(of: "_", with: " ")
            return server == "maeve" ? "Working…" : "Using \(server)…"
        }
        switch tool {
        case "Bash": return "Working on your Mac…"
        case "Read", "Glob", "Grep": return "Looking through files…"
        case "Write", "Edit": return "Writing things down…"
        case "WebSearch", "WebFetch": return "Searching the web…"
        default: return "Working…"
        }
    }
}
