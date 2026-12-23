import SwiftUI

// Shared by the Goals and Ideas features: labels for PROTOCOL §8.1 enums, schedule/time formatting (SPEC §8.1),
// the chip, and the empty-state sample goals (SPEC §4.10 A P1).

nonisolated extension GoalStatus {
    var displayName: String {
        switch self {
        case .active: "Active"
        case .paused: "Paused"
        case .needsYou: "Needs you"
        case .done: "Done"
        case .archived: "Archived"
        case .unknown: "—"
        }
    }
}

@MainActor extension GoalStatus {
    /// Row glyph in the rounded square.
    var symbolName: String {
        switch self {
        case .active: "target"
        case .paused: "pause.circle"
        case .needsYou: "exclamationmark.circle"
        case .done: "checkmark.circle"
        case .archived, .unknown: "archivebox"
        }
    }

    var chipColor: Color {
        switch self {
        case .active: MaeveColor.success
        case .paused: MaeveColor.textSecondary
        case .needsYou: MaeveColor.warning
        case .done: MaeveColor.accent
        case .archived, .unknown: MaeveColor.textTertiary
        }
    }
}

nonisolated extension GoalRunStatus {
    var displayName: String {
        switch self {
        case .running: "Running"
        case .completed: "Completed"
        case .failed: "Failed"
        case .deferred: "Waiting for you"
        case .skipped: "Skipped"
        case .unknown: "—"
        }
    }
}

@MainActor extension GoalRunStatus {
    var chipColor: Color {
        switch self {
        case .running: MaeveColor.accent
        case .completed: MaeveColor.success
        case .failed: MaeveColor.danger
        case .deferred: MaeveColor.warning
        case .skipped, .unknown: MaeveColor.textTertiary
        }
    }
}

nonisolated extension GoalRunTrigger {
    var displayName: String {
        switch self {
        case .schedule: "Scheduled"
        case .manual: "Run now"
        case .resume: "Resumed after approval"
        case .message: "New WhatsApp message"
        case .unknown: "—"
        }
    }
}

nonisolated extension IdeaCategory {
    /// Display order of groups (Ideas tab) and of the empty-state category chips (Goals tab).
    static let ordered: [IdeaCategory] = [.gettingStarted, .money, .health, .home, .work, .people, .travel, .admin, .learning, .fun, .unknown]

    var displayName: String {
        switch self {
        case .gettingStarted: "Getting started"
        case .money: "Money"
        case .health: "Health"
        case .home: "Home"
        case .work: "Work"
        case .people: "People"
        case .travel: "Travel"
        case .admin: "Admin"
        case .learning: "Learning"
        case .fun: "Fun"
        case .unknown: "Other"
        }
    }

    var symbolName: String {
        switch self {
        case .gettingStarted: "sparkles"
        case .money: "dollarsign.circle"
        case .health: "heart"
        case .home: "house"
        case .work: "briefcase"
        case .people: "person.2"
        case .travel: "airplane"
        case .admin: "doc.text"
        case .learning: "book"
        case .fun: "party.popper"
        case .unknown: "lightbulb"
        }
    }
}

nonisolated extension IdeaUrgency {
    var displayName: String {
        switch self {
        case .now: "Now"
        case .soon: "Soon"
        case .whenever: "Whenever"
        case .unknown: "—"
        }
    }
}

nonisolated extension DismissReason {
    var displayName: String {
        switch self {
        case .notUseful: "Not useful"
        case .alreadyDone: "Already done"
        case .later: "Later"
        case .unknown: "—"
        }
    }
}

nonisolated extension Schedule {
    /// One line for rows and pickers: "Every 30 min", "Daily at 08:00", "Weekly Mon, Wed at 09:00", "cron 0 8 * * 1-5", "Manual".
    var summary: String {
        switch self {
        case .interval(let minutes):
            switch minutes {
            case 60: "Every hour"
            case 1440: "Every day"
            default: "Every \(ScheduleTime.duration(minutes: minutes))"
            }
        case .daily(let at): "Daily at \(at)"
        case .weekly(let days, let at): "Weekly \(ScheduleTime.dayList(days)) at \(at)"
        case .cron(let expr): "cron \(expr)"
        case .manual: "Manual — only when you tap Run now"
        case .unknown(let type): type
        }
    }
}

