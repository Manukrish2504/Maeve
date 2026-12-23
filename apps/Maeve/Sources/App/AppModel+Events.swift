import Foundation

// PROTOCOL §7: every server → client event applied to AppModel state.
extension AppModel {
    func apply(_ frame: ServerFrame) {
        switch frame.event {
        case .hello(let hello):
            self.hello = hello
            settings = hello.settings
            channels = hello.channels
            mascot = hello.mascot
            replaying = hello.replay != .none
            // First connect of this identity, or §5.3 `reset` (cursor too old / new epoch): refetch everything over HTTP.
            if !fetchedOnce || hello.replay == .reset {
                fetchedOnce = true
                Task { await refetchAll() }
            }
            sendViewing()
            registerPushToken()
        case .replayDone:
            replaying = false
        case .ack, .pong:
            break
        case .error(let error):
            lastError = error
        case .serverStatus(let notice):
            serverNotice = notice
            if let rateLimit = notice.rateLimit { status?.rateLimit = rateLimit }
            if notice.kind == .reset { Task { await refetchAll() } }
        case .threadCreated(let thread), .threadUpdated(let thread):
            upsert(thread: thread)
        case .threadDeleted(let id):
            threads.removeAll { $0.id == id }
            messages[id] = nil
            loadedThreads.remove(id)
            if selectedThreadId == id { select(thread: "main") }
            #if os(macOS)
            MaeveControl.shared.threadDeleted(id)
            #endif
        case .messageCreated(let message):
            insert(message: message)
        case .messageDelta(let delta):
            guard let index = index(of: delta.messageId, in: delta.threadId), messages[delta.threadId]?[index].status == .streaming else { return }
            messages[delta.threadId]?[index].text += delta.text
        case .messageCompleted(let message):
            insert(message: message)
            #if os(macOS)
            MaeveControl.shared.completed(message)
            #endif
        case .messageUpdated(let message):
            insert(message: message)
        case .messageDeleted(let deleted):
            messages[deleted.threadId]?.removeAll { $0.id == deleted.id }
        case .cardUpdated(let update):
            if let index = index(of: update.messageId, in: update.threadId) { messages[update.threadId]?[index].cards = [update.card] }
        case .turnStarted(let turn):
            turns[turn.threadId] = turn
        case .turnCompleted(let turn):
            turns[turn.threadId] = nil
            lastTurn[turn.threadId] = turn
            activity[turn.threadId] = nil
            computerThreads.remove(turn.threadId)
            #if os(macOS)
            ControlPointer.shared.turnEnded(turn.threadId)
            #endif
        case .activity(let event):
            activity[event.threadId] = event.line == nil ? nil : event
            #if os(macOS)
            ControlPointer.shared.apply(event)
            MaeveControl.shared.activity(event)
            #endif
            if event.phase == .start, let tool = event.tool, tool.hasPrefix("mcp__computer__") {
                computerThreads.insert(event.threadId)
                if tool != "mcp__computer__declare_purchase" { computerOnIPhone = tool.hasPrefix("mcp__computer__iphone_") }
            }
        case .mascot(let event):
            mascot = event.state
            mascotReason = event.reason
            if let celebrate = event.celebrate, celebrate.threadId == viewingThreadId { celebrateCount += 1 }
        case .approvalRequested(let approval), .approvalResolved(let approval):
            upsert(approval: approval)
        case .inputRequested(let input), .inputResolved(let input):
            upsert(input: input)
        case .notification(let notification):
            notifications.insert(notification, at: 0)
            if notifications.count > 200 { notifications.removeLast() }
            deliver(notification)
        case .audit(let row):
            if let index = audit.firstIndex(where: { $0.id == row.id }) { audit[index] = row } else { audit.insert(row, at: 0) }
        case .goalUpdated(let goal):
            upsert(goal: goal)
        case .goalDeleted(let id):
            goals.removeAll { $0.id == id }
        case .goalRunUpdated(let run):
            upsert(run: run)
        case .ideaCreated(let idea), .ideaUpdated(let idea):
            if let index = ideas.firstIndex(where: { $0.id == idea.id }) { ideas[index] = idea } else { ideas.insert(idea, at: 0) }
        case .ideasBatch(let batch):
            ideasBatch = batch
        case .artifactCreated(let artifact), .artifactUpdated(let artifact):
            upsert(artifact: artifact)
        case .artifactDeleted(let id):
            if let index = artifacts.firstIndex(where: { $0.id == id }) {
                artifacts[index].deletedAt = artifacts[index].deletedAt ?? .now
                upsert(artifact: artifacts[index])
            }
        case .browserStatus(let browserStatus):
            browser = browserStatus
        case .settingsUpdated(let updated):
            let modelChanged = settings?.model != updated.model
            settings = updated
            if modelChanged { Task { await loadStatus() } }   // `status.model` follows the switch
            Task { await loadModels() }   // the list belongs to whichever account is signed in: a switch made on another device changes it here too
        case .connectorsUpdated(let items):
            connectors = items
        case .channelUpdated(let channel):
            if let index = channels.firstIndex(where: { $0.channel == channel.channel }) { channels[index] = channel } else { channels.append(channel) }
        case .secretsUpdated(let items):
            secrets = items
        case .skillsUpdated(let items):
            skills = items
        case .ruleCreated(let rule):
            if let index = rules.firstIndex(where: { $0.id == rule.id }) { rules[index] = rule } else { rules.insert(rule, at: 0) }
        case .ruleDeleted(let id):
            rules.removeAll { $0.id == id }
        case .devicePaired(let device):
            if let index = devices.firstIndex(where: { $0.id == device.id }) { devices[index] = device } else { devices.append(device) }
        case .deviceRemoved(let id):
            devices.removeAll { $0.id == id }
        case .memoryUpdated(let file):
            if let index = memoryFiles.firstIndex(where: { $0.name == file.name }) { memoryFiles[index] = file } else { memoryFiles.append(file) }
        case .awarenessUpdated(let now):
            awarenessNow = now
        case .unknown:
            break
        }
    }

