import Foundation
import SwiftData

/// SwiftData backing record for a cached `MemoryItem`: a read-only
/// snapshot of the server's unified memory store (active life-domain
/// rows only). The server is authoritative — this record is replaced
/// wholesale from each snapshot and is never edited locally, so a
/// memory deleted or moved out of the life domain server-side
/// disappears here on the next sync.
@Model
final class MemoryRecord {
    @Attribute(.unique) var id: UUID
    var serverId: String?
    var kindRaw: String
    var title: String
    var content: String
    var tags: [String]
    var sourceRaw: String
    var originRaw: String = MemoryOrigin.olo.rawValue
    var visibilityRaw: String = MemoryVisibility.life.rawValue
    var statusRaw: String = MemoryStatus.active.rawValue
    var importanceRaw: String
    var createdAt: Date
    var updatedAt: Date

    init(id: UUID, serverId: String? = nil, kindRaw: String, title: String, content: String, tags: [String], sourceRaw: String, originRaw: String = MemoryOrigin.olo.rawValue, visibilityRaw: String = MemoryVisibility.life.rawValue, statusRaw: String = MemoryStatus.active.rawValue, importanceRaw: String, createdAt: Date, updatedAt: Date) {
        self.id = id
        self.serverId = serverId
        self.kindRaw = kindRaw
        self.title = title
        self.content = content
        self.tags = tags
        self.sourceRaw = sourceRaw
        self.originRaw = originRaw
        self.visibilityRaw = visibilityRaw
        self.statusRaw = statusRaw
        self.importanceRaw = importanceRaw
        self.createdAt = createdAt
        self.updatedAt = updatedAt
    }
}

extension MemoryRecord {
    convenience init(from item: MemoryItem) {
        self.init(
            id: item.id,
            serverId: item.serverId,
            kindRaw: item.kind.rawValue,
            title: item.title,
            content: item.content,
            tags: item.tags,
            sourceRaw: item.source.rawValue,
            originRaw: item.origin.rawValue,
            visibilityRaw: item.visibility.rawValue,
            statusRaw: item.status.rawValue,
            importanceRaw: item.importance.rawValue,
            createdAt: item.createdAt,
            updatedAt: item.updatedAt
        )
    }

    var toModel: MemoryItem {
        MemoryItem(
            id: id,
            serverId: serverId,
            kind: MemoryKind(rawValue: kindRaw) ?? .fact,
            title: title,
            content: content,
            tags: tags,
            source: MemorySource(rawValue: sourceRaw) ?? .explicit,
            origin: MemoryOrigin(rawValue: originRaw) ?? .olo,
            visibility: MemoryVisibility(rawValue: visibilityRaw) ?? .life,
            status: MemoryStatus(rawValue: statusRaw) ?? .active,
            importance: MemoryImportance(rawValue: importanceRaw) ?? .medium,
            createdAt: createdAt,
            updatedAt: updatedAt
        )
    }
}

/// SwiftData-backed read-only memory cache plus the offline
/// candidate queue. Snapshot replacement is the only cache write;
/// candidates queue to disk and flush through the observation
/// outbox, where the server adjudicates them.
@MainActor
final class MemoryCacheRepository: MemoryStore {
    private let context: ModelContext
    private let queue: MemoryCandidateQueue

    init(context: ModelContext, queue: MemoryCandidateQueue = MemoryCandidateQueue()) {
        self.context = context
        self.queue = queue
    }

    func fetch(kind: MemoryKind?) async throws -> [MemoryItem] {
        let records = try context.fetch(FetchDescriptor<MemoryRecord>())
        return records
            .map(\.toModel)
            .filter { $0.status == .active && $0.visibility == .life }
            .filter { kind == nil || $0.kind == kind }
            .sorted { $0.updatedAt > $1.updatedAt }
    }

    func search(_ query: String) async throws -> [MemoryItem] {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !needle.isEmpty else { return [] }
        return try await fetch(kind: nil).filter {
            $0.content.localizedCaseInsensitiveContains(needle)
                || $0.title.localizedCaseInsensitiveContains(needle)
                || $0.tags.contains { $0.localizedCaseInsensitiveContains(needle) }
        }
    }

    func replaceSnapshot(_ items: [MemoryItem]) async throws {
        // Only active life-domain rows belong in the device cache;
        // anything else in a payload is dropped, never cached.
        let snapshot = items.filter { $0.status == .active && $0.visibility == .life }
        let existing = try context.fetch(FetchDescriptor<MemoryRecord>())
        // Match by cache id or server id: rows cached before stable
        // id derivation carry random ids but the same serverId, and
        // must be adopted in place, not deleted and re-inserted.
        let incomingIds = Set(snapshot.map(\.id))
        let incomingServerIds = Set(snapshot.compactMap(\.serverId))
        for record in existing
        where !incomingIds.contains(record.id)
            && !(record.serverId.map { incomingServerIds.contains($0) } ?? false) {
            context.delete(record)
        }
        let existingById = Dictionary(uniqueKeysWithValues: existing.map { ($0.id, $0) })
        let existingByServerId = Dictionary(
            existing.compactMap { record in record.serverId.map { ($0, record) } },
            uniquingKeysWith: { first, _ in first }
        )
        for item in snapshot {
            if let record = existingById[item.id]
                ?? item.serverId.flatMap({ existingByServerId[$0] }) {
                record.serverId = item.serverId
                record.kindRaw = item.kind.rawValue
                record.title = item.title
                record.content = item.content
                record.tags = item.tags
                record.sourceRaw = item.source.rawValue
                record.originRaw = item.origin.rawValue
                record.visibilityRaw = item.visibility.rawValue
                record.statusRaw = item.status.rawValue
                record.importanceRaw = item.importance.rawValue
                record.updatedAt = item.updatedAt
            } else {
                context.insert(MemoryRecord(from: item))
            }
        }
        try context.save()
    }

    func enqueueCandidate(_ candidate: MemoryCandidate) async throws {
        try queue.enqueue(candidate)
    }

    func pendingCandidates() async throws -> [MemoryCandidate] {
        try queue.pending()
    }

    func removeCandidate(id: UUID) async throws {
        try queue.remove(id: id)
    }
}
