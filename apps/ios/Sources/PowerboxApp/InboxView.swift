import SwiftUI

public struct PowerboxRootView: View {
    @StateObject private var model = MailStoreViewModel()
    @State private var showCompose = false

    public init() {}

    public var body: some View {
        NavigationStack {
            List {
                ForEach(model.conversations) { conv in
                    NavigationLink(value: conv) {
                        HStack(alignment: .top, spacing: 12) {
                            Circle()
                                .fill(model.theme.accent.opacity(0.14))
                                .frame(width: 38, height: 38)
                                .overlay(
                                    Text(String(conv.sender.prefix(1)).uppercased())
                                        .font(.subheadline.weight(.semibold))
                                        .foregroundStyle(model.theme.accent)
                                )
                            VStack(alignment: .leading, spacing: 3) {
                                HStack {
                                    Text(conv.sender)
                                        .font(.subheadline.weight(conv.unread ? .bold : .medium))
                                    if conv.messageCount > 1 {
                                        Text("\(conv.messageCount)")
                                            .font(.caption2.weight(.semibold))
                                            .padding(.horizontal, 6)
                                            .padding(.vertical, 1)
                                            .background(Color.secondary.opacity(0.15), in: Capsule())
                                    }
                                    Spacer()
                                    if conv.unread {
                                        Circle()
                                            .fill(model.theme.accent)
                                            .frame(width: 8, height: 8)
                                    }
                                }
                                Text(conv.subject)
                                    .font(.subheadline.weight(conv.unread ? .semibold : .regular))
                                    .lineLimit(1)
                                Text(conv.snippet)
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }
                        }
                        .padding(.vertical, 4)
                    }
                    .swipeActions(edge: .trailing) {
                        Button(role: .destructive) {
                            model.archive(threadId: conv.id)
                        } label: {
                            Label("Archive", systemImage: "archivebox")
                        }
                        .tint(model.theme.accent)
                    }
                    .swipeActions(edge: .leading) {
                        Button {
                            model.toggleStar(threadId: conv.id)
                        } label: {
                            Label("Star", systemImage: conv.starred ? "star.slash" : "star.fill")
                        }
                        .tint(.orange)
                    }
                }
            }
            .searchable(text: $model.searchQuery, prompt: "Search mail (FTS5)…")
            .navigationTitle("Inbox")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        showCompose = true
                    } label: {
                        Image(systemName: "square.and.pencil")
                    }
                    .tint(model.theme.accent)
                }
            }
            .navigationDestination(for: ConversationRowModel.self) { conv in
                ThreadDetailView(conversation: conv, messages: model.selectedMessages, accent: model.theme.accent)
            }
            .sheet(isPresented: $showCompose) {
                ComposeSheetView(accent: model.theme.accent)
            }
        }
        .tint(model.theme.accent)
    }
}

struct ThreadDetailView: View {
    let conversation: ConversationRowModel
    let messages: [MessageCardModel]
    let accent: Color
    @State private var expanded: Set<String> = []

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Text(conversation.subject)
                    .font(.title3.bold())
                    .padding(.bottom, 4)
                ForEach(messages) { msg in
                    let isOpen = expanded.contains(msg.id) || msg.unread || msg.id == messages.last?.id
                    VStack(alignment: .leading, spacing: 8) {
                        HStack {
                            Text(msg.sender).font(.subheadline.weight(.semibold))
                            if let sentBy = msg.sentBy {
                                Text("Sent by \(sentBy)")
                                    .font(.caption2.weight(.medium))
                                    .padding(.horizontal, 7)
                                    .padding(.vertical, 2)
                                    .background(accent.opacity(0.12), in: Capsule())
                                    .foregroundStyle(accent)
                            }
                            Spacer()
                        }
                        if isOpen {
                            Text(msg.body)
                                .font(.body)
                        }
                    }
                    .padding(14)
                    .background(.background, in: RoundedRectangle(cornerRadius: 14))
                    .overlay(RoundedRectangle(cornerRadius: 14).stroke(Color.secondary.opacity(0.18)))
                    .onTapGesture {
                        if expanded.contains(msg.id) {
                            expanded.remove(msg.id)
                        } else {
                            expanded.insert(msg.id)
                        }
                    }
                }
            }
            .padding()
        }
        .navigationBarTitleDisplayMode(.inline)
    }
}

struct ComposeSheetView: View {
    let accent: Color
    @Environment(\.dismiss) private var dismiss
    @State private var to = ""
    @State private var subject = ""
    @State private var bodyText = ""

    var body: some View {
        NavigationStack {
            Form {
                TextField("To", text: $to)
                    .textInputAutocapitalization(.never)
                    .keyboardType(.emailAddress)
                TextField("Subject", text: $subject)
                TextEditor(text: $bodyText)
                    .frame(minHeight: 180)
            }
            .navigationTitle("New Message")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Send") { dismiss() }
                        .tint(accent)
                        .disabled(to.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
        }
    }
}
