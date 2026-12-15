import { OCEAN_ICON } from '../design/symbols.js';
import { cliColors } from '../design/tokens.js';
import React from 'react';
import { Box, Text } from 'ink';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import type { LoadedSkill } from '../../types.js';

export const CLI_VERSION = (createRequire(import.meta.url)('../../../package.json') as { version: string }).version;


/** Collapse the home directory to `~` for display. */
export function displayWorkspace(workspace: string): string {
  const home = homedir();
  if (workspace === home) return '~';
  if (workspace.startsWith(`${home}/`)) return `~${workspace.slice(home.length)}`;
  return workspace;
}

interface StatusBarProps {
  userId: string;
  displayName?: string;
  workspace: string;
  model: string;
  permissionMode?: string;
  skills: LoadedSkill[];
}

export function StatusBar({ userId, displayName, workspace, model, skills, permissionMode }: StatusBarProps) {
  const providerColor = /qwen|deepseek/i.test(model) ? cliColors.provider : cliColors.info;

  return (
    <Box flexDirection="column" paddingTop={1} paddingBottom={1}>
      <Box marginBottom={1}>
        <Text color={cliColors.brand}>{OCEAN_ICON}</Text>
        <Box marginLeft={3} flexDirection="column">
          <Box>
            <Text bold color={cliColors.brand}>
              {'Ocean Code'}
            </Text>
            <Text color={cliColors.muted}>{`  (v${CLI_VERSION})`}</Text>
          </Box>
          <Box marginTop={1}>
            <Text color={cliColors.muted}>{displayWorkspace(workspace)}</Text>
          </Box>
        </Box>
      </Box>
      <Box flexWrap="wrap">
        <Text>{`User: ${displayName || userId}  `}</Text>
        <Text>
          <Text color={cliColors.muted}>{'Model: '}</Text>
          <Text bold color={providerColor}>{model}</Text>
        </Text>
        <Text>
          {`  Skills: ${skills.length}${permissionMode ? `  Mode: ${permissionMode}` : ''}`}
        </Text>
      </Box>
    </Box>
  );
}
