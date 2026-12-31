# OLO

OLO 是持续的个人智能层，理解 Context、预判需求，并在授权范围内协调设备与服务。OLO One 是它在现实世界中的主要 Physical Presence。

**Human Pull → World Push · One AI · Many Bodies · Reduce Cognitive Load**

从 [文档索引](docs/README.md)开始，产品基线为 [Product PRD v1.2](docs/product/OLO_Product_PRD_v1.2.md)。[v1.1](docs/product/OLO_Product_PRD_v1.1.md)与 [v1.0](docs/product/OLO_Product_PRD_v1.0.md)作为历史版本保留。

[场景规格](docs/scenarios/OLO-Scenario-Specification.md)解释人的状态变化；[Context Model v0.2](docs/context/OLO-Context-Model-v0.2.md)、[SR-003](docs/scenarios/SR-003-Leaving-Cybercab.md)、[Runtime](docs/runtime/OLO-Agent-Runtime.md)与 [Ambient Display](docs/interaction/OLO-Ambient-Display.md)均有未定事项。

当前仓库含 iOS / watchOS 原型；文档中的未来体验不表示代码已实现。工程工作从 [ENGINEERING](docs/ENGINEERING.md)和相应子 PRD 开始。

## System implementation

服务端只有一套执行与权限链：设备回合进入 Gateway 持久回合，
与主对话共用工具注册表、权限判定与审计；生活场景档位上限为
自动档，付款与发消息类动作逐次人工确认。提醒与起床闹钟是
注册设备动作工具，服务端派发、设备执行并读回验证、回执回写
回合审计。设备本地发起的动作只上报回执，本地确认只是审计
事实，不作服务端判定依据。`services/api` 只保留显式远程回合
转发，不持有任务、工具或权限状态。

验证不依赖第三方包的数据集结构：

```sh
python3 evals/run.py evals/datasets/v0.1.jsonl --minimum 50
```

安装开发依赖后运行后端测试：

```sh
python3 -m venv .venv
.venv/bin/pip install -e '.[dev]'
.venv/bin/pytest
```

iOS 合同由共享 JSON Schema 生成并在测试中检查是否过期。共享契约（`openapi.yaml`、
`schemas/domain.schema.json`、`generate_swift.py`）在 monorepo 根部的
`packages/contracts/`（Ocean 与 OLO 共用的单一权威源），在 monorepo 根目录运行：

```sh
python3 packages/contracts/generate_swift.py
python3 packages/contracts/generate_swift.py --check
```

在 OLO scheme 中设置 `OLO_CONTROL_PLANE_URL` 与注册设备凭证
`OLO_DEVICE_CREDENTIAL` 即可启用同步：感知记录、记忆候选与
设备动作回执使用持久化 outbox 按序上传，服务端派发的设备
动作在同步时领取执行。未设置地址或网络失败时，本地执行、
系统权限检查、取消与读回验证仍然独立工作，回执在本地账本
排队等待上报。

行业趋同判断与动态证据见 [AI Device & Industry Convergence](docs/research/OLO-AI-Device-Industry-Convergence.md)。OLO 认可 Persistent Personal Agent、Ambient Intelligence 与 One AI · Many Bodies 正在成为下一代个人计算范式。