nonisolated enum ScheduleTime {
    static func duration(minutes: Int) -> String {
        if minutes >= 1440, minutes % 1440 == 0 { let days = minutes / 1440; return days == 1 ? "1 day" : "\(days) days" }
        if minutes >= 60, minutes % 60 == 0 { let hours = minutes / 60; return hours == 1 ? "1 hour" : "\(hours) hours" }
        return "\(minutes) min"
    }

    /// `days`: 0 = Sunday (SPEC §8.1); `shortWeekdaySymbols` is Sunday-first too.
    static func dayList(_ days: [Int]) -> String {
        let symbols = Calendar.current.shortWeekdaySymbols
        let names = days.sorted().compactMap { symbols.indices.contains($0) ? symbols[$0] : nil }
        return names.isEmpty ? "(no days)" : names.joined(separator: ", ")
    }

    /// "HH:MM" wall-clock (SPEC §8.1) → a Date on today's calendar day, for `DatePicker(.hourAndMinute)`.
    static func date(from hhmm: String) -> Date {
        let parts = hhmm.split(separator: ":").compactMap { Int($0) }
        var components = Calendar.current.dateComponents([.year, .month, .day], from: .now)
        components.hour = parts.first ?? 8
        components.minute = parts.count > 1 ? parts[1] : 0
        return Calendar.current.date(from: components) ?? .now
    }

    static func hhmm(_ date: Date) -> String {
        let components = Calendar.current.dateComponents([.hour, .minute], from: date)
        return String(format: "%02d:%02d", components.hour ?? 0, components.minute ?? 0)
    }

    /// "in 2 hr." / "3 min. ago".
    static func relative(_ date: Date) -> String {
        date.formatted(.relative(presentation: .numeric, unitsStyle: .abbreviated))
    }

    static func duration(ms: Int) -> String {
        let seconds = ms / 1000
        if seconds < 60 { return "\(seconds) s" }
        if seconds < 3600 { return "\(seconds / 60) min \(seconds % 60) s" }
        return "\(seconds / 3600) h \((seconds % 3600) / 60) min"
    }
}

nonisolated extension Goal {
    var nextStep: GoalStep? { steps.first { !$0.done } }
    var doneCount: Int { steps.filter(\.done).count }
    var isRunning: Bool { runningRunId != nil }

    /// Row "next run" text (SPEC §4.10 A): "in 2 h" / "paused" / "needs you" / running.
    var nextRunText: String {
        if isRunning { return "Running…" }
        switch status {
        case .needsYou: return "Needs you"
        case .paused: return "Paused"
        case .done: return "Completed"
        case .archived: return "Archived"
        case .active, .unknown: break
        }
        if let trigger { return trigger.summary }
        if let nextRunAt { return "Next run \(ScheduleTime.relative(nextRunAt))" }
        if case .manual = schedule { return "Run now only" }
        return "Not scheduled"
    }
}

/// Small tinted capsule used for status, category and urgency chips.
struct GoalsChip: View {
    var text: String
    var color: Color = MaeveColor.textSecondary

    var body: some View {
        Text(text)
            .font(MaeveFont.timestamp.weight(.semibold))
            .lineLimit(1)
            .padding(.horizontal, 8).padding(.vertical, 3)
            .background(color.opacity(0.14), in: .capsule)
            .foregroundStyle(color)
    }
}

