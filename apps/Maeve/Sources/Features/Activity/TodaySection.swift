import SwiftUI

/// "Your day" at the top of Activity (PROTOCOL §3.22 `GET /api/awareness/day`): tracked time, focus time, switches, a compact
/// timeline, top apps, today's intentions (max 3) and the focus session. The iPhone shows the Mac's day. App names come from the
/// screen: they are shown, never acted on. ActivityView loads `model.awarenessDay` and shows this only when the server has it.
struct AwarenessTodaySection: View {
    /// The dashboard shows the day as three cards: the numbers, where the time went, and the plan (intentions + focus).
    enum Part { case stats, time, plan }
    let day: AwarenessDay
    var part: Part = .stats
    @Environment(AppModel.self) private var model
    @State private var intentions = ["", "", ""]
    @State private var focusTitle = ""
    @State private var failure: String?

    private var top: [AwarenessDay.AppMinutes] { Array(day.top.prefix(5)) }

    var body: some View {
        Group {
            switch part {
            case .stats:
                HStack(spacing: MaeveSpace.m) {
                    tile("Tracked", Self.duration(day.trackedMinutes), "clock")
                    tile("Focus", Self.duration(day.focusMinutes), "scope")
                    tile("Switches", String(day.switches), "arrow.left.arrow.right")
                }
            case .time:
                VStack(alignment: .leading, spacing: MaeveSpace.m) {
                    ActivityHeader(title: "Where the time went")
                    if let first = day.spans.first, let last = day.spans.last {
                        timeline(from: first.startedAt, to: max(last.endedAt, first.startedAt.addingTimeInterval(60)))
                        VStack(spacing: MaeveSpace.s) { ForEach(top, id: \.app) { appRow($0) } }
                    } else {
                        ActivityEmpty(text: model.awarenessNow?.enabled == false ? "Awareness is off (Settings → Awareness)." : "Nothing noticed yet today.")
                    }
                }
            case .plan:
                VStack(alignment: .leading, spacing: MaeveSpace.m) {
                    ActivityHeader(title: "Today I want to")
                    ForEach(0..<3, id: \.self) { index in
                        field("Intention \(index + 1)", text: $intentions[index], submit: saveIntentions)
                    }
                    if cleaned != day.intentions {
                        Button("Save") { saveIntentions() }.buttonStyle(.capsule(.primary))
                    }
                    Spacer(minLength: 0)
                    ActivityHeader(title: "Focus")
                    focusRow
                    if let failure { Text(failure).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.danger) }
                }
            }
        }
        // only when the server's list changes, so a reload of the day never overwrites what is being typed
        .onChange(of: day.intentions, initial: true) { _, items in intentions = Array((items + ["", "", ""]).prefix(3)) }
    }

    private func tile(_ title: String, _ value: String, _ icon: String) -> some View {
        VStack(alignment: .leading, spacing: MaeveSpace.xs) {
            Label(title, systemImage: icon).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
            Text(value).font(.system(size: 26, weight: .semibold)).foregroundStyle(MaeveColor.textPrimary).monospacedDigit().lineLimit(1).minimumScaleFactor(0.6)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .softCard()
        .accessibilityElement(children: .combine)
    }

    /// One top app: its name and minutes over a bar as long as its share of the biggest one.
    private func appRow(_ item: AwarenessDay.AppMinutes) -> some View {
        let share = item.minutes / max(1, top.first?.minutes ?? 1)
        return HStack(spacing: MaeveSpace.s) {
            Text(item.app).foregroundStyle(MaeveColor.textPrimary).lineLimit(1)
            Spacer(minLength: MaeveSpace.s)
            Text(Self.duration(item.minutes)).foregroundStyle(MaeveColor.textSecondary).monospacedDigit()
        }
        .font(MaeveFont.secondary)
        .padding(.horizontal, MaeveSpace.m).frame(height: 30)
        .background(alignment: .leading) {
            GeometryReader { proxy in
                RoundedRectangle(cornerRadius: 8, style: .continuous).fill(color(item.app).opacity(0.16)).frame(width: max(8, proxy.size.width * share))
            }
        }
        .background(MaeveColor.fillMuted.opacity(0.5), in: .rect(cornerRadius: 8, style: .continuous))
        .accessibilityElement(children: .combine)
    }

    /// One bar from the first span to the last: each span in its app's colour (the dots in the list below are the legend), focus
    /// sessions as a thin line underneath. A `Canvas`, because a day can have hundreds of spans.
    private func timeline(from start: Date, to end: Date) -> some View {
        VStack(spacing: MaeveSpace.xs) {
            Canvas { context, size in
                let scale = size.width / end.timeIntervalSince(start)
                func rect(_ from: Date, _ to: Date, y: CGFloat, height: CGFloat) -> CGRect {
                    let x = max(0, from.timeIntervalSince(start) * scale)
                    return CGRect(x: x, y: y, width: max(1, min(size.width, to.timeIntervalSince(start) * scale) - x), height: height)
                }
                context.fill(Path(roundedRect: CGRect(x: 0, y: 0, width: size.width, height: 14), cornerRadius: 4), with: .color(MaeveColor.fillMuted))
                for span in day.spans {
                    context.fill(Path(rect(span.startedAt, span.endedAt, y: 0, height: 14)), with: .color(color(span.app)))
                }
                for session in day.focusSessions where session.startedAt < end {
                    context.fill(Path(rect(session.startedAt, session.endedAt ?? min(session.endsAt, .now), y: 17, height: 3)), with: .color(MaeveColor.success))
                }
            }
            .frame(height: 20)
            HStack {
                Text(start.formatted(date: .omitted, time: .shortened))
                Spacer()
                if !day.focusSessions.isEmpty { Label("Focus", systemImage: "minus").foregroundStyle(MaeveColor.success) }
                Spacer()
                Text(end.formatted(date: .omitted, time: .shortened))
            }
            .font(MaeveFont.timestamp)
            .foregroundStyle(MaeveColor.textTertiary)
            .monospacedDigit()
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Timeline from \(start.formatted(date: .omitted, time: .shortened)) to \(end.formatted(date: .omitted, time: .shortened))")
    }

    /// The five top apps get a shade of the accent, strongest first; everything else is grey.
    private func color(_ app: String) -> Color {
        guard let rank = top.firstIndex(where: { $0.app == app }) else { return MaeveColor.textTertiary.opacity(0.5) }
        return MaeveColor.accent.opacity(1 - Double(rank) * 0.18)
    }

    @ViewBuilder private var focusRow: some View {
        if let focus = model.awarenessNow?.focus, focus.endedAt == nil {
            HStack(spacing: MaeveSpace.s) {
                Text("Focus: \(focus.title) · until \(focus.endsAt.formatted(date: .omitted, time: .shortened))")
                    .font(MaeveFont.label).foregroundStyle(MaeveColor.textPrimary).lineLimit(1)
                Spacer(minLength: 0)
                Button("End focus") { run { try await model.endFocus() } }.buttonStyle(.capsule())
            }
        } else {
            HStack(spacing: MaeveSpace.xs) {
                field("Start focus on…", text: $focusTitle) { startFocus(25) }
                ForEach([25, 50, 90], id: \.self) { minutes in
                    Button("\(minutes)") { startFocus(minutes) }
                        .buttonStyle(.capsule())
                        .accessibilityLabel("Start a \(minutes) minute focus session")
                }
            }
        }
    }

    private func field(_ prompt: String, text: Binding<String>, submit: @escaping () -> Void) -> some View {
        TextField(prompt, text: text)
            .textFieldStyle(.plain)
            .font(MaeveFont.secondary)
            .foregroundStyle(MaeveColor.textPrimary)
            .padding(.horizontal, MaeveSpace.m)
            .padding(.vertical, MaeveSpace.s)
            .background(MaeveColor.fillMuted, in: .capsule)
            .onSubmit(submit)
    }

    // MARK: Actions

    private var cleaned: [String] { intentions.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty } }

    private func saveIntentions() {
        let items = cleaned
        guard items != day.intentions else { return }
        run { try await model.setIntentions(items) }
    }

    private func startFocus(_ minutes: Int) {
        let title = focusTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        focusTitle = ""
        run { try await model.startFocus(title: title.isEmpty ? "Focus" : title, minutes: minutes) }
    }

    private func run(_ work: @escaping @MainActor () async throws -> Void) {
        Task {
            do {
                try await work()
                failure = nil
            } catch {
                failure = error.localizedDescription
            }
        }
    }

    /// 38 → "38 min", 192 → "3 h 12 min".
    static func duration(_ minutes: Double) -> String {
        let total = Int(minutes.rounded())
        return total < 60 ? "\(total) min" : total % 60 == 0 ? "\(total / 60) h" : "\(total / 60) h \(total % 60) min"
    }
}
