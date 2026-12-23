import SwiftUI

/// SPEC §13 / §4.18. Mac: welcome → checks → disclosure → identity → connectors → first tasks → Maeve Control → feature tour → done
/// (`PATCH onboarding_done`). iOS: welcome → find your Mac → pair → notifications → tab tour. Both show the wordmark + mascot.
struct OnboardingView: View {
    var body: some View {
        #if os(macOS)
        MacOnboarding()
        #else
        IOSOnboarding()
        #endif
    }
}

struct OnboardingHeader: View {
    var body: some View {
        VStack(spacing: MaeveSpace.l) {
            MascotView(state: .idle)
                .frame(width: 112, height: 112)
                .background(MaeveColor.avatarBackdrop, in: .circle)
                .clipShape(.circle)
                .overlay(Circle().strokeBorder(MaeveColor.hairline))
                .softShadow()
            Image("Wordmark").resizable().scaledToFit().frame(maxWidth: 168)
                .accessibilityLabel("Maeve")
        }
    }
}

/// The small mark and where you are: one bar per step, filled up to the current one.
struct OnboardingProgress: View {
    let step: Int
    let of: Int

    var body: some View {
        VStack(spacing: MaeveSpace.m) {
            MascotView(state: .idle)
                .frame(width: 44, height: 44)
                .background(MaeveColor.avatarBackdrop, in: .circle)
                .clipShape(.circle)
                .overlay(Circle().strokeBorder(MaeveColor.hairline))
            HStack(spacing: 5) {
                ForEach(1...of, id: \.self) { index in
                    Capsule().fill(index <= step ? MaeveColor.accent : MaeveColor.fillMuted).frame(width: 26, height: 4)
                }
            }
            .accessibilityElement()
            .accessibilityLabel("Step \(step) of \(of)")
        }
    }
}

/// Skippable intro cards, one per main feature.
struct OnboardingTabTour: View {
    let agentName: String
    let onDone: () -> Void
    @State private var page = 0

    private var cards: [(String, String, String)] {
        [
            ("Chat", "bubble.left.and.text.bubble.right", "One long conversation with \(agentName). Ask for anything — she asks before anything hard to undo."),
            ("Goals", "target", "Give her goals and she keeps working on them in the background, on a schedule."),
            ("Ideas", "lightbulb", "Suggestions based on your goals and what she's learned. Do it, or dismiss."),
            ("Library", "books.vertical", "Everything she produces — pages, documents, files — ready to open and share."),
            ("Meetings", "person.3", "Send her a Meet, Teams or Zoom link, or ask her to join one from your calendar. She takes notes and answers when you say her name in the call."),
            ("Calls", "phone", "Talk to her hands-free: she listens and answers out loud."),
            ("WhatsApp", "message", "Message her from your phone on WhatsApp, with photos and voice notes. She replies there."),
            ("Your Mac and iPhone", "macbook.and.iphone", "Turn on Control this Mac and she uses your apps for you, and your iPhone through iPhone Mirroring."),
            ("Your day", "sun.horizon", "A brief each morning, a review each evening, and a look back at every week in Your weeks."),
            ("Skills and Activity", "list.bullet.rectangle", "Skills are what she knows how to do: teach her more. Activity shows everything she did, and what she asked you first."),
        ]
    }

    var body: some View {
        let card = cards[page]
        VStack(spacing: MaeveSpace.l) {
            Image(systemName: card.1)
                .font(.system(size: 30))
                .foregroundStyle(MaeveColor.accent)
                .frame(width: 72, height: 72)
                .background(MaeveColor.fillMuted, in: .circle)
                .contentTransition(.symbolEffect(.replace))
            Text(card.0).font(MaeveFont.title).foregroundStyle(MaeveColor.textPrimary)
            Text(card.2).font(MaeveFont.body).multilineTextAlignment(.center).foregroundStyle(MaeveColor.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 6) {
                ForEach(cards.indices, id: \.self) { index in
                    Capsule().fill(index == page ? MaeveColor.accent : MaeveColor.fillMuted)
                        .frame(width: index == page ? 18 : 7, height: 7)
                }
            }
            .accessibilityElement()
            .accessibilityLabel("Page \(page + 1) of \(cards.count)")
            HStack {
                Button("Skip") { onDone() }.buttonStyle(.capsule(.secondary))
                Spacer()
                Button(page == cards.count - 1 ? "Done" : "Next") {
                    if page == cards.count - 1 { onDone() } else { page += 1 }
                }
                .buttonStyle(.capsule(.primary))
            }
        }
        .frame(maxWidth: 420)
        .softCard(padding: MaeveSpace.xl)
        .animation(Motion.snappy, value: page)
    }
}

