#if os(macOS)
import EventKit
import Foundation

/// Reads the system calendar store (EventKit: iCloud, Google, anything added to Calendar) and sends the next day and a half of timed
/// events to Maeve Core, for the meeting nudge and the morning brief. Core itself can only ask the Calendar app, which opens it.
/// Sent every 5 minutes and on every calendar change. Asks for calendar access once, when awareness is on.
@MainActor
final class CalendarFeed {
    static let shared = CalendarFeed()

    private let store = EKEventStore()
    private weak var model: AppModel?
    private var timer: Timer?
    private var sentAt = Date.distantPast
    private var asked = false

    func start(model: AppModel) {
        guard timer == nil else { return }
        self.model = model
        NotificationCenter.default.addObserver(forName: .EKEventStoreChanged, object: store, queue: .main) { _ in
            Task { @MainActor in await CalendarFeed.shared.send(force: true) }
        }
        // Ticks every 30 s so the first snapshot goes out soon after the app connects; sends every 5 minutes after that.
        let timer = Timer.scheduledTimer(withTimeInterval: 30, repeats: true) { _ in Task { @MainActor in await CalendarFeed.shared.send() } }
        timer.tolerance = 5
        self.timer = timer
    }

    private func send(force: Bool = false) async {
        guard let model, model.connectionState == .connected, let awareness = model.settings?.awareness, awareness.enabled, !awareness.isPaused,
              force || Date.now.timeIntervalSince(sentAt) >= 290 else { return }
        switch EKEventStore.authorizationStatus(for: .event) {
        case .fullAccess: break
        case .notDetermined:
            guard !asked else { return }
            asked = true
            store.requestFullAccessToEvents { granted, _ in
                if granted { Task { @MainActor in await CalendarFeed.shared.send(force: true) } }
            }
            return
        default: return   // denied: Core falls back to the Calendar app, and only while it is open
        }
        let events = store.events(matching: store.predicateForEvents(withStart: .now, end: .now.addingTimeInterval(36 * 3600), calendars: nil))
            .filter { !$0.isAllDay }
            .prefix(200)
            .map { CalendarFeedEvent(id: "\($0.eventIdentifier ?? "")@\($0.startDate.timeIntervalSince1970)", title: $0.title ?? "Event", start: $0.startDate) }
        sentAt = .now
        do { try await model.api.putCalendarFeed(Array(events)) } catch { sentAt = .distantPast }   // try again on the next tick (a 404 from an old server included)
    }
}
#endif
