# MCP App counter example

最小 MCP Apps（SEP-1865）示例 server，演示 Ocean 宿主层的三条通道：

- `show_counter`：模型可见工具，`_meta.ui.resourceUri: "ui://counter"` 声明 App 视图；
  模型调用后 Ocean 在沙箱 iframe 中挂载视图，并把**批准后**的参数与结果转发给视图。
- `increment`：`_meta.ui.visibility: ["app"]`，对模型不可见，只能由视图经宿主
  `tools/call` 调用。
- `ui://counter`：自包含 HTML 视图（mimeType `text/html;profile=mcp-app`），
  未声明任何 CSP 域名，宿主拒绝其一切外连；视图只用 postMessage JSON-RPC
  与宿主通信（`ui/initialize` 握手、`tools/call`、`ui/update-model-context`）。

## 运行

```bash
cd examples/mcp-app-counter
npm install
node server.mjs   # stdio transport，等待 MCP client 连接
```

接入 Ocean Gateway：在 `apps/gateway/mcp.config.json` 的 `mcpServers` 中加入

```json
{
  "id": "counter",
  "name": "Counter",
  "command": "node",
  "args": ["<abs path>/examples/mcp-app-counter/server.mjs"],
  "enabled": true
}
```

重启 Gateway 后让模型调用 `show_counter`（可带 `start`），对话中出现带
「Counter · Custom」来源标签的计数器视图；点 `+1` 走
视图 → 宿主 → `POST /api/mcp/apps/tool-call` → 本 server 的 `increment`，
并把新计数经 `ui/update-model-context` 回报宿主。

宿主形态与安全模型见 `docs/mcp-apps-host.md`。