/// Empty-state samples (SPEC §4.10 A P1): 2 per ideas category; tapping one previews plan + schedule with Discuss / Start.
nonisolated struct GoalSample: Hashable, Identifiable, Sendable {
    var id: String { title }
    var category: IdeaCategory
    var title: String
    var steps: [String]
    var schedule: Schedule

    static let all: [GoalSample] = [
        GoalSample(category: .money, title: "Cut my subscriptions by $50/month",
                   steps: ["List every recurring charge from the last 3 months", "Flag the ones I haven't used since summer", "Show me the cancellation steps for each before touching anything"],
                   schedule: .weekly(days: [1], at: "09:00")),
        GoalSample(category: .money, title: "Keep an eye on my card for odd charges",
                   steps: ["Review new transactions", "Flag anything unfamiliar or duplicated", "Tell me only when something looks off"],
                   schedule: .daily(at: "08:00")),
        GoalSample(category: .health, title: "Train for a 10k in 12 weeks",
                   steps: ["Build a 12-week plan around three runs a week", "Put each week's runs on my calendar", "Check in on Sundays and adjust the next week"],
                   schedule: .weekly(days: [0], at: "18:00")),
        GoalSample(category: .health, title: "Wind down by 11 every night",
                   steps: ["Remind me gently at 22:30", "Ask how the week went on Sundays", "Adjust the reminders if they annoy me"],
                   schedule: .daily(at: "22:30")),
        GoalSample(category: .home, title: "Plan the week's dinners and the grocery run",
                   steps: ["Suggest five dinners from what I like", "Build the grocery list", "Show me the cart before ordering anything"],
                   schedule: .weekly(days: [6], at: "10:00")),
        GoalSample(category: .home, title: "Keep up with home maintenance",
                   steps: ["List the seasonal chores for this place", "Remind me a week before each one", "Find a pro when a job is too big"],
                   schedule: .interval(minutes: 10080)),
        GoalSample(category: .work, title: "Keep my inbox under control",
                   steps: ["Triage new mail every morning", "Draft replies for anything routine", "Show me what needs a decision"],
                   schedule: .daily(at: "08:00")),
        GoalSample(category: .work, title: "Prepare me for every meeting",
                   steps: ["Look at tomorrow's calendar each evening", "Pull the notes and threads for each meeting", "Give me a one-paragraph brief per meeting"],
                   schedule: .daily(at: "18:00")),
        GoalSample(category: .people, title: "Stay in touch with friends and family",
                   steps: ["List the people I want to keep close", "Nudge me when it has been a while", "Suggest a message or a plan"],
                   schedule: .weekly(days: [0], at: "11:00")),
        GoalSample(category: .people, title: "Never miss a birthday",
                   steps: ["Collect birthdays from my contacts and calendar", "Remind me a week before", "Suggest a gift from what I know about them"],
                   schedule: .daily(at: "09:00")),
        GoalSample(category: .travel, title: "Plan the Lisbon trip",
                   steps: ["Compare flights and pick two options", "Shortlist three places to stay", "Build a day-by-day plan and show me before booking anything"],
                   schedule: .interval(minutes: 1440)),
        GoalSample(category: .travel, title: "Watch fares for a weekend away",
                   steps: ["Track prices for the routes I care about", "Tell me when a fare drops meaningfully", "Hold the booking until I say go"],
                   schedule: .interval(minutes: 720)),
        GoalSample(category: .admin, title: "Keep my documents and renewals in order",
                   steps: ["List the documents with expiry dates", "Remind me 30 days before each renewal", "Prepare the forms when I ask"],
                   schedule: .weekly(days: [1], at: "09:00")),
        GoalSample(category: .admin, title: "File my receipts every month",
                   steps: ["Collect receipts from mail and photos", "Sort them into a monthly folder", "Produce a one-page summary"],
                   schedule: .interval(minutes: 43200)),
        GoalSample(category: .learning, title: "Learn Spanish 15 minutes a day",
                   steps: ["Pick a lesson plan that fits my level", "Send me a daily exercise", "Review my week on Sundays"],
                   schedule: .daily(at: "19:00")),
        GoalSample(category: .learning, title: "Read one book a month",
                   steps: ["Suggest the next book from what I enjoyed", "Check how it is going mid-month", "Keep notes on what I liked"],
                   schedule: .weekly(days: [3], at: "20:00")),
        GoalSample(category: .fun, title: "Find something to do every weekend",
                   steps: ["Look at events and places nearby", "Pick three options for the weekend", "Book when I pick one"],
                   schedule: .weekly(days: [4], at: "17:00")),
        GoalSample(category: .fun, title: "Plan a monthly dinner with friends",
                   steps: ["Find a date that works for everyone", "Shortlist restaurants", "Reserve once I confirm"],
                   schedule: .interval(minutes: 43200)),
    ]

    static var categories: [IdeaCategory] { IdeaCategory.ordered.filter { category in all.contains { $0.category == category } } }
}

