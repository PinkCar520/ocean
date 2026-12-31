// 本地克隆未生成 Prisma client 时 worker 工具链的 import 会失败；
// 本 spec 只需要工具名/effect，mock 掉 client 类即可（CI 有生成产物时同样无害）。
jest.mock('@prisma/client', () => ({ PrismaClient: class {} }));

import { EgressPolicy } from '../sandbox/egress-policy';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMcpResourceTools } from './mcp-resource.tools';
import { GatewayCheckpointService } from './checkpoint.service';
import {
  CODE_CLOUD_READ_EXEMPTIONS,
  CODE_CLOUD_TOOL_NAMES,
  CODE_GROUP_TOOL_NAMES,
  CODE_LOCAL_TOOL_NAMES,
  DECLARED_TOOL_NAMES,
  DEVICE_GROUP_TOOL_NAMES,
  WORK_TOOL_NAMES,
  MEMORY_GROUP_TOOL_NAMES,
  resolveContextToolNames,
  SYSTEM_GROUP_TOOL_NAMES,
  toolNamesForBinding,
} from './tool-groups';
import { ToolRegistry } from './tool.registry';

const cloudBinding = { environment: 'cloud' as const };
const localBinding = { environment: 'local' as const };

describe('toolNamesForBinding', () => {
  it('unbound work group contains no device or code tools', () => {
    const names = toolNamesForBinding(null, true);
    expect(names).toEqual([...WORK_TOOL_NAMES]);
    for (const device of DEVICE_GROUP_TOOL_NAMES) {
      expect(names).not.toContain(device);
    }
    for (const code of CODE_GROUP_TOOL_NAMES) {
      expect(names).not.toContain(code);
    }
    expect(names).toContain('mcp_call_tool');
  });

  it('cloud group contains code tools, no device tools, no mcp_call_tool', () => {
    const names = toolNamesForBinding(cloudBinding, true);
    expect(names).toEqual([...CODE_CLOUD_TOOL_NAMES]);
    for (const code of CODE_GROUP_TOOL_NAMES) expect(names).toContain(code);
    for (const device of DEVICE_GROUP_TOOL_NAMES) {
      expect(names).not.toContain(device);
    }
    expect(names).not.toContain('mcp_call_tool');
  });

  it('local group contains device tools and no code tools', () => {
    const names = toolNamesForBinding(localBinding, true);
    expect(names).toEqual([...CODE_LOCAL_TOOL_NAMES]);
    for (const device of DEVICE_GROUP_TOOL_NAMES) expect(names).toContain(device);
    for (const code of CODE_GROUP_TOOL_NAMES) {
      expect(names).not.toContain(code);
    }
  });

  it('master switch off yields [] even when bound', () => {
    expect(toolNamesForBinding(cloudBinding, false)).toEqual([]);
    expect(toolNamesForBinding(localBinding, false)).toEqual([]);
    expect(toolNamesForBinding(null, false)).toEqual([]);
  });

  it('stale binding falls back to the work group', () => {
    expect(
      toolNamesForBinding({ environment: 'cloud', stale: true }, true),
    ).toEqual([...WORK_TOOL_NAMES]);
    expect(
      toolNamesForBinding({ environment: 'local', stale: true }, true),
    ).toEqual([...WORK_TOOL_NAMES]);
  });
});

