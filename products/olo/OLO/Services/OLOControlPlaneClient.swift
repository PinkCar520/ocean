import Foundation
import Observation
import OSLog

@MainActor
@Observable
final class OLOControlPlaneStatus {
    private(set) var endpoint: URL?
    private(set) var pendingCount = 0
    private(set) var lastSyncedAt: Date?
    private(set) var lastError: String?

    var isConfigured: Bool { endpoint != nil }

    func configure(endpoint: URL?, pendingCount: Int = 0) {
        self.endpoint = endpoint
        self.pendingCount = pendingCount
        if endpoint == nil { lastError = nil }
    }

    func queued(_ count: Int) {
        pendingCount = count
    }

    func synced(_ count: Int) {
        pendingCount = count
        lastSyncedAt = .now
        lastError = nil
    }

    func failed(_ message: String, pendingCount: Int) {
        self.pendingCount = pendingCount
        lastError = message
    }
}

enum OLOControlPlaneError: Error, LocalizedError {
    case invalidResponse
    case server(statusCode: Int)

    var errorDescription: String? {
        switch self {
        case .invalidResponse: "OLO Control Plane 返回了无效响应"
        case .server(let statusCode): "OLO Control Plane 请求失败（HTTP \(statusCode)）"
        }
    }
}

// Text-only remote receipts are deliberately separate from local Action receipts.
enum OLORemoteAgentError: Error {
    case unavailable
    case invalidReceipt
    case unknownOutcome
    case terminal
    case blocked
}

/// Receipt parsed from the Gateway durable-Run snapshot returned by
/// POST /api/runs/olo. Reposting the identical turn polls the same
/// Run; identity is verified against the turn that was sent, so a
/// reply can never be attributed to a different conversation.
struct OLORemoteAgentReceipt: Sendable {
    let runId: String
    let status: String
    let message: String?

    static func validated(
        _ data: Data, httpStatus: Int, subjectID: String, bodyID: String,
        sessionID: UUID, turnID: UUID, transcript: String
    ) throws -> Self {
        guard data.count <= 8_388_608, httpStatus == 200 || httpStatus == 201,
              let root = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let run = root["run"] as? [String: Any],
              let runId = run["id"] as? String, !runId.isEmpty,
              let status = run["status"] as? String,
              run["input"] as? String == transcript,
              (run["space"] as? [String: Any])?["type"] as? String == "life",
              let metadata = run["metadata"] as? [String: Any],
              metadata["productProfile"] as? String == "olo",
              metadata["nonInteractive"] as? Bool == true,
              let identity = metadata["oloTurn"] as? [String: Any],
              identity["subjectId"] as? String == subjectID,
              identity["sourceBodyId"] as? String == bodyID,
              identity["sessionId"] as? String == sessionID.uuidString.lowercased(),
              identity["turnId"] as? String == turnID.uuidString.lowercased(),
              let events = root["events"] as? [[String: Any]],
              events.allSatisfy({ $0["runId"] as? String == runId })
        else { throw OLORemoteAgentError.invalidReceipt }
        switch status {
        case "queued", "running":
            return Self(runId: runId, status: status, message: nil)
        case "succeeded":
            var text: String?
            var completed = false
            for event in events {
                if event["type"] as? String == "run.step_completed",
                   let step = event["step"] as? [String: Any],
                   step["kind"] as? String == "model_call",
                   step["status"] as? String == "succeeded",
                   step["runId"] as? String == runId {
                    text = (step["output"] as? [String: Any])?["text"] as? String
                }
                if event["type"] as? String == "run.status_changed",
                   event["status"] as? String == "succeeded" {
                    completed = true
                }
            }
            guard completed, let text,
                  !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            else { throw OLORemoteAgentError.invalidReceipt }
            return Self(runId: runId, status: status, message: text)
        case "failed", "cancelled":
            throw OLORemoteAgentError.terminal
        case "paused", "waiting_for_input", "waiting_for_approval":
            throw OLORemoteAgentError.blocked
        default:
            throw OLORemoteAgentError.invalidReceipt
        }
    }
}

