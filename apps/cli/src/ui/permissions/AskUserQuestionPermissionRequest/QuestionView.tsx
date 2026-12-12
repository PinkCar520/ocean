import React from 'react'
import { Box, Text } from 'ink'
import type { AskUserQuestion as Question, AskUserQuestionOption as QuestionOption } from '@ocean/contracts'
import { cliColors } from '../../design/tokens.js'
import { Select, SelectMulti } from '../../components/CustomSelect/index.js'
import type { SelectState } from '../../components/CustomSelect/use-select-state.js'
import type { MultiSelectState } from '../../components/CustomSelect/use-multi-select-state.js'
import { PreviewQuestionView } from './PreviewQuestionView.js'
import { QuestionNavigationBar } from './QuestionNavigationBar.js'
import { safeQuestionText as safe } from './questionLayout.js'
import type { AnswerValue, QuestionState } from './use-multiple-choice-state.js'

export type QuestionViewProps = {
  question: Question
  questions: Question[]
  currentQuestionIndex: number
  answers: Record<string, AnswerValue>
  questionState?: QuestionState
  focusedIndex: number
  isInTextInput: boolean
  selected: string[]
  single: SelectState<string>
  multi: MultiSelectState<string>
}

/** Reference QuestionView composition adapted to the single Ocean input owner.
 * Select/SelectMulti are controlled by the enclosing approval interaction. */
export function QuestionView(props: QuestionViewProps): React.ReactNode {
  const { question, questions, currentQuestionIndex, answers, questionState,
    isInTextInput, single, multi } = props
  const hasAnyPreview = !question.multiSelect && question.options.some((opt: QuestionOption) => opt.preview)
  if (hasAnyPreview) return <PreviewQuestionView {...props} />
  return (
    <Box flexDirection="column">
      <QuestionNavigationBar questions={questions} currentQuestionIndex={currentQuestionIndex} answers={answers} />
      <Text bold>{safe(question.question)}</Text>
      <Box flexDirection="column" marginTop={1}>
        {question.multiSelect
          ? <SelectMulti state={multi} isDisabled={isInTextInput} />
          : <Select state={single} isDisabled={isInTextInput} layout="compact-vertical" />}
        {isInTextInput && <Text>{safe(questionState?.textInputValue ?? '')}<Text color={cliColors.permission}>▏</Text></Text>}
      </Box>
      <Box marginTop={1}>
        <Text dimColor>{isInTextInput ? 'Type your answer · Enter to continue' : question.multiSelect
          ? 'Space to select · Enter to continue · ↑↓ to navigate' : 'Enter to select · Tab/Arrow keys to navigate'} · Esc to dismiss</Text>
      </Box>
    </Box>
  )
}