/// Category chips → samples; `compact` is the "Add another" variant shown under a non-empty list.
/// The caller puts it in a card; picked samples are rows with a hairline between them.
struct GoalSamplesView: View {
    var compact: Bool
    var onPick: (GoalSample) -> Void
    @State private var category: IdeaCategory?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(alignment: .leading, spacing: MaeveSpace.m) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: MaeveSpace.s) {
                    ForEach(GoalSample.categories, id: \.self) { item in
                        let selected = category == item
                        Button {
                            withAnimation(Motion.respecting(reduceMotion, Motion.snappy) ?? Motion.gentle) { category = selected ? nil : item }
                        } label: {
                            Label(item.displayName, systemImage: item.symbolName)
                                .font(MaeveFont.label)
                                .padding(.horizontal, 12).padding(.vertical, 7)
                                .background(selected ? MaeveColor.accent : MaeveColor.fillMuted, in: .capsule)
                                .foregroundStyle(selected ? Color.white : MaeveColor.textPrimary)
                                .contentShape(.capsule)
                        }
                        .buttonStyle(.pressable)
                        .accessibilityAddTraits(selected ? .isSelected : [])
                    }
                }
            }
            if let category {
                VStack(spacing: 0) {
                    ForEach(GoalSample.all.filter { $0.category == category }) { sample in
                        Button { onPick(sample) } label: {
                            HStack(spacing: MaeveSpace.m) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(sample.title).font(MaeveFont.cardTitle).foregroundStyle(MaeveColor.textPrimary).multilineTextAlignment(.leading)
                                    Text("\(sample.steps.count) steps · \(sample.schedule.summary)").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
                                }
                                Spacer()
                                Image(systemName: "chevron.right").font(.system(size: 12, weight: .semibold)).foregroundStyle(MaeveColor.textTertiary)
                            }
                            .padding(MaeveSpace.m)
                            .contentShape(.rect)
                        }
                        .buttonStyle(.pressable)
                    }
                }
                .background(MaeveColor.fillMuted, in: .rect(cornerRadius: MaeveRadius.inner, style: .continuous))
                .transition(Motion.appear(reduceMotion: reduceMotion))
            } else if !compact {
                Text("Pick a category to see a few sample goals.").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
            }
        }
    }
}

/// Sample preview (`goals_null_state_sample_card_click`): plan steps + schedule, Discuss / Start.
struct GoalSamplePreview: View {
    @Environment(\.dismiss) private var dismiss
    let sample: GoalSample
    var onDiscuss: () -> Void
    var onStart: () -> Void

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text(sample.title).font(.title3.weight(.semibold))
                    GoalsChip(text: sample.category.displayName, color: MaeveColor.accent)
                }
                Section("Plan") {
                    ForEach(Array(sample.steps.enumerated()), id: \.offset) { index, step in
                        Text("\(index + 1). \(step)")
                    }
                }
                Section("Schedule") { Text(sample.schedule.summary) }
                Section {
                    HStack {
                        Button("Discuss") { onDiscuss(); dismiss() }.buttonStyle(.capsule(.secondary))
                        Button("Start") { onStart(); dismiss() }.buttonStyle(.capsule(.primary))
                    }
                }
            }
            .formStyle(.maeve)
            .navigationTitle("Sample goal")
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } } }
        }
        #if os(macOS)
        .frame(minWidth: 440, minHeight: 420)
        #endif
    }
}
