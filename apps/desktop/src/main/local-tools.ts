import { LOCAL_TOOL_NAMES, type LocalToolName } from '@ocean/local-tools'

/**
 * Shared local tool surface available to the Desktop host.
 *
 * Batch 1 only proves the package imports and enumerates; hosting the
 * tools in the workspace host process lands in later batches. Nothing
 * here executes a tool.
 */
export const desktopLocalToolNames: readonly LocalToolName[] = LOCAL_TOOL_NAMES