#if os(macOS)
struct MacOnboarding: View {
    enum Step: Int { case welcome, checks, provider, disclosure, identity, connectors, tasks, control, tour }

    @Environment(AppModel.self) private var model
    @State private var step: Step = Step(rawValue: Int(Credentials.setting("MAEVE_ONBOARDING_STEP") ?? "") ?? 0) ?? .welcome   // dev shortcut for screenshots (4 = identity)
    @State private var caution: Caution = .standard
    @State private var name = "Maeve"
    @State private var ownerName = ""
    @State private var vibe: Vibe? = .warm
    @State private var avatar = MascotAssets.manifest?.avatar ?? "alpaca"
    @State private var picked: [String] = []
    @State private var addingConnector = false
    @State private var linkingWhatsApp = false
    @State private var busy = false
    @State private var alert: String?

    /// What always asks, as rows (the same list as `disclosure`).
    static let asks: [(icon: String, text: String)] = [
        ("creditcard", "Spending money"),
        ("paperplane", "Sending email, messages or invites"),
        ("trash", "Deleting something for good"),
        ("terminal", "Running commands outside her own folder"),
        ("wrench.and.screwdriver", "Using a new tool for the first time"),
    ]
    static func cautionLine(_ caution: Caution) -> String {
        switch caution {
        case .relaxed: "Relaxed: she also moves things to the trash or archive without asking."
        case .cautious: "Ask for everything: she also asks before every form she submits and every file she writes."
        default: "Ask first: she asks for the five things above, and gets on with the rest."
        }
    }
    static let disclosure = "Maeve will always ask before: spending money · sending email, messages or invites · permanent deletes · running commands outside her workspace · running a new tool for the first time. Browsing, searching the web, reading, and writing inside her workspace do not ask."

    var body: some View {
        GeometryReader { proxy in
        ScrollView {
        VStack(spacing: MaeveSpace.xl) {
            if step == .welcome { OnboardingHeader() } else { progress }
            Group {
                switch step {
                case .welcome: welcome
                case .checks: page("Getting this Mac ready", "\(name) checks what she needs. Anything missing has a button to fix it.") { OnboardingChecksView { step = .provider } }
                case .provider: providerStep
                case .disclosure: disclosureStep
                case .identity: identityStep
                case .connectors: connectorsStep
                case .tasks: tasksStep
                case .control: controlStep
                case .tour: OnboardingTabTour(agentName: name) { finish() }
                }
            }
            .frame(maxWidth: 560)
            .transition(Motion.appear)
        }
        .padding(MaeveSpace.xl * 2)
        .frame(maxWidth: .infinity, minHeight: proxy.size.height)   // centred when it fits, scrolls when it doesn't
        .animation(Motion.gentle, value: step)
        }
        }
        .background { MaeveBackdrop() }
        .onChange(of: model.settings?.agentName, initial: true) { _, value in if let value { name = value } }
        .onChange(of: model.settings?.vibe, initial: true) { _, value in if let value { vibe = value } }
        .onChange(of: model.settings?.avatar, initial: true) { _, value in if let value { avatar = value } }
        .maeveSheet(isPresented: $addingConnector, outsideClickCloses: false) { ConnectorFormSheet(editing: nil) }
        .maeveSheet(isPresented: $linkingWhatsApp) { WhatsAppLinkSheet() }
        .settingsErrorAlert($alert)
    }

    private var progress: some View { OnboardingProgress(step: step.rawValue, of: Step.tour.rawValue) }

