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
import { useSelectState } from '../../components/CustomSelect/use-select-state.js';
import { useSelectInput } from '../../components/CustomSelect/use-select-input.js';
import { useMultiSelectState } from '../../components/CustomSelect/use-multi-select-state.js';
import { normalizeFullWidthDigits, normalizeFullWidthSpace } from '../../components/CustomSelect/input-routing.js';
import type { OptionWithDescription } from '../../components/CustomSelect/option-types.js';
import { editSelectInput } from '../../components/CustomSelect/input-editor.js';
import { useTerminalSize } from './useTerminalSize.js';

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
  const [reviewCursor, setReviewCursor] = useState(0);
  const [inputOffset, setInputOffset] = useState(0);
  const { columns } = useTerminalSize();
  const inputColumns = Math.max(2, columns - 14);
  const consumed = useRef(false);
  const question = questions[state.currentQuestionIndex];
  const current = question && Object.hasOwn(state.questionStates, question.question) ? state.questionStates[question.question] : undefined;
  // Use question-specific stable option identities; user-provided labels
  // never collide with the Other sentinel or another question's focus.
  const optionPrefix = String(state.currentQuestionIndex) + ':';
  const otherValue = optionPrefix + 'other';
  const options = useMemo<OptionWithDescription<string>[]>(() => question
    ? [...question.options.map((option, i) => ({
      type: 'text' as const, value: optionPrefix + i, label: safe(option.label), description: safe(option.description),
    })), { type: 'input', value: otherValue, label: 'Other', placeholder: 'Type something',
      onChange: (value: string) => state.updateQuestionState(question.question, { textInputValue: value }, question.multiSelect) }]
    : [], [question, optionPrefix, otherValue, state.updateQuestionState]);
  const labelsFor = (values: string[]) => values.flatMap(value => {
    const i = options.findIndex(option => option.value === value);
    const label = question?.options[i]?.label;
    return label === undefined ? [] : [label];
  });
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
    setReviewCursor(0);
  };
  const chooseSingle = (value: string) => {
    if (value === otherValue) {
      single.focusOption(value);
      setInputOffset((current?.textInputValue ?? '').length);
      state.setTextInputMode(true);
      return;
    }
    const [label] = labelsFor([value]);
    if (label !== undefined) advance(label);
  };
  const single = useSelectState({ options, visibleOptionCount: 5, onChange: chooseSingle });
  const singleInput = useSelectInput({ options, state: single, isDisabled: !question || question.multiSelect || state.isInTextInput });
  const multi = useMultiSelectState({
    options, visibleOptionCount: 5,
    isDisabled: !question?.multiSelect || state.isInTextInput,
    defaultValue: question?.options.flatMap((option, i) =>
      Array.isArray(current?.selectedValue) && current.selectedValue.includes(option.label) ? [optionPrefix + i] : []) ?? [],
    onCancel: () => finish({ status: 'dismissed' }),
    onChange: values => {
      if (!question) return;
      state.updateQuestionState(question.question, { selectedValue: labelsFor(values) }, true);
    },
    onSubmit: values => { const labels = labelsFor(values); if (labels.length) advance(labels); },
  });
  const navigation = question?.multiSelect ? multi : single;
  const cursor = question ? Math.max(0, navigation.focusedIndex - 1) : reviewCursor;
  const selected = question?.multiSelect ? labelsFor(multi.selectedValues) : [];
  const handleInput: ApprovalPromptInput = (input, key) => {
    if (consumed.current) return;
    if (key.escape) {
      if (!parsed.success) { consumed.current = true; onDecide(pending.id, { kind: 'rejected', reason: 'Invalid questions.' }); }
      else finish({ status: 'dismissed' });
      return;
    }
    if (!question) {
      if (key.leftArrow || key.backspace) { state.prevQuestion(); setReviewCursor(0); }
      else if (key.upArrow || key.downArrow) setReviewCursor(previous => previous === 0 ? 1 : 0);
      else if (input === '1') finish({ status: 'answered', answers: state.answers });
      else if (input === '2') finish({ status: 'dismissed' });
      else if (key.return) finish(cursor === 1 ? { status: 'dismissed' } : { status: 'answered', answers: state.answers });
      return;
    }
    if (state.isInTextInput) {
      const value = current?.textInputValue ?? '';
      if (key.return) {
        if (value.trim()) advance(value.trim());
      } else if (key.tab) {
        state.setTextInputMode(false);
      } else if (key.leftArrow && !value) {
        state.setTextInputMode(false);
      } else if (!key.upArrow && !key.downArrow) {
        const next = editSelectInput(value, inputOffset, inputColumns, input, key);
        if (next) {
          const other = options.find(option => option.value === otherValue);
          if (other?.type === 'input') other.onChange(next.text);
          setInputOffset(next.offset);
        }
      }
      return;
    }
    if ((key.leftArrow || (key.tab && key.shift)) && state.currentQuestionIndex > 0) { state.prevQuestion(); setReviewCursor(0); return; }
    if ((key.rightArrow || key.tab) && Object.hasOwn(state.answers, question.question)) { state.nextQuestion(); setReviewCursor(0); return; }
    const normalized = normalizeFullWidthDigits(input);
    const otherIndex = question.options.length + 1;
    // Custom text is an exclusive response under the shared answer schema;
    // do not put the Other sentinel into a multi-select result.
    if ((normalized === String(otherIndex) ||
        (navigation.focusedValue === otherValue && (key.return || normalizeFullWidthSpace(input) === ' '))) &&
        !key.ctrl && !key.meta) {
      navigation.focusOption(otherValue);
      setInputOffset((current?.textInputValue ?? '').length);
      state.setTextInputMode(true);
      return;
    }
    if (question.multiSelect) {
      multi.handleInput(input, key);
    } else {
      singleInput(input, key);
    }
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
      answers={state.answers} questionState={current} focusedIndex={cursor} isInTextInput={state.isInTextInput} selected={selected} editor={{ value: otherValue, text: current?.textInputValue ?? '', offset: inputOffset, active: state.isInTextInput, columns: inputColumns }} single={{ ...single, value: question.options.some(o => o.label === current?.selectedValue) ? optionPrefix + question.options.findIndex(o => o.label === current?.selectedValue) : undefined }} multi={multi} />
  </PermissionDialog>;
}
