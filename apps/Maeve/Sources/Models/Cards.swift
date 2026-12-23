import Foundation

/// PROTOCOL §8.3 cards, discriminated on `type`. Unknown types decode to `.unknown` so a newer server never breaks a message.
nonisolated enum Card: Decodable, Hashable, Sendable {
    case approval(Approval)
    case checkout(Approval)
    case products(ProductsCard)
    case artifact(Artifact)
    case browserTask(BrowserTaskCard)
    case goalUpdate(GoalUpdateCard)
    case notification(NotificationCard)
    case status(StatusCard)
    case options(OptionsCard)
    case ideaReply(IdeaReplyCard)
    case needsInput(InputRequest)
    case unknown(type: String)

    private enum CodingKeys: String, CodingKey { case type, approval, artifact, input }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let type = try container.decode(String.self, forKey: .type)
        switch type {
        case "approval": self = .approval(try container.decode(Approval.self, forKey: .approval))
        case "checkout": self = .checkout(try container.decode(Approval.self, forKey: .approval))
        case "artifact": self = .artifact(try container.decode(Artifact.self, forKey: .artifact))
        case "needs_input": self = .needsInput(try container.decode(InputRequest.self, forKey: .input))
        case "products": self = .products(try decoder.singleValueContainer().decode(ProductsCard.self))
        case "browser_task": self = .browserTask(try decoder.singleValueContainer().decode(BrowserTaskCard.self))
        case "goal_update": self = .goalUpdate(try decoder.singleValueContainer().decode(GoalUpdateCard.self))
        case "notification": self = .notification(try decoder.singleValueContainer().decode(NotificationCard.self))
        case "status": self = .status(try decoder.singleValueContainer().decode(StatusCard.self))
        case "options": self = .options(try decoder.singleValueContainer().decode(OptionsCard.self))
        case "idea_reply": self = .ideaReply(try decoder.singleValueContainer().decode(IdeaReplyCard.self))
        default: self = .unknown(type: type)
        }
    }

    /// Wire `card.type`.
    var type: String {
        switch self {
        case .approval: "approval"
        case .checkout: "checkout"
        case .products: "products"
        case .artifact: "artifact"
        case .browserTask: "browser_task"
        case .goalUpdate: "goal_update"
        case .notification: "notification"
        case .status: "status"
        case .options: "options"
        case .ideaReply: "idea_reply"
        case .needsInput: "needs_input"
        case .unknown(let type): type
        }
    }

    /// Thread-list preview glyph per §3.2 (the app maps the token).
    var previewGlyph: String? {
        switch self {
        case .approval, .checkout: "⚑"
        case .artifact: "▣"
        case .goalUpdate: "◎"
        case .options: "?"
        case .status: "•"
        case .notification: "!"
        case .needsInput: "⚿"
        default: nil
        }
    }
}

/// `show_products` card; `kind` selects the button set (SPEC §4.8).
nonisolated struct ProductsCard: Decodable, Hashable, Sendable, Identifiable {
    var id: String
    var kind: ProductsKind
    var title: String?
    var layout: LayoutKind
    var products: [Product]
    var actions: [IntentType]
    var cart: Cart?
}

nonisolated struct Product: Decodable, Hashable, Sendable, Identifiable {
    var id: String
    var name: String
    var subtitle: String?
    var price: String?
    var priceDisplay: String
    var currency: String?
    var image: String?
    var images: [String]?
    var merchant: String?
    var url: String?
    var rating: Double?
    var reviews: Int?
    var note: String?
    var variants: [ProductVariant]?
}

nonisolated struct ProductVariant: Decodable, Hashable, Sendable {
    var name: String
    var options: [String]
}

nonisolated struct BrowserTaskCard: Decodable, Hashable, Sendable, Identifiable {
    var id: String
    var threadId: String?
    var state: BrowserState
    var url: String?
    var host: String?
    var title: String?
    var favicon: String?
    var cart: Cart?
    var startedAt: Date?
    var updatedAt: Date?
    var ownerDriving: Bool?
}

nonisolated struct GoalUpdateCard: Decodable, Hashable, Sendable {
    var goalId: String
    var title: String
    var status: GoalStatus
    var progress: String?
    var message: String?
    var steps: [GoalStep]?
    var nextRunAt: Date?
    var runId: String?
}

nonisolated struct NotificationCard: Decodable, Hashable, Sendable, Identifiable {
    var id: String
    var title: String
    var body: String?
    var source: NotificationSource
    var ref: CardRef?
    var priority: NotificationPriority?
    var createdAt: Date?
    /// Reply action: pre-fills the composer with this text.
    var replyPrefill: String?
    /// Awareness nudges only (PROTOCOL §7.7): the card shows Useful / Not useful.
    var nudgeId: String?
    var nudgeKind: NudgeKind?
    /// Markdown under the body (an update's release notes and steps), and a button to a web page (its release on GitHub).
    var details: String?
    var link: CardLink?
}

nonisolated struct CardLink: Decodable, Hashable, Sendable {
    var label: String
    var url: URL
}

/// `ref` of notifications and status cards: at most one of these is set (§7.7, §8.3).
nonisolated struct CardRef: Decodable, Hashable, Sendable {
    var approvalId: String?
    var inputId: String?
    var goalId: String?
    var ideaId: String?
    var artifactId: String?
    var messageId: String?
    var channel: String?
    var chatJid: String?
    var path: String?
    var deeplink: String?
    /// A status card that opens a chat (a Maeve Control session, SPEC §4.23b).
    var threadId: String?

    init(approvalId: String? = nil, inputId: String? = nil, goalId: String? = nil, ideaId: String? = nil, artifactId: String? = nil,
         messageId: String? = nil, channel: String? = nil, path: String? = nil, deeplink: String? = nil) {
        self.approvalId = approvalId; self.inputId = inputId; self.goalId = goalId; self.ideaId = ideaId; self.artifactId = artifactId
        self.messageId = messageId; self.channel = channel; self.path = path; self.deeplink = deeplink
    }
}

nonisolated struct StatusCard: Decodable, Hashable, Sendable {
    var level: StatusLevel
    var title: String
    var body: String?
    var ref: CardRef?
    var actions: [StatusAction]?
}

nonisolated struct StatusAction: Decodable, Hashable, Sendable, Identifiable {
    var id: CardActionId
    var label: String
}

/// `variant: "proposal"` renders the build glyph (SPEC §4.9).
nonisolated struct OptionsCard: Decodable, Hashable, Sendable, Identifiable {
    var id: String
    var variant: String?
    var prompt: String
    var choices: [OptionChoice]
    var allowCustom: Bool?
    var selected: String?
}

nonisolated struct OptionChoice: Decodable, Hashable, Sendable, Identifiable {
    var id: String
    var label: String
    var text: String?
}

nonisolated struct IdeaReplyCard: Decodable, Hashable, Sendable {
    var ideaId: String
    var title: String
    var whyNow: String?
}
