import { cliSymbols } from '../design/symbols.js';
import { dirname, resolve } from 'node:path';
import { createReadRuleSuggestion } from '@ocean/core';
import { cliColors } from '../design/tokens.js';
import React, { useLayoutEffect, useRef, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { PermissionDialog, PermissionRequestContent, permissionTitle } from './PermissionDialog.js';
import { AskUserQuestionPermissionRequest } from './AskUserQuestionPermissionRequest/AskUserQuestionPermissionRequest.js';
import { useTerminalSize } from './AskUserQuestionPermissionRequest/useTerminalSize.js';
import { editSelectInput } from '../components/CustomSelect/input-editor.js';
import { CursorText } from '../terminal/CursorText.js';
import type { ApprovalRequest } from '../../approval/types.js';
import type { ApprovalDecision } from '../../approval/types.js';
import type { PendingApproval } from '../../approval/ink-approval.js';
import { classifierNoticeLine } from '../../approval/classifier-notice.js';
import { permissionNoticeLine } from '../../approval/permission-notice.js';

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
  if (props.pending.request.toolName === 'ExitPlanMode' && typeof props.pending.request.args.planReviewDigest === 'string') return <PlanReviewPermissionRequest key={props.pending.id} {...props} />;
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
    {request.permissionNotice && <Text dimColor>{permissionNoticeLine(request.permissionNotice)}</Text>}
    {request.classifierNotice && <Text dimColor>{classifierNoticeLine(request.classifierNotice)}</Text>}
    <Text>Do you want to proceed?</Text>
    {options.map((option, index) => <Box key={option.label}>
      <Text color={index === selected ? cliColors.permission : undefined}>{index === selected ? cliSymbols.selection : ' '} {index + 1}. </Text>
      <Box flexShrink={1}><Text color={index === selected ? cliColors.permission : undefined}>{option.label}</Text></Box>
    </Box>)}
    <Box marginTop={1}><Text dimColor>Esc to cancel</Text></Box>
  </PermissionDialog>;
}

/** The same three review decisions as Web/Desktop. Feedback uses the existing
 * input editor and approval router; it never becomes a model tool argument. */
function PlanReviewPermissionRequest({ pending, onDecide, inputRouter }: ApprovalPromptProps) {
  const [focus, setFocus] = useState(0);
  const [editing, setEditing] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [offset, setOffset] = useState(0);
  const consumed = useRef(false);
  const { columns } = useTerminalSize();
  const width = Math.max(2, columns - 12);
  const digest = String(pending.request.args.planReviewDigest);
  const labels = ['Approve plan and resume', 'Request changes', 'Cancel task'];
  const finish = (decision: ApprovalDecision) => {
    if (consumed.current) return;
    consumed.current = true;
    onDecide(pending.id, decision);
  };
  const cancel = () => finish({kind:'cancelled',reason:'Plan review cancelled by user.',planReviewResponse:{status:'dismissed'}});
  const choose = (index: number) => {
    if (index === 0) finish({kind:'approved',scope:'once',planReviewResponse:{status:'answered',answers:{decision:'approve',digest}}});
    else if (index === 1) setEditing(true);
    else if (index === 2) cancel();
  };
  const handleInput: ApprovalPromptInput = (input, key) => {
    if (consumed.current) return;
    if (editing) {
      if (key.escape) { setEditing(false); return; }
      if (key.return) {
        if (feedback.trim()) finish({kind:'approved',scope:'once',planReviewResponse:{status:'answered',answers:{decision:'revise',digest,feedback:feedback.trim()}}});
        return;
      }
      const next = editSelectInput(feedback, offset, width, input, key);
      if (next) { setFeedback(next.text); setOffset(next.offset); }
      return;
    }
    if (key.escape) { cancel(); return; }
    if (key.upArrow || key.downArrow) setFocus(previous => (previous + (key.upArrow ? 2 : 1)) % 3);
    else if (key.return) choose(focus);
    else if (/^[123]$/.test(input)) choose(Number(input) - 1);
  };
  useLayoutEffect(() => {
    if (!inputRouter) return;
    inputRouter.current = handleInput;
    return () => { if (inputRouter.current === handleInput) inputRouter.current = null; };
  }, [inputRouter, handleInput]);
  useInput(handleInput, {isActive:!inputRouter});
  return <PermissionDialog title={permissionTitle(pending.request)}>
    <PermissionRequestContent request={pending.request} />
    {editing ? <Box flexDirection="column">
      <Text>Requested changes:</Text>
      <CursorText value={feedback} offset={offset} columns={width} active maxLines={4} placeholder="Describe the changes" />
      <Text dimColor>Enter to request revision · Esc to return</Text>
    </Box> : <>
      {labels.map((label,index) => <Text key={label} color={focus===index?cliColors.permission:undefined}>
        {focus===index?cliSymbols.selection:' '} {index+1}. {label}
      </Text>)}
      <Text dimColor>Esc to cancel task · Shift+Tab to switch Manual / Auto</Text>
    </>}
  </PermissionDialog>;
}
