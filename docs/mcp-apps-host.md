# MCP Apps 宿主层

Ocean 对 MCP Apps 官方扩展（SEP-1865）的宿主实现：MCP 工具通过
`_meta.ui.resourceUri` 声明一个 `ui://` HTML 视图资源
（mimeType `text/html;profile=mcp-app`），Ocean 在对话中以沙箱 iframe
渲染该视图，视图与宿主之间走 JSON-RPC 2.0 over postMessage。

## 形态

```
MCP server ──tools/list──▶ Gateway MCPClientManager
             _meta.ui        · 聚合工具元数据透传 mcpUi / mcpApp
                             · visibility 不含 model 的工具不进模型工具集
模型调用工具 ──────────────▶ 工具结果带 mcpApp {serverId, resourceUri, csp, permissions}
                             + structuredContent / isError
UI (packages/ui)             McpAppHost 组件 + lib/mcp-app-host 纯逻辑
  ├─ GET  /api/mcp/apps/resource?serverId&uri   拉 ui:// HTML（校验 mimeType）
  ├─ 沙箱 iframe srcDoc 渲染（CSP meta 注入）
  └─ POST /api/mcp/apps/tool-call              视图 tools/call 转发
Gateway callAppTool          只查该 server 自己的工具目录（跨 server 拒绝），
                             visibility 声明了且不含 app 则拒绝
```

Gateway 连接 MCP server 时在 client capabilities 中声明扩展：
`extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } }`。

### JSON-RPC 通道

| 方向 | 方法 | 说明 |
|---|---|---|
| View → Host | `ui/initialize` | 握手，宿主回 hostInfo/hostCapabilities/hostContext |
| View → Host | `ui/notifications/initialized` | 握手完成，此后宿主才发 tool-input/tool-result |
| View → Host | `tools/call` | 只能调本 server 对 App 可见的工具 |
| View → Host | `ui/message` | 请求把内容作为用户消息加入对话 |
| View → Host | `ui/update-model-context` | 为下一轮模型提供上下文 |
| View → Host | `ui/open-link` | 仅 http/https，宿主以 noopener 新标签打开 |
| View → Host | `ui/request-display-mode` | 目前只授予 `inline` |
| View → Host | `ping` / `ui/notifications/size-changed` | 存活 / 高度自适应 |
| Host → View | `ui/notifications/tool-input` | **批准后**的工具参数（见审批隔离） |
| Host → View | `ui/notifications/tool-result` | 工具结果（含 structuredContent） |
| Host → View | `ui/notifications/tool-cancelled` | 工具被取消/拒绝 |

未知方法回 JSON-RPC error `-32601`；握手未完成前的请求回 `-32002`。

### 工具可见性（`_meta.ui.visibility`）

- 未声明：默认 `model + app`，两边都可调用。
- `["app"]`：对模型隐藏（不进聚合工具集），只能由视图调用。
- `["model"]`：视图调用被 Gateway 拒绝（HTTP 403）。
- `[]`：两边都不可见。

## 安全模型

视图是第三方 HTML，按不可信内容处理：

1. **不透明源沙箱**：iframe 用 `sandbox="allow-scripts"`，故意**不加**
   `allow-same-origin`。与规范「不同源 iframe」相比更严：视图运行在不透明源，
   读不到宿主 DOM、storage、cookie，也无需为 App 单独部署一个源。
   代价是 localStorage 等源绑定 API 不可用，`_meta.ui.permissions`
   （camera/microphone/geolocation/clipboardWrite）映射为 iframe `allow`
   属性后仍可能被浏览器因不透明源拒绝。入站 postMessage 校验
   `event.source === iframe.contentWindow && event.origin === 'null'`。
