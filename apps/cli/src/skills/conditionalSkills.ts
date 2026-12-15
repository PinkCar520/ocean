import type { ModelMessage } from 'ai';
import { matchesSkillPaths } from '@ocean/core';
import { isAbsolute } from 'node:path';
import type { LoadedSkill } from '../types.js';

const FILE_TOOLS = new Set(['file_read', 'NotebookRead', 'file_write', 'file_edit', 'file_patch', 'NotebookEdit']);
function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

/** Conditional discovery is scoped to successful paired file tool receipts in
 * the current Session. User text, failed tools and unpaired results never
 * unlock a catalog entry. This does not grant tool permissions. */
export function conditionalSkillNames(skills: readonly LoadedSkill[], messages: readonly ModelMessage[], workspace: string): Set<string> {
  const calls = new Map<string, string>();
  const paths = new Set<string>();
  for (const message of messages) {
    if (!Array.isArray(message.content)) continue;
    for (const part of message.content) {
      if (message.role === 'assistant' && part.type === 'tool-call' && FILE_TOOLS.has(part.toolName)) {
        calls.set(part.toolCallId, part.toolName);
      } else if (message.role === 'tool' && part.type === 'tool-result') {
        const name = calls.get(part.toolCallId);
        calls.delete(part.toolCallId);
        if (name !== part.toolName || !FILE_TOOLS.has(part.toolName)) continue;
        const output = record(part.output);
        const result = record(output?.type === 'json' ? output.value : undefined);
        const data = record(result?.data);
        if (result && !result.error && typeof data?.path === 'string' && isAbsolute(data.path)) paths.add(data.path);
      }
    }
  }
  return new Set(skills.filter(skill => skill.manifest.paths?.length &&
    [...paths].some(file => matchesSkillPaths(skill.manifest.paths!, file, workspace)))
    .map(skill => skill.manifest.name));
}
