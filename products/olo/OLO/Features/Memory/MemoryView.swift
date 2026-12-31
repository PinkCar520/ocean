import SwiftUI

struct MemoryView: View {
    @Environment(OLOCenter.self) private var center
    @State private var memory: FirstEncounterMemory?
    @State private var candidateDraft = ""
    @State private var candidateNotice: String?
    @State private var confirmDeletion = false
    @State private var editing = false
    @State private var selfAnswer = ""
    @State private var relationshipAnswer = ""
    @State private var errorMessage: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text("Memory").font(.caption2).tracking(1.4).foregroundStyle(.secondary)
                Text("你告诉我的事。").font(.largeTitle.bold())
                Text("这里展示首次相遇时你亲自提供的回答，而不是智能体推断出的性格标签。")
                    .font(.footnote).foregroundStyle(.secondary)
                if let memory {
                    VStack(alignment: .leading, spacing: 14) {
                        if let value = memory.selfDescription {
                            memoryRow("关于自己", value)
                        }
                        if let value = memory.relationshipsDescription {
                            memoryRow("家人和朋友", value)
                        }
                        if memory.selfDescription == nil && memory.relationshipsDescription == nil {
                            Text("首次相遇时跳过了文字回答。")
                        }
                        Button("编辑回答") {
                            selfAnswer = memory.selfDescription ?? ""
                            relationshipAnswer = memory.relationshipsDescription ?? ""
                            editing = true
                        }
                        Button("删除首次相遇记忆", role: .destructive) {
                            confirmDeletion = true
                        }
                    }
                    .padding(18)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 22))
                } else {
                    ContentUnavailableView("暂无首次相遇记忆",
                                           systemImage: "brain.head.profile",
                                           description: Text("完成首次初始化后，回答将显示在这里。"))
                }
                // Device memory candidate producer: the owner's own
                // manual entry queues locally (offline-safe) and
                // flushes through the observation outbox for server
                // adjudication. First-encounter answers above stay
                // on-device only and are never queued.
                VStack(alignment: .leading, spacing: 10) {
                    Text("添加记忆").font(.headline)
                    Text("你主动添加的事实会先在本机排队，联网且设备已注册后提交服务端裁决，批准生效后出现在统一记忆中。")
                        .font(.footnote).foregroundStyle(.secondary)
                    TextField("例如：我偏好中文回答", text: $candidateDraft, axis: .vertical)
                        .textFieldStyle(.roundedBorder)
                    Button("加入记忆队列") {
                        enqueueCandidate()
                    }
                    .disabled(candidateDraft.trimmingCharacters(
                        in: .whitespacesAndNewlines
                    ).isEmpty)
                    if let candidateNotice {
                        Text(candidateNotice).font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                }
                .padding(18)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 22))
                if let errorMessage {
                    Text(errorMessage).font(.footnote).foregroundStyle(.red)
                }
            }
            .padding(20)
        }
        .onAppear { memory = FirstEncounterMemoryStore().load() }
        .sheet(isPresented: $editing) {
            NavigationStack {
                Form {
                    Section("关于自己") { TextEditor(text: $selfAnswer).frame(minHeight: 100) }
                    Section("家人和朋友") { TextEditor(text: $relationshipAnswer).frame(minHeight: 100) }
                    Text("回答仅用于本机记忆和设备端模型理解。").font(.footnote)
                    if let errorMessage { Text(errorMessage).foregroundStyle(.red) }
                }
                .navigationTitle("编辑首次相遇记忆")
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("取消") { editing = false }
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("保存") {
                            guard let original = memory else { return }
                            let updated = FirstEncounterMemory(
                                selfDescription: selfAnswer.isEmpty ? nil : selfAnswer,
                                relationshipsDescription: relationshipAnswer.isEmpty ? nil : relationshipAnswer,
                                recordedAt: original.recordedAt
                            )
                            guard FirstEncounterMemoryStore().save(updated) else {
                                errorMessage = "保存失败，请重试。"
                                return
                            }
                            memory = updated
                            errorMessage = nil
                            editing = false
                        }
                    }
                }
            }
        }
        .confirmationDialog("删除首次相遇的回答？",
                            isPresented: $confirmDeletion,
                            titleVisibility: .visible) {
            Button("删除", role: .destructive) {
                if FirstEncounterMemoryStore().delete() {
                    memory = nil
                } else {
                    errorMessage = "删除失败，请重试。"
                }
            }
            Button("取消", role: .cancel) {}
        } message: {
            Text("这不会重置身份或已选择的声音。")
        }
    }

    private func enqueueCandidate() {
        let content = candidateDraft.trimmingCharacters(
            in: .whitespacesAndNewlines
        )
        guard !content.isEmpty else { return }
        guard let store = center.memoryStore else {
            candidateNotice = "记忆队列尚未就绪，请稍后再试。"
            return
        }
        let sync = center.controlPlaneSync
        Task {
            do {
                try await store.enqueueCandidate(MemoryCandidate(
                    content: content,
                    type: "note",
                    explicitUserRequest: true
                ))
                candidateDraft = ""
                candidateNotice = "已加入本机队列，等待提交服务端裁决。"
                await sync?.syncMemory(store: store)
            } catch {
                candidateNotice = "加入队列失败，请重试。"
            }
        }
    }

    private func memoryRow(_ title: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.caption.bold()).foregroundStyle(.secondary)
            Text(value).font(.body)
        }
    }
}
