import { cliSymbols, cliHints, terminalRule } from './design/symbols.js';
import { cliColors } from './design/tokens.js';
import React, { useLayoutEffect, useRef, useState } from 'react';
import { Box, Text, useInput, useStdout } from 'ink';
import { toolTitle } from './tool-call-display.js';
import type { ApprovalDecision } from '../approval/types.js';
import type { PendingApproval } from '../approval/ink-approval.js';

export type ApprovalPromptInput = Parameters<typeof useInput>[0];

interface ApprovalPromptProps {
  pending: PendingApproval;
  onDecide: (id: string, decision: ApprovalDecision) => void;
  inputRouter?: React.MutableRefObject<ApprovalPromptInput | null>;
}

const OPTIONS: Array<{ label: string; decision: ApprovalDecision }> = [
  { label: 'Allow once', decision: { kind: 'approved', scope: 'once' } },
  { label: 'Allow for this session', decision: { kind: 'approved', scope: 'session' } },
  { label: 'Deny', decision: { kind: 'rejected', reason: 'Rejected by user.' } },
];

/** Format tool arguments for display without leaking huge payloads. */
function summarizeArgs(args: Record<string, unknown>): string {
  try {
    const text = JSON.stringify(args);
    return text.length > 500 ? `${text.slice(0, 500)}…` : text;
  } catch {
    return String(args);
  }
}

export function ApprovalPrompt({ pending, onDecide, inputRouter }: ApprovalPromptProps) {
  const [selected, setSelected] = useState(0);
  const selection = useRef(0);
  const consumed = useRef(false);
  const options = pending.request.skillActivationApproval
    ? [{ label: 'Activate and allow declared tools in this Run', decision: { kind: 'approved', scope: 'skill' } as ApprovalDecision },
      { label: 'Activate without automatic permissions', decision: { kind: 'approved', scope: 'once' } as ApprovalDecision }, OPTIONS[2]]
    : pending.request.skillApprovalContext
    ? pending.request.commandGrantEligible
      ? [OPTIONS[0], { label: 'Allow identical calls in this Skill run', decision: { kind: 'approved', scope: 'command' } as ApprovalDecision }, OPTIONS[2]]
      : OPTIONS.filter(option => option.decision.scope !== 'session')
    : pending.request.permissionSuggestions?.length
      ? [OPTIONS[0], OPTIONS[1], OPTIONS[2], { label: 'Allow and apply the listed session permission updates', decision: { kind: 'approved', scope: 'permissionUpdates' } as ApprovalDecision }]
      : OPTIONS;

  useLayoutEffect(() => {
    selection.current = 0;
    consumed.current = false;
    setSelected(0);
  }, [pending.id]);

  const handleInput: ApprovalPromptInput = (input, key) => {
    if (consumed.current) return;
    const choose = (decision: ApprovalDecision) => {
      consumed.current = true;
      onDecide(pending.id, decision);
    };
    if (key.upArrow || key.downArrow) {
      const delta = key.upArrow ? -1 : 1;
      selection.current = (selection.current + delta + options.length) % options.length;
      setSelected(selection.current);
    } else if (key.return) {
      choose((options[selection.current] ?? options[0]).decision);
    } else if (key.escape) {
      choose({ kind: 'rejected', reason: 'Rejected by user (Esc).' });
    } else if (/^[1-9]$/.test(input) && Number(input) <= options.length) {
      choose(options[Number(input) - 1].decision);
    }
  };
  useLayoutEffect(() => {
    if (!inputRouter) return;
    inputRouter.current = handleInput;
    return () => { if (inputRouter.current === handleInput) inputRouter.current = null; };
  }, [inputRouter, handleInput]);
  useInput(handleInput, { isActive: !inputRouter });

  const { request } = pending;
  const { stdout } = useStdout();
  const shell = request.toolName === 'bash' || request.toolName === 'powershell';
  const read = request.toolName === 'file_read';
  const heading = shell ? 'Run command' : read ? 'Read file' : toolTitle(request.toolName);

  return (
    <Box flexDirection="column" marginTop={1} marginBottom={1}>
      <Text color={cliColors.info}>{terminalRule(stdout.columns || 80)}</Text>
      <Text bold color={cliColors.info}>{heading}</Text>
      <Box paddingLeft={2} flexDirection="column">
        {shell && typeof request.args.command === 'string'
          ? <><Text>{JSON.stringify(request.args.command)}</Text>
              <Text dimColor>Directory: {JSON.stringify(request.args.cwd ?? request.workspace)}</Text>
              {request.args.timeout_ms !== undefined && <Text dimColor>Timeout: {String(request.args.timeout_ms)} ms</Text>}</>
          : read && typeof request.args.path === 'string'
            ? <><Text>Read({JSON.stringify(request.args.path)})</Text>
                {request.args.offset !== undefined && <Text dimColor>Offset: {String(request.args.offset)}</Text>}
                {request.args.limit !== undefined && <Text dimColor>Limit: {String(request.args.limit)}</Text>}</>
            : <><Text dimColor>Workspace: {request.workspace}</Text><Text>{summarizeArgs(request.args)}</Text></>}
      </Box>
      <Box marginTop={1}><Text color={cliColors.warning}>{cliSymbols.warning} Approval required — Do you want to proceed?</Text></Box>
      {!request.skillApprovalContext && !request.skillActivationApproval && !!request.permissionSuggestions?.length && <Box flexDirection="column">
        <Text dimColor>Suggested session permission updates:</Text>
        {request.permissionSuggestions.map((update, index) => <Text key={index}>{JSON.stringify(update)}</Text>)}
      </Box>}
      {request.skillActivationApproval && <Box flexDirection="column">
        <Text dimColor>Requested Skill command rules:</Text>
        {request.skillActivationApproval.allowedTools.map((rule, index) => <Text key={index}>{JSON.stringify(rule)}</Text>)}
        <Text dimColor>Revision: {request.skillActivationApproval.revision}</Text>
      </Box>}
      <Box marginTop={1}>
        <Text dimColor>{cliHints.approval}</Text>
      </Box>
      {options.map((option, index) => (
        <Box key={option.label} paddingLeft={1}>
          <Text color={index === selected ? cliColors.accent : undefined} dimColor={index !== selected} bold={index === selected}>
            {index === selected ? cliSymbols.selection : ' '} [{index + 1}] {option.label}
          </Text>
        </Box>
      ))}
    </Box>
  );
}