    // MARK: Upserts

    /// §3.2 order: `main` first, then pinned, then by `last_message_at` desc.
    func upsert(thread: ChatThread) {
        if let index = threads.firstIndex(where: { $0.id == thread.id }) { threads[index] = thread } else { threads.append(thread) }
        threads.sort { a, b in
            if (a.kind == .main) != (b.kind == .main) { return a.kind == .main }
            if a.pinned != b.pinned { return a.pinned }
            return (a.lastMessageAt ?? a.createdAt) > (b.lastMessageAt ?? b.createdAt)
        }
    }

    /// Replaces by id, reconciles an optimistic owner bubble by `client_id`, else appends.
    func insert(message: Message) {
        var list = messages[message.threadId] ?? []
        if let index = list.firstIndex(where: { $0.id == message.id || (message.clientId != nil && $0.id == message.clientId) }) {
            list[index] = message
        } else {
            list.append(message)
        }
        messages[message.threadId] = list
    }

    func index(of messageId: String, in threadId: String) -> Int? {
        messages[threadId]?.firstIndex { $0.id == messageId }
    }

    /// Keeps the approvals list and the approval/checkout card inside its message in sync (the app updates cards by `approval.id`, §7.3).
    func upsert(approval: Approval) {
        if let index = approvals.firstIndex(where: { $0.id == approval.id }) { approvals[index] = approval } else { approvals.insert(approval, at: 0) }
        replaceCards { card in
            switch card {
            case .approval(let old) where old.id == approval.id: .approval(approval)
            case .checkout(let old) where old.id == approval.id: .checkout(approval)
            default: nil
            }
        }
        updateBadge()
    }

    func upsert(input: InputRequest) {
        if let index = inputs.firstIndex(where: { $0.id == input.id }) { inputs[index] = input } else { inputs.insert(input, at: 0) }
        replaceCards { card in
            if case .needsInput(let old) = card, old.id == input.id { return .needsInput(input) }
            return nil
        }
    }

    func upsert(artifact: Artifact) {
        if let index = artifacts.firstIndex(where: { $0.id == artifact.id }) { artifacts[index] = artifact } else { artifacts.insert(artifact, at: 0) }
        replaceCards { card in
            if case .artifact(let old) = card, old.id == artifact.id { return .artifact(artifact) }
            return nil
        }
    }

    func upsert(goal: Goal) {
        if let index = goals.firstIndex(where: { $0.id == goal.id }) { goals[index] = goal } else { goals.append(goal) }
    }

    /// Goal id → runs, newest first; also used for the run returned by `POST /run` and `/stop` (§3.7).
    func upsert(run: GoalRun) {
        var runs = goalRuns[run.goalId] ?? []
        if let index = runs.firstIndex(where: { $0.id == run.id }) { runs[index] = run } else { runs.insert(run, at: 0) }
        goalRuns[run.goalId] = runs
    }

    /// Rewrites every card for which `transform` returns a replacement (live re-embedding of approvals, inputs, artifacts).
    private func replaceCards(_ transform: (Card) -> Card?) {
        for (threadId, list) in messages {
            var changed = false
            var updated = list
            for (index, message) in list.enumerated() where !message.cards.isEmpty {
                let cards = message.cards.map { transform($0) ?? $0 }
                if cards != message.cards { updated[index].cards = cards; changed = true }
            }
            if changed { messages[threadId] = updated }
        }
    }

    // MARK: Notifications (SPEC §4.13, PROTOCOL §6.4)

    /// Mac: always, except for the thread being viewed; iOS: only while backgrounded, and not at all once APNs delivers
    /// (the server pushes to a backgrounded iPhone; a local copy would duplicate it). `settings.notifications == false`
    /// silences everything but approvals.
    func deliver(_ notification: MaeveNotification) {
        if settings?.notifications == false, notification.source != .approval { return }
        if isForeground, let threadId = notification.threadId, threadId == viewingThreadId, !notification.id.hasPrefix("n-test-") { return }
        #if os(iOS)
        guard !isForeground, !pushActive else { return }
        #endif
        Task { await NotificationDelegate.post(notification) }
    }

    /// iOS: the server holds an APNs key and this phone's token, so pushes reach it even while iOS has suspended the app.
    var pushActive: Bool { pushTokenRegistered && status?.push?.key == true }

    /// iOS: hand the APNs token to the server (on every token callback and every `hello`; idempotent).
    func registerPushToken() {
        #if os(iOS)
        guard let pushToken, hasCredentials else { return }
        Task {
            do {
                let response = try await api.registerPushToken(PushTokenBody(token: pushToken, environment: NotificationDelegate.apnsEnvironment))
                pushTokenRegistered = true
                status?.push = response.push
            } catch {
                NSLog("Maeve: push token registration failed: %@", String(describing: error))
            }
        }
        #endif
    }

    func updateBadge() {
        let count = pendingApprovals.count
        Task { await NotificationDelegate.setBadge(count) }
    }
}
