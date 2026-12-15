import React from 'react'
import { Box, Text } from 'ink'
import type { AskUserQuestion as Question } from '@ocean/contracts'
import type { AnswerValue } from './use-multiple-choice-state.js'
import { cliColors } from '../../design/tokens.js'
import { safeQuestionText } from './questionLayout.js'
import { QuestionNavigationBar } from './QuestionNavigationBar.js'

type Props = {
  questions: Question[]
  currentQuestionIndex: number
  answers: Record<string, AnswerValue>
  allQuestionsAnswered: boolean
  focused: number
  minContentHeight?: number
}

export function SubmitQuestionsView({
  questions,
  currentQuestionIndex,
  answers,
  allQuestionsAnswered,
  focused,
  minContentHeight,
}: Props): React.ReactNode {
  return (
    <Box flexDirection="column" marginTop={1}>
      <Box
        flexDirection="column"
        paddingTop={0}
      >
        <QuestionNavigationBar
          questions={questions}
          currentQuestionIndex={currentQuestionIndex}
          answers={answers}
        />
        <Text bold>Review your answers</Text>
        <Box flexDirection="column" marginTop={1} minHeight={minContentHeight}>
          {!allQuestionsAnswered && (
            <Box marginBottom={1}>
              <Text color={cliColors.warning}>
                ⚠ You have not answered all questions
              </Text>
            </Box>
          )}
          {Object.keys(answers).length > 0 && (
            <Box flexDirection="column" marginBottom={1}>
              {questions
                .filter((q: Question) => q?.question && Object.hasOwn(answers, q.question))
                .map((q: Question) => {
                  const answer = answers[q?.question]

                  return (
                    <Box
                      key={q?.question || 'answer'}
                      flexDirection="column"
                      marginLeft={1}
                    >
                      <Text>
                        • {safeQuestionText(q?.question || 'Question')}
                      </Text>
                      <Box marginLeft={2}>
                        <Text color={cliColors.success}>
                          → {safeQuestionText(Array.isArray(answer) ? answer.join(', ') : String(answer ?? ''))}
                        </Text>
                      </Box>
                    </Box>
                  )
                })}
            </Box>
          )}

          <Text color={cliColors.muted}>Ready to submit your answers?</Text>
          <Box marginTop={1}>
            <Box flexDirection="column">
              <Text color={focused === 0 ? cliColors.permission : undefined}>{focused === 0 ? '❯' : ' '} 1. Submit answers</Text>
              <Text color={focused === 1 ? cliColors.permission : undefined}>{focused === 1 ? '❯' : ' '} 2. Cancel</Text>
            </Box>
          </Box>
          <Text dimColor>Enter to select · Left to edit · Esc to dismiss</Text>
        </Box>
      </Box>
    </Box>
  )
}
