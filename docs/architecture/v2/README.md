# Ocean v2 架构升级文档

本目录是 Ocean 从企业工作流助手升级为统一 Code、Work、Life 智能体平台的执行基线。

- [目标架构](./ARCHITECTURE.md)：系统边界、领域模型、依赖方向和完成标准。
- [架构决策](./ADR.md)：需要确认并长期保留的关键决策。
- [迁移计划](./MIGRATION_PLAN.md)：可独立验收和回滚的实施阶段。
- [Ocean Agent Platform](./OCEAN_AGENT_PLATFORM.md)：现行研发主线，含 32 个模块和同模块统一验收。
- [Core v2 研发与验收](./CORE_V2_DEVELOPMENT.md)：当前执行内核的源码入口、已合并基线、验收证据与剩余缺口。

## 建议评审顺序

1. `ADR-001` 至 `ADR-008` 已于 2026-09-14 确认。
2. 再评审目标架构中的 Space、Run 和 Nest/Python 边界。
3. 最后确认迁移阶段与验收标准。

架构决策已经确认，可以正式进入 Phase 0 的工程基线整理。Space 数据迁移和 Run Engine 替换仍应按照迁移计划的阶段顺序实施。