2. **CSP 按声明构建**：`_meta.ui.csp` 四字段
   （connectDomains/resourceDomains/frameDomains/baseUriDomains）注入为
   HTML 头第一个 `<meta http-equiv="Content-Security-Policy">`。
   省略 = 无外连：`default-src 'none'`，connect/frame/base-uri 为 `'none'`；
   script/style 允许 `'unsafe-inline'`（视图是自包含文档）+ 声明的
   resourceDomains；img/font/media 允许 `data:`（无外连）+ resourceDomains。
   声明值只接受裸 origin（`https://host`、`https://*.host`、可选端口），
   带路径/引号/分号/CSP 关键字的值直接丢弃，防声明注入额外指令。
3. **审批隔离**：待批参数批准前绝不下发视图。`McpAppHost` 的
   `approvedToolInput` 为 null/undefined 时不发送 `tool-input`；
   只有批准后传入非空值才转发。审批卡本身仍是系统组件，外部 MCP
   伪造 `approval_card` 等系统 UI 类型会被 Gateway 降级为文本
   （见 `parseExternalUiMarker`）。
4. **来源标签**：视图上方固定显示 server 名 + `Custom` 标签 + `ui://` URI，
   用户能区分第三方界面与 Ocean 原生界面。
5. **接口鉴权**：`/api/mcp/apps/resource` 与 `/api/mcp/apps/tool-call`
   均非 Public，走现有登录鉴权；工具调用在 Gateway 侧做 server 绑定与
   visibility 校验，视图无法借宿主调用其他 server 的工具。

## 与 Gen2 生成式 UI 的分工

| | Gen2（`contracts/ui` + `UIRenderer`） | MCP Apps（本文） |
|---|---|---|
| 内容来源 | 第一方：模型/工具产出的声明式 UI 数据 | 第三方：MCP server 自带的 HTML 应用 |
| 渲染 | Ocean 原生组件渲染，样式与交互归宿主 | 沙箱 iframe，样式与交互归 App |
| 能力 | 工具结果卡、图表可视化 | 完整交互应用（表单、画布、实时控件） |
| 回传 | Gen2 回传通道（结构化事件） | JSON-RPC：tools/call、ui/message、ui/update-model-context |
| 信任 | 数据经 schema 校验后渲染 | 不可信代码，不透明源 + CSP + 通道白名单 |

两者都不允许产出系统组件：审批卡、计划批准、权限档位、todo 条、
环境选择始终由宿主拥有，模型/第三方只提供待批数据。

## 示例

`examples/mcp-app-counter/`：stdio MCP server，`show_counter` 声明
`ui://counter` 视图，`increment` 为 app-only 工具，视图点 `+1` 经
`tools/call` 递增并用 `ui/update-model-context` 回报。运行与接入方式见
该目录 README。

## 代码位置

- `packages/ui/src/lib/mcp-app-host.ts` — 纯逻辑：CSP 构建/注入、描述符校验、
  `McpAppHostSession` JSON-RPC 分发与握手缓冲（单测 `mcp-app-host.spec.ts`）。
- `packages/ui/src/lib/mcp-app-api.ts` — Gateway 资源拉取/工具调用默认实现。
- `packages/ui/src/components/McpAppHost.tsx` — React 宿主组件（来源标签、
  沙箱 iframe、postMessage 接线）；`html` 不传时自动拉资源，
  `onToolCall` 不传时走 Gateway 端点。
- `apps/gateway/src/mcp/mcp-client.manager.ts` — `_meta.ui` 透传、
  `callAppTool`、`readAppResource`、capabilities 扩展声明。
- `apps/gateway/src/mcp-server/mcp-resources.controller.ts` —
  `GET /api/mcp/apps/resource`、`POST /api/mcp/apps/tool-call`。

## 已知限制

- 仅 `inline` 显示模式；`fullscreen`/`pip` 请求返回 `inline`。
- 宿主不向视图发 JSON-RPC 请求（如 `ui/resource-teardown`），只发通知。
- 本地（Desktop/CLI）会话的 MCP App 尚未接线，当前为 Gateway 云端链路。
- 视图高度靠 `ui/notifications/size-changed` 自适应（120–1200px 钳制），
  未上报时默认 320px。
