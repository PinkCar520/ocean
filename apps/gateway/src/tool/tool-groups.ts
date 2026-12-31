/**
 * tool-groups.ts —— 工具按上下文加载的分组定义（纯数据 + 纯函数）。
 *
 * 工具可见性与工具可执行性是两层：分组决定模型看得见什么（本文件），
 * Manual/Auto + 分类器决定调用放不放行（权限链，不在此合并）。
 *
 * - chat（总开关关）：空集，绑定不豁免——开关是用户总闸，优先级最高。
 * - work（未绑定 + 总开关开）：builtin + mcp + checkpoint + 会话级工具
 *   （delegate/skill/cron/team）。不含 device 组：未绑定时本地文件面关闭。
 * - code-cloud（绑定 cloud）：work 去掉 mcp_call_tool（可调用任意已连接
 *   MCP 工具，留在组里则「Cloud 只读」不成立）+ code.* 只读代码工具。
 *   不含 device 组。组内 effect 非 read 的工具必须在
 *   CODE_CLOUD_READ_EXEMPTIONS 显式豁免并注明理由（注册表断言测试强制）。
 * - code-local（绑定 local）：work + device 组（本地文件面绑定后才开）。
 *   不含 code.*（cloud 仓库工具与本地 workspace 是两个执行面）。
 *
 * 新增工具进注册表时必须在此声明所属分组：未声明的工具会让
 * tool-groups.spec.ts 的注册表断言失败，逼人工确认其上下文归属，
 * 而不是默认全上下文可见。
 */
import type { WorkspaceBinding } from '@ocean/contracts';

export type ToolGroupName = 'work' | 'code-cloud' | 'code-local';

/** builtin 工具（web_search 仅在配置搜索端点时注册，名字仍声明在此）。 */
export const BUILTIN_GROUP_TOOL_NAMES = [
  'echo',
  'counter.increment',
  'notify.send',
  'web.get',
  'web_search',
  'artifact.save',
  'artifact.load',
] as const;

export const MCP_GROUP_TOOL_NAMES = [
  'mcp_list_prompts',
  'mcp_get_prompt',
  'mcp_list_tools',
  'mcp_call_tool',
  'mcp_list_resources',
  'mcp_list_resource_templates',
  'mcp_read_resource',
] as const;

export const CHECKPOINT_GROUP_TOOL_NAMES = [
  'checkpoint.write',
  'checkpoint.rollback',
] as const;

/**
 * 会话级工具：子 agent 委派、技能激活、定时任务、团队消息。
 * 与仓库/本地文件面无关，属 work 上下文能力；子 agent 继承父 run 的
 * toolNames 天花板，委派不能放大工具面。
 */
export const SESSION_GROUP_TOOL_NAMES = [
  'delegate_task',
  'activate_skill',
  'cron_create',
  'cron_list',
  'cron_delete',
  'list_team_members',
  'send_team_message',
] as const;

/**
 * 系统工具：计划/询问由宿主注入（run-runner），不在 ToolRegistry 注册面。
 * 分组天花板必须显式携带它们，否则 ceiling 非空会让
 * hostedPlanningSessionAvailable 判定受限，EnterPlanMode/ExitPlanMode/
 * AskUserQuestion 在 chat 入口整体消失（ADR-011 ingress 回归）。
 */
export const SYSTEM_GROUP_TOOL_NAMES = [
  'EnterPlanMode',
  'ExitPlanMode',
  'AskUserQuestion',
] as const;

/**
 * 生活记忆工具（A5）：与系统工具同级随天花板放行——记忆不是
 * work 升级，总开关（autoEscalation）关时纯聊天仍可记住/忘掉；
 * 由记忆开关（全局/单会话/incognito，resolve 入参 memoryEnabled）
 * 独立门控。写语义只作用于本人 Life Space，不作用于绑定仓库，
 * 故 code-cloud 上下文同样放行。
 */
export const MEMORY_GROUP_TOOL_NAMES = ['memory'] as const;

/**
 * 知识库检索工具（18A）：与记忆同级随天花板放行，但只在知识开关
 * 显式开时进工具面（缺省关，产品 UI 恒传布尔）。检索是工具调用
 * ，不再回合前注入；搜索开关只管 web 工具，
 * 两开关语义分离。
 */
