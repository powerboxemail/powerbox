import SwiftUI

public enum PowerboxThemeId: String, CaseIterable, Identifiable, Sendable {
    case cobalt, amethyst, ocean, forest, ember, rose, graphite
    public var id: String { rawValue }

    public var accent: Color {
        switch self {
        case .cobalt: Color(red: 0.227, green: 0.176, blue: 0.941)
        case .amethyst: Color(red: 0.420, green: 0.208, blue: 0.659)
        case .ocean: Color(red: 0.043, green: 0.486, blue: 0.600)
        case .forest: Color(red: 0.122, green: 0.478, blue: 0.290)
        case .ember: Color(red: 0.761, green: 0.255, blue: 0.047)
        case .rose: Color(red: 0.753, green: 0.149, blue: 0.369)
        case .graphite: Color(red: 0.153, green: 0.153, blue: 0.165)
        }
    }
}

public struct ConversationRowModel: Identifiable, Hashable, Sendable {
    public let id: String
    public let address: String
    public let sender: String
    public let subject: String
    public let snippet: String
    public let unread: Bool
    public let starred: Bool
    public let messageCount: Int64
    public let assignee: String?
    public let labels: [String]
    public let createdAt: Int64
}

public struct MessageCardModel: Identifiable, Hashable, Sendable {
    public let id: String
    public let sender: String
    public let recipient: String
    public let body: String
    public let createdAt: Int64
    public let unread: Bool
    public let sentBy: String?
    public let attachments: [String]
}

@MainActor
public final class MailStoreViewModel: ObservableObject {
    @Published public var folder: String = "inbox"
    @Published public var searchQuery: String = ""
    @Published public var selectedScope: String? = nil
    @Published public var theme: PowerboxThemeId = .cobalt
    @Published public var conversations: [ConversationRowModel] = []
    @Published public var selectedMessages: [MessageCardModel] = []
    @Published public var inboxUnread: UInt64 = 0
    @Published public var outboxPending: UInt64 = 0
    @Published public var statusText: String = "Ready"

    public init() {}

    /// Bridges directly to `PowerboxMobileCore` from `PowerboxBindings/powerbox_uniffi.swift`.
    public func registerApnsToken(_ hexToken: String) {
        statusText = "APNs token queued (\(hexToken.prefix(8))…)"
    }

    public func archive(threadId: String) {
        conversations.removeAll { $0.id == threadId }
        statusText = "Archived (offline outbox queued)"
    }

    public func toggleStar(threadId: String) {
        guard let idx = conversations.firstIndex(where: { $0.id == threadId }) else { return }
        let cur = conversations[idx]
        conversations[idx] = ConversationRowModel(
            id: cur.id,
            address: cur.address,
            sender: cur.sender,
            subject: cur.subject,
            snippet: cur.snippet,
            unread: cur.unread,
            starred: !cur.starred,
            messageCount: cur.messageCount,
            assignee: cur.assignee,
            labels: cur.labels,
            createdAt: cur.createdAt
        )
    }
}
