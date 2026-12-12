import React from 'react';
import { Box, Text } from 'ink';
import type { AskUserQuestion } from '@ocean/contracts';
import { cliColors } from '../../design/tokens.js';
import { sanitizeTerminalText } from '../../conversation/ToolCallDisplay.js';
import type { AnswerValue } from './use-multiple-choice-state.js';

/** Reference navigation behavior adapted to Ocean's native Ink renderer. */
export function QuestionNavigationBar({ questions, index, answers }: {
  questions: AskUserQuestion[]; index: number; answers: Record<string, AnswerValue>;
}) {
  if (questions.length < 2) return null;
  return <Box flexDirection="row" flexWrap="wrap" gap={1}>
    {questions.map((question, i) => <Text key={question.question}
      bold={index === i} color={index === i ? cliColors.permission : undefined}>
      {Object.hasOwn(answers, question.question) ? '✓' : '○'} {sanitizeTerminalText(question.header).replace(/[\u202a-\u202e\u2066-\u2069]/g, '').slice(0, 16)}
    </Text>)}
    <Text bold={index === questions.length} color={index === questions.length ? cliColors.permission : undefined}>Submit</Text>
  </Box>;
}