    /// One step: a title, one line under it, then the step's own content. Every step shares it, so they line up.
    private func page(_ title: String, _ subtitle: String, @ViewBuilder content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: MaeveSpace.l) {
            VStack(alignment: .leading, spacing: 6) {
                Text(title).font(.system(size: 26, weight: .semibold)).foregroundStyle(MaeveColor.textPrimary)
                Text(subtitle).font(MaeveFont.body).foregroundStyle(MaeveColor.textSecondary).fixedSize(horizontal: false, vertical: true)
            }
            content()
        }
    }

    private var welcome: some View {
        VStack(spacing: MaeveSpace.xl) {
            VStack(spacing: MaeveSpace.s) {
                Text("Your own agent, on your Mac.")
                    .font(.system(size: 30, weight: .semibold))
                    .foregroundStyle(MaeveColor.textPrimary)
                Text("Maeve gets things done for you, and asks before anything that is hard to undo.")
                    .font(MaeveFont.body)
                    .foregroundStyle(MaeveColor.textSecondary)
            }
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
            Button("Get started") { step = .checks }.buttonStyle(.capsule(.primary, fullWidth: true)).frame(maxWidth: 260)
            Text("Takes about two minutes").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textTertiary)
        }
    }

    private var disclosureStep: some View {
        page("What she asks you first", "You stay in charge of anything that costs money, reaches other people, or cannot be undone.") {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(Self.asks.enumerated()), id: \.offset) { index, row in
                    if index > 0 { Rectangle().fill(MaeveColor.hairline).frame(height: 1).padding(.leading, 46) }
                    HStack(spacing: MaeveSpace.m) {
                        Image(systemName: row.icon).font(.system(size: 14)).foregroundStyle(MaeveColor.accent).frame(width: 22)
                        Text(row.text).font(MaeveFont.body).foregroundStyle(MaeveColor.textPrimary)
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, MaeveSpace.l).padding(.vertical, 10)
                }
            }
            .softCard(padding: 0)
            Text("Browsing, searching the web, reading, and writing inside her own folder do not ask.").font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary)
            VStack(alignment: .leading, spacing: MaeveSpace.s) {
                Text("How careful should she be?").font(MaeveFont.label).foregroundStyle(MaeveColor.textPrimary)
                MaeveSegmented(selection: $caution, options: [Caution.relaxed, .standard, .cautious].map { MaeveOption(value: $0, label: ChatCommands.title($0)) })
                Text(Self.cautionLine(caution)).font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary).fixedSize(horizontal: false, vertical: true)
            }
            footer(back: .provider) {
                run { try await model.updateSettings(SettingsPatch(caution: caution)); step = .identity }
            }
        }
    }

    private var providerStep: some View {
        page("Choose what powers \(name)", "Use a subscription you already have, or a key. You can change this later in Settings.") {
            ProviderPicker().softCard()
            footer(back: .checks) { step = .disclosure }
        }
    }

    private var identityStep: some View {
        page("Make her yours", "What to call her, what she calls you, and how she talks. All can change later.") {
            TextField("Name", text: $name, prompt: Text("Maeve")).textFieldStyle(.maeve).frame(maxWidth: 280)
            TextField("Your name", text: $ownerName, prompt: Text("Your name")).textFieldStyle(.maeve).frame(maxWidth: 280)
            VStack(spacing: 0) {
                ForEach(Array(SettingsIdentityEditor.vibes.enumerated()), id: \.offset) { index, item in
                    if index > 0 { Rectangle().fill(MaeveColor.hairline).frame(height: 1).padding(.leading, MaeveSpace.l) }
                    Button { vibe = item.0 } label: {
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(item.1).font(MaeveFont.label).foregroundStyle(MaeveColor.textPrimary)
                                Text(item.2).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
                            }
                            Spacer()
                            if vibe == item.0 { Image(systemName: "checkmark").foregroundStyle(MaeveColor.accent) }
                        }
                        .padding(.horizontal, MaeveSpace.l).padding(.vertical, 9)
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(vibe == item.0 ? .isSelected : [])
                }
            }
            .softCard(padding: 0)
            footer(back: .disclosure) {
                let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
                guard (1...24).contains(trimmed.count) else { alert = "The name must be 1–24 characters."; return }
                let me = ownerName.trimmingCharacters(in: .whitespacesAndNewlines)
                run {
                    try await model.updateSettings(SettingsPatch(agentName: trimmed, vibe: vibe, avatar: avatar))
                    if !me.isEmpty { try await model.saveOwnerName(me) }
                    step = .connectors
                }
            }
        }
    }

    private var connectorsStep: some View {
        page("Connect what you use", "Sign in to the sites you use in \(name)'s browser, and add the services she should reach. You can do this any time.") {
            ScrollView {
                VStack(spacing: 0) {
                    ForEach(model.connectors) { connector in
                        if connector.id != model.connectors.first?.id {
                            Rectangle().fill(MaeveColor.hairline).frame(height: 1)
                        }
                        HStack {
                            Text(connector.displayName).font(MaeveFont.body).foregroundStyle(MaeveColor.textPrimary)
                            if connector.ownerAdded { SettingsChip(text: "Added by you", color: MaeveColor.accent) }
                            Spacer()
                            ConnectorStatusChip(status: connector.status)
                        }
                        .padding(.horizontal, MaeveSpace.l)
                        .padding(.vertical, 10)
                    }
                }
            }
            .frame(maxHeight: 260)
            .fixedSize(horizontal: false, vertical: true)   // as tall as its rows, scrolling past 260
            .softCard(padding: 0)
            .opacity(model.connectors.isEmpty ? 0 : 1)
            FlowLayout {
                Button("Open Maeve's browser", systemImage: "safari") { run { try await model.openBrowser() } }
                Button("Add connector", systemImage: "plus") { addingConnector = true }
                Button("Link WhatsApp", systemImage: "message") { run { try await model.linkWhatsApp(); linkingWhatsApp = true } }
            }
            .buttonStyle(.capsule(.secondary))
            footer(back: .identity) { step = .tasks }
        }
    }

    private var tasksStep: some View {
        let starters = model.skills.compactMap { skill -> String? in
            let text = skill.starter ?? skill.description?.split(separator: ".").first.map(String.init)
            // a starter with a blank to fill ("Plan a trip to ...") cannot be sent as it stands
            guard let text, !text.isEmpty, !text.contains("..."), !text.contains("…") else { return nil }
            return text
        }
        return page("Give her something to do", "Pick up to three. \(name) starts on them as soon as you finish.") {
            if starters.isEmpty { Text("No starters available yet.").foregroundStyle(MaeveColor.textSecondary) }
            FlowChips(items: starters, selected: picked) { starter in
                if let index = picked.firstIndex(of: starter) { picked.remove(at: index) } else if picked.count < 3 { picked.append(starter) }
            }
            footer(back: .connectors) { step = .control }
        }
    }

    /// What Maeve Control does, and its shortcut (SPEC §4.23b).
    private var controlStep: some View {
        let features: [(String, String)] = [
            ("keyboard", "Over any app, type to her or hold to talk. Spoken questions get spoken answers."),
            ("text.cursor", "Select text anywhere and say “rewrite this” or “translate this”: she puts the result in its place."),
            ("hand.point.up.left", "Ask “show me how…” and she circles each step on your screen, waiting for your click."),
            ("viewfinder", "Ask “what's this?” about your screen, or turn on the camera and ask about what you hold up."),
            ("record.circle", "Show her a task once while she watches. She saves it as a skill and does it for you next time."),
        ]
        return page("Maeve Control", "\(name) over any app, wherever you are.") {
            VStack(alignment: .leading, spacing: MaeveSpace.m) {
                ForEach(features, id: \.1) { feature in
                    HStack(alignment: .firstTextBaseline, spacing: MaeveSpace.m) {
                        Image(systemName: feature.0).foregroundStyle(MaeveColor.accent).frame(width: 22)
                        Text(feature.1).font(MaeveFont.body).foregroundStyle(MaeveColor.textPrimary).fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            VStack(alignment: .leading, spacing: MaeveSpace.s) {
                Text("Shortcut").font(MaeveFont.label).foregroundStyle(MaeveColor.textSecondary)
                ControlShortcutPicker()
            }
            Text("Seeing your screen needs Control this Mac, in Settings → Permissions. You can change the shortcut there too.")
                .font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textTertiary).fixedSize(horizontal: false, vertical: true)
            footer(back: .tasks) { step = .tour }
        }
    }

    private func footer(back: Step, continueAction: @escaping () -> Void) -> some View {
        HStack(spacing: MaeveSpace.s) {
            Button("Back") { step = back }.buttonStyle(.capsule(.secondary))
            Spacer()
            if model.settings == nil {
                ProgressView().controlSize(.small)
                Text("Connecting to Maeve Core…").font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary)
            }
            Button("Continue", action: continueAction).buttonStyle(.capsule(.primary)).disabled(busy || model.settings == nil)
        }
    }

    private func run(_ op: @escaping @MainActor () async throws -> Void) {
        busy = true
        SettingsUI.attempt($alert) {
            defer { busy = false }
            try await op()
        }
    }

    /// Step 8: `onboarding_done` → the server runs the "Getting started" ideas session; starters go to `main` as `starter` intents.
    private func finish() {
        run {
            try await model.updateSettings(SettingsPatch(onboardingDone: true))
            for starter in picked { try await model.sendMessage(starter, threadId: "main", intent: Intent(type: .starter)) }
            model.select(thread: "main")
        }
    }
}

