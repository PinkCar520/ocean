import CryptoKit
import Foundation

protocol AgentControlPlaneSyncing: Sendable {
    func remoteAgentReply(_ request: AgentRequest, sessionID: UUID) async throws -> String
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
    private let reminderExecutor: ReminderExecutor
    private let wakeAlarms: WakeAlarmService
    private let subjectID: String
    private let bodyID: String
    private var readyTaskIDs: Set<UUID> = []
    private var pendingStarts: [UUID: [PendingStart]] = [:]
    private var readyActionIDs: Set<String> = []
    private var pendingUpdates: [String: [PendingUpdate]] = [:]
    private var intentByTaskID: [UUID: String] = [:]
    /// Locally initiated actions awaiting a terminal outcome; the
    /// terminal update becomes the local receipt reported to the
    /// server as an audit fact (never a permission decision).
    private var localActions: [String: PendingStart] = [:]
    private var reportedLocalReceipts: Set<String> = []
    private var claimingDeviceActions = false
    private var memoryStore: (any MemoryStore)?

    @MainActor
    init(
        client: OLOControlPlaneClient?,
        ledger: OLOActionReceiptLedger,
        subjectID: String,
        bodyID: String,
        reminderExecutor: ReminderExecutor = ReminderExecutor(),
        wakeAlarms: WakeAlarmService = WakeAlarmService()
    ) {
        self.client = client
        self.ledger = ledger
        self.subjectID = subjectID
        self.bodyID = bodyID
        self.reminderExecutor = reminderExecutor
        self.wakeAlarms = wakeAlarms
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
            // Perception only: the request itself is executed by the
            // local confirmed flow or the durable remote Run, never
            // by a second server-side intent system.
            await client.enqueue(
                path: "/api/olo/observations",
                idempotencyKey: observation.id,
                body: OLOObservationIngestContract(
                    observation: observation,
                    sequence: nextObservationSequence()
                )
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
        // Locally initiated action: the local confirmation already
        // happened on device. Nothing is posted for a server
        // decision; only the terminal receipt is reported, as an
        // audit fact carrying localConfirmation.
        localActions[start.actionID] = start
        await ledger.begin(
            actionID: start.actionID,
            requestID: start.requestID,
            taskID: taskID,
            capability: capabilityIdentifier(for: start.toolID),
            intent: intentByTaskID[taskID] ?? "OLO action"
        )
        readyActionIDs.insert(start.actionID)
        let deferred = pendingUpdates.removeValue(forKey: start.actionID) ?? []
        for update in deferred {
            await sendUpdate(actionID: start.actionID, update: update)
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
        await claimServerDeviceActions()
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
        // Only terminal outcomes become a local receipt; accepted /
        // completed are intermediate ledger states. Each action
        // reports exactly once from here; the outbox owns delivery
        // retries.
        guard ["verified", "rejected", "outcome_unknown"].contains(update.status),
              !reportedLocalReceipts.contains(actionID),
              let start = localActions[actionID],
              let client else { return }
        reportedLocalReceipts.insert(actionID)
        await client.enqueue(
            path: "/api/olo/device-actions/local-receipts",
            idempotencyKey: actionID,
            body: OLOLocalDeviceActionReceiptContract(
                id: actionID,
                capability: capabilityIdentifier(for: start.toolID),
                toolName: toolName(for: start.toolID),
                arguments: start.arguments,
                status: update.status,
                providerRef: update.providerRef,
                evidence: update.evidence,
                summary: update.summary,
                localConfirmation: .confirmed
            )
        )
    }

    private func toolName(for toolID: String) -> String {
        switch toolID {
        case ReminderTool.identifier: "device_reminder_create"
        case "wake.alarm.schedule": "device_wake_schedule"
        default: toolID
        }
    }

    /// Claim server-dispatched device actions, execute them with
    /// the same local executors, read-back verify, and report
    /// receipts against the Run. The server already ran the
    /// permission chain; the device never re-decides, it only
    /// executes and reports facts. Actions whose terminal outcome
    /// is already in the ledger are not executed again — their
    /// recorded receipt is re-reported instead.
    private func claimServerDeviceActions() async {
        guard let client,
              let credential = ProcessInfo.processInfo.environment["OLO_DEVICE_CREDENTIAL"],
              !credential.isEmpty,
              !claimingDeviceActions else { return }
        claimingDeviceActions = true
        defer { claimingDeviceActions = false }
        guard let actions = try? await client.fetchDeviceActions(credential: credential) else { return }
        for action in actions where action.origin == .server && action.status == .prepared {
            await executeServerDeviceAction(action, client: client)
        }
        await client.retryPending()
    }

    private func executeServerDeviceAction(
        _ action: OLODeviceActionContract,
        client: OLOControlPlaneClient
    ) async {
        if let recorded = await ledger.all().first(where: { $0.actionID == action.id }),
           ["verified", "rejected", "outcome_unknown"].contains(recorded.status) {
            await reportReceipt(
                client: client, actionID: action.id, status: recorded.status,
                providerRef: recorded.providerRef, evidence: recorded.evidence,
                summary: recorded.summary
            )
            return
        }
        await ledger.begin(
            actionID: action.id,
            requestID: action.toolCallId ?? action.id,
            taskID: UUID(),
            capability: action.capability,
            intent: action.arguments["title"] ?? action.toolName,
            summary: "已领取服务端派发的设备动作"
        )
        await reportReceipt(
            client: client, actionID: action.id, status: "submitted",
            providerRef: nil, evidence: [:], summary: "Claimed by the registered device"
        )
        do {
            let outcome = try await performServerDeviceAction(action)
            await ledger.update(
                actionID: action.id, status: "verified",
                providerRef: outcome.providerRef, evidence: outcome.evidence,
                summary: outcome.summary
            )
            await reportReceipt(
                client: client, actionID: action.id, status: "accepted",
                providerRef: outcome.providerRef, evidence: [:], summary: outcome.summary
            )
            await reportReceipt(
                client: client, actionID: action.id, status: "completed",
                providerRef: outcome.providerRef, evidence: [:], summary: outcome.summary
            )
            await reportReceipt(
                client: client, actionID: action.id, status: "verified",
                providerRef: outcome.providerRef, evidence: outcome.evidence,
                summary: outcome.summary
            )
        } catch {
            let summary = error.localizedDescription
            await ledger.update(
                actionID: action.id, status: "rejected",
                providerRef: nil, evidence: [:], summary: summary
            )
            await reportReceipt(
                client: client, actionID: action.id, status: "rejected",
                providerRef: nil, evidence: [:], summary: summary
            )
        }
    }

    private func reportReceipt(
        client: OLOControlPlaneClient,
        actionID: String,
        status: String,
        providerRef: String?,
        evidence: [String: String],
        summary: String
    ) async {
        await client.enqueue(
            path: "/api/olo/device-actions/\(actionID)/receipts",
            body: OLODeviceActionReceiptReportContract(
                status: status,
                providerRef: providerRef,
                evidence: evidence,
                summary: summary,
                localConfirmation: .notRequired
            )
        )
    }

    private struct DeviceActionOutcome {
        let providerRef: String
        let evidence: [String: String]
        let summary: String
    }

    private func performServerDeviceAction(
        _ action: OLODeviceActionContract
    ) async throws -> DeviceActionOutcome {
        switch action.toolName {
        case "device_reminder_create":
            guard let title = action.arguments["title"], !title.isEmpty,
                  let rawDue = action.arguments["dueDate"],
                  let dueDate = Self.parseDate(rawDue), dueDate > .now else {
                throw OLOControlPlaneError.invalidResponse
            }
            let intent = ReminderIntent(title: title, dueDate: dueDate)
            try await reminderExecutor.authorize()
            let identifier = try await reminderExecutor.create(intent)
            try await reminderExecutor.verify(identifier: identifier, intent: intent)
            return DeviceActionOutcome(
                providerRef: identifier,
                evidence: [
                    "identifier": identifier,
                    "providerReadback": identifier,
                    "title": title,
                    "dueDate": dueDate.ISO8601Format(),
                ],
                summary: "Verified by the iPhone reminder read-back"
            )
        case "device_wake_schedule":
            guard let title = action.arguments["title"], !title.isEmpty,
                  let rawWake = action.arguments["wakeDate"],
                  let wakeDate = Self.parseDate(rawWake), wakeDate > .now else {
                throw OLOControlPlaneError.invalidResponse
            }
            let departureDate = action.arguments["departureDate"].flatMap(Self.parseDate) ?? wakeDate
            let plan = WakePlan(
                commitment: WakeCommitment(
                    id: action.id, title: title,
                    startDate: departureDate, location: nil
                ),
                wakeDate: wakeDate,
                departureDate: departureDate,
                preparationMinutes: 0,
                travelMinutes: 0,
                arrivalBufferMinutes: 0
            )
            // Deterministic alarm identity from the action id, so a
            // re-claim after a crash targets the same system alarm
            // instead of creating a second one.
            let alarmID = Self.stableMemoryID(serverId: action.id)
            let scheduled = try await wakeAlarms.schedule(plan: plan, id: alarmID, now: .now)
            let state = try await wakeAlarms.state(id: scheduled)
            guard state != .unavailable else { throw WakeAlarmError.verificationFailed }
            let providerRef = scheduled.uuidString.lowercased()
            return DeviceActionOutcome(
                providerRef: providerRef,
                evidence: [
                    "alarmID": providerRef,
                    "providerReadback": providerRef,
                    "systemState": state == .alerting ? "alerting" : "scheduled",
                    "wakeDate": wakeDate.ISO8601Format(),
                ],
                summary: "Verified by AlarmKit UUID read-back"
            )
        default:
            throw OLOControlPlaneError.invalidResponse
        }
    }

    private static func parseDate(_ raw: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: raw) ?? ISO8601DateFormatter().date(from: raw)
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