describe('resolveContextToolNames (判定点优先级)', () => {
  it('explicit toolNames outside the group are intersected away', () => {
    expect(
      resolveContextToolNames({
        binding: null,
        autoEscalation: true,
        explicitToolNames: ['echo', 'NotebookRead', 'code.read', 'mcp_call_tool'],
      }),
    ).toEqual(['echo', 'mcp_call_tool']);
    expect(
      resolveContextToolNames({
        binding: cloudBinding,
        autoEscalation: true,
        explicitToolNames: ['code.read', 'mcp_call_tool', 'NotebookEdit'],
      }),
    ).toEqual(['code.read']);
  });

  it('master switch beats explicit toolNames and binding', () => {
    expect(
      resolveContextToolNames({
        binding: cloudBinding,
        autoEscalation: false,
        explicitToolNames: ['code.read', 'echo'],
      }),
    ).toEqual([]);
  });

  it('ceiling is group intersect product ceiling, in one place', () => {
    expect(
      resolveContextToolNames({
        binding: cloudBinding,
        autoEscalation: true,
        productCeiling: ['echo', 'code.read', 'NotebookRead'],
      }),
    ).toEqual(['echo', 'code.read']);
    expect(
      resolveContextToolNames({
        binding: null,
        autoEscalation: true,
        explicitToolNames: ['echo', 'web.get'],
        productCeiling: ['echo'],
      }),
    ).toEqual(['echo']);
  });

  it('no explicit toolNames yields the full group plus system tools', () => {
    expect(
      resolveContextToolNames({ binding: localBinding, autoEscalation: true }),
    ).toEqual([...CODE_LOCAL_TOOL_NAMES, ...SYSTEM_GROUP_TOOL_NAMES, ...MEMORY_GROUP_TOOL_NAMES]);
  });

  it('system planning tools ride the ceiling unless master switch off', () => {
    const names = resolveContextToolNames({
      binding: null,
      autoEscalation: true,
    });
    for (const name of SYSTEM_GROUP_TOOL_NAMES) {
      expect(names).toContain(name);
    }
    expect(
      resolveContextToolNames({ binding: null, autoEscalation: false, memoryEnabled: false }),
    ).toEqual([]);
  });

  it('web toggle off removes web tools, explicit toolNames cannot re-add (issue 11)', () => {
    const off = resolveContextToolNames({
      binding: null, autoEscalation: true, search: false,
    });
    expect(off).not.toContain('web.get');
    expect(off).not.toContain('web_search');
    expect(off).toContain('activate_skill');
    expect(
      resolveContextToolNames({
        binding: null, autoEscalation: true, search: false,
        explicitToolNames: ['web.get', 'web_search', 'echo'],
      }),
    ).toEqual(['echo']);
    // On / absent (API caller did not state a toggle) keeps them.
    for (const search of [true, undefined] as const) {
      const names = resolveContextToolNames({
        binding: null, autoEscalation: true, search,
      });
      expect(names).toContain('web.get');
      expect(names).toContain('web_search');
    }
  });

  it('knowledge toggle gates rag_search only; search toggle does not (18A)', () => {
    expect(
      resolveContextToolNames({ binding: null, autoEscalation: true, knowledge: true }),
    ).toContain('rag_search');
    for (const knowledge of [false, undefined] as const) {
      expect(
        resolveContextToolNames({ binding: null, autoEscalation: true, knowledge }),
      ).not.toContain('rag_search');
    }
    // Explicit toolNames cannot re-add it while the toggle is off.
    expect(
      resolveContextToolNames({
        binding: null, autoEscalation: true, knowledge: false,
        explicitToolNames: ['rag_search', 'echo'],
      }),
    ).toEqual(['echo']);
    // Search on alone never grants knowledge retrieval (semantic split).
    expect(
      resolveContextToolNames({ binding: null, autoEscalation: true, search: true }),
    ).not.toContain('rag_search');
    // Pure chat with knowledge on still retrieves.
    expect(
      resolveContextToolNames({
        binding: null, autoEscalation: false, memoryEnabled: false, knowledge: true,
      }),
    ).toEqual(['rag_search']);
  });

  it('memory tool rides the ceiling in pure chat, gated by memoryEnabled only', () => {
    // 总开关关（纯聊天）仍可记住/忘掉：记忆不是 work 升级。
    expect(
      resolveContextToolNames({ binding: null, autoEscalation: false }),
    ).toEqual([...MEMORY_GROUP_TOOL_NAMES]);
    // 全局/单会话/incognito 合成关 ⇒ 不放行；产品天花板可排除。
    expect(
      resolveContextToolNames({ binding: null, autoEscalation: true, memoryEnabled: false }),
    ).not.toContain('memory');
    expect(
      resolveContextToolNames({ binding: null, autoEscalation: true, productCeiling: ['echo'] }),
    ).toEqual(['echo']);
    // 显式 toolNames 仍只能收窄。
    expect(
      resolveContextToolNames({
        binding: null,
        autoEscalation: true,
        explicitToolNames: ['memory', 'NotebookRead'],
      }),
    ).toEqual(['memory']);
  });
});

