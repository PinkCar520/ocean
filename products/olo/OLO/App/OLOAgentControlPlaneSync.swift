import CryptoKit
import Foundation

protocol AgentControlPlaneSyncing: Sendable {
    func remoteAgentReply(_ request: AgentRequest, sessionID: UUID) async throws -> String
    func captureVoiceTranscript(_ text: String, sessionID: UUID) async
    func capture(request: AgentRequest) async
    func startAction(
        taskID: UUID,
        actionID: String,
        requestID: String,
        toolID: String,
        arguments: [String: String]
    ) async
    func updateAction(
        actionID: String,
        status: String,
        providerRef: String?,
        evidence: [String: String],
        summary: String
    ) async
    func retryPending() async
    /// Flush queued memory candidates through the observation
    /// outbox, then pull the unified-memory snapshot into the
    /// read-only cache. No-op without a configured endpoint and
    /// registered device credential.
    func syncMemory(store: any MemoryStore) async
}

extension AgentControlPlaneSyncing {
    func remoteAgentReply(_ request: AgentRequest, sessionID: UUID) async throws -> String {
        throw OLORemoteAgentError.unavailable
    }
    func retryPending() async {}
    func syncMemory(store: any MemoryStore) async {}
    func captureVoiceTranscript(_ text: String, sessionID: UUID) async {}
}

