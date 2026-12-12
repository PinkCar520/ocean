import { cliSymbols } from '../design/symbols.js';
import { dirname, resolve } from 'node:path';
import { createReadRuleSuggestion } from '@ocean/core';
import { cliColors } from '../design/tokens.js';
import React, { useLayoutEffect, useRef, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { PermissionDialog, PermissionRequestContent, permissionTitle } from './PermissionDialog.js';
import { AskUserQuestionPermissionRequest } from './AskUserQuestionPermissionRequest/AskUserQuestionPermissionRequest.js';
import type { ApprovalRequest } from '../../approval/types.js';
import type { ApprovalDecision } from '../../approval/types.js';
import type { PendingApproval } from '../../approval/ink-approval.js';

export type ApprovalPromptInput = Parameters<typeof useInput>[0];

interface ApprovalPromptProps {
  pending: PendingApproval;
  onDecide: (id: string, decision: ApprovalDecision) => void;
  inputRouter?: React.MutableRefObject<ApprovalPromptInput | null>;
}

type Option = { label: string; decision: ApprovalDecision };
const yes: Option = { label: 'Yes', decision: { kind: 'approved', scope: 'once' } };
const no: Option = { label: 'No', decision: { kind: 'rejected', reason: 'Rejected by user.' } };
const session: Option = { label: 'Yes, allow this exact operation during this session', decision: { kind: 'approved', scope: 'session' } };

/** The permission backend is the authority. Only claim a directory-scoped
 * read grant when its exact trusted suggestion matches that directory. */
export function permissionOptions(request: ApprovalRequest): Option[] {
  if(request.toolName==='EnterPlanMode'||request.toolName==='ExitPlanMode')return [{...yes,label:request.toolName==='EnterPlanMode'?'Yes, enter plan mode':'Yes, approve plan and resume'},no];
  if (request.skillActivationApproval) return [
    { label: 'Yes, activate and allow declared tools in this Run', decision: { kind: 'approved', scope: 'skill' } },
    { label: 'Yes, activate without automatic permissions', decision: { kind: 'approved', scope: 'once' } }, no,
  ];
  if (request.skillApprovalContext) return request.commandGrantEligible
    ? [yes, { label: 'Yes, allow identical calls in this Skill run', decision: { kind: 'approved', scope: 'command' } }, no] : [yes, no];
  if (request.sessionApprovalEligible === false) return [yes, no];
  const updates = request.permissionSuggestions ?? [];
  if (request.toolName === 'bash' && updates.length && updates.every(update => update.type === 'addRules' && update.destination === 'localSettings')) {
    const rules = updates.flatMap(update => update.type === 'addRules' ? update.rules.map(rule => rule.ruleContent) : []);
    return [yes, { label: "Yes, and don't ask again for " + rules.map(rule => rule.endsWith(':*') ? rule.slice(0,-2) + ' commands' : rule).join(', ') + ' in this project', decision: { kind: 'approved', scope: 'permissionUpdates' } }, no];
  }
  if (request.toolName === 'file_read' && typeof request.args.path === 'string') {
    const directory = dirname(resolve(request.workspace, request.args.path));
    const expected = createReadRuleSuggestion(directory);
    if (expected && updates.length === 1 && JSON.stringify(updates[0]) === JSON.stringify(expected)) return [
      yes, { label: 'Yes, allow reading from ' + directory + '/ during this session', decision: { kind: 'approved', scope: 'permissionUpdates' } }, no,
    ];
  }
  // Keep the existing numeric denial position for generic permission requests.
  return updates.length ? [yes, session, no, {
    label: 'Yes, apply the listed session permission updates', decision: { kind: 'approved', scope: 'permissionUpdates' },
  }] : [yes, session, no];
}

export function ApprovalPrompt(props: ApprovalPromptProps) {
  if (props.pending.request.toolName === 'AskUserQuestion') return <AskUserQuestionPermissionRequest key={props.pending.id} {...props} />;
  return <StandardApprovalPrompt {...props} />;
}

function StandardApprovalPrompt({ pending, onDecide, inputRouter }: ApprovalPromptProps) {
  const [selected, setSelected] = useState(0);
  const selection = useRef(0);
  const consumed = useRef(false);
  const options = permissionOptions(pending.request);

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
  const scopedSuggestion = options.length === 3 && options[1].decision.scope === 'permissionUpdates';
  return <PermissionDialog title={permissionTitle(request)}>
    <PermissionRequestContent request={request} />
    {!scopedSuggestion && !request.skillApprovalContext && !request.skillActivationApproval && !!request.permissionSuggestions?.length && <Box flexDirection="column" marginBottom={1}>
      <Text dimColor>Suggested session permission updates:</Text>
      {request.permissionSuggestions.map((update, index) => <Text key={index}>{JSON.stringify(update)}</Text>)}
    </Box>}
    {request.skillActivationApproval && <Box flexDirection="column" marginBottom={1}>
      <Text dimColor>Requested Skill command rules:</Text>
      {request.skillActivationApproval.allowedTools.map((rule, index) => <Text key={index}>{JSON.stringify(rule)}</Text>)}
      <Text dimColor>Revision: {request.skillActivationApproval.revision}</Text>
    </Box>}
    {request.approvalReason && <Text dimColor>{request.approvalReason}</Text>}
    <Text>Do you want to proceed?</Text>
    {options.map((option, index) => <Box key={option.label}>
      <Text color={index === selected ? cliColors.permission : undefined}>{index === selected ? cliSymbols.selection : ' '} {index + 1}. </Text>
      <Box flexShrink={1}><Text color={index === selected ? cliColors.permission : undefined}>{option.label}</Text></Box>
    </Box>)}
    <Box marginTop={1}><Text dimColor>Esc to cancel</Text></Box>
  </PermissionDialog>;
}