export const KNOWLEDGE_GROUP_TOOL_NAMES = ['rag_search'] as const;

/**
 * 生活场景设备动作工具（docs/specs/olo-device.md）：只进设备回合的服务端
 * 盖章工具面，不进 work/code 分组——主对话不能借此派发设备动作，
 * 设备回合也不能借分组拿到 work 工具面。
 */
export const OLO_DEVICE_GROUP_TOOL_NAMES = [
  'device_reminder_create',
  'device_wake_schedule',
] as const;

/** device 组：经 device RPC 到 Desktop host 的本地文件面。 */
export const DEVICE_GROUP_TOOL_NAMES = [
  'NotebookRead',
  'NotebookEdit',
  'local_file_read',
  'local_file_write',
  'local_file_edit',
  'local_file_patch',
  'local_lsp',
  'preview',
] as const;

/** cloud 代码工具（名字登记在 contracts CODE_TOOL_NAMES）。
 * code.edit 只生成待审 diff 提案，不直写共享仓库。 */
export const CODE_GROUP_TOOL_NAMES = [
  'code.read',
  'code.grep',
  'code.glob',
  'code.diff',
  'code.edit',
] as const;

export const WORK_TOOL_NAMES: readonly string[] = [
  ...BUILTIN_GROUP_TOOL_NAMES,
  ...MCP_GROUP_TOOL_NAMES,
  ...CHECKPOINT_GROUP_TOOL_NAMES,
  ...SESSION_GROUP_TOOL_NAMES,
];

export const CODE_CLOUD_TOOL_NAMES: readonly string[] = [
  ...WORK_TOOL_NAMES.filter((name) => name !== 'mcp_call_tool'),
  ...CODE_GROUP_TOOL_NAMES,
];

export const CODE_LOCAL_TOOL_NAMES: readonly string[] = [
  ...WORK_TOOL_NAMES,
  ...DEVICE_GROUP_TOOL_NAMES,
];

export const TOOL_GROUPS: Record<ToolGroupName, readonly string[]> = {
  work: WORK_TOOL_NAMES,
  'code-cloud': CODE_CLOUD_TOOL_NAMES,
  'code-local': CODE_LOCAL_TOOL_NAMES,
};

/** 全部已声明分组的工具名并集；注册表断言以此为声明清单。 */
export const DECLARED_TOOL_NAMES: ReadonlySet<string> = new Set([
  ...WORK_TOOL_NAMES,
  ...CODE_CLOUD_TOOL_NAMES,
  ...CODE_LOCAL_TOOL_NAMES,
  ...MEMORY_GROUP_TOOL_NAMES,
  ...KNOWLEDGE_GROUP_TOOL_NAMES,
  ...OLO_DEVICE_GROUP_TOOL_NAMES,
]);

/**
 * code-cloud 组内 effect 非 read 的显式豁免清单（名字 → 理由）。
 * 豁免口径：写语义不作用于绑定仓库、不能借此改代码或调用任意外部
 * 工具；仍走既有权限链（审批/分类器）。mcp_call_tool 不在此清单：
 * 它可调用任意已连接 MCP 工具，直接排除出 code-cloud 组。
 * 注册表断言测试强制：cloud 组内非 read 工具 ⊆ 本清单，且清单内
 * 名字必须真实在 cloud 组内（防豁免清单腐烂）。
 */
export const CODE_CLOUD_READ_EXEMPTIONS: Readonly<Record<string, string>> = {
  'code.edit': '审批门控，只落待审 diff 提案记录，不直写共享仓库',
  'counter.increment': '演示用命名计数器，不作用于仓库或外部系统',
  'notify.send': '审批门控的通知发送，不作用于仓库',
  'artifact.save': '写 run 产物存储（引用落库），不作用于仓库',
  'checkpoint.write': '审批门控，作用于会话检查点而非绑定仓库',
  'checkpoint.rollback': '审批门控，作用于会话检查点而非绑定仓库',
  delegate_task: '子 agent 继承父 run toolNames 天花板，委派不能放大工具面',
  cron_create: '写当前 Space 的定时任务，不作用于仓库',
  cron_delete: '删当前 Space 的定时任务，不作用于仓库',
  send_team_message: '写 run 团队消息，不作用于仓库',
};