private final class OLORemoteNoRedirect: NSObject, URLSessionTaskDelegate {
    nonisolated func urlSession(
        _ session: URLSession, task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

private struct OLOQueuedControlPlaneRequest: Codable, Identifiable, Sendable {
    let id: UUID
    let path: String
    let method: String
    let idempotencyKey: String?
    let body: Data?
    /// Flush attempts that ended in a conflict (HTTP 409). Bounded:
    /// a sequence/idempotency conflict never resolves by resending
    /// the identical request, while a concurrent-ingest conflict
    /// resolves on the next try — so 409 retries a few times, then
    /// dead-letters instead of blocking the queue forever.
    var conflictAttempts: Int = 0

    private enum CodingKeys: String, CodingKey {
        case id, path, method, idempotencyKey, body, conflictAttempts
    }

    init(id: UUID, path: String, method: String, idempotencyKey: String?, body: Data?) {
        self.id = id
        self.path = path
        self.method = method
        self.idempotencyKey = idempotencyKey
        self.body = body
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(UUID.self, forKey: .id)
        path = try container.decode(String.self, forKey: .path)
        method = try container.decode(String.self, forKey: .method)
        idempotencyKey = try container.decodeIfPresent(String.self, forKey: .idempotencyKey)
        body = try container.decodeIfPresent(Data.self, forKey: .body)
        // Outbox files written before attempt tracking have no key.
        conflictAttempts = try container.decodeIfPresent(Int.self, forKey: .conflictAttempts) ?? 0
    }
}

/// A request the server permanently refused, kept beside the outbox
/// for inspection instead of silently dropped or retried forever.
private struct OLODeadLetterRequest: Codable, Sendable {
    let request: OLOQueuedControlPlaneRequest
    let statusCode: Int
    let deadLetteredAt: Date
}

/// Durable best-effort synchronization. Local Apple actions never wait for this
/// actor; failed requests remain in an Application Support outbox for retry.
actor OLOControlPlaneClient {
    private static let logger = Logger(subsystem: "app.olo.control-plane", category: "sync")
    private let baseURL: URL
    private let session: URLSession
    private let outboxURL: URL
    private let status: OLOControlPlaneStatus?
    private var pending: [OLOQueuedControlPlaneRequest]
    private var isFlushing = false

    init(
        baseURL: URL,
        session: URLSession = .shared,
        outboxURL: URL? = nil,
        status: OLOControlPlaneStatus? = nil
    ) {
        self.baseURL = baseURL
        self.session = session
        self.status = status
        let resolvedURL = outboxURL ?? Self.defaultOutboxURL()
        self.outboxURL = resolvedURL
        if FileManager.default.fileExists(atPath: resolvedURL.path) {
            do {
                self.pending = try JSONDecoder().decode(
                    [OLOQueuedControlPlaneRequest].self,
                    from: Data(contentsOf: resolvedURL)
                )
            } catch {
                Self.logger.error("Unable to read control-plane outbox: \(String(describing: error), privacy: .public)")
                self.pending = []
            }
        } else {
            self.pending = []
        }
        let initialCount = pending.count
        Task { @MainActor in status?.configure(endpoint: baseURL, pendingCount: initialCount) }
    }

    /// Returns false when the request could not be persisted to the
    /// outbox, so callers owning a durable queue (memory candidates)
    /// keep their copy instead of dropping it.
    @discardableResult
    func enqueue<T: Encodable & Sendable>(
        path: String,
        method: String = "POST",
        idempotencyKey: String? = nil,
        body: T
    ) async -> Bool {
        do {
            let request = OLOQueuedControlPlaneRequest(
                id: UUID(),
                path: path,
                method: method,
                idempotencyKey: idempotencyKey,
                body: try Self.encode(body)
            )
            pending.append(request)
            do {
                try persist()
            } catch {
                // Not durable: take it back out so a caller retry
                // cannot duplicate a request the file never held.
                pending.removeAll { $0.id == request.id }
                throw error
            }
            await status?.queued(pending.count)
            Task { await retryPending() }
            return true
        } catch {
            Self.logger.error("Unable to persist control-plane request: \(String(describing: error), privacy: .public)")
            await status?.failed(error.localizedDescription, pendingCount: pending.count)
            return false
        }
    }

    func flush() async throws {
        guard !isFlushing else { return }
        isFlushing = true
        defer { isFlushing = false }
        while let item = pending.first {
            var request = URLRequest(url: baseURL.appending(path: item.path))
            request.httpMethod = item.method
            request.httpBody = item.body
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            if let key = item.idempotencyKey {
                request.setValue(key, forHTTPHeaderField: "Idempotency-Key")
            }
            // Gateway device routes authenticate with the registered
            // device credential, read at send time and never
            // persisted into the outbox file.
            if item.path.hasPrefix("/api/olo/"),
               let credential = ProcessInfo.processInfo.environment["OLO_DEVICE_CREDENTIAL"],
               !credential.isEmpty {
                request.setValue("Bearer \(credential)", forHTTPHeaderField: "Authorization")
            }
            let (_, response) = try await session.data(for: request)
            guard let http = response as? HTTPURLResponse else {
                throw OLOControlPlaneError.invalidResponse
            }
            if 200..<300 ~= http.statusCode {
                pending.removeFirst()
                try persist()
                await status?.synced(pending.count)
                continue
            }
            // Poison-pill handling: a permanent refusal (malformed,
            // forbidden, gone, unprocessable) will refuse the
            // identical bytes forever, so dead-letter it and let the
            // rest of the queue flow. 409 gets bounded retries (a
            // concurrent ingest resolves; a sequence conflict does
            // not), then dead-letters too. Transient failures
            // (408/425/429/5xx, network) stop the flush with the
            // head intact, preserving order.
            if Self.isPermanentRefusal(http.statusCode) {
                try await deadLetter(item, statusCode: http.statusCode)
                continue
            }
            if http.statusCode == 409 {
                pending[0].conflictAttempts += 1
                if pending[0].conflictAttempts >= Self.maxConflictAttempts {
                    try await deadLetter(pending[0], statusCode: http.statusCode)
                    continue
                }
                try persist()
            }
            throw OLOControlPlaneError.server(statusCode: http.statusCode)
        }
    }

    func retryPending() async {
        do {
            try await flush()
        } catch {
            Self.logger.error("Control-plane sync deferred: \(String(describing: error), privacy: .public)")
            await status?.failed(error.localizedDescription, pendingCount: pending.count)
        }
    }

    /// Explicit remote text conversation; never enqueued into the local Action outbox.
    /// A timeout only ends the wait, not the durable server Run.
    func remoteAgentReply(
        _ transcript: String, subjectID: String, sessionID: UUID,
        bodyID: String, turnID: UUID, token: String
    ) async throws -> String {
        guard let components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false),
              components.user == nil, components.password == nil,
              components.query == nil, components.fragment == nil,
              components.path.isEmpty || components.path == "/",
              components.scheme == "https" ||
                (components.scheme == "http" && ["127.0.0.1", "::1", "[::1]"].contains(components.host ?? "")),
              let host = components.host, !host.isEmpty, !token.isEmpty else {
            throw OLORemoteAgentError.unavailable
        }
        var request = URLRequest(url: baseURL.appending(path: "/api/runs/olo"),
                                 cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 12)
        request.httpMethod = "POST"
        request.httpShouldHandleCookies = false
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.httpBody = try JSONSerialization.data(withJSONObject: [
            "subjectId": subjectID, "sessionId": sessionID.uuidString.lowercased(),
            "sourceBodyId": bodyID, "turnId": turnID.uuidString.lowercased(), "transcript": transcript
        ])
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForResource = 12
        configuration.httpShouldSetCookies = false
        let transport = URLSession(configuration: configuration)
        defer { transport.finishTasksAndInvalidate() }
        let delegate = OLORemoteNoRedirect()
        let clock = ContinuousClock()
        let deadline = clock.now.advanced(by: .seconds(25))
        var knownRunID: String?
        while clock.now < deadline {
            try Task.checkCancellation()
            let (bytes, response) = try await transport.bytes(for: request, delegate: delegate)
            guard let http = response as? HTTPURLResponse else { throw OLORemoteAgentError.invalidReceipt }
            guard http.statusCode == 200 || http.statusCode == 201 else {
                throw OLOControlPlaneError.server(statusCode: http.statusCode)
            }
            var data = Data()
            for try await byte in bytes {
                if data.count >= 8_388_608 { throw OLORemoteAgentError.invalidReceipt }
                data.append(byte)
            }
            let result = try OLORemoteAgentReceipt.validated(
                data, httpStatus: http.statusCode, subjectID: subjectID, bodyID: bodyID,
                sessionID: sessionID, turnID: turnID, transcript: transcript
            )
            if let knownRunID, knownRunID != result.runId { throw OLORemoteAgentError.invalidReceipt }
            knownRunID = result.runId
            if result.status == "succeeded", let text = result.message {
                try Task.checkCancellation()
                return text
            }
            try await Task.sleep(for: .milliseconds(500))
        }
        throw OLORemoteAgentError.unknownOutcome
    }

    /// Unified-memory snapshot (GET /api/olo/memories) with the
    /// registered device credential: the read-only cache source.
    /// A paused memory returns an empty snapshot, which clears the
    /// local cache on replace.
    func fetchMemorySnapshot(credential: String) async throws -> OLOMemorySnapshotContract {
        var request = URLRequest(url: baseURL.appending(path: "/api/olo/memories"))
        request.httpMethod = "GET"
        request.setValue("Bearer \(credential)", forHTTPHeaderField: "Authorization")
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else {
            throw OLOControlPlaneError.invalidResponse
        }
        guard 200..<300 ~= http.statusCode else {
            throw OLOControlPlaneError.server(statusCode: http.statusCode)
        }
        struct Envelope: Decodable { let data: OLOMemorySnapshotContract }
        let decoder = JSONDecoder()
        // Server timestamps carry fractional seconds, which the
        // plain .iso8601 strategy rejects.
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        decoder.dateDecodingStrategy = .formatted(formatter)
        return try decoder.decode(Envelope.self, from: data).data
    }

    /// Server-dispatched device actions awaiting claim
    /// (GET /api/olo/device-actions) with the registered device
    /// credential. The server permission chain already decided;
    /// claiming only executes and reports receipts.
    func fetchDeviceActions(credential: String) async throws -> [OLODeviceActionContract] {
        var request = URLRequest(url: baseURL.appending(path: "/api/olo/device-actions"))
        request.httpMethod = "GET"
        request.setValue("Bearer \(credential)", forHTTPHeaderField: "Authorization")
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else {
            throw OLOControlPlaneError.invalidResponse
        }
        guard 200..<300 ~= http.statusCode else {
            throw OLOControlPlaneError.server(statusCode: http.statusCode)
        }
        struct Envelope: Decodable { let data: OLODeviceActionListContract }
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .formatted(formatter)
        return try decoder.decode(Envelope.self, from: data).data.items
    }

    private static let maxConflictAttempts = 3

    private static func isPermanentRefusal(_ statusCode: Int) -> Bool {
        [400, 403, 404, 410, 422].contains(statusCode)
    }

    /// Move the queue head to the dead-letter file (kept for
    /// inspection, never resent) and continue with the next item.
    private func deadLetter(
        _ item: OLOQueuedControlPlaneRequest,
        statusCode: Int
    ) async throws {
        let deadLetterURL = outboxURL
            .deletingLastPathComponent()
            .appending(path: "control-plane-dead-letter-v1.json")
        var deadLetters: [OLODeadLetterRequest] = []
        if let data = try? Data(contentsOf: deadLetterURL),
           let decoded = try? JSONDecoder().decode(
               [OLODeadLetterRequest].self, from: data
           ) {
            deadLetters = decoded
        }
        deadLetters.append(OLODeadLetterRequest(
            request: item, statusCode: statusCode, deadLetteredAt: .now
        ))
        try FileManager.default.createDirectory(
            at: deadLetterURL.deletingLastPathComponent(),
            withIntermediateDirectories: true
        )
        try JSONEncoder().encode(deadLetters).write(
            to: deadLetterURL,
            options: [.atomic, .completeFileProtection]
        )
        pending.removeAll { $0.id == item.id }
        try persist()
        Self.logger.error(
            "Control-plane request dead-lettered after HTTP \(statusCode, privacy: .public): \(item.path, privacy: .public)"
        )
        await status?.failed(
            "一条同步请求被服务端拒绝（HTTP \(statusCode)），已移入死信队列。",
            pendingCount: pending.count
        )
    }

    private func persist() throws {
        let directory = outboxURL.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try JSONEncoder().encode(pending).write(
            to: outboxURL,
            options: [.atomic, .completeFileProtection]
        )
    }

    private static func defaultOutboxURL() -> URL {
        let root = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return root.appending(path: "OLO/control-plane-outbox-v1.json")
    }

    private static func encode<T: Encodable>(_ body: T) throws -> Data {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        return try encoder.encode(body)
    }
}
