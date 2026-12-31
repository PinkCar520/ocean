import { GatewayCheckpointService } from './checkpoint.service';
import type { ToolDescriptor } from '@ocean/core';
import { Inject, Injectable, Optional } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';

import { ArtifactStore } from '../artifact/artifact.store';
import { EgressPolicy } from '../sandbox/egress-policy';
import { createBuiltinTools } from './builtin.tools';
import { TOOL_REGISTRY, Tool } from './tool.types';
import { DeviceRpcBroker } from './device-rpc.broker';
import { createDeviceTools } from './device.tools';
import { createCodeReadTools } from './code-read.tools';
import { createMemoryTool } from './memory.tools';
import { createRagSearchTool } from './rag.tools';
import { createOloDeviceTools } from './olo-device.tools';
import { OloDeviceActionService } from '../olo/olo-device-action.service';
import type { RAGService } from '../rag/rag.service';

@Injectable()
export class ToolRegistry {
  private readonly tools = new Map<string, Tool>();

  constructor(
    egress: EgressPolicy = EgressPolicy.fromEnv(),
    artifactStore?: ArtifactStore,
    @Optional() deviceRpc?: DeviceRpcBroker,
    @Optional() checkpoints?: GatewayCheckpointService,
    @Optional() @Inject('PRISMA_CLIENT') prisma?: PrismaClient,
    @Optional() @Inject('RAG_SERVICE') rag?: Pick<RAGService, 'searchSimilarity'>,
    @Optional() oloDeviceActions?: OloDeviceActionService,
  ) {
    for (const tool of createBuiltinTools(egress, artifactStore)) {
      this.register(tool);
    }
    if (checkpoints) for (const tool of checkpoints.tools()) this.register(tool);
    if (deviceRpc) for (const tool of createDeviceTools(deviceRpc)) this.register(tool);
    // code.* 只读代码工具：目标仓库来自会话绑定，需要 DB 解析
    // run → session → binding（与 checkpoint/device 同一机制）。
    if (prisma) for (const tool of createCodeReadTools(prisma)) this.register(tool);
    // memory 生活记忆工具（A5）：读写本人 Life Space，需要 DB。
    if (prisma) this.register(createMemoryTool(prisma));
    // rag_search 知识库检索工具（18A）：知识开关门控进工具面。
    if (prisma && rag) this.register(createRagSearchTool(rag, prisma));
    // Life-scene device tools (docs/specs/olo-device.md): Reminder/Wake dispatch
    // persistent device actions; receipts come back against the Run.
    if (oloDeviceActions) {
      for (const tool of createOloDeviceTools(oloDeviceActions)) this.register(tool);
    }
  }

  register(tool: Tool): void {
    this.tools.set(tool.name, tool);
  }

  /** Expose Gateway tools through the same descriptor contract as local hosts. */
  getDescriptor(name: string): ToolDescriptor | undefined {
    const tool = this.tools.get(name);
    if (!tool) return undefined;
    return {
      name: tool.name,
      host: 'remote',
      validate: input => tool.inputSchema ? tool.inputSchema.parseAsync(input) : input,
    };
  }

  get(name: string): Tool | undefined {
    return this.tools.get(name);
  }

  list(): Tool[] {
    return [...this.tools.values()];
  }
}

export { TOOL_REGISTRY };