/** 判定所需的绑定最小形态（contracts WorkspaceBinding 的子集）。 */
export type ToolBindingContext = Pick<
  WorkspaceBinding,
  'environment' | 'stale'
> | null | undefined;

/**
 * 绑定 + 总开关 → 工具分组全集。
 * 总开关关 ⇒ []（绑定不豁免）；stale 绑定按未绑定处理（work 组）；
 * cloud ⇒ code-cloud；local ⇒ code-local；未绑定 ⇒ work。
 */
export function toolNamesForBinding(
  binding: ToolBindingContext,
  autoEscalation: boolean,
): string[] {
  if (!autoEscalation) return [];
  if (binding && !binding.stale) {
    return [
      ...(binding.environment === 'cloud'
        ? CODE_CLOUD_TOOL_NAMES
        : CODE_LOCAL_TOOL_NAMES),
    ];
  }
  return [...WORK_TOOL_NAMES];
}

export interface ResolveContextToolNamesInput {
  binding: ToolBindingContext;
  autoEscalation: boolean;
  /** API 调用方显式给的 toolNames；只能收窄，不能放大。 */
  explicitToolNames?: string[];
  /** 部署级产品天花板（OCEAN_GATEWAY_TOOL_NAMES）；undefined 表示不限。 */
  productCeiling?: string[];
  /** 记忆开关合成结果（全局 && 单会话 && 非 incognito）；缺省开。 */
  memoryEnabled?: boolean;
  /** Composer 联网开关（与本地同一口径，issue 11）：显式关 ⇒
   * web.get/web_search 不进工具面；开/缺省保留（缺省为 API 调用方
   * 未表态，产品 UI 恒传布尔）。 */
  search?: boolean;
  /** Composer 知识库开关（与本地同一口径）：显式开 ⇒ rag_search
   * 进工具面；关/缺省不进，显式 toolNames 也不能加回来。 */
  knowledge?: boolean;
}

/** 联网开关管辖的 web 工具（本地对应 web_fetch/web_search）。 */
export const WEB_TOOL_NAMES = ['web.get', 'web_search'] as const;

/**
 * 唯一判定点的纯逻辑：优先级 总开关 > 分组天花板 > 显式 toolNames。
 * ceiling = 分组 ∩ 产品天花板，一处求交；显式 toolNames 再与 ceiling
 * 求交（显式只能收窄）；未显式 ⇒ ceiling 全集。
 */
export function resolveContextToolNames(
  input: ResolveContextToolNamesInput,
): string[] {
  const group = toolNamesForBinding(input.binding, input.autoEscalation);
  // 系统工具随天花板放行（总开关关时 group 为空、系统工具同样关闭；
  // 产品天花板显式排除时尊重部署上限）。
  const system = input.autoEscalation
    ? SYSTEM_GROUP_TOOL_NAMES.filter(
        (name) =>
          input.productCeiling === undefined ||
          input.productCeiling.includes(name),
      )
    : [];
  const memory = input.memoryEnabled === false
    ? []
    : MEMORY_GROUP_TOOL_NAMES.filter(
        (name) =>
          input.productCeiling === undefined ||
          input.productCeiling.includes(name),
      );
  // 联网开关显式关：web 工具从天花板剔除，显式 toolNames 也不能
  // 把它加回来（与本地 webSearch=false 删 web_fetch/web_search
  // 同一口径）；只选技能的回合不会静默保留 web 面。
  const knowledge = input.knowledge === true
    ? KNOWLEDGE_GROUP_TOOL_NAMES.filter(
        (name) =>
          input.productCeiling === undefined ||
          input.productCeiling.includes(name),
      )
    : [];
  const webGatedGroup = input.search === false
    ? group.filter(
        (name) => !(WEB_TOOL_NAMES as readonly string[]).includes(name),
      )
    : group;
  const ceiling = [
    ...(input.productCeiling === undefined
      ? webGatedGroup
      : webGatedGroup.filter((name) => input.productCeiling!.includes(name))),
    ...system,
    ...memory,
    ...knowledge,
  ];
  if (input.explicitToolNames === undefined) return ceiling;
  const allowed = new Set(ceiling);
  return input.explicitToolNames.filter((name) => allowed.has(name));
}
