/**
 * Ocean-authored reconstruction of observed query-source tags, not recovered
 * original source. This is a candidate union, not an exhaustive snapshot proof.
 * Evidence: utils/promptCategory.ts, services/api/withRetry.ts, and querySource
 * call sites. No runtime constants or retry behavior are introduced here.
 */
export type QuerySource =
  | "agent:builtin"
  | "agent:custom"
  | "agent:default"
  | "agent_creation"
  | "agent_summary"
  | "auto_dream"
  | "auto_mode"
  | "auto_mode_critique"
  | "away_summary"
  | "bash_classifier"
  | "bash_extract_prefix"
  | "chrome_mcp"
  | "compact"
  | "extract_memories"
  | "feedback"
  | "generate_session_title"
  | "hook_agent"
  | "hook_prompt"
  | "insights"
  | "magic_docs"
  | "mcp_datetime_parse"
  | "memdir_relevance"
  | "model_validation"
  | "permission_explainer"
  | "prompt_suggestion"
  | "rename_generate_name"
  | "repl_main_thread"
  | "sdk"
  | "session_search"
  | "side_question"
  | "skill_improvement_apply"
  | "speculation"
  | "teleport_generate_title"
  | "tool_use_summary_generation"
  | "verification_agent"
  | "web_fetch_apply"
  | "web_search_tool"
  | `agent:builtin:${string}`
  | `repl_main_thread:outputStyle:${string}`;