actor OLOAgentControlPlaneSync: AgentControlPlaneSyncing {
    private struct PendingUpdate: Sendable {
        let status: String
        let providerRef: String?
        let evidence: [String: String]
        let summary: String
    }

    private struct PendingStart: Sendable {
        let actionID: String
        let requestID: String
        let toolID: String
        let arguments: [String: String]
    }

    private let client: OLOControlPlaneClient?
    private let ledger: OLOActionReceiptLedger
    private let subjectID: String
    private let bodyID: String
    private var readyTaskIDs: Set<UUID> = []
    private var pendingStarts: [UUID: [PendingStart]] = [:]
    private var readyActionIDs: Set<String> = []
    private var pendingUpdates: [String: [PendingUpdate]] = [:]
    private var intentByTaskID: [UUID: String] = [:]
    private var memoryStore: (any MemoryStore)?

    init(
        client: OLOControlPlaneClient?,
        ledger: OLOActionReceiptLedger,
        subjectID: String,
        bodyID: String
    ) {
        self.client = client
        self.ledger = ledger
        self.subjectID = subjectID
        self.bodyID = bodyID
    }

    @MainActor
    static func configuredFromEnvironment(
        ledger: OLOActionReceiptLedger,
        status: OLOControlPlaneStatus
    ) -> OLOAgentControlPlaneSync {
        let defaults = UserDefaults.standard
        let subjectID = stableIdentifier(key: "OLOControlPlaneSubjectID", prefix: "person", defaults: defaults)
        let bodyID = stableIdentifier(key: "OLOControlPlaneBodyID", prefix: "iphone", defaults: defaults)
        let client: OLOControlPlaneClient?
        if let rawURL = ProcessInfo.processInfo.environment["OLO_CONTROL_PLANE_URL"],
           let url = URL(string: rawURL),
           let scheme = url.scheme,
           ["http", "https"].contains(scheme) {
            let configured = OLOControlPlaneClient(baseURL: url, status: status)
            Task { await configured.retryPending() }
            client = configured
        } else {
            status.configure(endpoint: nil)
            client = nil
        }
        return OLOAgentControlPlaneSync(
            client: client,
            ledger: ledger,
            subjectID: subjectID,
            bodyID: bodyID
        )
    }

    func captureVoiceTranscript(_ text: String, sessionID: UUID) async {
        guard let client,
              let token = ProcessInfo.processInfo.environment["OLO_VOICE_CAPTURE_TOKEN"],
              !token.isEmpty else { return }
        do {
            try await client.captureVoiceTranscript(
                text,
                subjectID: subjectID,
                sessionID: sessionID.uuidString.lowercased(),
                bodyID: bodyID,
                token: token
            )
        } catch {
            // Local, user-confirmed Agent execution must not depend on
            // experimental remote capture availability.
        }
    }

    func remoteAgentReply(_ request: AgentRequest, sessionID: UUID) async throws -> String {
        guard let client,
              let token = ProcessInfo.processInfo.environment["OLO_REMOTE_AGENT_TOKEN"],
              !token.isEmpty else { throw OLORemoteAgentError.unavailable }
        return try await client.remoteAgentReply(
            request.input, subjectID: subjectID, sessionID: sessionID,
            bodyID: bodyID, turnID: request.id, token: token
        )
    }

    func capture(request: AgentRequest) async {
        intentByTaskID[request.id] = request.input
        let taskID = "task_\(request.id.uuidString.lowercased())"
        var payload = ["inputSource": request.source.rawValue]
        if let location = request.context.locationSummary { payload["location"] = location }
        if let timeOfDay = request.context.timeOfDay { payload["timeOfDay"] = timeOfDay.rawValue }
        payload["upcomingEventCount"] = String(request.context.upcomingEventCount)
        let observation = OLOObservationContract(
            id: "obs_\(request.id.uuidString.lowercased())",
            schemaVersion: 1,
            subjectId: subjectID,
            kind: "agent.request.context",
            payload: payload,
            source: OLOObservationSourceContract(
                provider: "olo.ios",
                bodyId: bodyID,
                sourceRef: taskID
            ),
            observedAt: request.context.timestamp,
            receivedAt: .now,
            validUntil: request.context.timestamp.addingTimeInterval(3600),
            confidence: 1,
            sensitivity: .personal,
            permissionScope: "agent.request"
        )
        if let client {
            await client.enqueue(
                path: "/v1/observations",
                idempotencyKey: observation.id,
                body: observation
            )
            await client.enqueue(
                path: "/v1/intents",
                idempotencyKey: taskID,
                body: OLOIntentContract(id: taskID, subjectId: subjectID, rawIntent: request.input)
            )
        }
        readyTaskIDs.insert(request.id)
        let deferred = pendingStarts.removeValue(forKey: request.id) ?? []
        for start in deferred {
            await bootstrapAction(taskID: request.id, start: start)
        }
    }

    func startAction(
        taskID: UUID,
        actionID: String,
        requestID: String,
        toolID: String,
        arguments: [String: String]
    ) async {
        let start = PendingStart(
            actionID: actionID,
            requestID: requestID,
            toolID: toolID,
            arguments: arguments
        )
        guard readyTaskIDs.contains(taskID) else {
            pendingStarts[taskID, default: []].append(start)
            return
        }
        await bootstrapAction(taskID: taskID, start: start)
    }

    private func bootstrapAction(taskID: UUID, start: PendingStart) async {
        let actionID = start.actionID
        let capability = capabilityIdentifier(for: start.toolID)
        let taskContractID = "task_\(taskID.uuidString.lowercased())"
        let planID = "plan_\(taskID.uuidString.lowercased())"
        await ledger.begin(
            actionID: actionID,
            requestID: start.requestID,
            taskID: taskID,
            capability: capability,
            intent: intentByTaskID[taskID] ?? "OLO action"
        )
        if let client {
            await client.enqueue(
                path: "/v1/bodies/\(bodyID)/capabilities",
                body: OLOCapabilityContract(
                    capability: capability,
                    execution: "device",
                    sideEffect: "reversible_write",
                    supportsIdempotency: true,
                    supportsQuery: true,
                    supportsCancel: true
                )
            )
            await client.enqueue(
                path: "/v1/plans/\(planID)/decisions",
                body: OLOPermissionDecisionContract(
                    subjectId: subjectID,
                    capability: capability,
                    purpose: "user_requested_action",
                    planRevision: 1,
                    decision: "confirmed",
                    reason: "User confirmed the displayed local proposal"
                )
            )
            await client.enqueue(
                path: "/v1/actions",
                idempotencyKey: start.requestID,
                body: OLOActionCreateContract(
                    id: actionID,
                    requestId: start.requestID,
                    subjectId: subjectID,
                    taskId: taskContractID,
                    planId: planID,
                    planRevision: 1,
                    capability: capability,
                    arguments: start.arguments,
                    permissionDecision: "confirmed"
                )
            )
            await sendRemoteUpdate(
                actionID: actionID,
                update: PendingUpdate(
                    status: "submitted",
                    providerRef: nil,
                    evidence: [:],
                    summary: "Dispatched to the iPhone body"
                )
            )
        }
        readyActionIDs.insert(actionID)
        let deferred = pendingUpdates.removeValue(forKey: actionID) ?? []
        for update in deferred {
            await sendUpdate(actionID: actionID, update: update)
        }
    }

    func updateAction(
        actionID: String,
        status: String,
        providerRef: String?,
        evidence: [String: String],
        summary: String
    ) async {
        let update = PendingUpdate(
            status: status,
            providerRef: providerRef,
            evidence: evidence,
            summary: summary
        )
        guard readyActionIDs.contains(actionID) else {
            pendingUpdates[actionID, default: []].append(update)
            return
        }
        await sendUpdate(actionID: actionID, update: update)
    }

    func retryPending() async {
        await client?.retryPending()
        if let memoryStore {
            await syncMemory(store: memoryStore)
        }
    }

    func syncMemory(store: any MemoryStore) async {
        memoryStore = store
        guard let client,
              let credential = ProcessInfo.processInfo.environment["OLO_DEVICE_CREDENTIAL"],
              !credential.isEmpty else { return }
        // 1. Flush the offline candidate queue in capture order into
        // the durable observation outbox (kind memory.candidate);
        // the server adjudicates, the device never does. A candidate
        // leaves the local queue only once the outbox owns it.
        if let candidates = try? await store.pendingCandidates() {
            for candidate in candidates {
                let observation = OLOObservationContract(
                    id: "obs_\(candidate.id.uuidString.lowercased())",
                    schemaVersion: 1,
                    subjectId: subjectID,
                    kind: "memory.candidate",
                    payload: candidate.observationPayload,
                    source: OLOObservationSourceContract(
                        provider: "olo.ios",
                        bodyId: bodyID,
                        sourceRef: candidate.id.uuidString.lowercased()
                    ),
                    observedAt: candidate.capturedAt,
                    receivedAt: .now,
                    validUntil: nil,
                    confidence: candidate.confidence,
                    sensitivity: OLOContractSensitivity(rawValue: candidate.sensitivity) ?? .personal,
                    permissionScope: "memory.candidate"
                )
                let queued = await client.enqueue(
                    path: "/api/olo/observations",
                    idempotencyKey: candidate.idempotencyKey,
                    body: OLOObservationIngestContract(
                        observation: observation,
                        sequence: nextObservationSequence()
                    )
                )
                if queued {
                    try? await store.removeCandidate(id: candidate.id)
                } else {
                    break
                }
            }
        }
        await client.retryPending()
        // 2. Pull the snapshot and replace the cache wholesale; an
        // empty snapshot (memory paused) clears the cache.
        if let snapshot = try? await client.fetchMemorySnapshot(credential: credential) {
            let items = snapshot.items.map { item in
                MemoryItem(
                    id: Self.stableMemoryID(serverId: item.id),
                    serverId: item.id,
                    kind: Self.memoryKind(for: item.type),
                    title: String(item.content.prefix(40)),
                    content: item.content,
                    tags: item.tags,
                    source: .explicit,
                    origin: MemoryOrigin(rawValue: item.source) ?? .olo,
                    visibility: .life,
                    status: .active,
                    importance: .medium,
                    createdAt: item.createdAt,
                    updatedAt: item.updatedAt
                )
            }
            try? await store.replaceSnapshot(items)
        }
    }

    /// Device outbox sequence for gateway observation ingest:
    /// strictly increasing per device, persisted across launches.
    private func nextObservationSequence() -> Int {
        let defaults = UserDefaults.standard
        let key = "OLOObservationSequence"
        let next = defaults.integer(forKey: key) + 1
        defaults.set(next, forKey: key)
        return next
    }

    /// Server memory ids are not UUIDs; deriving the cache id
    /// deterministically from the server id keeps snapshot identity
    /// stable across syncs (a fresh UUID per pull would delete and
    /// re-insert every row, churning identity and ordering).
    static func stableMemoryID(serverId: String) -> UUID {
        if let uuid = UUID(uuidString: serverId) { return uuid }
        var bytes = Array(SHA256.hash(data: Data(serverId.utf8)).prefix(16))
        bytes[6] = (bytes[6] & 0x0F) | 0x50 // version 5 shape
        bytes[8] = (bytes[8] & 0x3F) | 0x80 // RFC 4122 variant
        return UUID(uuid: (
            bytes[0], bytes[1], bytes[2], bytes[3],
            bytes[4], bytes[5], bytes[6], bytes[7],
            bytes[8], bytes[9], bytes[10], bytes[11],
            bytes[12], bytes[13], bytes[14], bytes[15]
        ))
    }

    private static func memoryKind(for type: String) -> MemoryKind {
        switch type {
        case "preference": .preference
        case "diary": .episodic
        case "reminder": .event
        default: .fact
        }
    }

    private func sendUpdate(actionID: String, update: PendingUpdate) async {
        await ledger.update(
            actionID: actionID,
            status: update.status,
            providerRef: update.providerRef,
            evidence: update.evidence,
            summary: update.summary
        )
        await sendRemoteUpdate(actionID: actionID, update: update)
    }

    private func sendRemoteUpdate(actionID: String, update: PendingUpdate) async {
        guard let client else { return }
        await client.enqueue(
            path: "/v1/actions/\(actionID)/results",
            body: OLOActionResultContract(
                status: update.status,
                providerRef: update.providerRef,
                evidence: update.evidence,
                summary: update.summary
            )
        )
    }

    private func capabilityIdentifier(for toolID: String) -> String {
        switch toolID {
        case ReminderTool.identifier: "apple.reminders.create.v1"
        case "wake.alarm.schedule": "apple.alarms.schedule.v1"
        default: toolID
        }
    }

    private static func stableIdentifier(
        key: String,
        prefix: String,
        defaults: UserDefaults
    ) -> String {
        if let existing = defaults.string(forKey: key) { return existing }
        let created = "\(prefix)_\(UUID().uuidString.lowercased())"
        defaults.set(created, forKey: key)
        return created
    }
}
