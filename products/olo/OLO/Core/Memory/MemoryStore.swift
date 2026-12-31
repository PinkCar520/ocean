import Foundation

/// A single unit of long-term memory, as cached from the server's
/// unified memory store. The server is the only authority: this
/// device keeps a read-only snapshot for offline recall and never
/// decides locally whether a memory exists.
///
/// `source` records how it was captured (explicit "remember this",
/// inferred preference, event); `origin` records which surface wrote
/// it (main chat, device perception, code task) and `visibility`
/// which domain may see it. A device snapshot only ever carries
/// active life-domain rows.
public struct MemoryItem: Identifiable, Hashable, Codable, Sendable {
    public let id: UUID
    /// Server row identifier; nil only for not-yet-synced local items.
    public var serverId: String?
    public var kind: MemoryKind
    public var title: String
    public var content: String
    public var tags: [String]
    public var source: MemorySource
    public var origin: MemoryOrigin
    public var visibility: MemoryVisibility
    public var status: MemoryStatus
    public var importance: MemoryImportance
    public var createdAt: Date
    public var updatedAt: Date

    public init(
        id: UUID = UUID(),
        serverId: String? = nil,
        kind: MemoryKind,
        title: String,
        content: String,
        tags: [String] = [],
        source: MemorySource = .explicit,
        origin: MemoryOrigin = .olo,
        visibility: MemoryVisibility = .life,
        status: MemoryStatus = .active,
        importance: MemoryImportance = .medium,
        createdAt: Date = .now,
        updatedAt: Date = .now
    ) {
        self.id = id
        self.serverId = serverId
        self.kind = kind
        self.title = title
        self.content = content
        self.tags = tags
        self.source = source
        self.origin = origin
        self.visibility = visibility
        self.status = status
        self.importance = importance
        self.createdAt = createdAt
        self.updatedAt = updatedAt
    }
}

public enum MemorySource: String, Codable, Sendable {
    case explicit       // user said "remember this"
    case inferred      // inferred from repeated behaviour (long-term only)
    case event         // derived from a high-value event
}

/// Which surface wrote the memory, mirroring the server source mark.
public enum MemoryOrigin: String, Codable, Sendable {
    case chat
    case olo
    case code
}

/// Visibility domain; a device snapshot only carries `.life`.
public enum MemoryVisibility: String, Codable, Sendable {
    case life
    case work
}

public enum MemoryStatus: String, Codable, Sendable {
    case active
    case pending
}

/// A memory candidate captured on-device while offline. Candidates
/// queue locally and are submitted through the observation outbox
/// (kind `memory.candidate`) when connectivity returns; the server
/// adjudicates store/ask/reject, the device never does.
public struct MemoryCandidate: Identifiable, Hashable, Codable, Sendable {
    public let id: UUID
    /// Stable per-candidate key so a retried flush is idempotent.
    public let idempotencyKey: String
    public var content: String
    public var type: String
    public var tags: [String]
    public var explicitUserRequest: Bool
    public var sensitiveTopic: Bool
    public var confidence: Double
    public var sensitivity: String
    public var capturedAt: Date

    public init(
        id: UUID = UUID(),
        content: String,
        type: String = "note",
        tags: [String] = [],
        explicitUserRequest: Bool = false,
        sensitiveTopic: Bool = false,
        confidence: Double = 1,
        sensitivity: String = "personal",
        capturedAt: Date = .now
    ) {
        self.id = id
        self.idempotencyKey = "memory-candidate-\(id.uuidString.lowercased())"
        self.content = content
        self.type = type
        self.tags = tags
        self.explicitUserRequest = explicitUserRequest
        self.sensitiveTopic = sensitiveTopic
        self.confidence = confidence
        self.sensitivity = sensitivity
        self.capturedAt = capturedAt
    }

    /// Observation payload for the ingest contract: values are
    /// strings, booleans are the literal "true" when set. The
    /// explicit flag is a device claim only — the server re-derives
    /// explicitness and never trusts it as consent.
    public var observationPayload: [String: String] {
        var payload = ["content": content, "type": type]
        if !tags.isEmpty { payload["tags"] = tags.joined(separator: ",") }
        if explicitUserRequest { payload["explicitUserRequest"] = "true" }
        if sensitiveTopic { payload["sensitiveTopic"] = "true" }
        return payload
    }
}

/// Read-only cache of the server memory snapshot plus the offline
/// candidate queue. There is deliberately no upsert/delete: writes
/// go to the server (directly or via the queue) and come back in
/// the next snapshot, which replaces the cache wholesale.
public protocol MemoryStore: AnyObject, Sendable {
    func fetchAll() async throws -> [MemoryItem]
    func fetch(kind: MemoryKind?) async throws -> [MemoryItem]
    func search(_ query: String) async throws -> [MemoryItem]
    /// Replace the cache with a server snapshot; rows absent from
    /// the snapshot are removed locally.
    func replaceSnapshot(_ items: [MemoryItem]) async throws
    func enqueueCandidate(_ candidate: MemoryCandidate) async throws
    func pendingCandidates() async throws -> [MemoryCandidate]
    func removeCandidate(id: UUID) async throws
}

public extension MemoryStore {
    func fetchAll() async throws -> [MemoryItem] { try await fetch(kind: nil) }
}

/// File-backed offline candidate queue: candidates survive relaunch
/// and flush in capture order. The queue file is rewritten
/// atomically on every change.
public final class MemoryCandidateQueue: @unchecked Sendable {
    private let fileURL: URL
    private let lock = NSLock()

    public init(fileURL: URL? = nil) {
        self.fileURL = fileURL ?? Self.defaultFileURL()
    }

    private static func defaultFileURL() -> URL {
        let base = FileManager.default.urls(
            for: .applicationSupportDirectory, in: .userDomainMask
        ).first ?? FileManager.default.temporaryDirectory
        return base.appendingPathComponent("olo-memory-candidates.json")
    }

    public func enqueue(_ candidate: MemoryCandidate) throws {
        lock.lock()
        defer { lock.unlock() }
        var items = try loadLocked()
        if !items.contains(where: { $0.id == candidate.id }) {
            items.append(candidate)
            try saveLocked(items)
        }
    }

    public func pending() throws -> [MemoryCandidate] {
        lock.lock()
        defer { lock.unlock() }
        return try loadLocked().sorted { $0.capturedAt < $1.capturedAt }
    }

    public func remove(id: UUID) throws {
        lock.lock()
        defer { lock.unlock() }
        try saveLocked(loadLocked().filter { $0.id != id })
    }

    private func loadLocked() throws -> [MemoryCandidate] {
        guard FileManager.default.fileExists(atPath: fileURL.path) else {
            return []
        }
        let data = try Data(contentsOf: fileURL)
        if data.isEmpty { return [] }
        return try JSONDecoder().decode([MemoryCandidate].self, from: data)
    }

    private func saveLocked(_ items: [MemoryCandidate]) throws {
        try FileManager.default.createDirectory(
            at: fileURL.deletingLastPathComponent(),
            withIntermediateDirectories: true
        )
        let data = try JSONEncoder().encode(items)
        try data.write(to: fileURL, options: [.atomic])
    }
}