/// Wrapping chips (first-task starters). Selected ones are tinted.
struct FlowChips: View {
    let items: [String]
    let selected: [String]
    let toggle: (String) -> Void

    var body: some View {
        FlowLayout {
            ForEach(items, id: \.self) { item in
                let on = selected.contains(item)
                Button { toggle(item) } label: {
                    Label(item, systemImage: on ? "checkmark" : "plus").lineLimit(2).multilineTextAlignment(.leading)
                }
                .buttonStyle(.capsule(on ? .primary : .secondary))
                .accessibilityAddTraits(on ? .isSelected : [])
            }
        }
        .animation(Motion.snappy, value: selected)
    }
}
#endif

#if os(iOS)
struct IOSOnboarding: View {
    enum Step: Int { case welcome, find, pair, notifications, tour }

    @Environment(AppModel.self) private var model
    @AppStorage("onboarding.ios_done") private var done = false
    @State private var step: Step = .welcome
    @State private var host = ""
    @State private var port: UInt16 = 7777

    var body: some View {
        ScrollView {
            VStack(spacing: 24) {
                if step == .welcome { OnboardingHeader() } else { OnboardingProgress(step: step.rawValue, of: Step.tour.rawValue) }
                switch step {
                case .welcome:
                    VStack(spacing: MaeveSpace.s) {
                        Text("Your agent, in your pocket.").font(.title.weight(.semibold)).foregroundStyle(MaeveColor.textPrimary)
                        Text("Maeve works on your Mac. This iPhone is how you reach her from anywhere.").foregroundStyle(MaeveColor.textSecondary)
                    }
                    .multilineTextAlignment(.center)
                    Button("Get started") { step = model.hasCredentials ? .notifications : .find }.buttonStyle(.capsule(.primary, fullWidth: true))
                case .find:
                    OnboardingFindMacStep { host, port in
                        self.host = host
                        self.port = port
                        step = .pair
                    }
                case .pair:
                    OnboardingPairingStep(host: host, port: port) { step = .notifications }
                    Button("Back") { step = .find }.buttonStyle(.capsule(.secondary))
                case .notifications:
                    Text("Stay in the loop").font(MaeveFont.title).foregroundStyle(MaeveColor.textPrimary)
                    Text("Maeve notifies you when something needs you — an approval, finished work, an important update — while the app is in the background.")
                        .multilineTextAlignment(.center).foregroundStyle(MaeveColor.textSecondary)
                    Button("Allow notifications") {
                        Task {
                            _ = await NotificationDelegate.shared.requestAuthorization()
                            step = .tour
                        }
                    }
                    .buttonStyle(.capsule(.primary, fullWidth: true))
                    Button("Not now") { step = .tour }.buttonStyle(.capsule(.secondary, fullWidth: true))
                case .tour:
                    OnboardingTabTour(agentName: model.agentName) { done = true }
                }
            }
            .padding(MaeveSpace.xl)
            .frame(maxWidth: .infinity)
        }
        .defaultScrollAnchor(.center, for: .alignment)
        .background { MaeveBackdrop() }
        .onAppear {
            done = false
            // dev shortcut MAEVE_PAIR=<host>:<port>:<code> → straight to the pair step, which submits the code itself
            if let parts = Credentials.setting("MAEVE_PAIR")?.split(separator: ":"), parts.count == 3 {
                host = String(parts[0]); port = UInt16(parts[1]) ?? 7777; step = .pair
            }
        }
    }
}
#endif
