export interface ThinkingStep {
  label: string;
  status: 'done' | 'active' | 'pending';
  icon?: string;
  onClick?: () => void;
}

/**
 * Parse reasoning text into ThinkingStep[] for ThinkingList rendering.
 * Splits by newlines or sentences, marking the last step as 'active' during streaming.
 */
export function parseReasoningToSteps(
  reasoning: string, 
  isStreaming: boolean, 
  isLastStep = true
): ThinkingStep[] {
  if (!reasoning || !reasoning.trim()) return [];

  const trimmed = reasoning.trim();

  // Split by newlines first, filter empty lines
  const lines = trimmed.split('\n').map(l => l.trim()).filter(Boolean);

  // If we have multiple lines, use them directly
  if (lines.length > 1) {
    return lines.map((label, i) => {
      const isLast = isLastStep && i === lines.length - 1;
      return {
        label,
        status: isLast && isStreaming ? ('active' as const) : ('done' as const),
      };
    });
  }

  // Single line: try sentence-level splitting (by common sentence boundaries)
  // Split by period, exclamation, question mark followed by space or end of string
  const sentences = trimmed
      .split(/(?<=[.!。！？\n])\s*(?=[A-Z\u4e00-\u9fff])/)
      .map(s => s.trim())
      .filter(s => s.length > 0);

  // If we got multiple sentences, use them
  if (sentences.length > 1) {
    return sentences.map((label, i) => {
      const isLast = isLastStep && i === sentences.length - 1;
      return {
        label: label.replace(/[.。!！?？]+$/, ''),
        status: isLast && isStreaming ? ('active' as const) : ('done' as const),
      };
    });
  }

  // Fallback: treat as a single step
  return [{
    label: trimmed,
    status: isLastStep && isStreaming ? ('active' as const) : ('done' as const),
  }];
}

/**
 * Get a friendly name for a tool invocation.
 */
export function getFriendlyToolName(
  part: any, 
  t: (key: string, defaultValue?: string) => string,
  getLocalizedName?: (name: string) => string
): string {
  // 安全提取底层对象，应对 AI SDK 各版本嵌套结构
  const inner = part.toolInvocation || part.invocation || part;
  const rawToolName = inner.toolName || part.toolName || part.type?.replace('tool-', '') || 'unknown';

  let args = inner.input ?? inner.args ?? part.input ?? part.args;
  // 如果是字符串序列化，做一层解析
  if (typeof args === 'string') {
    try {
      args = JSON.parse(args);
    } catch (e) { }
  }

  // 优先显示具体技能名称，其次显示翻译名称
  if (rawToolName === 'activate_skill') {
    let skillName = args?.skill_name || args?.skillName || args?.name || args?.skill;
    if (skillName) {
      return getLocalizedName ? getLocalizedName(skillName) : skillName; 
    }
    return t('chat.tool.activate_skill', 'Activate Skill');
  }

  // Friendly names for the tools the host actually registers (plus the
  // legacy aliases older cloud responses still use). Every entry needs an
  // i18n key, otherwise the title stays English in a translated UI.
  const toolNameMap: Record<string, string> = {
    bash: t('chat.tool.bash', 'Run command'),
    powershell: t('chat.tool.powershell', 'Run PowerShell'),
    file_read: t('chat.tool.read_file', 'Read file'),
    file_write: t('chat.tool.file_write', 'Write file'),
    file_edit: t('chat.tool.file_edit', 'Edit file'),
    file_patch: t('chat.tool.file_patch', 'Patch file'),
    NotebookRead: t('chat.tool.notebook_read', 'Read notebook'),
    NotebookEdit: t('chat.tool.notebook_edit', 'Edit notebook'),
    grep: t('chat.tool.grep', 'Search contents'),
    glob: t('chat.tool.glob', 'Find files'),
    local_git: t('chat.tool.local_git', 'Git'),
    preview: t('chat.tool.preview', 'Preview'),
    web_fetch: t('chat.tool.web_fetch', 'Fetch page'),
    web_search: t('chat.tool.web_search', 'Web search'),
    project_memory: t('chat.tool.project_memory', 'Project memory'),
    lsp: t('chat.tool.lsp', 'Code intelligence'),
    AskUserQuestion: t('chat.tool.ask_user_question', 'Ask you a question'),
    EnterPlanMode: t('chat.tool.enter_plan_mode', 'Enter plan mode'),
    ExitPlanMode: t('chat.tool.exit_plan_mode', 'Exit plan mode'),
    // Legacy names kept for stored conversations and older cloud payloads.
    local_bash: t('chat.tool.local_bash', 'Local Bash'),
    local_file_read: t('chat.tool.read_file', 'Read File'),
    local_file_edit: t('chat.tool.file_edit', 'Edit File'),
    local_plan: t('chat.tool.local_plan', 'Plan Mode'),
    list_directory: t('chat.tool.list_dir', 'List Directory'),
    read_file: t('chat.tool.read_file', 'Read File'),
    grep_search: t('chat.tool.grep_search', 'Search Files'),
  };

  if (toolNameMap[rawToolName]) {
    const translated = toolNameMap[rawToolName];
    if (args?.command) {
      return `${translated} → ${args.command}`;
    }
    return translated;
  }

  // Fallback: title-case the raw name
  return rawToolName.split(/[-_]/).map((w: string) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

/**
 * Beautify model names by removing versioning and technical suffixes.
 */
export function beautifyModelName(name: string): string {
  return name
    .split(/[-:_]/)
    .filter(word => !['it', '8bit', 'v3', 'v2', 'latest'].includes(word.toLowerCase()))
    .map(word => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}