describe('registry group declarations', () => {
  const originalSearchUrl = process.env.OCEAN_WEB_SEARCH_URL;

  beforeAll(() => {
    // web_search 仅在配置搜索端点时注册；声明断言需要它在场。
    process.env.OCEAN_WEB_SEARCH_URL = 'https://search.example.test';
  });
  afterAll(() => {
    if (originalSearchUrl === undefined) delete process.env.OCEAN_WEB_SEARCH_URL;
    else process.env.OCEAN_WEB_SEARCH_URL = originalSearchUrl;
  });

  /**
   * 生产注册面：ToolRegistry（builtin/checkpoint/device/code.*）+
   * worker 侧 mcp 工具工厂。cron/team/activate_skill 在
   * worker-agent-tools.ts 内联注册、import 链在 jest 下不可达
   * （ESM/prisma），改源码扫描其工具名与 effect 做声明守卫。
   */
  function registeredTools(): Map<string, { effect?: string }> {
    const fakePrisma = {} as never;
    const registry = new ToolRegistry(
      new EgressPolicy([]),
      {} as never,
      { request: jest.fn() } as never,
      new GatewayCheckpointService(fakePrisma, {}),
      fakePrisma,
      { searchSimilarity: jest.fn() } as never,
      { dispatch: jest.fn() } as never,
    );
    for (const tool of createMcpResourceTools({} as never)) {
      registry.register(tool);
    }
    return new Map(registry.list().map((tool) => [tool.name, tool]));
  }

  function workerSessionTools(): Map<string, { effect?: string }> {
    const source = readFileSync(
      join(__dirname, '../worker/worker-agent-tools.ts'),
      'utf8',
    );
    const tools = new Map<string, { effect?: string }>();
    for (const match of source.matchAll(
      /name: '([a-z_]+)',[\s\S]{0,600}?effect: '([a-z-]+)'/g,
    )) {
      tools.set(match[1], { effect: match[2] });
    }
    const skillSource = readFileSync(
      join(__dirname, '../run/registry-skill-activation.ts'),
      'utf8',
    );
    const skillName = skillSource.match(
      /REGISTRY_SKILL_TOOL = '([a-z_]+)'/,
    )?.[1];
    const skillEffect = skillSource.match(
      /createRegistrySkillTool[\s\S]{0,600}?effect: '([a-z-]+)'/,
    )?.[1];
    if (skillName) tools.set(skillName, { effect: skillEffect });
    return tools;
  }

  function allTools(): Map<string, { effect?: string }> {
    return new Map([...registeredTools(), ...workerSessionTools()]);
  }

  it('every registered tool declares a group; every declared tool is registered', () => {
    const tools = allTools();
    const undeclared = [...tools.keys()].filter(
      (name) => !DECLARED_TOOL_NAMES.has(name),
    );
    if (undeclared.length > 0) {
      throw new Error(
        `Tools registered without a group declaration in tool-groups.ts: ${undeclared.join(', ')}. ` +
          'Declare which context (work/code-cloud/code-local) each belongs to.',
      );
    }
    const missing = [...DECLARED_TOOL_NAMES].filter(
      (name) => !tools.has(name),
    );
    expect(missing).toEqual([]);
  });

  it('code-cloud contains no non-read tool outside the explicit exemptions', () => {
    const tools = allTools();
    for (const name of CODE_CLOUD_TOOL_NAMES) {
      const tool = tools.get(name);
      expect(tool).toBeDefined();
      if (tool!.effect !== 'read') {
        expect(Object.hasOwn(CODE_CLOUD_READ_EXEMPTIONS, name)).toBe(true);
      }
    }
    expect(CODE_CLOUD_TOOL_NAMES).not.toContain('mcp_call_tool');
  });

  it('exemptions stay honest: listed tools are in code-cloud and non-read', () => {
    const tools = allTools();
    for (const [name, reason] of Object.entries(CODE_CLOUD_READ_EXEMPTIONS)) {
      expect(reason.length).toBeGreaterThan(0);
      expect(CODE_CLOUD_TOOL_NAMES).toContain(name);
      expect(tools.get(name)?.effect).not.toBe('read');
    }
  });
});
