import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Text, useInput } from 'ink';
import { resolveUserQuestions } from '@ocean/core';
import { askUserQuestionInputSchema, type AskUserQuestion } from '@ocean/contracts';
import { safeQuestionText as safe } from './questionLayout.js';
import { QuestionView } from './QuestionView.js';
import { SubmitQuestionsView } from './SubmitQuestionsView.js';
import { PermissionDialog } from '../PermissionDialog.js';
import type { ApprovalPromptInput } from '../ApprovalPrompt.js';
import type { PendingApproval } from '../../../approval/ink-approval.js';
import type { ApprovalDecision } from '../../../approval/types.js';
import { useMultipleChoiceState } from './use-multiple-choice-state.js';

interface Props {
  pending: PendingApproval;
  onDecide: (id: string, decision: ApprovalDecision) => void;
  inputRouter?: React.MutableRefObject<ApprovalPromptInput | null>;
}

/** Reference question state machine with Ocean's terminal input ownership.
 * Previews are inert text; answers never become permission grants. */
export function AskUserQuestionPermissionRequest({ pending, onDecide, inputRouter }: Props) {
  const parsed = useMemo(() => askUserQuestionInputSchema.safeParse(pending.request.args), [pending.request.args]);
  const questions: AskUserQuestion[] = parsed.success ? parsed.data.questions : [];
  const state = useMultipleChoiceState();
  const [cursor, setCursor] = useState(0);
  const consumed = useRef(false);
  const question = questions[state.currentQuestionIndex];
  const current = question ? state.questionStates[question.question] : undefined;
  const selected = Array.isArray(current?.selectedValue) ? current.selectedValue : [];
  const rowCount = (question?.options.length ?? 0) + 1;
  const finish = (response: unknown) => {
    const validated = resolveUserQuestions(pending.request.args, response);
    if (!validated || consumed.current) return;
    consumed.current = true;
    onDecide(pending.id, { kind: 'approved', scope: 'once', inquiryResponse: validated });
  };
  const advance = (answer: string | string[]) => {
    if (!question) return;
    state.updateQuestionState(question.question, { selectedValue: answer }, question.multiSelect);
    state.setAnswer(question.question, answer);
    setCursor(0);
  };
  const handleInput: ApprovalPromptInput = (input, key) => {
    if (consumed.current) return;
    if (key.escape) {
      if (!parsed.success) { consumed.current = true; onDecide(pending.id, { kind: 'rejected', reason: 'Invalid questions.' }); }
      else finish({ status: 'dismissed' });
      return;
    }
    if (!question) {
      if (key.leftArrow || key.backspace) { state.prevQuestion(); setCursor(0); }
      else if (key.upArrow || key.downArrow) setCursor(previous => previous === 0 ? 1 : 0);
      else if (input === '1') finish({ status: 'answered', answers: state.answers });
      else if (input === '2') finish({ status: 'dismissed' });
      else if (key.return) finish(cursor === 1 ? { status: 'dismissed' } : { status: 'answered', answers: state.answers });
      return;
    }
    if (state.isInTextInput) {
      const value = current?.textInputValue ?? '';
      if (key.return && value.trim()) advance(value.trim());
      else if (key.backspace || key.delete) state.updateQuestionState(question.question, { textInputValue: Array.from(value).slice(0,-1).join('') }, question.multiSelect);
      else if (key.leftArrow && !value) state.setTextInputMode(false);
      else if (!key.ctrl && !key.meta && !key.return && !key.tab && !key.upArrow && !key.downArrow && !key.rightArrow && !key.leftArrow && input) {
        const next = (value + input.replace(/[\x00-\x1f\x7f-\x9f]/g, '')).slice(0,2000);
        state.updateQuestionState(question.question, { textInputValue: next }, question.multiSelect);
      }
      return;
    }
    if ((key.leftArrow || (key.tab && key.shift)) && state.currentQuestionIndex > 0) { state.prevQuestion(); setCursor(0); return; }
    if ((key.rightArrow || key.tab) && Object.hasOwn(state.answers, question.question)) { state.nextQuestion(); setCursor(0); return; }
    if (key.upArrow || key.downArrow) {
      setCursor(previous => (previous + (key.upArrow ? -1 : 1) + rowCount) % rowCount);
      return;
    }
    const choice = /^[1-9]$/.test(input) && Number(input) <= rowCount ? Number(input) - 1 : cursor;
    const numeric = /^[1-9]$/.test(input) && Number(input) <= rowCount;
    if (!key.return && input !== ' ' && !numeric) return;
    if (question.multiSelect && key.return && selected.length && choice !== question.options.length) { advance(selected); return; }
    setCursor(choice);
    if (choice === question.options.length) { state.setTextInputMode(true); return; }
    const label = question.options[choice]?.label;
    if (!label) return;
    if (!question.multiSelect) { advance(label); return; }
    state.updateQuestionState(question.question, { selectedValue: selected.includes(label) ? selected.filter(v => v !== label) : [...selected, label] }, true);
  };
  useLayoutEffect(() => {
    if (!inputRouter) return;
    inputRouter.current = handleInput;
    return () => { if (inputRouter.current === handleInput) inputRouter.current = null; };
  }, [inputRouter, handleInput]);
  useInput(handleInput, { isActive: !inputRouter });
  if (!parsed.success) return <PermissionDialog title="Questions"><Text>Invalid questions. Esc to cancel.</Text></PermissionDialog>;
  if (!question) return <PermissionDialog title="Questions">
    <SubmitQuestionsView questions={questions} currentQuestionIndex={state.currentQuestionIndex}
      answers={state.answers} allQuestionsAnswered={questions.every(q => Object.hasOwn(state.answers, q.question))} focused={cursor} />
  </PermissionDialog>;
  return <PermissionDialog title={safe(question.header) + ' · ' + (state.currentQuestionIndex + 1) + '/' + questions.length}>
    <QuestionView question={question} questions={questions} currentQuestionIndex={state.currentQuestionIndex}
      answers={state.answers} questionState={current} focusedIndex={cursor} isInTextInput={state.isInTextInput} selected={selected} />
  </PermissionDialog>;
}
